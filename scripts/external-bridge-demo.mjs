#!/usr/bin/env node
/**
 * FocusGlass — демонстрационный эмулятор внешнего ПО (UDP 127.0.0.1:17890, 10 Гц).
 *
 * Отправляет плавный цикл просадки и восстановления фокуса по протоколу Нейротех:
 *   {"lower_bound":50,"upper_bound":100,"current_value":...}
 *
 * Запуск:
 *   node scripts/external-bridge-demo.mjs
 *
 * Необязательные параметры:
 *   --port 17890     Целевой UDP-порт на 127.0.0.1
 *   --lower 50       Нижняя граница целевого коридора (0..100)
 *   --upper 100      Верхняя граница целевого коридора (0..100)
 *   --hz 10          Частота отправки пакетов (Гц)
 *   --invert         Отправлять флаг invert: true
 *   --csv            Отправлять компактный CSV ("lower,upper,current") вместо JSON
 *   --duration 15    Автоматически завершить работу через N секунд (по умолчанию бесконечно)
 */

import dgram from 'node:dgram';

const HOST = '127.0.0.1';

function parseArgs(argv) {
  const opts = {
    port: 17890,
    lower: 50,
    upper: 100,
    hz: 10,
    invert: false,
    csv: false,
    durationSec: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--invert') {
      opts.invert = true;
    } else if (arg === '--csv') {
      opts.csv = true;
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === '--lower' && argv[i + 1]) {
      opts.lower = Number(argv[++i]);
    } else if (arg === '--upper' && argv[i + 1]) {
      opts.upper = Number(argv[++i]);
    } else if (arg === '--hz' && argv[i + 1]) {
      opts.hz = Number(argv[++i]);
    } else if (arg === '--duration' && argv[i + 1]) {
      opts.durationSec = Number(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Использование: node scripts/external-bridge-demo.mjs [параметры]',
          '  --port <1..65535>   UDP-порт на 127.0.0.1 (по умолчанию 17890)',
          '  --lower <0..100>    Нижняя граница коридора (по умолчанию 50)',
          '  --upper <0..100>    Верхняя граница коридора (по умолчанию 100)',
          '  --hz <1..60>        Частота отправки в Гц (по умолчанию 10)',
          '  --invert            Передавать invert: true',
          '  --csv               Отправлять компактный CSV вместо JSON',
          '  --duration <сек>    Остановиться через N секунд',
        ].join('\n')
      );
      process.exit(0);
    }
  }

  opts.port = Number.isInteger(opts.port) && opts.port >= 1 && opts.port <= 65535 ? opts.port : 17890;
  opts.lower = Number.isFinite(opts.lower) ? Math.min(100, Math.max(0, opts.lower)) : 50;
  opts.upper = Number.isFinite(opts.upper) ? Math.min(100, Math.max(0, opts.upper)) : 100;
  if (opts.lower > opts.upper) {
    [opts.lower, opts.upper] = [opts.upper, opts.lower];
  }
  opts.hz = Number.isFinite(opts.hz) ? Math.min(60, Math.max(1, opts.hz)) : 10;
  if (opts.durationSec !== null && (!Number.isFinite(opts.durationSec) || opts.durationSec <= 0)) {
    opts.durationSec = null;
  }
  return opts;
}

/**
 * Плавный 16-секундный цикл:
 *  - 0..4 с   : стабильный фокус (~82%)
 *  - 4..9 с   : плавная просадка ниже порога до ~18% (нарастание затемнения/размытия)
 *  - 9..11 с  : удержание в зоне просадки (~18..22%)
 *  - 11..16 с : плавное восстановление обратно к ~82%
 */
function sampleFocusCycle(elapsedSec) {
  const period = 16.0;
  const phase = elapsedSec % period;
  const high = 82.0;
  const low = 18.0;
  const ripple = Math.sin(elapsedSec * 2.1) * 1.5;

  let base;
  if (phase < 4.0) {
    base = high;
  } else if (phase < 9.0) {
    const t = (phase - 4.0) / 5.0;
    const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
    base = high + (low - high) * smooth;
  } else if (phase < 11.0) {
    base = low;
  } else {
    const t = (phase - 11.0) / 5.0;
    const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
    base = low + (high - low) * smooth;
  }

  return Math.round(Math.min(100, Math.max(0, base + ripple)) * 10) / 10;
}

const config = parseArgs(process.argv.slice(2));
const socket = dgram.createSocket('udp4');
const startedAt = Date.now();
const intervalMs = Math.round(1000 / config.hz);
let sentCount = 0;

console.log(
  `[FocusGlass Bridge Demo] Отправка ${config.csv ? 'CSV' : 'JSON'} на udp://${HOST}:${config.port} ` +
    `(${config.hz} Гц, коридор [${config.lower}..${config.upper}]${config.invert ? ', invert=true' : ''})`
);
console.log('[FocusGlass Bridge Demo] Включите источник «Внешнее ПО (UDP/WS мост)» в FocusGlass. Ctrl+C для выхода.');

const timer = setInterval(() => {
  const elapsedSec = (Date.now() - startedAt) / 1000;
  if (config.durationSec !== null && elapsedSec >= config.durationSec) {
    shutdown();
    return;
  }

  const currentValue = sampleFocusCycle(elapsedSec);
  const payload = config.csv
    ? config.invert
      ? `${config.lower},${config.upper},${currentValue},1`
      : `${config.lower},${config.upper},${currentValue}`
    : JSON.stringify({
        lower_bound: config.lower,
        upper_bound: config.upper,
        current_value: currentValue,
        ...(config.invert ? { invert: true } : {}),
      });

  const buffer = Buffer.from(payload, 'utf8');
  socket.send(buffer, config.port, HOST, (err) => {
    if (err) {
      console.error(`[FocusGlass Bridge Demo] Ошибка отправки UDP: ${err.message}`);
    }
  });

  sentCount += 1;
  if (sentCount === 1 || sentCount % Math.max(1, Math.round(config.hz / 2)) === 0) {
    const inCorridor = currentValue >= config.lower && currentValue <= config.upper;
    const zone = inCorridor ? 'В КОРИДОРЕ' : 'ПРОСАДКА  ';
    console.log(
      `  #${String(sentCount).padStart(4, ' ')} | t=${elapsedSec.toFixed(1).padStart(5, ' ')}s | ` +
        `value=${currentValue.toFixed(1).padStart(5, ' ')}% | [${config.lower}..${config.upper}] | ${zone}`
    );
  }
}, intervalMs);

function shutdown() {
  clearInterval(timer);
  socket.close(() => {
    console.log(`[FocusGlass Bridge Demo] Остановлено. Всего отправлено пакетов: ${sentCount}.`);
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
