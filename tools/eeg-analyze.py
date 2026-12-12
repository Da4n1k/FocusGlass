#!/usr/bin/env python3
"""
eeg-analyze — оффлайн-анализ записи BrainBit из CSV (ts_ms,t3,t4,o1,o2).
Только stdlib. Использует общий DSP из server/eeg_dsp.py (единая логика с сервером).

Что делает:
  * оконно (2с/0.5с) считает ритмы (δθαβγ), индекс концентрации/релаксации,
    флаги артефактов (EMG/движение), качество контакта;
  * пишет обогащённый CSV: <input>.analysis.csv;
  * если рядом есть <input>.markers.csv — печатает сводку по каждому блоку
    (средняя концентрация/релакс/альфа, доля артефактов).

Использование:
    python3 tools/eeg-analyze.py /путь/brainbit-XXXX.csv
    python3 tools/eeg-analyze.py запись.csv --window 2 --step 0.5
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "server"))
import eeg_dsp  # noqa: E402


def load_csv(path):
    rows = []
    with open(path) as f:
        header = f.readline()
        for ln in f:
            p = ln.split(",")
            if len(p) < 5:
                continue
            try:
                rows.append((int(p[0]), float(p[1]), float(p[2]), float(p[3]), float(p[4])))
            except ValueError:
                continue
    return rows


def load_markers(path):
    marks = []
    if not os.path.exists(path):
        return marks
    with open(path) as f:
        f.readline()
        for ln in f:
            ts, _, label = ln.partition(",")
            try:
                marks.append((int(ts), label.strip()))
            except ValueError:
                continue
    return marks


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csv")
    ap.add_argument("--window", type=float, default=2.0)
    ap.add_argument("--step", type=float, default=0.5)
    ap.add_argument("--fs", type=float, default=250.0)
    args = ap.parse_args()

    rows = load_csv(args.csv)
    if not rows:
        print("Пустой/нечитаемый CSV", file=sys.stderr)
        sys.exit(1)
    t0 = rows[0][0]
    dur = (rows[-1][0] - t0) / 1000.0
    print(f"Загружено {len(rows)} отсчётов, {dur:.1f} с, ~{len(rows)/dur:.0f} Гц")

    series = eeg_dsp.analyze_series(rows, fs=args.fs, window_sec=args.window, step_sec=args.step)
    print(f"Окон анализа: {len(series)}")

    out_path = args.csv + ".analysis.csv"
    with open(out_path, "w") as f:
        f.write("ts_ms,rel_s,concentration,relaxation,delta,theta,alpha,beta,gamma,alpha_occipital,rms_uv,artifact,emg,motion\n")
        for m in series:
            b = m["bands"]
            f.write(
                f"{m['ts']},{(m['ts']-t0)/1000:.2f},{m['concentration']},{m['relaxation']},"
                f"{b['delta']},{b['theta']},{b['alpha']},{b['beta']},{b['gamma']},"
                f"{m['alpha_occipital']},{m['rms_uv']},{int(m['artifact'])},{int(m['emg'])},{int(m['motion'])}\n"
            )
    print(f"Обогащённый CSV: {out_path}")

    # сводка по блокам из меток
    marks = load_markers(args.csv + ".markers.csv")
    if not marks:
        return
    print("\n== Сводка по блокам (между твоими метками) ==")
    bounds = [t0] + [m[0] for m in marks] + [rows[-1][0]]
    labels = ["(до первой метки)"] + [m[1] for m in marks]
    for k in range(len(bounds) - 1):
        lo, hi = bounds[k], bounds[k + 1]
        seg = [m for m in series if lo <= m["ts"] < hi]
        if not seg:
            continue

        def avg(key):
            return sum(x[key] for x in seg) / len(seg)

        art = 100.0 * sum(1 for x in seg if x["artifact"]) / len(seg)
        lab = labels[k][:42] if k < len(labels) else "?"
        print(
            f"  t+{(lo-t0)/1000:6.1f}с ({(hi-lo)/1000:5.1f}с)  "
            f"конц {avg('concentration'):4.0f}  релакс {avg('relaxation'):4.0f}  "
            f"альфа-затыл {avg('alpha_occipital'):4.0f}%  артеф {art:3.0f}%  | {lab}"
        )


if __name__ == "__main__":
    main()
