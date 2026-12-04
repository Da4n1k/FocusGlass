//! FocusGlass Linux BCI Probe — автономная диагностическая демка.
//!
//! Задача: проверить на Linux (в т.ч. под Sway/Wayland) две вещи —
//!   1) что BLE-связь с BrainBit вообще поднимается через NeuroSDK2;
//!   2) что телеметрия реально идёт (сырые отсчёты T3/T4/O1/O2, сопротивление, батарея).
//!
//! Это НЕ часть основного приложения: ни Tauri, ни оверлей-окон, ни click-through,
//! ни always-on-top — только одно обычное окно egui, которое корректно ведёт себя
//! в тайловом композиторе. ABI NeuroSDK2 переиспользуется из основного крейта
//! (`neurosdk_ffi.rs`) через `#[path]`, чтобы C-структуры не расходились.
//!
//! Логика вызовов SDK (scan → create → connect → подписки → start signal/resist)
//! повторяет `src-tauri/src/bci/driver.rs`.

#![allow(clippy::type_complexity)]

mod error;

#[path = "../../../src-tauri/src/bci/neurosdk_ffi.rs"]
mod neurosdk_ffi;

use std::collections::VecDeque;
use std::os::raw::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use neurosdk_ffi::{
    candidate_library_paths, family_display_name, volts_to_microvolts, BrainBitResistData,
    BrainBitSignalData, EEGChannelInfo, HeadbandResistData, HeadbandSignalData, ListenerHandle,
    NeuroSdkApi, OpStatus, ResistRefChannelsData, Sensor, SensorInfo, SensorScanner,
    SignalChannelsData, BRAINBIT_SCAN_FILTERS, COMMAND_START_RESIST, COMMAND_START_SIGNAL,
    COMMAND_STOP_RESIST, COMMAND_STOP_SIGNAL, EEG_CH_ID_O1, EEG_CH_ID_O2, EEG_CH_ID_T3,
    EEG_CH_ID_T4, SENSOR_LE_BRAINBIT2, SENSOR_LE_BRAINBIT_FLEX, SENSOR_LE_BRAINBIT_PRO,
    SENSOR_LE_HEADBAND, STATE_IN_RANGE,
};

const SPARK_CAP: usize = 256;
const LOG_CAP: usize = 200;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mode {
    Idle,
    Signal,
    Resist,
}

impl Mode {
    fn as_str(self) -> &'static str {
        match self {
            Mode::Idle => "idle",
            Mode::Signal => "signal",
            Mode::Resist => "resist",
        }
    }
}

// ---------------------------------------------------------------------------
// Разделяемое состояние: воркер и C-колбэки пишут, UI читает (клонирует кадр).
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Channels {
    o1: f64,
    o2: f64,
    t3: f64,
    t4: f64,
}

#[derive(Clone, Default)]
struct DeviceRow {
    name: String,
    address: String,
    family: String,
    rssi: i16,
    serial: String,
}

impl DeviceRow {
    fn hover(&self) -> String {
        if self.serial.is_empty() {
            self.address.clone()
        } else {
            format!("{}\nS/N: {}", self.address, self.serial)
        }
    }
}

/// Один отсчёт сигнала (мкВ) с меткой времени — для headless NDJSON-потока.
#[derive(Clone, Copy)]
struct StreamSample {
    ts: i64,
    o1: f64,
    o2: f64,
    t3: f64,
    t4: f64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone)]
struct Shared {
    log: VecDeque<String>,
    lib_candidates: Vec<(String, bool)>,
    lib_loaded_path: Option<String>,
    sdk_error: Option<String>,
    scanning: bool,
    connecting: bool,
    devices: Vec<DeviceRow>,
    connected_name: Option<String>,
    conn_state: Option<i8>,
    battery: Option<i32>,
    family: Option<u8>,
    mode: Mode,
    signal: Channels,     // мкВ
    resist: Channels,     // кОм (f64::INFINITY => разомкнуто)
    signal_samples: u64,
    resist_packets: u64,
    stream_started: Option<Instant>,
    last_signal_at: Option<Instant>,
    rings: [VecDeque<f32>; 4], // o1, o2, t3, t4 для спарклайнов
    stream_tx: Option<Sender<StreamSample>>, // headless NDJSON-поток (--stream)
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            log: VecDeque::new(),
            lib_candidates: Vec::new(),
            lib_loaded_path: None,
            sdk_error: None,
            scanning: false,
            connecting: false,
            devices: Vec::new(),
            connected_name: None,
            conn_state: None,
            battery: None,
            family: None,
            mode: Mode::Idle,
            signal: Channels::default(),
            resist: Channels::default(),
            signal_samples: 0,
            resist_packets: 0,
            stream_started: None,
            last_signal_at: None,
            rings: [
                VecDeque::new(),
                VecDeque::new(),
                VecDeque::new(),
                VecDeque::new(),
            ],
            stream_tx: None,
        }
    }
}

impl Shared {
    fn log(&mut self, msg: impl Into<String>) {
        self.log.push_back(msg.into());
        while self.log.len() > LOG_CAP {
            self.log.pop_front();
        }
    }

    fn push_signal(&mut self, o1: f64, o2: f64, t3: f64, t4: f64) {
        self.signal = Channels { o1, o2, t3, t4 };
        for (ring, v) in self.rings.iter_mut().zip([o1, o2, t3, t4]) {
            ring.push_back(v as f32);
            while ring.len() > SPARK_CAP {
                ring.pop_front();
            }
        }
        self.signal_samples += 1;
        let now = Instant::now();
        if self.stream_started.is_none() {
            self.stream_started = Some(now);
        }
        self.last_signal_at = Some(now);
        if let Some(tx) = &self.stream_tx {
            let _ = tx.send(StreamSample { ts: now_ms(), o1, o2, t3, t4 });
        }
    }

    fn push_resist(&mut self, o1: f64, o2: f64, t3: f64, t4: f64) {
        // Ом -> кОм, бесконечность оставляем как признак разомкнутой цепи.
        let k = |ohm: f64| if ohm.is_finite() { ohm / 1000.0 } else { f64::INFINITY };
        self.resist = Channels {
            o1: k(o1),
            o2: k(o2),
            t3: k(t3),
            t4: k(t4),
        };
        self.resist_packets += 1;
    }

    fn reset_stream_stats(&mut self) {
        self.signal_samples = 0;
        self.resist_packets = 0;
        self.stream_started = None;
        self.last_signal_at = None;
        for ring in &mut self.rings {
            ring.clear();
        }
    }
}

// ---------------------------------------------------------------------------
// Карта каналов BrainBit 2 / Pro / Flex (повторяет driver.rs).
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Default)]
struct Bb2Map {
    o1: Option<usize>,
    o2: Option<usize>,
    t3: Option<usize>,
    t4: Option<usize>,
}

impl Bb2Map {
    fn from_channels(channels: &[EEGChannelInfo]) -> Self {
        let mut map = Self::default();
        for (pos, ch) in channels.iter().enumerate() {
            let idx = if (ch.num as usize) < channels.len() {
                ch.num as usize
            } else {
                pos
            };
            match ch.id {
                EEG_CH_ID_O1 => map.o1 = Some(idx),
                EEG_CH_ID_O2 => map.o2 = Some(idx),
                EEG_CH_ID_T3 => map.t3 = Some(idx),
                EEG_CH_ID_T4 => map.t4 = Some(idx),
                _ => {}
            }
        }
        if map.o1.is_none()
            && map.o2.is_none()
            && map.t3.is_none()
            && map.t4.is_none()
            && channels.len() >= 4
        {
            map = Self {
                o1: Some(0),
                o2: Some(1),
                t3: Some(2),
                t4: Some(3),
            };
        }
        map
    }
}

// ---------------------------------------------------------------------------
// Контекст C-колбэков. Указатель на него передаётся в SDK как user_data.
// Держим Arc внутри — значит Mutex жив, пока жив сам контекст.
// ---------------------------------------------------------------------------

struct CbCtx {
    active: AtomicBool,
    shared: Arc<Mutex<Shared>>,
    bb2: Bb2Map,
}

unsafe fn ctx_ref<'a>(user: *mut c_void) -> Option<&'a CbCtx> {
    if user.is_null() {
        return None;
    }
    let ctx = &*(user as *const CbCtx);
    if ctx.active.load(Ordering::Acquire) {
        Some(ctx)
    } else {
        None
    }
}

unsafe extern "C" fn on_battery(_s: *mut Sensor, batt: i32, user: *mut c_void) {
    if let Some(ctx) = ctx_ref(user) {
        if let Ok(mut s) = ctx.shared.lock() {
            s.battery = Some(batt.clamp(0, 100));
        }
    }
}

unsafe extern "C" fn on_conn_state(_s: *mut Sensor, state: i8, user: *mut c_void) {
    if let Some(ctx) = ctx_ref(user) {
        if let Ok(mut s) = ctx.shared.lock() {
            s.conn_state = Some(state);
            s.log(format!(
                "connection state -> {}",
                if state == STATE_IN_RANGE { "in range" } else { "out of range" }
            ));
        }
    }
}

unsafe extern "C" fn on_bb_signal(
    _s: *mut Sensor,
    data: *mut BrainBitSignalData,
    n: i32,
    user: *mut c_void,
) {
    if data.is_null() || n <= 0 {
        return;
    }
    let Some(ctx) = ctx_ref(user) else { return };
    let slice = std::slice::from_raw_parts(data, n as usize);
    if let Ok(mut s) = ctx.shared.lock() {
        for d in slice {
            s.push_signal(
                volts_to_microvolts(d.o1),
                volts_to_microvolts(d.o2),
                volts_to_microvolts(d.t3),
                volts_to_microvolts(d.t4),
            );
        }
    }
}

unsafe extern "C" fn on_bb_resist(_s: *mut Sensor, data: BrainBitResistData, user: *mut c_void) {
    if let Some(ctx) = ctx_ref(user) {
        if let Ok(mut s) = ctx.shared.lock() {
            s.push_resist(data.o1, data.o2, data.t3, data.t4);
        }
    }
}

unsafe extern "C" fn on_hb_signal(
    _s: *mut Sensor,
    data: *mut HeadbandSignalData,
    n: i32,
    user: *mut c_void,
) {
    if data.is_null() || n <= 0 {
        return;
    }
    let Some(ctx) = ctx_ref(user) else { return };
    let slice = std::slice::from_raw_parts(data, n as usize);
    if let Ok(mut s) = ctx.shared.lock() {
        for d in slice {
            s.push_signal(
                volts_to_microvolts(d.o1),
                volts_to_microvolts(d.o2),
                volts_to_microvolts(d.t3),
                volts_to_microvolts(d.t4),
            );
        }
    }
}

unsafe extern "C" fn on_hb_resist(_s: *mut Sensor, data: HeadbandResistData, user: *mut c_void) {
    if let Some(ctx) = ctx_ref(user) {
        if let Ok(mut s) = ctx.shared.lock() {
            s.push_resist(data.o1, data.o2, data.t3, data.t4);
        }
    }
}

unsafe extern "C" fn on_bb2_signal(
    _s: *mut Sensor,
    data: *mut SignalChannelsData,
    n: i32,
    user: *mut c_void,
) {
    if data.is_null() || n <= 0 {
        return;
    }
    let Some(ctx) = ctx_ref(user) else { return };
    let map = ctx.bb2;
    let packets = std::slice::from_raw_parts(data, n as usize);
    if let Ok(mut s) = ctx.shared.lock() {
        for pkt in packets {
            if pkt.samples.is_null() || pkt.sz_samples == 0 {
                continue;
            }
            let chs = std::slice::from_raw_parts(pkt.samples, pkt.sz_samples as usize);
            let uv = |idx: Option<usize>| {
                idx.and_then(|i| chs.get(i).copied())
                    .map(volts_to_microvolts)
                    .unwrap_or(0.0)
            };
            s.push_signal(uv(map.o1), uv(map.o2), uv(map.t3), uv(map.t4));
        }
    }
}

unsafe extern "C" fn on_bb2_resist(
    _s: *mut Sensor,
    data: *mut ResistRefChannelsData,
    n: i32,
    user: *mut c_void,
) {
    if data.is_null() || n <= 0 {
        return;
    }
    let Some(ctx) = ctx_ref(user) else { return };
    let map = ctx.bb2;
    let packets = std::slice::from_raw_parts(data, n as usize);
    if let Ok(mut s) = ctx.shared.lock() {
        for pkt in packets {
            if pkt.samples.is_null() || pkt.sz_samples == 0 {
                continue;
            }
            let res = std::slice::from_raw_parts(pkt.samples, pkt.sz_samples as usize);
            let ohm = |idx: Option<usize>| idx.and_then(|i| res.get(i).copied()).unwrap_or(f64::INFINITY);
            s.push_resist(ohm(map.o1), ohm(map.o2), ohm(map.t3), ohm(map.t4));
        }
    }
}

// ---------------------------------------------------------------------------
// Воркер SDK: владеет сырыми указателями, никогда не покидающими этот поток.
// ---------------------------------------------------------------------------

enum FamilyListeners {
    BrainBit { signal: ListenerHandle, resist: ListenerHandle },
    Headband { signal: ListenerHandle, resist: ListenerHandle },
    BrainBit2 { signal: ListenerHandle, resist: ListenerHandle },
}

struct Session {
    sensor: *mut Sensor,
    ctx: *mut CbCtx,
    batt: ListenerHandle,
    state: ListenerHandle,
    listeners: FamilyListeners,
    mode: Mode,
}

enum UiCmd {
    ReloadSdk,
    Scan(u64),
    Connect(usize),
    SetMode(Mode),
    Disconnect,
    Quit,
}

struct Worker {
    shared: Arc<Mutex<Shared>>,
    api: Option<NeuroSdkApi>,
    scanner: *mut SensorScanner,
    known: Vec<SensorInfo>,
    session: Option<Session>,
}

impl Worker {
    fn new(shared: Arc<Mutex<Shared>>) -> Self {
        Self {
            shared,
            api: None,
            scanner: std::ptr::null_mut(),
            known: Vec::new(),
            session: None,
        }
    }

    fn log(&self, msg: impl Into<String>) {
        if let Ok(mut s) = self.shared.lock() {
            s.log(msg);
        }
    }

    fn load_sdk(&mut self) {
        // Показать, где ищем библиотеку, и попытаться загрузить.
        let candidates = candidate_library_paths(None, None);
        {
            if let Ok(mut s) = self.shared.lock() {
                s.lib_candidates = candidates
                    .iter()
                    .map(|p| (p.display().to_string(), p.is_file()))
                    .collect();
            }
        }
        match NeuroSdkApi::load(None, None) {
            Ok((api, path)) => {
                self.api = Some(api);
                if let Ok(mut s) = self.shared.lock() {
                    s.lib_loaded_path = Some(path.display().to_string());
                    s.sdk_error = None;
                    s.log(format!("NeuroSDK2 загружен: {}", path.display()));
                }
            }
            Err(err) => {
                if let Ok(mut s) = self.shared.lock() {
                    s.lib_loaded_path = None;
                    s.sdk_error = Some(err.clone());
                    s.log(format!("Не удалось загрузить NeuroSDK2: {err}"));
                }
            }
        }
    }

    fn ensure_scanner(&mut self) -> Result<*mut SensorScanner, String> {
        if !self.scanner.is_null() {
            return Ok(self.scanner);
        }
        let api = self.api.as_ref().ok_or("SDK не загружен")?;
        let mut status = OpStatus::default();
        let scanner = unsafe {
            (api.create_scanner)(
                BRAINBIT_SCAN_FILTERS.as_ptr(),
                BRAINBIT_SCAN_FILTERS.len() as i32,
                &mut status,
            )
        };
        if scanner.is_null() || status.success == 0 {
            return Err(format!(
                "createScanner не удался (код {}, success={})",
                status.error, status.success
            ));
        }
        self.scanner = scanner;
        Ok(scanner)
    }

    fn scan(&mut self, duration_ms: u64) {
        if self.api.is_none() {
            self.log("Сначала загрузите SDK");
            return;
        }
        if let Ok(mut s) = self.shared.lock() {
            s.scanning = true;
        }
        let result = self.scan_inner(duration_ms);
        if let Ok(mut s) = self.shared.lock() {
            s.scanning = false;
            match &result {
                Ok(n) => s.log(format!("Сканирование завершено: найдено {n}")),
                Err(e) => s.log(format!("Ошибка сканирования: {e}")),
            }
        }
    }

    fn scan_inner(&mut self, duration_ms: u64) -> Result<usize, String> {
        let scanner = self.ensure_scanner()?;
        // Берём сырой указатель на таблицу функций: индекс api внутри unsafe ниже.
        let api = self.api.as_ref().ok_or("SDK не загружен")?;

        let mut status = OpStatus::default();
        let ok = unsafe { (api.start_scanner)(scanner, &mut status, 1) };
        if ok == 0 || status.success == 0 {
            return Err("startScanner не удался".into());
        }
        thread::sleep(Duration::from_millis(duration_ms.clamp(1500, 10_000)));
        let mut stop_status = OpStatus::default();
        unsafe {
            let _ = (api.stop_scanner)(scanner, &mut stop_status);
        }

        let mut count: i32 = 32;
        let mut raw = vec![SensorInfo::default(); count as usize];
        let mut list_status = OpStatus::default();
        let list_ok = unsafe {
            (api.sensors_scanner)(scanner, raw.as_mut_ptr(), &mut count, &mut list_status)
        };
        if list_ok == 0 || list_status.success == 0 {
            return Err("sensorsScanner не удался".into());
        }

        let actual = (count.max(0) as usize).min(raw.len());
        let mut rows = Vec::new();
        let mut known = Vec::new();
        for info in raw.into_iter().take(actual) {
            let name = info.name_string();
            let address = info.address_string();
            if address.is_empty() && name.is_empty() {
                continue;
            }
            rows.push(DeviceRow {
                name: info.name_string(),
                address: info.address_string(),
                family: family_display_name(info.sens_family).to_string(),
                rssi: info.rssi,
                serial: info.serial_string(),
            });
            known.push(info);
        }
        // По убыванию RSSI.
        let mut order: Vec<usize> = (0..rows.len()).collect();
        order.sort_by(|&a, &b| rows[b].rssi.cmp(&rows[a].rssi));
        let rows: Vec<DeviceRow> = order.iter().map(|&i| rows[i].clone()).collect();
        let known: Vec<SensorInfo> = order.iter().map(|&i| known[i]).collect();

        // Пустой скан НЕ затираем: устройство могло на миг уснуть между окнами,
        // а следом идёт connect по уже найденному списку (иначе гонка «найдено 0»).
        let n = rows.len();
        if n > 0 {
            self.known = known;
            if let Ok(mut s) = self.shared.lock() {
                s.devices = rows;
            }
        }
        Ok(n)
    }

    fn connect(&mut self, index: usize) {
        if let Ok(mut s) = self.shared.lock() {
            s.connecting = true;
        }
        let result = self.connect_inner(index);
        if let Ok(mut s) = self.shared.lock() {
            s.connecting = false;
            if let Err(e) = &result {
                s.log(format!("Подключение не удалось: {e}"));
            }
        }
    }

    fn connect_inner(&mut self, index: usize) -> Result<(), String> {
        self.disconnect();

        let info = *self.known.get(index).ok_or("Нет такого устройства в списке")?;
        let scanner = self.ensure_scanner()?;
        // Нужны и api, и shared; api берём как сырой ref в каждом unsafe-блоке.
        let api_ptr: *const NeuroSdkApi = self.api.as_ref().ok_or("SDK не загружен")?;
        let api = unsafe { &*api_ptr };

        let mut status = OpStatus::default();
        let sensor = unsafe { (api.create_sensor)(scanner, info, &mut status) };
        if sensor.is_null() || status.success == 0 {
            if !sensor.is_null() {
                unsafe { (api.free_sensor)(sensor) };
            }
            return Err(format!("createSensor не удался (код {})", status.error));
        }

        // Досоединяемся, если связь ещё не In Range.
        let mut conn_state: i8 = 1;
        let mut st = OpStatus::default();
        unsafe {
            let _ = (api.read_state_sensor)(sensor, &mut conn_state, &mut st);
        }
        if conn_state != STATE_IN_RANGE {
            let mut cst = OpStatus::default();
            let ok = unsafe { (api.connect_sensor)(sensor, &mut cst) };
            if ok == 0 || cst.success == 0 {
                unsafe { (api.free_sensor)(sensor) };
                return Err(format!("connectSensor не удался (код {})", cst.error));
            }
        }

        let family = unsafe { (api.get_family_sensor)(sensor) };
        let bb2 = if matches!(
            family,
            SENSOR_LE_BRAINBIT2 | SENSOR_LE_BRAINBIT_PRO | SENSOR_LE_BRAINBIT_FLEX
        ) {
            self.read_bb2_map(api, sensor)
        } else {
            Bb2Map::default()
        };

        let ctx = Box::new(CbCtx {
            active: AtomicBool::new(true),
            shared: Arc::clone(&self.shared),
            bb2,
        });
        let ctx_ptr = Box::into_raw(ctx);
        let user = ctx_ptr.cast::<c_void>();

        let mut batt: ListenerHandle = std::ptr::null_mut();
        let mut state: ListenerHandle = std::ptr::null_mut();
        let mut cb_status = OpStatus::default();
        unsafe {
            let _ = (api.add_battery_callback)(sensor, on_battery, &mut batt, user, &mut cb_status);
            let _ = (api.add_connection_state_callback)(
                sensor,
                on_conn_state,
                &mut state,
                user,
                &mut cb_status,
            );
        }

        let listeners = match self.register_family(api, sensor, family, user) {
            Ok(l) => l,
            Err(e) => {
                unsafe {
                    (*ctx_ptr).active.store(false, Ordering::Release);
                    if !batt.is_null() {
                        (api.remove_battery_callback)(batt);
                    }
                    if !state.is_null() {
                        (api.remove_connection_state_callback)(state);
                    }
                    let mut ds = OpStatus::default();
                    let _ = (api.disconnect_sensor)(sensor, &mut ds);
                    (api.free_sensor)(sensor);
                    drop(Box::from_raw(ctx_ptr));
                }
                return Err(e);
            }
        };

        // Начальное значение батареи.
        let mut raw_batt: i32 = 0;
        let mut bst = OpStatus::default();
        let battery = unsafe {
            if (api.read_batt_power_sensor)(sensor, &mut raw_batt, &mut bst) != 0 && bst.success != 0
            {
                Some(raw_batt.clamp(0, 100))
            } else {
                None
            }
        };

        let mut session = Session {
            sensor,
            ctx: ctx_ptr,
            batt,
            state,
            listeners,
            mode: Mode::Idle,
        };

        // Стартуем в режиме сопротивления (проверка посадки), как основное приложение.
        let start = COMMAND_START_RESIST;
        let supported = unsafe { (api.is_supported_command_sensor)(sensor, start) };
        let initial = if supported == 0 { Mode::Signal } else { Mode::Resist };
        if let Err(e) = self.apply_mode(api, &mut session, initial) {
            self.close_session(api, session);
            return Err(e);
        }

        let name = info.name_string();
        if let Ok(mut s) = self.shared.lock() {
            s.connected_name = Some(name.clone());
            s.family = Some(family);
            s.battery = battery;
            s.conn_state = Some(STATE_IN_RANGE);
            s.mode = session.mode;
            s.reset_stream_stats();
            s.log(format!(
                "Подключено: {name} ({}), режим {}",
                family_display_name(family),
                session.mode.as_str()
            ));
        }
        self.session = Some(session);
        Ok(())
    }

    fn read_bb2_map(&self, api: &NeuroSdkApi, sensor: *mut Sensor) -> Bb2Map {
        let mut count: i32 = 8;
        let mut channels = [EEGChannelInfo::default(); 8];
        let mut status = OpStatus::default();
        unsafe {
            if (api.read_supported_channels_brainbit2)(
                sensor,
                channels.as_mut_ptr(),
                &mut count,
                &mut status,
            ) != 0
                && status.success != 0
            {
                let actual = (count.max(0) as usize).min(channels.len());
                return Bb2Map::from_channels(&channels[..actual]);
            }
        }
        Bb2Map::default()
    }

    fn register_family(
        &self,
        api: &NeuroSdkApi,
        sensor: *mut Sensor,
        family: u8,
        user: *mut c_void,
    ) -> Result<FamilyListeners, String> {
        let mut status = OpStatus::default();
        let mut signal: ListenerHandle = std::ptr::null_mut();
        let mut resist: ListenerHandle = std::ptr::null_mut();

        if family == SENSOR_LE_HEADBAND {
            // Headband-символов нет в Linux-сборке libneurosdk2.so.
            let add_sig = api
                .add_signal_data_callback_headband
                .ok_or("Headband не поддерживается этой сборкой NeuroSDK2")?;
            let add_res = api
                .add_resist_callback_headband
                .ok_or("Headband не поддерживается этой сборкой NeuroSDK2")?;
            unsafe {
                let a = add_sig(sensor, on_hb_signal, &mut signal, user, &mut status);
                let b = add_res(sensor, on_hb_resist, &mut resist, user, &mut status);
                if a == 0 && b == 0 {
                    return Err("addSignal/ResistCallbackHeadband не удались".into());
                }
            }
            return Ok(FamilyListeners::Headband { signal, resist });
        }

        if matches!(
            family,
            SENSOR_LE_BRAINBIT2 | SENSOR_LE_BRAINBIT_PRO | SENSOR_LE_BRAINBIT_FLEX
        ) {
            unsafe {
                let a = (api.add_signal_callback_brainbit2)(
                    sensor, on_bb2_signal, &mut signal, user, &mut status,
                );
                let b = (api.add_resist_callback_brainbit2)(
                    sensor, on_bb2_resist, &mut resist, user, &mut status,
                );
                if a == 0 && b == 0 {
                    return Err("addSignal/ResistCallbackBrainBit2 не удались".into());
                }
            }
            return Ok(FamilyListeners::BrainBit2 { signal, resist });
        }

        // Классический BrainBit / BrainBit Black.
        unsafe {
            let a = (api.add_signal_data_callback_brainbit)(
                sensor, on_bb_signal, &mut signal, user, &mut status,
            );
            let b = (api.add_resist_callback_brainbit)(
                sensor, on_bb_resist, &mut resist, user, &mut status,
            );
            if a == 0 && b == 0 {
                return Err("addSignal/ResistCallbackBrainBit не удались".into());
            }
        }
        Ok(FamilyListeners::BrainBit { signal, resist })
    }

    fn apply_mode(
        &self,
        api: &NeuroSdkApi,
        session: &mut Session,
        next: Mode,
    ) -> Result<(), String> {
        if session.mode == next {
            return Ok(());
        }
        // Остановить текущую команду.
        let stop = match session.mode {
            Mode::Resist => Some(COMMAND_STOP_RESIST),
            Mode::Signal => Some(COMMAND_STOP_SIGNAL),
            Mode::Idle => None,
        };
        if let Some(cmd) = stop {
            let mut st = OpStatus::default();
            unsafe {
                let _ = (api.exec_command_sensor)(session.sensor, cmd, &mut st);
            }
        }
        // Запустить новую.
        let start = match next {
            Mode::Resist => Some(COMMAND_START_RESIST),
            Mode::Signal => Some(COMMAND_START_SIGNAL),
            Mode::Idle => None,
        };
        if let Some(cmd) = start {
            let mut st = OpStatus::default();
            let ok = unsafe { (api.exec_command_sensor)(session.sensor, cmd, &mut st) };
            if ok == 0 || st.success == 0 {
                return Err(format!("execCommandSensor не удался (код {})", st.error));
            }
        }
        session.mode = next;
        if let Ok(mut s) = self.shared.lock() {
            s.mode = next;
            s.reset_stream_stats();
        }
        Ok(())
    }

    fn set_mode(&mut self, next: Mode) {
        let api_ptr: *const NeuroSdkApi = match self.api.as_ref() {
            Some(a) => a,
            None => return,
        };
        let api = unsafe { &*api_ptr };
        let mut session = match self.session.take() {
            Some(s) => s,
            None => {
                self.log("Нет активного подключения");
                return;
            }
        };
        if let Err(e) = self.apply_mode(api, &mut session, next) {
            self.log(format!("Смена режима не удалась: {e}"));
        } else {
            self.log(format!("Режим: {}", next.as_str()));
        }
        self.session = Some(session);
    }

    fn close_session(&self, api: &NeuroSdkApi, mut session: Session) {
        unsafe {
            (*session.ctx).active.store(false, Ordering::Release);
            // Остановить активный поток.
            let stop = match session.mode {
                Mode::Resist => Some(COMMAND_STOP_RESIST),
                Mode::Signal => Some(COMMAND_STOP_SIGNAL),
                Mode::Idle => None,
            };
            if let Some(cmd) = stop {
                let mut st = OpStatus::default();
                let _ = (api.exec_command_sensor)(session.sensor, cmd, &mut st);
            }
            session.mode = Mode::Idle;
            // Снять подписки семейства.
            match session.listeners {
                FamilyListeners::BrainBit { signal, resist } => {
                    if !signal.is_null() {
                        (api.remove_signal_data_callback_brainbit)(signal);
                    }
                    if !resist.is_null() {
                        (api.remove_resist_callback_brainbit)(resist);
                    }
                }
                FamilyListeners::Headband { signal, resist } => {
                    if let Some(remove) = api.remove_signal_data_callback_headband {
                        if !signal.is_null() {
                            remove(signal);
                        }
                    }
                    if let Some(remove) = api.remove_resist_callback_headband {
                        if !resist.is_null() {
                            remove(resist);
                        }
                    }
                }
                FamilyListeners::BrainBit2 { signal, resist } => {
                    if !signal.is_null() {
                        (api.remove_signal_callback_brainbit2)(signal);
                    }
                    if !resist.is_null() {
                        (api.remove_resist_callback_brainbit2)(resist);
                    }
                }
            }
            if !session.batt.is_null() {
                (api.remove_battery_callback)(session.batt);
            }
            if !session.state.is_null() {
                (api.remove_connection_state_callback)(session.state);
            }
            let mut st = OpStatus::default();
            let _ = (api.disconnect_sensor)(session.sensor, &mut st);
            (api.free_sensor)(session.sensor);
            drop(Box::from_raw(session.ctx));
        }
    }

    fn disconnect(&mut self) {
        if let Some(session) = self.session.take() {
            // api гарантированно есть, раз есть сессия.
            if let Some(api) = self.api.as_ref() {
                let api_ptr: *const NeuroSdkApi = api;
                let api = unsafe { &*api_ptr };
                self.close_session(api, session);
            }
            if let Ok(mut s) = self.shared.lock() {
                s.connected_name = None;
                s.conn_state = None;
                s.family = None;
                s.mode = Mode::Idle;
                s.log("Отключено");
            }
        }
    }

    fn shutdown(&mut self) {
        self.disconnect();
        if !self.scanner.is_null() {
            if let Some(api) = self.api.as_ref() {
                unsafe { (api.free_scanner)(self.scanner) };
            }
            self.scanner = std::ptr::null_mut();
        }
    }

    fn run(mut self, rx: Receiver<UiCmd>) {
        self.load_sdk();
        while let Ok(cmd) = rx.recv() {
            match cmd {
                UiCmd::ReloadSdk => {
                    self.disconnect();
                    self.load_sdk();
                }
                UiCmd::Scan(ms) => self.scan(ms),
                UiCmd::Connect(i) => self.connect(i),
                UiCmd::SetMode(m) => self.set_mode(m),
                UiCmd::Disconnect => self.disconnect(),
                UiCmd::Quit => break,
            }
        }
        self.shutdown();
    }
}

// Сырые указатели не покидают поток воркера, но компилятор об этом не знает.
unsafe impl Send for Worker {}

// ---------------------------------------------------------------------------
// GUI (egui).
// ---------------------------------------------------------------------------

struct ProbeApp {
    shared: Arc<Mutex<Shared>>,
    tx: Sender<UiCmd>,
    scan_secs: u64,
}

impl eframe::App for ProbeApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        ctx.request_repaint_after(Duration::from_millis(100));
        let snap = self.shared.lock().map(|s| s.clone()).ok();
        let Some(snap) = snap else { return };

        egui::TopBottomPanel::top("top").show(ctx, |ui| {
            ui.add_space(4.0);
            ui.heading("FocusGlass · Linux BCI Probe");
            ui.label(
                egui::RichText::new(
                    "Автономная проверка BrainBit BLE и потока телеметрии (без оверлей-архитектуры).",
                )
                .small()
                .weak(),
            );
            ui.add_space(4.0);
        });

        egui::TopBottomPanel::bottom("log").resizable(true).default_height(150.0).show(ctx, |ui| {
            ui.label(egui::RichText::new("Журнал").strong());
            egui::ScrollArea::vertical().auto_shrink([false, false]).stick_to_bottom(true).show(ui, |ui| {
                for line in &snap.log {
                    ui.label(egui::RichText::new(line.as_str()).monospace().small());
                }
            });
        });

        egui::CentralPanel::default().show(ctx, |ui| {
            self.draw_sdk_section(ui, &snap);
            ui.separator();
            self.draw_devices_section(ui, &snap);
            ui.separator();
            self.draw_telemetry_section(ui, &snap);
        });
    }

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        let _ = self.tx.send(UiCmd::Quit);
    }
}

impl ProbeApp {
    fn draw_sdk_section(&mut self, ui: &mut egui::Ui, snap: &Shared) {
        ui.horizontal(|ui| {
            ui.label(egui::RichText::new("NeuroSDK2:").strong());
            match &snap.lib_loaded_path {
                Some(p) => {
                    ui.colored_label(egui::Color32::from_rgb(0x10, 0xB9, 0x81), "загружен");
                    ui.label(egui::RichText::new(p.as_str()).monospace().small());
                }
                None => {
                    ui.colored_label(egui::Color32::from_rgb(0xEF, 0x44, 0x44), "НЕ загружен");
                }
            }
            if ui.button("Перезагрузить SDK").clicked() {
                let _ = self.tx.send(UiCmd::ReloadSdk);
            }
        });
        if let Some(err) = &snap.sdk_error {
            ui.colored_label(egui::Color32::from_rgb(0xF5, 0x9E, 0x0B), err.as_str());
            ui.collapsing("Где искали библиотеку (приоритет сверху вниз)", |ui| {
                for (path, exists) in &snap.lib_candidates {
                    let mark = if *exists { "✔" } else { "·" };
                    ui.label(egui::RichText::new(format!("{mark} {path}")).monospace().small());
                }
                ui.label(
                    egui::RichText::new(
                        "Скачать: scripts/fetch-neurosdk2-linux.sh  (или задать NEUROSDK2_LIB_PATH)",
                    )
                    .small()
                    .weak(),
                );
            });
        }
    }

    fn draw_devices_section(&mut self, ui: &mut egui::Ui, snap: &Shared) {
        ui.horizontal(|ui| {
            let scanning = snap.scanning;
            ui.add_enabled_ui(snap.lib_loaded_path.is_some() && !scanning, |ui| {
                if ui.button(if scanning { "Сканирование…" } else { "🔍 Сканировать" }).clicked() {
                    let _ = self.tx.send(UiCmd::Scan(self.scan_secs * 1000));
                }
            });
            ui.add(egui::Slider::new(&mut self.scan_secs, 2..=10).text("сек"));
            if snap.connecting {
                ui.spinner();
                ui.label("подключение…");
            }
        });

        if snap.devices.is_empty() {
            ui.label(egui::RichText::new("Устройства не найдены. Включите ободок (мигает светодиод) и сканируйте.").weak());
            return;
        }

        egui::Grid::new("devices").striped(true).num_columns(5).show(ui, |ui| {
            ui.label(egui::RichText::new("Имя").strong());
            ui.label(egui::RichText::new("Адрес").strong());
            ui.label(egui::RichText::new("Семейство").strong());
            ui.label(egui::RichText::new("RSSI").strong());
            ui.label("");
            ui.end_row();
            for (i, d) in snap.devices.iter().enumerate() {
                ui.label(d.name.as_str()).on_hover_text(d.hover());
                ui.label(egui::RichText::new(d.address.as_str()).monospace().small());
                ui.label(d.family.as_str());
                ui.label(format!("{} dBm", d.rssi));
                let connected = snap.connected_name.as_deref() == Some(d.name.as_str());
                if connected {
                    ui.colored_label(egui::Color32::from_rgb(0x10, 0xB9, 0x81), "● подключено");
                } else if ui.button("Подключить").clicked() {
                    let _ = self.tx.send(UiCmd::Connect(i));
                }
                ui.end_row();
            }
        });
    }

    fn draw_telemetry_section(&mut self, ui: &mut egui::Ui, snap: &Shared) {
        ui.horizontal(|ui| {
            ui.label(egui::RichText::new("Статус:").strong());
            match &snap.connected_name {
                Some(name) => {
                    ui.colored_label(egui::Color32::from_rgb(0x00, 0xD2, 0xFF), name.as_str());
                    if let Some(f) = snap.family {
                        ui.label(family_display_name(f));
                    }
                    if let Some(b) = snap.battery {
                        ui.label(format!("🔋 {b}%"));
                    }
                }
                None => {
                    ui.label(egui::RichText::new("не подключено").weak());
                }
            }
        });

        if snap.connected_name.is_none() {
            return;
        }

        ui.horizontal(|ui| {
            let mut mode = snap.mode;
            if ui.selectable_value(&mut mode, Mode::Resist, "Сопротивление (посадка)").clicked() {
                let _ = self.tx.send(UiCmd::SetMode(Mode::Resist));
            }
            if ui.selectable_value(&mut mode, Mode::Signal, "Сигнал 250 Гц").clicked() {
                let _ = self.tx.send(UiCmd::SetMode(Mode::Signal));
            }
            if ui.button("Отключить").clicked() {
                let _ = self.tx.send(UiCmd::Disconnect);
            }
        });

        ui.add_space(6.0);

        match snap.mode {
            Mode::Resist => self.draw_resist(ui, snap),
            Mode::Signal => self.draw_signal(ui, snap),
            Mode::Idle => {
                ui.label(egui::RichText::new("Поток не запущен.").weak());
            }
        }
    }

    fn draw_resist(&self, ui: &mut egui::Ui, snap: &Shared) {
        ui.label(egui::RichText::new(format!("Пакетов сопротивления: {}", snap.resist_packets)).small().weak());
        egui::Grid::new("resist").num_columns(2).spacing([24.0, 6.0]).show(ui, |ui| {
            for (label, v) in [
                ("T3", snap.resist.t3),
                ("T4", snap.resist.t4),
                ("O1", snap.resist.o1),
                ("O2", snap.resist.o2),
            ] {
                ui.label(egui::RichText::new(label).strong());
                if v.is_finite() {
                    let color = if v <= 800.0 {
                        egui::Color32::from_rgb(0x10, 0xB9, 0x81)
                    } else if v <= 2000.0 {
                        egui::Color32::from_rgb(0xF5, 0x9E, 0x0B)
                    } else {
                        egui::Color32::from_rgb(0xEF, 0x44, 0x44)
                    };
                    ui.colored_label(color, format!("{v:.0} кОм"));
                } else {
                    ui.colored_label(egui::Color32::from_rgb(0xEF, 0x44, 0x44), "∞ (разомкнуто)");
                }
                ui.end_row();
            }
        });
    }

    fn draw_signal(&self, ui: &mut egui::Ui, snap: &Shared) {
        let elapsed = snap.stream_started.map(|t| t.elapsed().as_secs_f64()).unwrap_or(0.0);
        let hz = if elapsed > 0.5 { snap.signal_samples as f64 / elapsed } else { 0.0 };
        let age = snap
            .last_signal_at
            .map(|t| t.elapsed().as_millis())
            .unwrap_or(0);
        ui.horizontal(|ui| {
            ui.label(egui::RichText::new(format!("Отсчётов: {}", snap.signal_samples)).small());
            ui.separator();
            ui.label(egui::RichText::new(format!("≈ {hz:.0} Гц (цель 250)")).small());
            ui.separator();
            let fresh = age < 500;
            ui.colored_label(
                if fresh { egui::Color32::from_rgb(0x10, 0xB9, 0x81) } else { egui::Color32::from_rgb(0xF5, 0x9E, 0x0B) },
                format!("последний: {age} мс назад"),
            );
        });
        ui.add_space(4.0);

        let labels = ["O1", "O2", "T3", "T4"];
        let colors = [
            egui::Color32::from_rgb(0x00, 0xD2, 0xFF),
            egui::Color32::from_rgb(0x8B, 0x5C, 0xF6),
            egui::Color32::from_rgb(0xFF, 0x66, 0x00),
            egui::Color32::from_rgb(0x10, 0xB9, 0x81),
        ];
        let values = [snap.signal.o1, snap.signal.o2, snap.signal.t3, snap.signal.t4];
        for ch in 0..4 {
            ui.horizontal(|ui| {
                ui.allocate_ui(egui::vec2(96.0, 36.0), |ui| {
                    ui.vertical(|ui| {
                        ui.colored_label(colors[ch], egui::RichText::new(labels[ch]).strong());
                        ui.label(egui::RichText::new(format!("{:+.1} мкВ", values[ch])).monospace().small());
                    });
                });
                draw_sparkline(ui, &snap.rings[ch], colors[ch]);
            });
        }
    }
}

/// Рисует простой спарклайн из кольцевого буфера, автошкалирование по амплитуде.
fn draw_sparkline(ui: &mut egui::Ui, ring: &VecDeque<f32>, color: egui::Color32) {
    let desired = egui::vec2(ui.available_width().max(120.0), 36.0);
    let (rect, _) = ui.allocate_exact_size(desired, egui::Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect_filled(rect, 3.0, egui::Color32::from_rgb(0x0B, 0x0F, 0x19));
    if ring.len() < 2 {
        return;
    }
    let (mut lo, mut hi) = (f32::INFINITY, f32::NEG_INFINITY);
    for &v in ring {
        if v.is_finite() {
            lo = lo.min(v);
            hi = hi.max(v);
        }
    }
    if !lo.is_finite() || !hi.is_finite() {
        return;
    }
    let span = (hi - lo).max(1.0);
    let n = ring.len();
    let mut points = Vec::with_capacity(n);
    for (i, &v) in ring.iter().enumerate() {
        let x = rect.left() + rect.width() * (i as f32 / (n - 1) as f32);
        let norm = ((v - lo) / span).clamp(0.0, 1.0);
        let y = rect.bottom() - rect.height() * norm;
        points.push(egui::pos2(x, y));
    }
    painter.add(egui::Shape::line(points, egui::Stroke::new(1.2_f32, color)));
}

/// Ищет каталог `neurosdk2-deps` рядом с найденной `libneurosdk2.so`.
fn vendored_deps_dir() -> Option<std::path::PathBuf> {
    for p in candidate_library_paths(None, None) {
        if p.is_file() {
            if let Some(parent) = p.parent() {
                let dir = parent.join("neurosdk2-deps");
                if dir.is_dir() {
                    return Some(dir);
                }
            }
        }
    }
    None
}

/// Если рядом лежат vendored-зависимости (libc++/libc++abi, напр. на Void Linux),
/// добавляет их в `LD_LIBRARY_PATH` и перезапускает процесс: загрузчик читает
/// эту переменную только при старте, поэтому `dlopen` увидит их лишь после re-exec.
/// На системах с системным libc++ каталога нет — re-exec не происходит.
fn reexec_with_deps_path() {
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    if std::env::var_os("FG_PROBE_REEXEC").is_some() {
        return; // уже перезапущены — защита от зацикливания
    }
    let Some(deps) = vendored_deps_dir() else { return };
    let deps_s = deps.to_string_lossy().into_owned();
    let current = std::env::var("LD_LIBRARY_PATH").unwrap_or_default();
    if current.split(':').any(|p| p == deps_s) {
        return; // путь уже есть
    }
    let new_value = if current.is_empty() {
        deps_s.clone()
    } else {
        format!("{deps_s}:{current}")
    };
    let Ok(exe) = std::env::current_exe() else { return };
    let args: Vec<String> = std::env::args().skip(1).collect();
    // exec заменяет процесс и возвращается только при ошибке.
    let err = Command::new(exe)
        .args(args)
        .env("LD_LIBRARY_PATH", new_value)
        .env("FG_PROBE_REEXEC", "1")
        .exec();
    eprintln!("linux-bci-probe: re-exec с LD_LIBRARY_PATH не удался: {err}");
}

/// Headless-диагностика: печатает реальную ошибку dlopen найденного файла и выходит.
/// Запуск: `linux-bci-probe --check-sdk` (можно по SSH, без дисплея).
fn check_sdk_and_exit() -> ! {
    eprintln!("LD_LIBRARY_PATH={}", std::env::var("LD_LIBRARY_PATH").unwrap_or_default());
    eprintln!("FG_PROBE_REEXEC={}", std::env::var("FG_PROBE_REEXEC").unwrap_or_default());
    let found = candidate_library_paths(None, None)
        .into_iter()
        .find(|p| p.is_file());
    match found {
        Some(path) => {
            eprintln!("Найден файл: {}", path.display());
            match NeuroSdkApi::load_from_path(&path) {
                Ok(_) => {
                    println!("OK: NeuroSDK2 загружен из {}", path.display());
                    std::process::exit(0);
                }
                Err(err) => {
                    eprintln!("РЕАЛЬНАЯ ошибка dlopen: {err}");
                    std::process::exit(1);
                }
            }
        }
        None => {
            eprintln!("libneurosdk2.so не найден ни в одном из путей поиска");
            std::process::exit(2);
        }
    }
}

/// Значение аргумента вида `--key value`.
fn arg_value(args: &[String], key: &str) -> Option<String> {
    args.iter().position(|a| a == key).and_then(|i| args.get(i + 1).cloned())
}

/// Headless-режим: подключиться к первому (или по имени) BrainBit, включить
/// сигнал и печатать NDJSON в stdout. Строки сэмплов для сервера + строки
/// `{"type":"status",...}` для swaybar-агента. Завершается по Ctrl+C.
fn run_stream_and_exit() -> ! {
    use std::io::Write;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let name_filter = arg_value(&args, "--device");
    let scan_secs: u64 = arg_value(&args, "--scan-secs")
        .and_then(|v| v.parse().ok())
        .unwrap_or(5);

    let (sample_tx, sample_rx) = mpsc::channel::<StreamSample>();
    let (tx, rx) = mpsc::channel::<UiCmd>();
    let shared = Arc::new(Mutex::new(Shared::default()));
    if let Ok(mut s) = shared.lock() {
        s.stream_tx = Some(sample_tx);
    }

    let worker = Worker::new(Arc::clone(&shared));
    // Поток-воркер живёт до Ctrl+C; join не нужен (функция расходится).
    let _worker = thread::spawn(move || worker.run(rx));

    let logln = |m: &str| eprintln!("[probe-stream] {m}");

    // Ждём загрузки SDK (worker.run вызывает load_sdk первым делом).
    for _ in 0..50 {
        if shared.lock().map(|s| s.lib_loaded_path.is_some() || s.sdk_error.is_some()).unwrap_or(false) {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    if shared.lock().map(|s| s.lib_loaded_path.is_none()).unwrap_or(true) {
        logln("NeuroSDK2 не загрузился — см. --check-sdk");
        std::process::exit(1);
    }

    // BrainBit вещает короткими окнами и засыпает, да и первый connect бывает
    // неуспешным. Поэтому цикл: скан -> connect, с повтором всей связки.
    let grab_log = |n: usize| -> Vec<String> {
        shared
            .lock()
            .map(|s| s.log.iter().rev().take(n).cloned().collect::<Vec<_>>())
            .unwrap_or_default()
    };
    let mut dev_name = String::new();
    let mut connected = false;
    'outer: for cycle in 1..=30 {
        // сканируем, пока не увидим устройство (несколько коротких окон)
        let mut devices: Vec<DeviceRow> = Vec::new();
        for _ in 0..4 {
            logln(&format!("цикл {cycle}: скан {scan_secs}с…"));
            let _ = tx.send(UiCmd::Scan(scan_secs * 1000));
            thread::sleep(Duration::from_millis(scan_secs * 1000 + 700));
            devices = shared.lock().map(|s| s.devices.clone()).unwrap_or_default();
            if !devices.is_empty() {
                break;
            }
            logln("пока не видно — ободок включён? светодиод мигает?");
        }
        if devices.is_empty() {
            continue 'outer;
        }

        let idx = match &name_filter {
            Some(f) => devices.iter().position(|d| d.name.contains(f.as_str())).unwrap_or(0),
            None => 0,
        };
        dev_name = devices[idx].name.clone();
        logln(&format!("подключаюсь к #{idx} {dev_name}…"));
        let _ = tx.send(UiCmd::Connect(idx));

        // ждём подключения до ~20с
        for _ in 0..100 {
            if shared.lock().map(|s| s.connected_name.is_some()).unwrap_or(false) {
                connected = true;
                break 'outer;
            }
            thread::sleep(Duration::from_millis(200));
        }
        for l in grab_log(3).into_iter().rev() {
            logln(&format!("  worker: {l}"));
        }
        logln("подключение не удалось, повтор…");
    }
    if !connected {
        logln("устройство так и не подключилось");
        std::process::exit(3);
    }

    logln("включаю сигнал 250 Гц, пишу NDJSON в stdout (Ctrl+C — стоп)");
    let _ = tx.send(UiCmd::SetMode(Mode::Signal));

    let stdout = std::io::stdout();
    let mut last_status = Instant::now();
    loop {
        if let Ok(s) = sample_rx.recv_timeout(Duration::from_millis(200)) {
            let mut o = stdout.lock();
            let _ = writeln!(
                o,
                "{{\"ts\":{},\"t3\":{:.2},\"t4\":{:.2},\"o1\":{:.2},\"o2\":{:.2},\"session\":\"ble\",\"device\":{:?}}}",
                s.ts, s.t3, s.t4, s.o1, s.o2, dev_name
            );
        }
        if last_status.elapsed() >= Duration::from_secs(1) {
            last_status = Instant::now();
            let (batt, conn, samples, started) = shared
                .lock()
                .map(|s| (s.battery, s.conn_state, s.signal_samples, s.stream_started))
                .unwrap_or((None, None, 0, None));
            let rate = started
                .map(|t| {
                    let secs = t.elapsed().as_secs_f64();
                    if secs > 0.0 { samples as f64 / secs } else { 0.0 }
                })
                .unwrap_or(0.0);
            let in_range = conn.map(|c| c == STATE_IN_RANGE).unwrap_or(false);
            let mut o = stdout.lock();
            let _ = writeln!(
                o,
                "{{\"type\":\"status\",\"ts\":{},\"connected\":{},\"battery\":{},\"rate_hz\":{:.0},\"device\":{:?}}}",
                now_ms(),
                in_range,
                batt.map(|b| b.to_string()).unwrap_or_else(|| "null".into()),
                rate,
                dev_name
            );
        }
    }
}

fn main() -> eframe::Result<()> {
    reexec_with_deps_path();

    if std::env::args().skip(1).any(|a| a == "--check-sdk") {
        check_sdk_and_exit();
    }
    if std::env::args().skip(1).any(|a| a == "--stream") {
        run_stream_and_exit();
    }

    let (tx, rx) = mpsc::channel::<UiCmd>();
    let shared = Arc::new(Mutex::new(Shared::default()));

    let worker_shared = Arc::clone(&shared);
    let worker = Worker::new(worker_shared);
    let handle = thread::spawn(move || worker.run(rx));

    let app = ProbeApp {
        shared,
        tx: tx.clone(),
        scan_secs: 4,
    };

    let native = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default().with_inner_size([720.0, 760.0]),
        ..Default::default()
    };
    let result = eframe::run_native(
        "FocusGlass Linux BCI Probe",
        native,
        Box::new(|_cc| Ok(Box::new(app))),
    );

    let _ = tx.send(UiCmd::Quit);
    let _ = handle.join();
    result
}
