"use strict";
// FocusGlass Pulse — лёгкий canvas-график concentration/relaxation с аннотациями.
// Без внешних зависимостей (работает и при урезанном интернете).

// токен из ссылки (?k=...) пробрасываем во все запросы
const TOKEN = new URLSearchParams(location.search).get("k");
const K = TOKEN ? ("k=" + encodeURIComponent(TOKEN)) : "";
const q = (s) => (K ? s + (s.includes("?") ? "&" : "?") + K : s);

const COLORS = { conc: "#00d2ff", relax: "#8b5cf6" };
const ANN_COLORS = ["#ff6600", "#00d2ff", "#8b5cf6", "#10b981", "#f59e0b", "#ef4444"];
const M = { l: 48, r: 16, t: 14, b: 26 }; // поля графика

const state = {
  mode: "idx",            // "idx" (conc/relax) | "raw" (T3/T4/O1/O2 мкВ)
  from: Date.now() - 3600_000,
  to: Date.now(),
  live: false,
  series: { metrics: ["conc", "relax"], points: [], bucket_ms: 1000 },
  raw: { channels: ["t3", "t4", "o1", "o2"], points: [], bucket_ms: 4 },
  analysis: { points: [], step_sec: 1 }, // [ts, conc, relax, alpha_occ, beta, artifact]
  annotations: [],
  hover: null,     // {x,y} в пикселях
  drag: null,      // {x0,x1} при выделении
  rect: null,      // геометрия области графика (px + диапазоны)
};

const cv = document.getElementById("chart");
const ctx = cv.getContext("2d");
const pop = document.getElementById("pop");
const hintEl = document.getElementById("hint");

// ----------------------------- утилиты времени ----------------------------- //
const pad = (n) => String(n).padStart(2, "0");
function toLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fromLocalInput(v) { const t = new Date(v).getTime(); return isNaN(t) ? null : t; }
function fmtTime(ms, withDate) {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withDate ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${hm}` : hm;
}
function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "с";
  const m = Math.round(s / 60);
  if (m < 60) return m + " мин";
  return (ms / 3600_000).toFixed(1) + " ч";
}

// ------------------------------- загрузка данных --------------------------- //
async function load() {
  const span = state.to - state.from;
  const buckets = Math.max(100, Math.min(1500, Math.floor(cv.clientWidth)));
  const annP = fetch(q(`api/annotations?from=${state.from - span}&to=${state.to + span}`)).then(r => r.json());
  if (state.mode === "raw") {
    const raw = await fetch(q(`api/raw?from=${state.from}&to=${state.to}&buckets=${buckets}`)).then(r => r.json());
    state.raw = raw;
  } else if (state.mode === "an") {
    const an = await fetch(q(`api/analysis?from=${state.from}&to=${state.to}`)).then(r => r.json());
    state.analysis = an;
  } else {
    const series = await fetch(q(`api/series?from=${state.from}&to=${state.to}&buckets=${buckets}&metrics=conc,relax`)).then(r => r.json());
    state.series = series;
  }
  state.annotations = await annP;
  updateLegend();
  draw();
}

async function loadStats() {
  const s = await fetch(q("api/stats")).then(r => r.json());
  const el = document.getElementById("stat");
  if (!s.count) { el.textContent = "нет данных — жду поток по TCP"; state.statsRange = null; return; }
  state.statsRange = [s.first_ts, s.last_ts];
  el.innerHTML = `отсчётов: <b>${s.count.toLocaleString("ru")}</b> · ` +
    `с ${fmtTime(s.first_ts, true)} по ${fmtTime(s.last_ts, true)}`;
}

// --------------------------------- отрисовка ------------------------------- //
function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function xFor(ts, g) { return g.px0 + (ts - state.from) / (state.to - state.from) * (g.px1 - g.px0); }
function tsFor(x, g) { return state.from + (x - g.px0) / (g.px1 - g.px0) * (state.to - state.from); }
function yFor(v, g) { return g.py1 - (v - g.v0) / (g.v1 - g.v0) * (g.py1 - g.py0); }

function draw() {
  const w = cv.clientWidth, h = cv.clientHeight;
  ctx.clearRect(0, 0, w, h);
  const raw = state.mode === "raw";
  let v0 = 0, v1 = 100;
  if (raw) {
    // авто-масштаб по огибающей всех 4 каналов, симметрично относительно 0
    let m = 1;
    for (const p of state.raw.points) {
      for (let c = 0; c < 4; c++) {
        const mn = p[1 + c * 3], mx = p[2 + c * 3];
        if (mn != null) m = Math.max(m, Math.abs(mn));
        if (mx != null) m = Math.max(m, Math.abs(mx));
      }
    }
    m = Math.ceil(m * 1.1);
    v0 = -m; v1 = m;
  }
  const g = {
    px0: M.l, px1: w - M.r, py0: M.t, py1: h - M.b,
    v0, v1,
  };
  state.rect = g;

  // сетка + ось Y
  ctx.strokeStyle = "rgba(255,255,255,.07)";
  ctx.fillStyle = "#8b97b0";
  ctx.font = "11px system-ui,sans-serif";
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  const yticks = raw ? [v0, v0 / 2, 0, v1 / 2, v1] : [0, 25, 50, 75, 100];
  for (const v of yticks) {
    const y = yFor(v, g);
    ctx.beginPath(); ctx.moveTo(g.px0, y); ctx.lineTo(g.px1, y); ctx.stroke();
    ctx.fillText(raw ? Math.round(v) + "" : v + "%", g.px0 - 6, y);
  }
  if (raw) { ctx.save(); ctx.textAlign = "left"; ctx.fillText("мкВ", 6, g.py0 + 6); ctx.restore(); }
  // ось X (время)
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  const span = state.to - state.from;
  const withDate = span > 86400_000;
  const ticks = 6;
  for (let i = 0; i <= ticks; i++) {
    const ts = state.from + span * i / ticks;
    const x = xFor(ts, g);
    ctx.strokeStyle = "rgba(255,255,255,.04)";
    ctx.beginPath(); ctx.moveTo(x, g.py0); ctx.lineTo(x, g.py1); ctx.stroke();
    ctx.fillStyle = "#8b97b0";
    ctx.fillText(fmtTime(ts, withDate), x, g.py1 + 5);
  }

  // аннотации (полосы под линиями)
  for (const a of state.annotations) {
    const x0 = Math.max(g.px0, xFor(a.start, g));
    const x1 = Math.min(g.px1, xFor(a.end, g));
    if (x1 < g.px0 || x0 > g.px1) continue;
    const col = a.color || "#ff6600";
    ctx.fillStyle = hexA(col, 0.14);
    ctx.fillRect(x0, g.py0, Math.max(2, x1 - x0), g.py1 - g.py0);
    ctx.fillStyle = hexA(col, 0.9);
    ctx.fillRect(x0, g.py0, 2, g.py1 - g.py0);
    // подпись
    ctx.save();
    ctx.beginPath(); ctx.rect(x0 + 4, g.py0, Math.max(0, g.px1 - x0 - 4), 16); ctx.clip();
    ctx.fillStyle = col; ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.font = "11px system-ui,sans-serif";
    ctx.fillText(a.text, x0 + 6, g.py0 + 2);
    ctx.restore();
  }

  // данные
  if (raw) {
    drawRaw(g);
  } else if (state.mode === "an") {
    drawAnalysis(g);
  } else {
    const pts = state.series.points;
    const mi = state.series.metrics;
    mi.forEach((m) => {
      const col = COLORS[m] || "#aaa";
      ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.lineJoin = "round";
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        const v = p[mi.indexOf(m) + 1];
        if (v == null) { started = false; continue; }
        const x = xFor(p[0], g), y = yFor(v, g);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    });
  }

  // выделение диапазона мышкой
  if (state.drag) {
    const x0 = Math.min(state.drag.x0, state.drag.x1);
    const x1 = Math.max(state.drag.x0, state.drag.x1);
    ctx.fillStyle = "rgba(0,210,255,.15)";
    ctx.fillRect(x0, g.py0, x1 - x0, g.py1 - g.py0);
    ctx.strokeStyle = "rgba(0,210,255,.6)";
    ctx.strokeRect(x0, g.py0, x1 - x0, g.py1 - g.py0);
  }

  // кроссхэйр + тултип
  if (state.hover && !state.drag) drawCrosshair(g);

  // если точек нет
  const nPts = raw ? state.raw.points.length
    : state.mode === "an" ? state.analysis.points.length
    : state.series.points.length;
  if (!nPts) {
    ctx.fillStyle = "#8b97b0"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = "13px system-ui,sans-serif";
    ctx.fillText("в этом диапазоне нет данных", (g.px0 + g.px1) / 2, (g.py0 + g.py1) / 2);
  }
}

const RAW_COLORS = ["#ff6600", "#00d2ff", "#8b5cf6", "#10b981"]; // T3,T4,O1,O2
const RAW_NAMES = ["T3", "T4", "O1", "O2"];

function drawRaw(g) {
  const pts = state.raw.points;
  for (let c = 0; c < 4; c++) {
    const base = 1 + c * 3; // min,max,avg
    // огибающая (заливка между min и max)
    ctx.fillStyle = hexA(RAW_COLORS[c], 0.16);
    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      const mx = p[base + 1]; if (mx == null) continue;
      const x = xFor(p[0], g), y = yFor(mx, g);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const mn = pts[i][base]; if (mn == null) continue;
      ctx.lineTo(xFor(pts[i][0], g), yFor(mn, g));
    }
    if (started) { ctx.closePath(); ctx.fill(); }
    // средняя линия
    ctx.strokeStyle = RAW_COLORS[c]; ctx.lineWidth = 1; ctx.beginPath(); started = false;
    for (const p of pts) {
      const av = p[base + 2]; if (av == null) { started = false; continue; }
      const x = xFor(p[0], g), y = yFor(av, g);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

const AN_COLORS = { conc: "#00d2ff", relax: "#8b5cf6", alpha: "#10b981" };
const AN_NAMES = ["", "Концентрация", "Релаксация", "Альфа (затылок)"];

function drawAnalysis(g) {
  const pts = state.analysis.points;
  const stepMs = (state.analysis.step_sec || 1) * 1000;
  const wpx = Math.max(1, stepMs / (state.to - state.from) * (g.px1 - g.px0));
  // артефактные окна — красная заливка
  ctx.fillStyle = "rgba(239,68,68,0.12)";
  for (const p of pts) {
    if (p[5]) {
      const x = xFor(p[0], g);
      ctx.fillRect(x - wpx / 2, g.py0, wpx, g.py1 - g.py0);
    }
  }
  // линии: concentration(1), relaxation(2), alpha_occipital(3)
  for (const [ci, col] of [[1, AN_COLORS.conc], [2, AN_COLORS.relax], [3, AN_COLORS.alpha]]) {
    ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.lineJoin = "round"; ctx.beginPath();
    let started = false;
    for (const p of pts) {
      const v = p[ci];
      if (v == null) { started = false; continue; }
      const x = xFor(p[0], g), y = yFor(v, g);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function updateLegend() {
  const el = document.getElementById("legendItems");
  if (state.mode === "raw") {
    el.innerHTML = RAW_NAMES.map((n, i) =>
      `<span style="margin-right:14px"><i style="background:${RAW_COLORS[i]}"></i>${n}, мкВ</span>`).join("");
  } else if (state.mode === "an") {
    el.innerHTML =
      `<span style="margin-right:14px"><i style="background:${AN_COLORS.conc}"></i>Концентрация</span>` +
      `<span style="margin-right:14px"><i style="background:${AN_COLORS.relax}"></i>Релаксация</span>` +
      `<span style="margin-right:14px"><i style="background:${AN_COLORS.alpha}"></i>Альфа затыл.</span>` +
      `<span style="margin-right:14px"><i style="background:#ef4444"></i>артефакт</span>`;
  } else {
    el.innerHTML =
      `<span style="margin-right:14px"><i style="background:${COLORS.conc}"></i>Концентрация, %</span>` +
      `<span style="margin-right:14px"><i style="background:${COLORS.relax}"></i>Релаксация, %</span>`;
  }
}

function drawCrosshair(g) {
  const x = state.hover.x;
  if (x < g.px0 || x > g.px1) return;
  const ts = tsFor(x, g);
  const raw = state.mode === "raw";
  const an = state.mode === "an";
  const pts = raw ? state.raw.points : an ? state.analysis.points : state.series.points;
  let best = null, bd = Infinity;
  for (const p of pts) { const d = Math.abs(p[0] - ts); if (d < bd) { bd = d; best = p; } }
  ctx.strokeStyle = "rgba(255,255,255,.25)";
  ctx.beginPath(); ctx.moveTo(x, g.py0); ctx.lineTo(x, g.py1); ctx.stroke();
  const withDate = state.to - state.from > 86400_000;
  const lines = [fmtTime(best ? best[0] : ts, withDate)];
  const cols = ["#e7ecf5"];
  if (best) {
    if (raw) {
      for (let c = 0; c < 4; c++) {
        const av = best[1 + c * 3 + 2];
        if (av != null) { lines.push(`${RAW_NAMES[c]}: ${av.toFixed(1)}`); cols.push(RAW_COLORS[c]); }
      }
    } else if (an) {
      [[1, AN_COLORS.conc, "Конц"], [2, AN_COLORS.relax, "Релакс"], [3, AN_COLORS.alpha, "Альфа"]]
        .forEach(([ci, col, nm]) => { if (best[ci] != null) { lines.push(`${nm}: ${best[ci].toFixed(0)}`); cols.push(col); } });
      if (best[5]) { lines.push("⚠ артефакт"); cols.push("#ef4444"); }
    } else {
      state.series.metrics.forEach((m, i) => {
        const v = best[i + 1];
        if (v != null) { lines.push(`${m === "conc" ? "Конц" : "Релакс"}: ${v.toFixed(0)}%`); cols.push(COLORS[m]); }
      });
    }
  }
  ctx.font = "12px system-ui,sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "top";
  const bw = Math.max(...lines.map(l => ctx.measureText(l).width)) + 16;
  const bh = lines.length * 16 + 8;
  let bx = x + 10; if (bx + bw > g.px1) bx = x - bw - 10;
  const by = g.py0 + 6;
  ctx.fillStyle = "rgba(10,14,24,.92)"; ctx.strokeStyle = "rgba(255,255,255,.15)";
  ctx.fillRect(bx, by, bw, bh); ctx.strokeRect(bx, by, bw, bh);
  lines.forEach((l, i) => { ctx.fillStyle = cols[i]; ctx.fillText(l, bx + 8, by + 6 + i * 16); });
}

function hexA(hex, a) {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

// ------------------------------ взаимодействие ----------------------------- //
function evtX(e) {
  const r = cv.getBoundingClientRect();
  return e.clientX - r.left;
}
function evtY(e) {
  const r = cv.getBoundingClientRect();
  return e.clientY - r.top;
}

cv.addEventListener("mousedown", (e) => {
  const x = evtX(e), g = state.rect;
  if (!g || x < g.px0 || x > g.px1) return;
  // клик по существующей аннотации?
  const hit = annotationAt(x, evtY(e), g);
  if (hit) { showAnnotationPop(hit, e); return; }
  state.drag = { x0: clampX(x, g), x1: clampX(x, g) };
  hidePop();
});
window.addEventListener("mousemove", (e) => {
  const g = state.rect; if (!g) return;
  if (state.drag) { state.drag.x1 = clampX(evtX(e), g); draw(); return; }
  state.hover = { x: evtX(e), y: evtY(e) };
  draw();
});
window.addEventListener("mouseup", (e) => {
  if (!state.drag) return;
  const g = state.rect;
  const x0 = Math.min(state.drag.x0, state.drag.x1);
  const x1 = Math.max(state.drag.x0, state.drag.x1);
  const d = state.drag; state.drag = null;
  if (x1 - x0 < 5) { draw(); return; } // слишком узко — не считаем выделением
  const start = Math.round(tsFor(x0, g)), end = Math.round(tsFor(x1, g));
  draw();
  showCreatePop(start, end, (x0 + x1) / 2);
});
cv.addEventListener("mouseleave", () => { state.hover = null; draw(); });

function clampX(x, g) { return Math.max(g.px0, Math.min(g.px1, x)); }

function annotationAt(x, y, g) {
  // верхняя полоса (16px) — зона клика по подписи/полосе
  for (const a of state.annotations) {
    const ax0 = xFor(a.start, g), ax1 = xFor(a.end, g);
    if (x >= ax0 - 3 && x <= ax1 + 3 && y >= g.py0 && y <= g.py1) return a;
  }
  return null;
}

// ------------------------------ popover (создание) ------------------------- //
let curColor = ANN_COLORS[0];
function placePop(centerX) {
  const box = cv.parentElement.getBoundingClientRect();
  let left = centerX - 140;
  left = Math.max(8, Math.min(box.width - 288, left));
  pop.style.left = left + "px";
  pop.style.top = "40px";
  pop.style.display = "block";
}
function hidePop() { pop.style.display = "none"; }

function showCreatePop(start, end, centerX) {
  curColor = ANN_COLORS[0];
  pop.innerHTML = `
    <div class="meta">${fmtTime(start, true)} → ${fmtTime(end, true)} · ${fmtDur(end - start)}</div>
    <textarea id="annText" placeholder="Что я делал в это время? (например: код ревью / созвон / прокрастинация)"></textarea>
    <div class="swatches">${ANN_COLORS.map((c, i) =>
      `<span class="sw${i === 0 ? " sel" : ""}" data-c="${c}" style="background:${c}"></span>`).join("")}</div>
    <div class="row">
      <button id="annCancel">Отмена</button>
      <button id="annSave" class="primary">Сохранить</button>
    </div>`;
  placePop(centerX);
  const ta = document.getElementById("annText"); ta.focus();
  pop.querySelectorAll(".sw").forEach(sw => sw.onclick = () => {
    pop.querySelectorAll(".sw").forEach(s => s.classList.remove("sel"));
    sw.classList.add("sel"); curColor = sw.dataset.c;
  });
  document.getElementById("annCancel").onclick = hidePop;
  document.getElementById("annSave").onclick = async () => {
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    const r = await fetch(q("api/annotations"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start, end, text, color: curColor }),
    });
    if (!r.ok) { alert("Запись доступна только владельцу — открой ссылку с ?k=твой_токен"); return; }
    hidePop(); await load();
  };
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) document.getElementById("annSave").click();
    if (e.key === "Escape") hidePop();
  });
}

function showAnnotationPop(a, e) {
  pop.innerHTML = `
    <div class="meta">${fmtTime(a.start, true)} → ${fmtTime(a.end, true)} · ${fmtDur(a.end - a.start)}</div>
    <div class="txt" style="border-left:3px solid ${a.color || "#ff6600"};padding-left:8px">${escapeHtml(a.text)}</div>
    <div class="row">
      <button class="danger" id="annDel">Удалить</button>
      <button id="annClose">Закрыть</button>
    </div>`;
  placePop(evtX(e));
  document.getElementById("annClose").onclick = hidePop;
  document.getElementById("annDel").onclick = async () => {
    await fetch(q(`api/annotations?id=${a.id}`), { method: "DELETE" });
    hidePop(); await load();
  };
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// ----------------------------- панель управления --------------------------- //
function setRange(from, to) {
  state.from = Math.round(from); state.to = Math.round(to);
  document.getElementById("from").value = toLocalInput(state.from);
  document.getElementById("to").value = toLocalInput(state.to);
  load();
}

document.querySelectorAll("[data-range]").forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll("[data-range]").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    if (btn.dataset.range === "all") {
      if (state.statsRange) setRange(state.statsRange[0], state.statsRange[1]);
      else setRange(Date.now() - 86400_000, Date.now());
    } else {
      const span = parseInt(btn.dataset.range, 10);
      setRange(Date.now() - span, Date.now());
    }
  };
});

document.getElementById("apply").onclick = () => {
  const f = fromLocalInput(document.getElementById("from").value);
  const t = fromLocalInput(document.getElementById("to").value);
  if (f != null && t != null && t > f) {
    document.querySelectorAll("[data-range]").forEach(b => b.classList.remove("active"));
    setRange(f, t);
  }
};
document.getElementById("refresh").onclick = load;

function setMode(m) {
  if (state.mode === m) return;
  state.mode = m;
  document.getElementById("modeIdx").classList.toggle("active", m === "idx");
  document.getElementById("modeRaw").classList.toggle("active", m === "raw");
  document.getElementById("modeAn").classList.toggle("active", m === "an");
  load();
}
document.getElementById("modeIdx").onclick = () => setMode("idx");
document.getElementById("modeRaw").onclick = () => setMode("raw");
document.getElementById("modeAn").onclick = () => setMode("an");

const liveCb = document.getElementById("live");
let liveTimer = null;
liveCb.onchange = () => {
  state.live = liveCb.checked;
  if (state.live) {
    const span = state.to - state.from;
    liveTimer = setInterval(() => { setRange(Date.now() - span, Date.now()); loadStats(); }, 2000);
  } else if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
};

window.addEventListener("resize", () => { resize(); draw(); });

// ---------------------------------- старт ---------------------------------- //
hintEl.textContent = "Совет: выдели участок графика мышкой, чтобы подписать, чем ты занимался. Клик по полосе — просмотр/удаление.";
updateLegend();
resize();
setRange(Date.now() - 3600_000, Date.now());
loadStats();
