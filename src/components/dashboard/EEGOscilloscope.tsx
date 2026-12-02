import React, { useEffect, useRef, useState } from 'react';
import { Activity, Waves } from 'lucide-react';
import { simulationEngine } from '../../services/simulationEngine';
import { useFocusStore } from '../../stores/useFocusStore';
import { GlassPanel } from '../glass/GlassPanel';
import { GlassBadge } from '../glass/GlassBadge';

const CHANNELS = [
  { key: 't3', label: 'T3 (левый висок)', color: '#00D2FF' },
  { key: 't4', label: 'T4 (правый висок)', color: '#FF6600' },
  { key: 'o1', label: 'O1 (затылок слева)', color: '#A78BFA' },
  { key: 'o2', label: 'O2 (затылок справа)', color: '#34D399' },
] as const;

export const EEGOscilloscope: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [timeScale, setTimeScale] = useState<number>(2);
  const [uvRange, setUvRange] = useState<number>(150);
  const { settings, deviceStatus, isPaused, telemetry, activeCalibration } = useFocusStore();

  const isSimulator = settings.deviceSource === 'simulator';
  const isExternal = settings.deviceSource === 'external';
  const isStreamActive =
    isSimulator || (settings.deviceSource === 'bluetooth' && deviceStatus.connected);
  const spectrum = telemetry?.spectrum ?? telemetry?.bandPowers;
  const lowBeta = spectrum?.lowBeta;
  const highBeta = spectrum?.highBeta;
  const emgRatio = telemetry?.emgHighBetaRatio;
  const detectedIafHz = activeCalibration?.iafHz ?? telemetry?.iafHz;
  const hasIaf = typeof detectedIafHz === 'number' && Number.isFinite(detectedIafHz);
  const isHighEmg =
    (typeof emgRatio === 'number' && emgRatio > 1.2) ||
    (typeof highBeta === 'number' && highBeta >= 28);

  useEffect(() => {
    let animationFrameId: number;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const render = () => {
      const width = canvas.width;
      const height = canvas.height;
      if (width === 0 || height === 0) {
        animationFrameId = requestAnimationFrame(render);
        return;
      }

      ctx.fillStyle = 'rgba(10, 14, 26, 0.45)';
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.lineWidth = 1;

      const gridSpacingX = width / 10;
      const gridSpacingY = height / 8;

      ctx.beginPath();
      for (let x = 0; x < width; x += gridSpacingX) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let y = 0; y < height; y += gridSpacingY) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();

      const buffer = simulationEngine.getRawBuffer();
      const samplesNeeded = Math.min(buffer.length, Math.round(timeScale * 250));
      const slice = buffer.slice(-samplesNeeded);

      if (slice.length > 1) {
        const channelHeight = height / 4;
        const halfLane = channelHeight / 2 - 6;

        CHANNELS.forEach((ch, index) => {
          const laneTop = channelHeight * index;
          const centerY = laneTop + channelHeight / 2;

          let dcSum = 0;
          for (let i = 0; i < slice.length; i++) {
            dcSum += slice[i].rawChannels[ch.key];
          }
          const dcMean = dcSum / slice.length;

          ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(0, centerY);
          ctx.lineTo(width, centerY);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.strokeStyle = ch.color;
          ctx.lineWidth = 1.8;
          ctx.shadowColor = ch.color;
          ctx.shadowBlur = 6;
          ctx.beginPath();

          const dx = width / (slice.length - 1);
          const toLaneY = (rawUv: number): number => {
            const acUv = rawUv - dcMean;
            const norm = Math.max(-1, Math.min(1, acUv / uvRange));
            return centerY - norm * halfLane;
          };

          for (let i = 0; i < slice.length; i++) {
            const y = toLaneY(slice[i].rawChannels[ch.key]);
            const x = i * dx;

            if (i === 0) {
              ctx.moveTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
          }
          ctx.stroke();
          ctx.shadowBlur = 0;

          const lastPoint = slice[slice.length - 1];
          const lastRawUv = lastPoint.rawChannels[ch.key];
          const lastAcUv = lastRawUv - dcMean;
          const lastY = toLaneY(lastRawUv);
          ctx.fillStyle = ch.color;
          ctx.beginPath();
          ctx.arc(width - 2, lastY, 3, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = 'rgba(241, 245, 249, 0.75)';
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(ch.label, 8, laneTop + 14);

          const hasLargeDc = Math.abs(dcMean) >= 500;
          const readout = hasLargeDc
            ? `${lastAcUv >= 0 ? '+' : ''}${lastAcUv.toFixed(1)} мкВ  (DC ${dcMean >= 0 ? '+' : ''}${(dcMean / 1000).toFixed(1)} мВ)`
            : `${lastAcUv >= 0 ? '+' : ''}${lastAcUv.toFixed(1)} мкВ`;
          ctx.fillStyle = ch.color;
          ctx.font = '11px "JetBrains Mono", monospace';
          const textWidth = ctx.measureText(readout).width;
          ctx.fillText(readout, Math.max(150, width - textWidth - 10), laneTop + 14);
        });
      }

      animationFrameId = requestAnimationFrame(render);
    };

    animationFrameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [timeScale, uvRange]);

  useEffect(() => {
    const handleResize = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = canvas.parentElement?.clientWidth || 700;
        canvas.height = 300;
      }
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return (
    <GlassPanel variant="card" className="p-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3 pb-2 border-b border-white/10">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-cyan-500/20 text-[#00D2FF]">
            <Activity className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">Осциллограф ЭЭГ (4 канала)</h3>
            <p className="text-[11px] text-slate-400">
              {isSimulator
                ? 'Синтетический сигнал 250 Гц (θ / α / Low-β / High-β + модель обрыва 50 Гц)'
                : isExternal
                  ? 'Режим внешнего ПО (UDP/WS) — сырые каналы ЭЭГ не передаются'
                  : 'Сырой сигнал BrainBit 250 Гц (T3, T4, O1, O2)'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {hasIaf && (
            <span
              title="Индивидуальная альфа-частота (IAF): спектральные полосы θ/α/β сдвинуты под ваш пик"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#A78BFA]/15 border border-[#A78BFA]/35 text-[#DDD6FE] text-[11px] font-mono font-semibold"
            >
              <Waves className="w-3 h-3 text-[#A78BFA]" />
              <span>IAF {detectedIafHz.toFixed(1)} Гц</span>
            </span>
          )}

          {isExternal ? (
            <GlassBadge variant="neutral" pulse={false}>
              Внешнее ПО
            </GlassBadge>
          ) : !isStreamActive ? (
            <GlassBadge variant="red" pulse={false}>
              Нет потока BLE
            </GlassBadge>
          ) : isPaused && isSimulator ? (
            <GlassBadge variant="neutral" pulse={false}>
              Пауза
            </GlassBadge>
          ) : isSimulator ? (
            <GlassBadge variant="orange" pulse={true}>
              Сим. 250 Гц
            </GlassBadge>
          ) : (
            <GlassBadge variant="green" pulse={true}>
              ЭЭГ 250 Гц
            </GlassBadge>
          )}

          <div className="flex items-center gap-1 bg-white/5 rounded-lg p-0.5 border border-white/10 text-[11px]">
            {[100, 150, 300, 1000].map((range) => (
              <button
                key={range}
                type="button"
                onClick={() => setUvRange(range)}
                title="Вертикальный масштаб (AC, центрировано по среднему)"
                className={`px-1.5 py-0.5 rounded cursor-pointer ${
                  uvRange === range
                    ? 'bg-white/20 text-white font-medium'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                ±{range} мкВ
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-white/5 rounded-lg p-0.5 border border-white/10 text-[11px]">
            {[1, 2, 4].map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => setTimeScale(sec)}
                title={`Окно развёртки ${sec} с`}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  timeScale === sec
                    ? 'bg-white/20 text-white font-medium'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {sec} с
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="relative w-full h-[300px] bg-slate-950/70 rounded-xl overflow-hidden border border-white/10">
        <canvas ref={canvasRef} className="w-full h-full block" />
        {!isStreamActive && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="px-3 py-1.5 rounded-lg bg-slate-950/80 border border-white/10 text-xs font-mono text-slate-400">
              {isExternal
                ? 'В режиме внешнего ПО (UDP/WS) сырые каналы ЭЭГ не передаются'
                : 'Ожидание потока ЭЭГ от BrainBit…'}
            </span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3 pt-2 text-[11px] text-slate-400 border-t border-white/10">
        {CHANNELS.map((ch) => (
          <div key={ch.key} className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: ch.color }} />
            <span className="truncate">{ch.label}</span>
          </div>
        ))}
      </div>

      {isStreamActive && spectrum && (
        <div className="mt-2.5 pt-2.5 border-t border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-400 font-mono">
            Биполярный спектр (O1−T3 / O2−T4 · ФВЧ 1.5 Гц + 50 Гц):
          </span>
          <div className="flex flex-wrap items-center gap-3 font-mono">
            <span className="text-amber-300">
              θ (4–7 Гц): <strong>{spectrum.theta.toFixed(1)}%</strong>
            </span>
            <span className="text-violet-300">
              α ({hasIaf ? `IAF ${detectedIafHz.toFixed(1)} Гц` : '8–13 Гц'}):{' '}
              <strong>{spectrum.alpha.toFixed(1)}%</strong>
            </span>
            <span className="text-cyan-300">
              Low-β (13–21 Гц): <strong>{(lowBeta ?? spectrum.beta).toFixed(1)}%</strong>
            </span>
            <span
              className={isHighEmg ? 'text-amber-200 font-semibold' : 'text-rose-300/90'}
              title={
                typeof emgRatio === 'number'
                  ? `Высокая бета (мышечная активность висков) · отношение High-β/Low-β: ${emgRatio.toFixed(2)}`
                  : 'Высокая бета (22–30 Гц, мышечная ЭМГ-активность висков)'
              }
            >
              High-β / ЭМГ (22–30 Гц): <strong>{(highBeta ?? 0).toFixed(1)}%</strong>
            </span>
          </div>
        </div>
      )}
    </GlassPanel>
  );
};
