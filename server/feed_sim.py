#!/usr/bin/env python3
"""
Тестовый фидер: гонит синтетический «пульс» в Pulse Server по TCP (NDJSON),
чтобы проверить сервер и график без реального BrainBit.

    python3 feed_sim.py                       # localhost:9009, реальное время
    python3 feed_sim.py --host 1.2.3.4 --port 9009
    python3 feed_sim.py --backfill 3600       # залить историю за последний час и выйти
    python3 feed_sim.py --token СЕКРЕТ         # если сервер с токеном
    python3 feed_sim.py --rate 5              # 5 отсчётов индексов в секунду
"""
import argparse
import json
import math
import random
import socket
import time


def sample(ts_ms, phase):
    # concentration «гуляет» синусоидой + шум, relax в противофазе
    base = 55 + 30 * math.sin(phase / 40.0)
    conc = max(0, min(100, base + random.gauss(0, 6)))
    relax = max(0, min(100, 100 - base + random.gauss(0, 6)))
    return {
        "ts": ts_ms,
        "conc": round(conc, 1),
        "relax": round(relax, 1),
        "t3": round(random.gauss(0, 8), 2),
        "t4": round(random.gauss(0, 8), 2),
        "o1": round(random.gauss(0, 8), 2),
        "o2": round(random.gauss(0, 8), 2),
        "rt3": 15, "rt4": 18, "ro1": 12, "ro2": 14,
        "session": "sim",
        "device": "SimBrainBit",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=9009)
    ap.add_argument("--token")
    ap.add_argument("--rate", type=float, default=4.0, help="отсчётов индексов в секунду")
    ap.add_argument("--backfill", type=int, default=0, help="залить N секунд истории и выйти")
    args = ap.parse_args()

    s = socket.create_connection((args.host, args.port))
    if args.token:
        s.sendall((json.dumps({"token": args.token}) + "\n").encode())

    if args.backfill:
        now = int(time.time() * 1000)
        step = int(1000 / args.rate)
        batch = []
        phase = 0
        for ms in range(now - args.backfill * 1000, now, step):
            batch.append(sample(ms, phase)); phase += 1
            if len(batch) >= 200:
                s.sendall((json.dumps(batch) + "\n").encode()); batch = []
        if batch:
            s.sendall((json.dumps(batch) + "\n").encode())
        print(f"залито ~{args.backfill * args.rate:.0f} отсчётов истории")
        s.close()
        return

    print(f"шлю на {args.host}:{args.port} с частотой {args.rate}/с (Ctrl+C — стоп)")
    phase = 0
    try:
        while True:
            ms = int(time.time() * 1000)
            s.sendall((json.dumps(sample(ms, phase)) + "\n").encode())
            phase += 1
            time.sleep(1.0 / args.rate)
    except KeyboardInterrupt:
        s.close()


if __name__ == "__main__":
    main()
