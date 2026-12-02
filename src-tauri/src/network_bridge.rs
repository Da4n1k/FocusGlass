//! Локальный сетевой мост (UDP + WebSocket на `127.0.0.1`) для модульного управления
//! оверлеем FocusGlass из внешнего ПО по протоколу Нейротех:
//! `[lower_bound, upper_bound, current_value]` + опциональные `invert` и `mode`.

use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{HandshakeError, Message, accept_with_config};

use crate::error::{AppError, AppResult};

/// Имя Tauri-события с очередным кадром от внешнего ПО.
pub const EVENT_EXTERNAL_BIOFEEDBACK_FRAME: &str = "external-biofeedback-frame";
pub const DEFAULT_UDP_PORT: u16 = 17890;
pub const DEFAULT_WS_PORT: u16 = 17891;

const MAX_UDP_PACKET_BYTES: usize = 4096;
const MAX_WS_MESSAGE_BYTES: usize = 8192;
const MAX_CONCURRENT_WS_CLIENTS: usize = 8;
const SOCKET_POLL_TIMEOUT: Duration = Duration::from_millis(100);
const ACCEPT_IDLE_SLEEP: Duration = Duration::from_millis(25);
const WS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);

/// Кадр внешнего управления оверлеем. Совпадает с TS `ExternalBridgeFrame`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalBridgeFrame {
    pub lower_bound: f64,
    pub upper_bound: f64,
    pub current_value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invert: Option<bool>,
    pub timestamp_ms: u64,
    pub protocol: String,
}

/// Конфигурация локального моста. Совпадает с TS `NetworkBridgeConfig`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkBridgeConfig {
    pub enabled: bool,
    pub udp_port: u16,
    pub ws_port: u16,
}

impl Default for NetworkBridgeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            udp_port: DEFAULT_UDP_PORT,
            ws_port: DEFAULT_WS_PORT,
        }
    }
}

/// Состояние локального моста. Совпадает с TS `NetworkBridgeStatus`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkBridgeStatus {
    pub enabled: bool,
    pub udp_port: u16,
    pub ws_port: u16,
    pub udp_active: bool,
    pub ws_active: bool,
    pub packets_received: u64,
    pub last_frame: Option<ExternalBridgeFrame>,
    pub last_error: Option<String>,
}

impl Default for NetworkBridgeStatus {
    fn default() -> Self {
        Self {
            enabled: false,
            udp_port: DEFAULT_UDP_PORT,
            ws_port: DEFAULT_WS_PORT,
            udp_active: false,
            ws_active: false,
            packets_received: 0,
            last_frame: None,
            last_error: None,
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum BoolOrInt {
    Bool(bool),
    Int(i64),
}

impl BoolOrInt {
    fn into_bool(self) -> Result<bool, String> {
        match self {
            Self::Bool(b) => Ok(b),
            Self::Int(0) => Ok(false),
            Self::Int(1) => Ok(true),
            Self::Int(other) => Err(format!("invalid invert integer `{other}` (expected 0 or 1)")),
        }
    }
}

#[derive(Deserialize)]
struct RawJsonFrame {
    #[serde(alias = "lowerBound")]
    lower_bound: Option<f64>,
    #[serde(alias = "upperBound")]
    upper_bound: Option<f64>,
    #[serde(alias = "currentValue")]
    current_value: Option<f64>,
    #[serde(default, alias = "invertReaction")]
    invert: Option<BoolOrInt>,
    #[serde(default)]
    #[allow(dead_code)]
    mode: Option<String>,
}

/// Разбирает входящее сообщение (JSON-объект snake_case/camelCase, JSON-массив или компактный CSV)
/// и нормализует границы к `[0.0, 100.0]` с перестановкой при `lower > upper`.
pub fn parse_frame(
    raw: &str,
    protocol: &str,
    timestamp_ms: u64,
) -> Result<ExternalBridgeFrame, String> {
    if !matches!(protocol, "udp" | "ws") {
        return Err(format!("unsupported protocol `{protocol}`"));
    }

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty payload".to_string());
    }

    let (lower, upper, current, invert) = if trimmed.starts_with('{') {
        parse_json_object(trimmed)?
    } else if trimmed.starts_with('[') {
        parse_json_array(trimmed)?
    } else {
        parse_csv(trimmed)?
    };

    build_normalized_frame(lower, upper, current, invert, timestamp_ms, protocol)
}

fn parse_json_object(raw: &str) -> Result<(f64, f64, f64, Option<bool>), String> {
    let parsed: RawJsonFrame =
        serde_json::from_str(raw).map_err(|e| format!("invalid JSON frame: {e}"))?;
    let lower = parsed
        .lower_bound
        .ok_or_else(|| "missing required field `lower_bound` / `lowerBound`".to_string())?;
    let upper = parsed
        .upper_bound
        .ok_or_else(|| "missing required field `upper_bound` / `upperBound`".to_string())?;
    let current = parsed
        .current_value
        .ok_or_else(|| "missing required field `current_value` / `currentValue`".to_string())?;
    let invert = match parsed.invert {
        Some(v) => Some(v.into_bool()?),
        None => None,
    };
    Ok((lower, upper, current, invert))
}

fn parse_json_array(raw: &str) -> Result<(f64, f64, f64, Option<bool>), String> {
    let arr: Vec<serde_json::Value> =
        serde_json::from_str(raw).map_err(|e| format!("invalid JSON array frame: {e}"))?;
    if !(3..=4).contains(&arr.len()) {
        return Err(format!(
            "expected 3 or 4 array elements [lower, upper, current[, invert]], got {}",
            arr.len()
        ));
    }
    let lower = arr[0]
        .as_f64()
        .ok_or_else(|| "array[0] (lower) must be a finite number".to_string())?;
    let upper = arr[1]
        .as_f64()
        .ok_or_else(|| "array[1] (upper) must be a finite number".to_string())?;
    let current = arr[2]
        .as_f64()
        .ok_or_else(|| "array[2] (current) must be a finite number".to_string())?;
    let invert = match arr.get(3) {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::Bool(b)) => Some(*b),
        Some(serde_json::Value::Number(n)) => match n.as_i64() {
            Some(0) => Some(false),
            Some(1) => Some(true),
            _ => return Err("array[3] (invert) must be bool, 0, or 1".to_string()),
        },
        Some(_) => return Err("array[3] (invert) must be bool, 0, or 1".to_string()),
    };
    Ok((lower, upper, current, invert))
}

fn parse_csv(raw: &str) -> Result<(f64, f64, f64, Option<bool>), String> {
    let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
    if !(3..=4).contains(&parts.len()) {
        return Err(format!(
            "expected CSV `lower,upper,current[,invert]`, got {} fields",
            parts.len()
        ));
    }
    let lower = parts[0]
        .parse::<f64>()
        .map_err(|_| format!("invalid CSV lower bound `{}`", parts[0]))?;
    let upper = parts[1]
        .parse::<f64>()
        .map_err(|_| format!("invalid CSV upper bound `{}`", parts[1]))?;
    let current = parts[2]
        .parse::<f64>()
        .map_err(|_| format!("invalid CSV current value `{}`", parts[2]))?;
    let invert = match parts.get(3) {
        None => None,
        Some(&token) => Some(parse_csv_bool(token)?),
    };
    Ok((lower, upper, current, invert))
}

fn parse_csv_bool(token: &str) -> Result<bool, String> {
    match token.to_ascii_lowercase().as_str() {
        "1" | "true" => Ok(true),
        "0" | "false" => Ok(false),
        other => Err(format!("invalid CSV invert flag `{other}`")),
    }
}

fn build_normalized_frame(
    lower: f64,
    upper: f64,
    current: f64,
    invert: Option<bool>,
    timestamp_ms: u64,
    protocol: &str,
) -> Result<ExternalBridgeFrame, String> {
    if !lower.is_finite() || !upper.is_finite() || !current.is_finite() {
        return Err("frame numeric values must be finite".to_string());
    }
    let mut lower = lower.clamp(0.0, 100.0);
    let mut upper = upper.clamp(0.0, 100.0);
    if lower > upper {
        std::mem::swap(&mut lower, &mut upper);
    }
    let current = current.clamp(0.0, 100.0);

    Ok(ExternalBridgeFrame {
        lower_bound: lower,
        upper_bound: upper,
        current_value: current,
        invert,
        timestamp_ms,
        protocol: protocol.to_string(),
    })
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

type FrameSink = Arc<dyn Fn(ExternalBridgeFrame) + Send + Sync + 'static>;

struct ActiveRuntime {
    stop_flag: Arc<AtomicBool>,
    udp_thread: Option<JoinHandle<()>>,
    ws_thread: Option<JoinHandle<()>>,
}

impl ActiveRuntime {
    fn stop(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = self.udp_thread.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.ws_thread.take() {
            let _ = handle.join();
        }
    }
}

/// Потокобезопасное состояние локального сетевого моста в Tauri.
/// По умолчанию выключен (`enabled: false`), пока пользователь явно не включит его.
pub struct NetworkBridgeState {
    shared_status: Arc<Mutex<NetworkBridgeStatus>>,
    runtime: Mutex<Option<ActiveRuntime>>,
}

impl Default for NetworkBridgeState {
    fn default() -> Self {
        Self {
            shared_status: Arc::new(Mutex::new(NetworkBridgeStatus::default())),
            runtime: Mutex::new(None),
        }
    }
}

impl Drop for NetworkBridgeState {
    fn drop(&mut self) {
        self.stop();
    }
}

impl NetworkBridgeState {
    pub fn status(&self) -> AppResult<NetworkBridgeStatus> {
        let guard = self
            .shared_status
            .lock()
            .map_err(|_| AppError::LockPoisoned("network bridge status"))?;
        Ok(guard.clone())
    }

    /// Применяет новую конфигурацию моста (IPC-команда `set_network_bridge_config`).
    pub fn set_config(
        &self,
        config: NetworkBridgeConfig,
        app: AppHandle,
    ) -> AppResult<NetworkBridgeStatus> {
        if config.enabled && (config.udp_port == 0 || config.ws_port == 0) {
            return Err(AppError::InvalidArgument(
                "UDP и WebSocket порты должны быть в диапазоне 1..=65535.".to_string(),
            ));
        }
        let sink: FrameSink = Arc::new(move |frame| {
            let _ = app.emit(EVENT_EXTERNAL_BIOFEEDBACK_FRAME, frame);
        });
        self.configure_with_sink(config, sink)
    }

    /// Останавливает все фоновые потоки моста и освобождает порты.
    pub fn stop(&self) {
        if let Ok(mut rt_guard) = self.runtime.lock()
            && let Some(rt) = rt_guard.take()
        {
            rt.stop();
        }
        if let Ok(mut st) = self.shared_status.lock() {
            st.enabled = false;
            st.udp_active = false;
            st.ws_active = false;
        }
    }

    fn configure_with_sink(
        &self,
        config: NetworkBridgeConfig,
        sink: FrameSink,
    ) -> AppResult<NetworkBridgeStatus> {
        // Сначала полностью останавливаем и дожидаемся освобождения предыдущих сокетов.
        let mut rt_guard = self
            .runtime
            .lock()
            .map_err(|_| AppError::LockPoisoned("network bridge runtime"))?;
        if let Some(prev) = rt_guard.take() {
            prev.stop();
        }

        if !config.enabled {
            let mut st = self
                .shared_status
                .lock()
                .map_err(|_| AppError::LockPoisoned("network bridge status"))?;
            st.enabled = false;
            st.udp_port = config.udp_port;
            st.ws_port = config.ws_port;
            st.udp_active = false;
            st.ws_active = false;
            st.last_error = None;
            return Ok(st.clone());
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let mut errors: Vec<String> = Vec::new();

        let udp_addr = SocketAddr::from((Ipv4Addr::LOCALHOST, config.udp_port));
        let (udp_thread, udp_active, actual_udp_port) = match UdpSocket::bind(udp_addr) {
            Ok(socket) => {
                let bound_port = socket.local_addr().map(|a| a.port()).unwrap_or(config.udp_port);
                let _ = socket.set_read_timeout(Some(SOCKET_POLL_TIMEOUT));
                let flag = Arc::clone(&stop_flag);
                let status_ref = Arc::clone(&self.shared_status);
                let sink_ref = Arc::clone(&sink);
                match thread::Builder::new()
                    .name("focusglass-bridge-udp".to_string())
                    .spawn(move || run_udp_loop(socket, flag, status_ref, sink_ref))
                {
                    Ok(handle) => (Some(handle), true, bound_port),
                    Err(err) => {
                        errors.push(format!("UDP поток не запущен: {err}"));
                        (None, false, config.udp_port)
                    }
                }
            }
            Err(err) => {
                errors.push(format!(
                    "Не удалось открыть UDP 127.0.0.1:{}: {err}",
                    config.udp_port
                ));
                (None, false, config.udp_port)
            }
        };

        let ws_addr = SocketAddr::from((Ipv4Addr::LOCALHOST, config.ws_port));
        let (ws_thread, ws_active, actual_ws_port) = match TcpListener::bind(ws_addr) {
            Ok(listener) => {
                let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(config.ws_port);
                if let Err(err) = listener.set_nonblocking(true) {
                    errors.push(format!("WS listener nonblocking: {err}"));
                    (None, false, config.ws_port)
                } else {
                    let flag = Arc::clone(&stop_flag);
                    let status_ref = Arc::clone(&self.shared_status);
                    let sink_ref = Arc::clone(&sink);
                    match thread::Builder::new()
                        .name("focusglass-bridge-ws".to_string())
                        .spawn(move || run_ws_accept_loop(listener, flag, status_ref, sink_ref))
                    {
                        Ok(handle) => (Some(handle), true, bound_port),
                        Err(err) => {
                            errors.push(format!("WS поток не запущен: {err}"));
                            (None, false, config.ws_port)
                        }
                    }
                }
            }
            Err(err) => {
                errors.push(format!(
                    "Не удалось открыть WebSocket 127.0.0.1:{}: {err}",
                    config.ws_port
                ));
                (None, false, config.ws_port)
            }
        };

        if udp_thread.is_some() || ws_thread.is_some() {
            *rt_guard = Some(ActiveRuntime {
                stop_flag,
                udp_thread,
                ws_thread,
            });
        }

        let mut st = self
            .shared_status
            .lock()
            .map_err(|_| AppError::LockPoisoned("network bridge status"))?;
        st.enabled = true;
        st.udp_port = actual_udp_port;
        st.ws_port = actual_ws_port;
        st.udp_active = udp_active;
        st.ws_active = ws_active;
        st.last_error = if errors.is_empty() {
            None
        } else {
            Some(errors.join("; "))
        };
        Ok(st.clone())
    }
}

fn dispatch_payload(
    raw: &str,
    protocol: &str,
    shared_status: &Arc<Mutex<NetworkBridgeStatus>>,
    sink: &FrameSink,
) {
    let Ok(frame) = parse_frame(raw, protocol, now_unix_ms()) else {
        return;
    };
    if let Ok(mut st) = shared_status.lock() {
        st.packets_received = st.packets_received.saturating_add(1);
        st.last_frame = Some(frame.clone());
    }
    sink(frame);
}

fn run_udp_loop(
    socket: UdpSocket,
    stop_flag: Arc<AtomicBool>,
    shared_status: Arc<Mutex<NetworkBridgeStatus>>,
    sink: FrameSink,
) {
    let mut buf = [0u8; MAX_UDP_PACKET_BYTES];
    while !stop_flag.load(Ordering::Acquire) {
        match socket.recv_from(&mut buf) {
            Ok((len, _peer)) => {
                if let Ok(text) = std::str::from_utf8(&buf[..len]) {
                    dispatch_payload(text, "udp", &shared_status, &sink);
                }
            }
            Err(err)
                if matches!(
                    err.kind(),
                    ErrorKind::WouldBlock
                        | ErrorKind::TimedOut
                        | ErrorKind::Interrupted
                        | ErrorKind::ConnectionReset
                ) =>
            {
                continue;
            }
            Err(err) => {
                if let Ok(mut st) = shared_status.lock() {
                    st.udp_active = false;
                    st.last_error = Some(format!("Ошибка UDP-приёмника: {err}"));
                }
                break;
            }
        }
    }
    if let Ok(mut st) = shared_status.lock() {
        st.udp_active = false;
    }
}

struct WsClientSlotGuard(Arc<AtomicUsize>);

impl Drop for WsClientSlotGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn run_ws_accept_loop(
    listener: TcpListener,
    stop_flag: Arc<AtomicBool>,
    shared_status: Arc<Mutex<NetworkBridgeStatus>>,
    sink: FrameSink,
) {
    let active_clients = Arc::new(AtomicUsize::new(0));
    while !stop_flag.load(Ordering::Acquire) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                let prev = active_clients.fetch_add(1, Ordering::AcqRel);
                if prev >= MAX_CONCURRENT_WS_CLIENTS {
                    active_clients.fetch_sub(1, Ordering::AcqRel);
                    drop(stream);
                    continue;
                }
                let guard = WsClientSlotGuard(Arc::clone(&active_clients));
                let flag = Arc::clone(&stop_flag);
                let status_ref = Arc::clone(&shared_status);
                let sink_ref = Arc::clone(&sink);
                let _ = thread::Builder::new()
                    .name("focusglass-bridge-ws-client".to_string())
                    .spawn(move || {
                        let _slot = guard;
                        handle_ws_client(stream, flag, status_ref, sink_ref);
                    });
            }
            Err(err) if err.kind() == ErrorKind::WouldBlock => {
                thread::sleep(ACCEPT_IDLE_SLEEP);
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => {
                continue;
            }
            Err(err) => {
                if let Ok(mut st) = shared_status.lock() {
                    st.ws_active = false;
                    st.last_error = Some(format!("Ошибка WebSocket-сервера: {err}"));
                }
                break;
            }
        }
    }
    if let Ok(mut st) = shared_status.lock() {
        st.ws_active = false;
    }
}

fn handle_ws_client(
    stream: TcpStream,
    stop_flag: Arc<AtomicBool>,
    shared_status: Arc<Mutex<NetworkBridgeStatus>>,
    sink: FrameSink,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(SOCKET_POLL_TIMEOUT));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    let ws_config = WebSocketConfig::default()
        .max_message_size(Some(MAX_WS_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_WS_MESSAGE_BYTES));

    let handshake_deadline = Instant::now() + WS_HANDSHAKE_TIMEOUT;
    let mut handshake = accept_with_config(stream, Some(ws_config));
    let mut ws = loop {
        match handshake {
            Ok(socket) => break socket,
            Err(HandshakeError::Interrupted(mid)) => {
                if stop_flag.load(Ordering::Acquire) || Instant::now() >= handshake_deadline {
                    return;
                }
                handshake = mid.handshake();
            }
            Err(HandshakeError::Failure(_)) => return,
        }
    };

    while !stop_flag.load(Ordering::Acquire) {
        match ws.read() {
            Ok(Message::Text(text)) => {
                dispatch_payload(text.as_str(), "ws", &shared_status, &sink);
            }
            Ok(Message::Binary(bytes)) => {
                if let Ok(text) = std::str::from_utf8(&bytes) {
                    dispatch_payload(text, "ws", &shared_status, &sink);
                }
            }
            Ok(Message::Ping(payload)) => {
                let _ = ws.send(Message::Pong(payload));
            }
            Ok(Message::Pong(_)) | Ok(Message::Frame(_)) => {}
            Ok(Message::Close(_)) => break,
            Err(tungstenite::Error::Io(ref err))
                if matches!(
                    err.kind(),
                    ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted
                ) =>
            {
                continue;
            }
            Err(_) => break,
        }
    }
    let _ = ws.close(None);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn parses_snake_case_and_camel_case_json_frames() {
        let snake = parse_frame(
            r#"{"lower_bound": 50, "upper_bound": 90, "current_value": 42.5, "invert": true, "mode": "concentration"}"#,
            "udp",
            1_700_000_000_001,
        )
        .expect("snake_case JSON must parse");
        assert_eq!(
            snake,
            ExternalBridgeFrame {
                lower_bound: 50.0,
                upper_bound: 90.0,
                current_value: 42.5,
                invert: Some(true),
                timestamp_ms: 1_700_000_000_001,
                protocol: "udp".to_string(),
            }
        );

        let camel = parse_frame(
            r#"{"lowerBound": 30, "upperBound": 80, "currentValue": 64, "invert": 0}"#,
            "ws",
            1_700_000_000_002,
        )
        .expect("camelCase JSON must parse");
        assert_eq!(camel.lower_bound, 30.0);
        assert_eq!(camel.upper_bound, 80.0);
        assert_eq!(camel.current_value, 64.0);
        assert_eq!(camel.invert, Some(false));
        assert_eq!(camel.protocol, "ws");

        let no_invert = parse_frame(
            r#"{"lower_bound": 45, "upper_bound": 100, "current_value": 72}"#,
            "udp",
            10,
        )
        .expect("optional invert omitted");
        assert_eq!(no_invert.invert, None);
    }

    #[test]
    fn parses_compact_csv_and_json_array_frames() {
        let csv3 = parse_frame("50,100,42", "udp", 100).expect("3-field CSV");
        assert_eq!(csv3.lower_bound, 50.0);
        assert_eq!(csv3.upper_bound, 100.0);
        assert_eq!(csv3.current_value, 42.0);
        assert_eq!(csv3.invert, None);

        let csv4_int = parse_frame(" 40 , 85 , 33.5 , 1 ", "udp", 101).expect("4-field CSV");
        assert_eq!(csv4_int.lower_bound, 40.0);
        assert_eq!(csv4_int.upper_bound, 85.0);
        assert_eq!(csv4_int.current_value, 33.5);
        assert_eq!(csv4_int.invert, Some(true));

        let csv4_bool = parse_frame("20,70,55,false", "ws", 102).expect("bool CSV");
        assert_eq!(csv4_bool.invert, Some(false));

        let arr = parse_frame("[35, 95, 60, 1]", "ws", 103).expect("JSON array");
        assert_eq!(arr.lower_bound, 35.0);
        assert_eq!(arr.upper_bound, 95.0);
        assert_eq!(arr.current_value, 60.0);
        assert_eq!(arr.invert, Some(true));
    }

    #[test]
    fn clamps_values_to_0_100_and_swaps_inverted_bounds() {
        let frame = parse_frame(
            r#"{"lower_bound": 140.0, "upper_bound": -20.0, "current_value": 150.0}"#,
            "udp",
            200,
        )
        .expect("clamped and swapped");
        assert_eq!(frame.lower_bound, 0.0);
        assert_eq!(frame.upper_bound, 100.0);
        assert_eq!(frame.current_value, 100.0);

        let swapped_csv = parse_frame("80,30,-5", "udp", 201).expect("swapped CSV");
        assert_eq!(swapped_csv.lower_bound, 30.0);
        assert_eq!(swapped_csv.upper_bound, 80.0);
        assert_eq!(swapped_csv.current_value, 0.0);
    }

    #[test]
    fn rejects_invalid_and_non_finite_payloads() {
        for bad in [
            "",
            "   ",
            "not-a-frame",
            "50,100",
            "50,100,42,1,99",
            "50,100,NaN",
            "inf,100,50",
            "50,100,42,maybe",
            r#"{"lower_bound": 50, "upper_bound": 100}"#,
            r#"{"lower_bound": "50", "upper_bound": 100, "current_value": 42}"#,
            r#"{"lower_bound": 50, "upper_bound": 100, "current_value": 42, "invert": 2}"#,
            "[50, 100]",
        ] {
            assert!(
                parse_frame(bad, "udp", 1).is_err(),
                "payload `{bad}` must be rejected"
            );
        }
        assert!(parse_frame("50,100,42", "tcp", 1).is_err());
    }

    #[test]
    fn status_and_frame_serialize_with_camel_case_contract() {
        let frame = parse_frame("45,95,62,1", "udp", 123456).expect("frame");
        let frame_json = serde_json::to_value(&frame).expect("serialize frame");
        assert_eq!(frame_json["lowerBound"], 45.0);
        assert_eq!(frame_json["upperBound"], 95.0);
        assert_eq!(frame_json["currentValue"], 62.0);
        assert_eq!(frame_json["invert"], true);
        assert_eq!(frame_json["timestampMs"], 123456);
        assert_eq!(frame_json["protocol"], "udp");
        assert!(frame_json.get("lower_bound").is_none());

        let status = NetworkBridgeStatus {
            enabled: true,
            udp_port: DEFAULT_UDP_PORT,
            ws_port: DEFAULT_WS_PORT,
            udp_active: true,
            ws_active: true,
            packets_received: 5,
            last_frame: Some(frame),
            last_error: None,
        };
        let status_json = serde_json::to_value(&status).expect("serialize status");
        assert_eq!(status_json["enabled"], true);
        assert_eq!(status_json["udpPort"], DEFAULT_UDP_PORT);
        assert_eq!(status_json["wsPort"], DEFAULT_WS_PORT);
        assert_eq!(status_json["udpActive"], true);
        assert_eq!(status_json["wsActive"], true);
        assert_eq!(status_json["packetsReceived"], 5);
        assert!(status_json["lastFrame"].is_object());
        assert!(status_json["lastError"].is_null());
    }

    #[test]
    fn live_loopback_udp_and_ws_roundtrip_and_clean_stop() {
        let state = NetworkBridgeState::default();
        let initial = state.status().expect("initial status");
        assert!(!initial.enabled);
        assert!(!initial.udp_active);
        assert!(!initial.ws_active);
        assert_eq!(initial.udp_port, DEFAULT_UDP_PORT);
        assert_eq!(initial.ws_port, DEFAULT_WS_PORT);

        let (tx, rx) = mpsc::channel::<ExternalBridgeFrame>();
        let sink: FrameSink = Arc::new(move |frame| {
            let _ = tx.send(frame);
        });

        let started = state
            .configure_with_sink(
                NetworkBridgeConfig {
                    enabled: true,
                    udp_port: 0,
                    ws_port: 0,
                },
                sink,
            )
            .expect("start bridge on ephemeral localhost ports");
        assert!(started.enabled);
        assert!(started.udp_active);
        assert!(started.ws_active);
        assert!(started.udp_port > 0);
        assert!(started.ws_port > 0);
        assert!(started.last_error.is_none());

        // 1. Live loopback UDP JSON & CSV frames (plus an ignored invalid datagram).
        let sender = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind udp sender");
        let udp_target = SocketAddr::from((Ipv4Addr::LOCALHOST, started.udp_port));
        sender
            .send_to(b"garbage-ignored", udp_target)
            .expect("send invalid udp");
        sender
            .send_to(
                br#"{"lower_bound":50,"upper_bound":100,"current_value":38}"#,
                udp_target,
            )
            .expect("send json udp");
        sender
            .send_to(b"40,80,75,1", udp_target)
            .expect("send csv udp");

        let f1 = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("receive UDP JSON frame");
        assert_eq!(f1.protocol, "udp");
        assert_eq!(f1.lower_bound, 50.0);
        assert_eq!(f1.upper_bound, 100.0);
        assert_eq!(f1.current_value, 38.0);
        assert_eq!(f1.invert, None);

        let f2 = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("receive UDP CSV frame");
        assert_eq!(f2.protocol, "udp");
        assert_eq!(f2.lower_bound, 40.0);
        assert_eq!(f2.upper_bound, 80.0);
        assert_eq!(f2.current_value, 75.0);
        assert_eq!(f2.invert, Some(true));

        // 2. Live loopback WebSocket client frame.
        let ws_url = format!("ws://127.0.0.1:{}", started.ws_port);
        let (mut client, _) = tungstenite::connect(ws_url).expect("connect WS client");
        client
            .send(Message::Text(
                r#"{"lowerBound":55,"upperBound":95,"currentValue":49,"invert":false}"#.into(),
            ))
            .expect("send WS text frame");
        let f3 = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("receive WS frame");
        assert_eq!(f3.protocol, "ws");
        assert_eq!(f3.lower_bound, 55.0);
        assert_eq!(f3.upper_bound, 95.0);
        assert_eq!(f3.current_value, 49.0);
        assert_eq!(f3.invert, Some(false));
        let _ = client.close(None);

        let after = state.status().expect("status after frames");
        assert_eq!(after.packets_received, 3);
        assert_eq!(after.last_frame, Some(f3));

        // 3. Clean stop releases listeners and marks both inactive.
        state.stop();
        let stopped = state.status().expect("status after stop");
        assert!(!stopped.enabled);
        assert!(!stopped.udp_active);
        assert!(!stopped.ws_active);
    }
}
