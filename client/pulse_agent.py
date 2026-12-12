#!/usr/bin/env python3
"""
Pulse Agent — клиент FocusGlass на ноуте: читает поток BrainBit, пишет в локальный
файл и доставляет на сервер по TCP, когда есть связь. Плюс статус для swaybar/waybar.

Только stdlib. Источник данных — NDJSON на stdin (по строке на отсчёт), обычно так:

    linux-bci-probe --stream | pulse_agent.py run --server rnd.y2k.rest:9009

Что делает режим `run`:
  * каждый отсчёт дописывает в локальный кэш (cache.ndjson) — ничего не теряется оффлайн;
  * фоном держит TCP к серверу и досылает всё, что ещё не ушло (курсор по байтам);
  * если связи нет — копит; появилась — дошлёт по порядку (ретрай с backoff);
  * раз в секунду пишет status.json (состояние BLE, заряд, частота, бэклог, онлайн).

Режим `bar` печатает статус в протоколе swaybar (i3bar) из status.json:

    # ~/.config/sway/config
    bar { status_command python3 /path/pulse_agent.py bar }

Для waybar — `pulse_agent.py bar --waybar` как exec custom-модуля.

Тест без железа:  pulse_agent.py run --sim --server 127.0.0.1:9009
"""

import argparse
import json
import os
import socket
import sys
import threading
import time
import urllib.parse
import urllib.request

STATE_DIR_DEFAULT = os.path.join(
    os.environ.get("XDG_STATE_HOME", os.path.expanduser("~/.local/state")),
    "focusglass-pulse",
)
MAX_SEND = 256 * 1024  # сколько байт кэша отправлять за раз


# --------------------------------------------------------------------------- #
#  Общее состояние агента (пишут обе нитки, читает статус-писатель)
# --------------------------------------------------------------------------- #
class Agent:
    def __init__(self, args):
        self.data_dir = args.data_dir
        os.makedirs(self.data_dir, exist_ok=True)
        self.cache_path = os.path.join(self.data_dir, "cache.ndjson")
        self.cursor_path = os.path.join(self.data_dir, "cache.cursor")
        self.status_path = os.path.join(self.data_dir, "status.json")
        host, _, port = args.server.rpartition(":")
        self.host = host or "127.0.0.1"
        self.port = int(port or 9009)
        self.token = args.token
        # если задан --url, доставка идёт HTTPS POST батчами (через Angie/TLS),
        # иначе — сырым TCP на host:port
        self.url = getattr(args, "url", None)
        self.lock = threading.Lock()
        self.state = {
            "ble": "waiting",      # waiting | connected
            "battery": None,
            "rate_hz": 0,
            "online": False,
            "pending_bytes": 0,
            "total_samples": 0,
            "last_upload_ts": None,
            "last_sample_ts": None,
        }
        self.cache = open(self.cache_path, "ab", buffering=0)
        self.stop = threading.Event()

    # ---- курсор доставки (байтовое смещение в кэше) ----
    def read_cursor(self):
        try:
            with open(self.cursor_path) as f:
                return int(f.read().strip() or 0)
        except (OSError, ValueError):
            return 0

    def write_cursor(self, pos):
        tmp = self.cursor_path + ".tmp"
        with open(tmp, "w") as f:
            f.write(str(pos))
        os.replace(tmp, self.cursor_path)

    # ---- приём отсчёта из источника ----
    def ingest_line(self, line):
        line = line.strip()
        if not line:
            return
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            return
        if isinstance(obj, dict) and obj.get("type") == "status":
            # служебная строка от probe --stream: только для индикатора, не на сервер
            with self.lock:
                self.state["ble"] = "connected" if obj.get("connected") else "waiting"
                if obj.get("battery") is not None:
                    self.state["battery"] = obj["battery"]
                if obj.get("rate_hz") is not None:
                    self.state["rate_hz"] = round(obj["rate_hz"])
            return
        # обычный отсчёт -> в кэш
        if isinstance(obj, dict) and "ts" not in obj:
            obj["ts"] = int(time.time() * 1000)
        payload = (json.dumps(obj, separators=(",", ":")) + "\n").encode()
        self.cache.write(payload)
        with self.lock:
            self.state["total_samples"] += 1
            self.state["last_sample_ts"] = int(time.time() * 1000)
            if self.state["ble"] == "waiting":
                self.state["ble"] = "connected"

    # ---- фоновая доставка на сервер ----
    def uploader_loop(self):
        backoff = 1.0
        sock = None
        cursor = self.read_cursor()
        while not self.stop.is_set():
            # обновляем бэклог для индикатора
            try:
                size = os.path.getsize(self.cache_path)
            except OSError:
                size = cursor
            with self.lock:
                self.state["pending_bytes"] = max(0, size - cursor)

            if sock is None:
                try:
                    sock = socket.create_connection((self.host, self.port), timeout=5)
                    if self.token:
                        sock.sendall((json.dumps({"token": self.token}) + "\n").encode())
                    backoff = 1.0
                    with self.lock:
                        self.state["online"] = True
                except OSError:
                    with self.lock:
                        self.state["online"] = False
                    self.stop.wait(backoff)
                    backoff = min(10.0, backoff * 1.7)
                    continue

            # есть что слать?
            if size <= cursor:
                self.stop.wait(0.5)
                continue
            try:
                with open(self.cache_path, "rb") as f:
                    f.seek(cursor)
                    chunk = f.read(MAX_SEND)
                # шлём только целые строки
                nl = chunk.rfind(b"\n")
                if nl < 0:
                    self.stop.wait(0.5)
                    continue
                chunk = chunk[: nl + 1]
                sock.sendall(chunk)
                cursor += len(chunk)
                self.write_cursor(cursor)
                with self.lock:
                    self.state["last_upload_ts"] = int(time.time() * 1000)
                    self.state["online"] = True
            except OSError:
                try:
                    sock.close()
                except OSError:
                    pass
                sock = None
                with self.lock:
                    self.state["online"] = False
                self.stop.wait(backoff)
                backoff = min(10.0, backoff * 1.7)

    # ---- фоновая доставка по HTTPS POST (батчи на /api/ingest) ----
    def _post_batch(self, chunk):
        objs = []
        for ln in chunk.split(b"\n"):
            ln = ln.strip()
            if not ln:
                continue
            try:
                objs.append(json.loads(ln))
            except json.JSONDecodeError:
                pass
        if not objs:
            return True
        url = self.url.rstrip("/") + "/api/ingest"
        if self.token:
            url += "?k=" + urllib.parse.quote(self.token)
        data = json.dumps(objs, separators=(",", ":")).encode()
        req = urllib.request.Request(
            url, data=data, headers={"Content-Type": "application/json"}, method="POST"
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return 200 <= r.status < 300
        except Exception:
            return False

    def uploader_http_loop(self):
        backoff = 1.0
        cursor = self.read_cursor()
        while not self.stop.is_set():
            try:
                size = os.path.getsize(self.cache_path)
            except OSError:
                size = cursor
            with self.lock:
                self.state["pending_bytes"] = max(0, size - cursor)
            if size <= cursor:
                self.stop.wait(0.5)
                continue
            with open(self.cache_path, "rb") as f:
                f.seek(cursor)
                chunk = f.read(MAX_SEND)
            nl = chunk.rfind(b"\n")
            if nl < 0:
                self.stop.wait(0.5)
                continue
            chunk = chunk[: nl + 1]
            if self._post_batch(chunk):
                cursor += len(chunk)
                self.write_cursor(cursor)
                with self.lock:
                    self.state["last_upload_ts"] = int(time.time() * 1000)
                    self.state["online"] = True
                backoff = 1.0
            else:
                with self.lock:
                    self.state["online"] = False
                self.stop.wait(backoff)
                backoff = min(10.0, backoff * 1.7)

    # ---- периодическая запись status.json ----
    def status_loop(self):
        while not self.stop.is_set():
            with self.lock:
                snap = dict(self.state)
            snap["ts"] = int(time.time() * 1000)
            tmp = self.status_path + ".tmp"
            try:
                with open(tmp, "w") as f:
                    json.dump(snap, f)
                os.replace(tmp, self.status_path)
            except OSError:
                pass
            self.stop.wait(1.0)

    # ---- источник: синтетика для теста ----
    def sim_source(self):
        import math
        import random
        phase = 0
        while not self.stop.is_set():
            base = 55 + 30 * math.sin(phase / 40.0)
            obj = {
                "ts": int(time.time() * 1000),
                "conc": round(max(0, min(100, base + random.gauss(0, 6))), 1),
                "relax": round(max(0, min(100, 100 - base + random.gauss(0, 6))), 1),
                "t3": round(random.gauss(0, 8), 2), "t4": round(random.gauss(0, 8), 2),
                "o1": round(random.gauss(0, 8), 2), "o2": round(random.gauss(0, 8), 2),
                "session": "sim", "device": "SimBrainBit",
            }
            self.ingest_line(json.dumps(obj))
            with self.lock:
                self.state["ble"] = "connected"
                self.state["battery"] = 88
                self.state["rate_hz"] = 4
            phase += 1
            time.sleep(0.25)

    def run(self, use_sim):
        if self.url:
            threading.Thread(target=self.uploader_http_loop, name="uploader-http", daemon=True).start()
            target = self.url.rstrip("/") + "/api/ingest"
        else:
            threading.Thread(target=self.uploader_loop, name="uploader-tcp", daemon=True).start()
            target = f"tcp://{self.host}:{self.port}"
        threading.Thread(target=self.status_loop, name="status", daemon=True).start()
        print(f"[agent] кэш: {self.cache_path}", file=sys.stderr)
        print(f"[agent] доставка: {target}", file=sys.stderr)
        try:
            if use_sim:
                self.sim_source()
            else:
                # readline(), а не "for line in sys.stdin": последнее держит
                # read-ahead буфер и задерживает строки из пайпа демки.
                while True:
                    line = sys.stdin.readline()
                    if not line:
                        break
                    self.ingest_line(line)
        except KeyboardInterrupt:
            pass
        finally:
            self.stop.set()


# --------------------------------------------------------------------------- #
#  Режим bar — индикатор для swaybar (i3bar) / waybar
# --------------------------------------------------------------------------- #
def read_status(path):
    try:
        with open(path) as f:
            s = json.load(f)
    except (OSError, json.JSONDecodeError):
        return None
    if time.time() * 1000 - s.get("ts", 0) > 10000:
        s["_stale"] = True
    return s


def build_plain(s):
    """Однострочный текстовый статус для встраивания в чужой swaybar.sh."""
    if s is None or s.get("_stale"):
        return "🧠 агент выкл"
    batt = s.get("battery")
    rate = s.get("rate_hz") or 0
    if s.get("ble") == "connected":
        t = "🧠"
        if rate:
            t += f" {rate}Гц"
        if batt is not None:
            t += f" {batt}%"
    else:
        t = "🧠 нет BrainBit"
    pend = s.get("pending_bytes", 0)
    if not s.get("online"):
        t += f" ⟳{human(pend)}" if pend else " ✕"
    elif pend > 0:
        t += f" ↑{human(pend)}"
    else:
        t += " ↑"
    return t


def build_blocks(s):
    GREEN, CYAN, YELLOW, RED, GRAY = "#10b981", "#00d2ff", "#f59e0b", "#ef4444", "#8b97b0"
    if s is None or s.get("_stale"):
        return [{"full_text": " агент оффлайн", "color": GRAY}]
    # блок BLE
    batt = s.get("battery")
    rate = s.get("rate_hz") or 0
    if s.get("ble") == "connected":
        txt = " BrainBit"
        if rate:
            txt += f" {rate}Гц"
        if batt is not None:
            txt += f" {batt}%"
        ble = {"full_text": txt, "color": GREEN if (batt is None or batt > 20) else YELLOW}
    else:
        ble = {"full_text": " нет BrainBit", "color": GRAY}
    # блок аплинка
    pend = s.get("pending_bytes", 0)
    if not s.get("online"):
        up = {"full_text": "✕ оффлайн (коплю)", "color": YELLOW if pend else GRAY}
    elif pend > 0:
        up = {"full_text": f"↑ {human(pend)}", "color": CYAN}
    else:
        up = {"full_text": "↑ синхр", "color": GREEN}
    return [ble, up]


def human(n):
    for unit in ("Б", "К", "М", "Г"):
        if n < 1024:
            return f"{n:.0f}{unit}"
        n /= 1024
    return f"{n:.0f}Т"


def bar_mode(status_path, waybar, oneshot=False):
    if oneshot:
        # один раз печатаем простую строку и выходим (для встраивания в свой бар)
        sys.stdout.write(build_plain(read_status(status_path)) + "\n")
        return
    if waybar:
        # waybar custom: одна JSON-строка на тик
        while True:
            s = read_status(status_path)
            blocks = build_blocks(s)
            text = "  ".join(b["full_text"] for b in blocks)
            tip = json.dumps(s, ensure_ascii=False) if s else "нет данных"
            cls = "connected" if (s and s.get("ble") == "connected") else "waiting"
            sys.stdout.write(json.dumps({"text": text, "tooltip": tip, "class": cls}) + "\n")
            sys.stdout.flush()
            time.sleep(1)
    else:
        # swaybar / i3bar protocol
        sys.stdout.write('{"version":1}\n[\n[]\n')
        sys.stdout.flush()
        while True:
            s = read_status(status_path)
            blocks = build_blocks(s)
            sys.stdout.write("," + json.dumps(blocks, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            time.sleep(1)


# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser(description="FocusGlass Pulse Agent")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="читать поток и доставлять на сервер")
    r.add_argument("--server", default="127.0.0.1:9009", help="host:port сырого TCP-ингеста")
    r.add_argument("--url", help="база HTTPS (напр. https://rnd.y2k.rest/brainbit) — доставка POST-батчами вместо TCP")
    r.add_argument("--token", default=os.environ.get("PULSE_TOKEN"))
    r.add_argument("--data-dir", default=STATE_DIR_DEFAULT)
    r.add_argument("--sim", action="store_true", help="синтетический источник вместо stdin")

    b = sub.add_parser("bar", help="индикатор для swaybar/waybar")
    b.add_argument("--data-dir", default=STATE_DIR_DEFAULT)
    b.add_argument("--waybar", action="store_true", help="формат waybar custom вместо i3bar")
    b.add_argument("--oneshot", action="store_true", help="печать одной текстовой строки и выход")

    args = ap.parse_args()
    if args.cmd == "run":
        Agent(args).run(args.sim)
    elif args.cmd == "bar":
        bar_mode(os.path.join(args.data_dir, "status.json"), args.waybar, args.oneshot)


if __name__ == "__main__":
    main()
