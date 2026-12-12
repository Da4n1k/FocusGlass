#!/usr/bin/env python3
"""
FocusGlass Pulse Server — приём телеметрии BrainBit по TCP + веб-график с аннотациями.

Три в одном, только stdlib (ни одного pip-пакета):
  * TCP-ингест  — сборщик с ноута шлёт построчный JSON (NDJSON), сервер пишет в SQLite.
  * HTTP/JSON   — API для графика (ряды, статистика, аннотации).
  * Статика     — одна HTML-страница «пульса», которую можно расшарить ссылкой.

Запуск:
    python3 pulse_server.py                      # http :8080, tcp :9009, db ./pulse.db
    python3 pulse_server.py --http-port 8080 --tcp-port 9009 --db /var/lib/pulse.db
    python3 pulse_server.py --token СЕКРЕТ        # защитить ссылку и ингест токеном

Формат строки в TCP (одна JSON-строка = один отсчёт или батч):
    {"ts":1731926400000,"conc":72.5,"relax":40.1,"t3":12.3,"t4":-5,"o1":3,"o2":1,
     "rt3":2514,"rt4":2171,"ro1":12,"ro2":15,"session":"s1","device":"BrainBit"}
    [ {...}, {...}, ... ]                          # массив отсчётов тоже можно
    {"batch":[ {...}, ... ]}                       # и так можно
  ts — epoch в миллисекундах; если нет — проставит время сервера.
  Если задан --token, первая строка соединения должна быть: {"token":"СЕКРЕТ"}
"""

import argparse
import json
import os
import socket
import socketserver
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import eeg_dsp  # общий DSP (ритмы/индексы/артефакты) — та же логика, что в CLI

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(HERE, "static")

# Поля отсчёта, которые принимаем и храним (кроме служебных ts/session/device).
SAMPLE_FIELDS = ["conc", "relax", "t3", "t4", "o1", "o2", "rt3", "rt4", "ro1", "ro2"]


class DB:
    """Тонкая обёртка над SQLite: одно соединение, запись под локом, WAL для чтения."""

    def __init__(self, path):
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.execute(
            """CREATE TABLE IF NOT EXISTS samples(
                 ts INTEGER NOT NULL,
                 conc REAL, relax REAL,
                 t3 REAL, t4 REAL, o1 REAL, o2 REAL,
                 rt3 REAL, rt4 REAL, ro1 REAL, ro2 REAL,
                 session TEXT, device TEXT)"""
        )
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_samples_ts ON samples(ts)")
        self.conn.execute(
            """CREATE TABLE IF NOT EXISTS annotations(
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 start_ts INTEGER NOT NULL,
                 end_ts INTEGER NOT NULL,
                 text TEXT NOT NULL,
                 color TEXT,
                 created_at INTEGER NOT NULL)"""
        )
        self.conn.commit()

    def insert_samples(self, rows):
        cols = ["ts"] + SAMPLE_FIELDS + ["session", "device"]
        ph = ",".join("?" * len(cols))
        sql = f"INSERT INTO samples({','.join(cols)}) VALUES({ph})"
        data = []
        for r in rows:
            data.append(tuple(r.get(c) for c in cols))
        with self.lock:
            self.conn.executemany(sql, data)
            self.conn.commit()

    def stats(self):
        with self.lock:
            cur = self.conn.execute(
                "SELECT COUNT(*), MIN(ts), MAX(ts) FROM samples"
            )
            cnt, lo, hi = cur.fetchone()
            sess = [
                r[0]
                for r in self.conn.execute(
                    "SELECT DISTINCT session FROM samples WHERE session IS NOT NULL"
                )
            ]
        return {"count": cnt or 0, "first_ts": lo, "last_ts": hi, "sessions": sess}

    def series(self, t_from, t_to, buckets, metrics):
        metrics = [m for m in metrics if m in SAMPLE_FIELDS]
        if not metrics:
            metrics = ["conc", "relax"]
        span = max(1, t_to - t_from)
        bucket = max(1000, span // max(1, buckets))
        avg_cols = ",".join(f"AVG({m})" for m in metrics)
        sql = (
            f"SELECT (ts/{bucket})*{bucket} AS b, {avg_cols}, COUNT(*) "
            "FROM samples WHERE ts>=? AND ts<? GROUP BY b ORDER BY b"
        )
        with self.lock:
            rows = self.conn.execute(sql, (t_from, t_to)).fetchall()
        out = []
        for row in rows:
            b = row[0]
            vals = row[1 : 1 + len(metrics)]
            out.append([b] + [None if v is None else round(v, 3) for v in vals])
        return {"metrics": metrics, "bucket_ms": bucket, "points": out}

    def raw(self, t_from, t_to, buckets):
        """Огибающая сырья по 4 каналам: на бакет min/max/avg каждого канала."""
        span = max(1, t_to - t_from)
        bucket = max(4, span // max(1, buckets))  # сырьё 250 Гц, бакет от 4 мс
        chans = ["t3", "t4", "o1", "o2"]
        aggs = ",".join(f"MIN({c}),MAX({c}),AVG({c})" for c in chans)
        sql = (
            f"SELECT (ts/{bucket})*{bucket} AS b, {aggs} "
            "FROM samples WHERE ts>=? AND ts<? AND t3 IS NOT NULL GROUP BY b ORDER BY b"
        )
        with self.lock:
            rows = self.conn.execute(sql, (t_from, t_to)).fetchall()
        pts = []
        for r in rows:
            vals = [None if v is None else round(v, 2) for v in r[1:]]
            pts.append([r[0]] + vals)  # [t, min3,max3,avg3, min4,max4,avg4, ...]
        return {"channels": chans, "bucket_ms": bucket, "points": pts}

    def raw_rows(self, t_from, t_to):
        """Сырые отсчёты (ts,t3,t4,o1,o2) в диапазоне — для DSP-анализа."""
        sql = (
            "SELECT ts,t3,t4,o1,o2 FROM samples "
            "WHERE ts>=? AND ts<? AND t3 IS NOT NULL ORDER BY ts"
        )
        with self.lock:
            return self.conn.execute(sql, (t_from, t_to)).fetchall()

    def get_annotations(self, t_from, t_to):
        sql = (
            "SELECT id,start_ts,end_ts,text,color,created_at FROM annotations "
            "WHERE end_ts>=? AND start_ts<=? ORDER BY start_ts"
        )
        with self.lock:
            rows = self.conn.execute(sql, (t_from, t_to)).fetchall()
        return [
            {
                "id": r[0],
                "start": r[1],
                "end": r[2],
                "text": r[3],
                "color": r[4],
                "created_at": r[5],
            }
            for r in rows
        ]

    def add_annotation(self, start, end, text, color):
        if end < start:
            start, end = end, start
        with self.lock:
            cur = self.conn.execute(
                "INSERT INTO annotations(start_ts,end_ts,text,color,created_at) "
                "VALUES(?,?,?,?,?)",
                (int(start), int(end), str(text), color, int(time.time() * 1000)),
            )
            self.conn.commit()
            return cur.lastrowid

    def delete_annotation(self, ann_id):
        with self.lock:
            self.conn.execute("DELETE FROM annotations WHERE id=?", (int(ann_id),))
            self.conn.commit()


def normalize_sample(obj):
    """Приводит входной объект к строке БД; неизвестные ключи игнорирует."""
    if not isinstance(obj, dict):
        return None
    row = {}
    ts = obj.get("ts") or obj.get("timestamp")
    row["ts"] = int(ts) if ts else int(time.time() * 1000)
    # допускаем вложенный rawChannels/resistanceKOhm как в eegTypes
    raw = obj.get("rawChannels") or {}
    res = obj.get("resistanceKOhm") or {}
    aliases = {
        "conc": obj.get("conc", obj.get("concentration")),
        "relax": obj.get("relax", obj.get("relaxation")),
        "t3": obj.get("t3", raw.get("t3")),
        "t4": obj.get("t4", raw.get("t4")),
        "o1": obj.get("o1", raw.get("o1")),
        "o2": obj.get("o2", raw.get("o2")),
        "rt3": obj.get("rt3", res.get("t3")),
        "rt4": obj.get("rt4", res.get("t4")),
        "ro1": obj.get("ro1", res.get("o1")),
        "ro2": obj.get("ro2", res.get("o2")),
    }
    for k in SAMPLE_FIELDS:
        v = aliases.get(k)
        row[k] = float(v) if isinstance(v, (int, float)) else None
    row["session"] = obj.get("session")
    row["device"] = obj.get("device")
    return row


def extract_rows(payload):
    """Из распарсенного JSON достаёт список отсчётов (объект / массив / {batch:[...]})."""
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict) and isinstance(payload.get("batch"), list):
        items = payload["batch"]
    else:
        items = [payload]
    rows = []
    for it in items:
        r = normalize_sample(it)
        if r is not None:
            rows.append(r)
    return rows


# ------------------------------- TCP ингест --------------------------------- #

class TcpHandler(socketserver.StreamRequestHandler):
    def handle(self):
        db = self.server.db
        token = self.server.token
        authed = token is None
        peer = self.client_address[0]
        total = 0
        for raw in self.rfile:
            line = raw.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not authed:
                if isinstance(payload, dict) and payload.get("token") == token:
                    authed = True
                    continue
                # первая осмысленная строка без токена — рвём соединение
                self.wfile.write(b'{"ok":false,"error":"auth required"}\n')
                return
            rows = extract_rows(payload)
            if rows:
                db.insert_samples(rows)
                total += len(rows)
        if total:
            print(f"[tcp] {peer}: принято {total} отсчётов")


class TcpServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, addr, db, token):
        super().__init__(addr, TcpHandler)
        self.db = db
        self.token = token


# ------------------------------- HTTP / API --------------------------------- #

class HttpHandler(BaseHTTPRequestHandler):
    server_version = "PulseServer/1.0"

    def log_message(self, fmt, *args):  # тише стандартного логгера
        pass

    # --- helpers ---
    def _db(self):
        return self.server.db

    def _check_token(self, qs):
        token = self.server.token
        if token is None:
            return True
        supplied = (qs.get("k", [None])[0]) or self.headers.get("X-Token")
        return supplied == token

    def _send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path, ctype):
        try:
            with open(path, "rb") as f:
                body = f.read()
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        if length <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            return {}

    # --- routing ---
    def do_GET(self):
        # Чтение публичное («чтобы все видели график»). Токен — только на запись.
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        path = u.path

        if path in ("/", "/index.html"):
            self._send_file(os.path.join(STATIC_DIR, "index.html"), "text/html; charset=utf-8")
            return
        if path == "/app.js":
            self._send_file(os.path.join(STATIC_DIR, "app.js"), "application/javascript; charset=utf-8")
            return
        if path == "/api/stats":
            self._send_json(self._db().stats())
            return
        if path == "/api/series":
            now = int(time.time() * 1000)
            t_from = int(qs.get("from", [now - 3600_000])[0])
            t_to = int(qs.get("to", [now])[0])
            buckets = int(qs.get("buckets", [800])[0])
            metrics = (qs.get("metrics", ["conc,relax"])[0]).split(",")
            self._send_json(self._db().series(t_from, t_to, buckets, metrics))
            return
        if path == "/api/raw":
            now = int(time.time() * 1000)
            t_from = int(qs.get("from", [now - 3600_000])[0])
            t_to = int(qs.get("to", [now])[0])
            buckets = int(qs.get("buckets", [800])[0])
            self._send_json(self._db().raw(t_from, t_to, buckets))
            return
        if path == "/api/analysis":
            now = int(time.time() * 1000)
            t_from = int(qs.get("from", [now - 3600_000])[0])
            t_to = int(qs.get("to", [now])[0])
            rows = self._db().raw_rows(t_from, t_to)
            # адаптивный шаг: не больше ~1200 окон на запрос
            span = max(1, t_to - t_from)
            step = max(0.5, span / 1000.0 / 1200.0)
            series = eeg_dsp.analyze_series(rows, window_sec=2.0, step_sec=step)
            pts = [
                [
                    m["ts"],
                    m["concentration"],
                    m["relaxation"],
                    m["alpha_occipital"],
                    m["bands"]["beta"],
                    1 if m["artifact"] else 0,
                ]
                for m in series
            ]
            self._send_json({"step_sec": round(step, 2), "points": pts})
            return
        if path == "/api/annotations":
            now = int(time.time() * 1000)
            t_from = int(qs.get("from", [0])[0])
            t_to = int(qs.get("to", [now])[0])
            self._send_json(self._db().get_annotations(t_from, t_to))
            return
        self.send_error(404)

    def do_POST(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if not self._check_token(qs):
            self._send_json({"error": "forbidden"}, 403)
            return
        if u.path == "/api/annotations":
            body = self._read_body()
            try:
                start = int(body["start"])
                end = int(body["end"])
                text = str(body.get("text", "")).strip()
            except (KeyError, TypeError, ValueError):
                self._send_json({"error": "bad request"}, 400)
                return
            if not text:
                self._send_json({"error": "empty text"}, 400)
                return
            color = body.get("color")
            ann_id = self._db().add_annotation(start, end, text, color)
            self._send_json({"ok": True, "id": ann_id})
            return
        # приём отсчётов и по HTTP (на случай если удобнее POST, а не TCP)
        if u.path == "/api/ingest":
            rows = extract_rows(self._read_body())
            if rows:
                self._db().insert_samples(rows)
            self._send_json({"ok": True, "n": len(rows)})
            return
        self.send_error(404)

    def do_DELETE(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if not self._check_token(qs):
            self._send_json({"error": "forbidden"}, 403)
            return
        if u.path == "/api/annotations":
            ann_id = qs.get("id", [None])[0]
            if ann_id is None:
                self._send_json({"error": "no id"}, 400)
                return
            self._db().delete_annotation(ann_id)
            self._send_json({"ok": True})
            return
        self.send_error(404)


class HttpServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, db, token):
        super().__init__(addr, HttpHandler)
        self.db = db
        self.token = token


# ---------------------------------- main ------------------------------------ #

def main():
    ap = argparse.ArgumentParser(description="FocusGlass Pulse Server")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--http-port", type=int, default=8080)
    ap.add_argument("--tcp-port", type=int, default=9009)
    ap.add_argument("--db", default=os.path.join(HERE, "pulse.db"))
    ap.add_argument("--token", default=os.environ.get("PULSE_TOKEN"))
    args = ap.parse_args()

    db = DB(args.db)

    tcp = TcpServer((args.host, args.tcp_port), db, args.token)
    threading.Thread(target=tcp.serve_forever, name="tcp", daemon=True).start()

    http = HttpServer((args.host, args.http_port), db, args.token)

    print(f"[pulse] БД:   {args.db}")
    if args.token:
        print(f"[pulse] TCP:  {args.host}:{args.tcp_port}  (ингест, токен ОБЯЗАТЕЛЕН)")
        print(f"[pulse] HTTP: http://{args.host}:{args.http_port}/  (просмотр — публично)")
        print(f"[pulse] запись аннотаций/ингест: добавляй ?k={args.token}")
    else:
        print(f"[pulse] TCP:  {args.host}:{args.tcp_port}  (ингест, БЕЗ токена — только для локалки)")
        print(f"[pulse] HTTP: http://{args.host}:{args.http_port}/  (всё открыто)")
    try:
        http.serve_forever()
    except KeyboardInterrupt:
        print("\n[pulse] остановка")


if __name__ == "__main__":
    main()
