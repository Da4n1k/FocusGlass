#!/usr/bin/env python3
"""
eeg_dsp — общий DSP для сырья BrainBit (4 канала T3/T4/O1/O2, 250 Гц).
Только stdlib. Используется и оффлайн-анализатором (tools/eeg-analyze.py),
и сервером (pulse_server.py, эндпоинт /api/analysis) — единый источник истины.

Считает честно: оконный детренд (убирает DC/дрейф), мощности ритмов через
Goertzel, индексы концентрации/релаксации, флаги артефактов (EMG/движение/
насыщение) и прокси качества контакта. Никаких захардкоженных чисел.
"""

import math

FS_DEFAULT = 250.0

# Непересекающиеся полосы (Гц) -> целые частоты для Goertzel.
BANDS = {
    "delta": [1, 2, 3],
    "theta": [4, 5, 6, 7],
    "alpha": [8, 9, 10, 11, 12, 13],
    "beta": list(range(14, 31)),
    "gamma": list(range(31, 46)),
}
LINE_HZ = 50  # сетевая наводка — отдельная метрика качества


def _goertzel_power(samples, freq, fs):
    """Мощность на частоте freq (Гц) в окне samples методом Гёрцеля."""
    n = len(samples)
    if n == 0:
        return 0.0
    w = 2.0 * math.pi * freq / fs
    coeff = 2.0 * math.cos(w)
    s1 = s2 = 0.0
    for x in samples:
        s0 = x + coeff * s1 - s2
        s2 = s1
        s1 = s0
    power = s1 * s1 + s2 * s2 - coeff * s1 * s2
    return max(0.0, power) / (n * n)


def detrend(window):
    """Убирает постоянную составляющую и линейный тренд внутри окна."""
    n = len(window)
    if n < 2:
        return list(window)
    mx = (n - 1) / 2.0
    sxx = sum((i - mx) ** 2 for i in range(n))
    my = sum(window) / n
    sxy = sum((i - mx) * (window[i] - my) for i in range(n))
    b = sxy / sxx if sxx else 0.0
    return [window[i] - (my + b * (i - mx)) for i in range(n)]


def band_powers(window, fs=FS_DEFAULT):
    """Абсолютные и относительные (%) мощности ритмов в окне (после детренда)."""
    d = detrend(window)
    absp = {}
    for name, freqs in BANDS.items():
        absp[name] = sum(_goertzel_power(d, f, fs) for f in freqs)
    total = sum(absp.values()) or 1e-12
    rel = {k: 100.0 * v / total for k, v in absp.items()}
    line = _goertzel_power(d, LINE_HZ, fs)
    # амплитуда (RMS) детрендированного окна, мкВ
    rms = math.sqrt(sum(x * x for x in d) / len(d)) if d else 0.0
    return {"abs": absp, "rel": rel, "line50": line, "rms": rms}


def concentration_index(bands_abs):
    """β / (θ + α), приведено к 0..100 (без персональной калибровки — относительно)."""
    beta = bands_abs.get("beta", 0.0)
    denom = bands_abs.get("theta", 0.0) + bands_abs.get("alpha", 0.0)
    if denom <= 0:
        return 0.0
    r = beta / denom
    return 100.0 * r / (r + 1.0)  # мягкое сжатие в 0..100


def relaxation_index(bands_abs):
    """Доля альфы: α / (α + β), 0..100."""
    a = bands_abs.get("alpha", 0.0)
    b = bands_abs.get("beta", 0.0)
    if a + b <= 0:
        return 0.0
    return 100.0 * a / (a + b)


def analyze_window(chans, fs=FS_DEFAULT):
    """
    chans: dict name->list отсчётов окна (t3,t4,o1,o2, мкВ).
    Возвращает метрики окна: индексы, ритмы (усреднённые), артефакты, контакт.
    """
    per = {name: band_powers(vals, fs) for name, vals in chans.items() if vals}
    if not per:
        return None
    names = list(per.keys())
    # усреднённые по каналам абсолютные мощности
    avg_abs = {}
    for band in BANDS:
        avg_abs[band] = sum(per[n]["abs"][band] for n in names) / len(names)
    # относительные от усреднённых
    tot = sum(avg_abs.values()) or 1e-12
    avg_rel = {k: 100.0 * v / tot for k, v in avg_abs.items()}
    # альфа — показательнее на затылочных O1/O2
    occ = [n for n in names if n in ("o1", "o2")]
    alpha_occ = (
        sum(per[n]["rel"]["alpha"] for n in occ) / len(occ) if occ else avg_rel["alpha"]
    )

    conc = concentration_index(avg_abs)
    relax = relaxation_index(avg_abs)

    # --- артефакты ---
    rms_vals = [per[n]["rms"] for n in names]
    max_rms = max(rms_vals) if rms_vals else 0.0
    # EMG/мышцы: много высокочастотной (gamma+) доли
    emg = avg_rel["gamma"] > 35.0 or max_rms > 120.0
    # моргание/движение (медленные крупные отклонения) — слабо на этом монтаже
    motion = max_rms > 250.0
    # насыщение/плохой контакт: почти нулевая или зашкальная амплитуда
    bad_contact = {n: (per[n]["rms"] < 0.3 or per[n]["rms"] > 400.0) for n in names}
    line_noise = max(per[n]["line50"] for n in names)

    return {
        "concentration": round(conc, 1),
        "relaxation": round(relax, 1),
        "bands": {k: round(v, 1) for k, v in avg_rel.items()},
        "alpha_occipital": round(alpha_occ, 1),
        "rms_uv": round(max_rms, 1),
        "artifact": bool(emg or motion),
        "emg": bool(emg),
        "motion": bool(motion),
        "line50": round(line_noise, 4),
        "bad_contact": {k: bool(v) for k, v in bad_contact.items()},
    }


def analyze_series(samples, fs=FS_DEFAULT, window_sec=2.0, step_sec=0.5):
    """
    samples: список кортежей (ts_ms, t3, t4, o1, o2), по возрастанию ts.
    Возвращает список окон: {"ts": центр_мс, ...метрики analyze_window}.
    Индексация по времени (ts), окна по window_sec с шагом step_sec.
    """
    if not samples:
        return []
    out = []
    t0 = samples[0][0]
    tend = samples[-1][0]
    win_ms = int(window_sec * 1000)
    step_ms = int(step_sec * 1000)
    # индекс по ts для нарезки
    i = 0
    n = len(samples)
    start = t0
    while start + win_ms <= tend + step_ms:
        lo, hi = start, start + win_ms
        # собрать отсчёты окна
        while i < n and samples[i][0] < lo:
            i += 1
        j = i
        t3 = []
        t4 = []
        o1 = []
        o2 = []
        while j < n and samples[j][0] < hi:
            s = samples[j]
            t3.append(s[1]); t4.append(s[2]); o1.append(s[3]); o2.append(s[4])
            j += 1
        if len(t3) >= int(fs * window_sec * 0.5):  # хватает данных
            m = analyze_window({"t3": t3, "t4": t4, "o1": o1, "o2": o2}, fs)
            if m:
                m["ts"] = lo + win_ms // 2
                out.append(m)
        start += step_ms
    return out
