import React from 'react';
import {
  Brain,
  Sliders,
  MousePointerClick,
  Maximize2,
  Zap,
  Play,
  Pause,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import type { ElectrodeSignalQuality, PresetState } from '../../services/eegTypes';
import { GlassPanel } from '../glass/GlassPanel';

export interface FocusBarHUDViewProps {
  mode: 'concentration' | 'relaxation';
  isSimulator: boolean;
  streamActive: boolean;
  contactOk: boolean;
  artifactFrozen: boolean;
  metric: number;
  threshold: number;
  sensors: ElectrodeSignalQuality;
  isPaused: boolean;
  activePreset: PresetState;
  isClickThrough: boolean;
  /** Enables native Tauri window dragging on the HUD header (used on Linux HUD window). */
  dragRegion?: boolean;
  /** Включён ли двусторонний целевой коридор [threshold..upperThreshold]. */
  corridorEnabled?: boolean;
  /** Верхняя граница целевого коридора (15..100%). */
  upperThreshold?: number;
  /** Инверсия реакции: срабатывание при превышении порога / попадании в коридор. */
  invertReaction?: boolean;
  onTogglePause: () => void;
  onOpenDashboard: () => void;
  /** Кнопка настроек показывается только там, где настройки доступны (окно панели). */
  onOpenSettings?: () => void;
  onToggleClickThrough: () => void;
  onSetPreset: (preset: PresetState) => void;
  onInjectArtifact: () => void;
}

const PRESET_BUTTONS = [
  { key: '1', name: 'Фокус', title: 'Глубокий фокус (~92%)', preset: 'high_focus' },
  { key: '2', name: 'Поток', title: 'Рабочий поток (~78%)', preset: 'calm_flow' },
  { key: '3', name: 'Спад', title: 'Спад внимания (~42%)', preset: 'attention_drift' },
  { key: '4', name: 'Морг.', title: 'Инъекция артефакта (моргание / ЭМГ)', preset: 'artifact' },
] as const;

const SENSOR_CHANNELS = ['t3', 't4', 'o1', 'o2'] as const;

/**
 * Плавающий HUD («шкала-столбик»). Чистый презентационный компонент (без импорта стора):
 * рисуется в едином окне оверлея (Windows), в браузерном режиме и внутри `FocusBarHUD` (Linux).
 */
export const FocusBarHUDView = React.forwardRef<HTMLDivElement, FocusBarHUDViewProps>(
  (props, ref) => {
    const {
      mode,
      isSimulator,
      streamActive,
      contactOk,
      artifactFrozen,
      metric,
      threshold,
      sensors,
      isPaused,
      activePreset,
      isClickThrough,
      dragRegion = false,
      corridorEnabled = false,
      upperThreshold = 100,
      invertReaction = false,
    } = props;

    const isConcentration = mode === 'concentration';
    const hasSignal = streamActive && contactOk;
    const clampedLower = Math.max(0, Math.min(95, Math.round(threshold)));
    const clampedUpper = Math.max(clampedLower + 5, Math.min(100, Math.round(upperThreshold)));
    const corridorWidthPct = Math.max(2, clampedUpper - clampedLower);

    const isTriggered = (() => {
      if (!hasSignal) return false;
      if (corridorEnabled) {
        const insideCorridor = metric >= clampedLower && metric <= clampedUpper;
        return invertReaction ? insideCorridor : !insideCorridor;
      }
      return invertReaction ? metric > clampedLower : metric < clampedLower;
    })();

    const statusBadge = (() => {
      if (!streamActive) {
        return {
          text: 'Нет сигнала',
          className: 'text-rose-400',
          icon: <AlertCircle className="w-2.5 h-2.5" />,
        };
      }
      if (!contactOk) {
        return {
          text: 'Нет контакта',
          className: 'text-rose-400',
          icon: <AlertCircle className="w-2.5 h-2.5" />,
        };
      }
      if (artifactFrozen) {
        return {
          text: 'Артефакт',
          className: 'text-amber-400',
          icon: <AlertCircle className="w-2.5 h-2.5" />,
        };
      }
      if (isTriggered) {
        const label = corridorEnabled
          ? invertReaction
            ? 'Внутри коридора'
            : metric > clampedUpper
              ? 'Выше коридора'
              : 'Ниже коридора'
          : invertReaction
            ? 'Выше порога'
            : 'Ниже порога';
        return {
          text: label,
          className: 'text-[#FF9E64]',
          icon: <AlertCircle className="w-2.5 h-2.5" />,
        };
      }
      return {
        text: 'Сигнал ОК',
        className: 'text-emerald-400',
        icon: <CheckCircle2 className="w-2.5 h-2.5" />,
      };
    })();

    return (
      <div
        ref={ref}
        // A standalone native HUD must fit the card, not a transparent shadow
        // gutter: the compositor excludes this window's bounds from our blur.
        className={`fixed ${dragRegion ? 'top-0 right-0' : 'top-5 right-5'} z-50 select-none animate-in fade-in duration-300`}
      >
        <GlassPanel
          variant="primary"
          glow={isTriggered ? 'orange' : 'cyan'}
          className="p-3.5 w-80 shadow-2xl backdrop-blur-2xl border-white/20"
        >
          {/* Top Header */}
          <div
            {...(dragRegion ? { 'data-tauri-drag-region': 'deep' } : {})}
            className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-white/10"
          >
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#FF7A2F] to-[#E65500] flex items-center justify-center shadow-md">
                <Brain className="w-4 h-4 text-white" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold tracking-wide uppercase text-white">
                    FocusGlass
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-500/20 text-[#FF9E64] font-mono font-medium">
                    {isSimulator ? 'СИМУЛЯТОР' : 'BLE'}
                  </span>
                </div>
                <p className="text-[10px] text-slate-400">
                  {isConcentration ? 'Фокус · Бета-ритм' : 'Спокойствие · Альфа-ритм'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1">
              {isSimulator && (
                <button
                  type="button"
                  onClick={props.onTogglePause}
                  title={isPaused ? 'Продолжить симуляцию (Пробел)' : 'Пауза симуляции (Пробел)'}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  {isPaused ? (
                    <Play className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Pause className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={props.onOpenDashboard}
                title="Открыть панель управления (Ctrl+Shift+G)"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
              {props.onOpenSettings && (
                <button
                  type="button"
                  onClick={props.onOpenSettings}
                  title="Настройки"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Live Score Display */}
          <div className="flex items-baseline justify-between mb-1.5 gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[11px] text-slate-300 font-medium truncate">
                {isConcentration ? 'Фокус' : 'Спокойствие'}
              </span>
              <span className={`text-[10px] flex items-center gap-0.5 shrink-0 ${statusBadge.className}`}>
                {statusBadge.icon}
                <span>{statusBadge.text}</span>
              </span>
            </div>
            <div className="flex items-baseline gap-1 shrink-0">
              <span
                className={`text-2xl font-black font-mono tracking-tight ${
                  !hasSignal
                    ? 'text-slate-500'
                    : isTriggered
                      ? 'text-[#FF7A2F]'
                      : 'text-[#34D399]'
                }`}
              >
                {hasSignal ? `${Math.round(metric)}%` : '—'}
              </span>
              <span
                className="text-[11px] text-slate-400 font-mono"
                title={
                  corridorEnabled
                    ? `Целевой коридор: ${clampedLower}–${clampedUpper}%`
                    : `Порог: ${clampedLower}%`
                }
              >
                {corridorEnabled ? `[${clampedLower}–${clampedUpper}%]` : `/ ${clampedLower}%`}
              </span>
            </div>
          </div>

          {/* The Liquid Glass Focus Bar ("Шкала-столбик") */}
          <div className="relative h-6 bg-slate-900/80 rounded-full border border-white/15 p-0.5 shadow-inner overflow-hidden mb-3">
            {/* Green Target Corridor Band [lower..upper] */}
            {corridorEnabled && (
              <div
                className="absolute top-0 bottom-0 z-10 bg-emerald-400/20 border-x border-emerald-300/75 pointer-events-none"
                style={{
                  left: `${clampedLower}%`,
                  width: `${corridorWidthPct}%`,
                }}
                title={`Целевой коридор: ${clampedLower}%–${clampedUpper}%`}
              />
            )}

            {/* Lower Threshold Marker */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-white/80 z-20 shadow-[0_0_8px_white]"
              style={{ left: `${clampedLower}%` }}
              title={corridorEnabled ? `Нижняя граница: ${clampedLower}%` : `Порог: ${clampedLower}%`}
            >
              <div className="w-1.5 h-1.5 bg-white rounded-full -ml-0.5 -mt-0.5 shadow-sm" />
            </div>

            {/* Upper Threshold Marker when corridor active */}
            {corridorEnabled && clampedUpper < 100 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-emerald-300/90 z-20 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                style={{ left: `${clampedUpper}%` }}
                title={`Верхняя граница: ${clampedUpper}%`}
              >
                <div className="w-1.5 h-1.5 bg-emerald-300 rounded-full -ml-0.5 -mt-0.5 shadow-sm" />
              </div>
            )}

            {/* Live Progress Fill */}
            <div
              className={`h-full rounded-full transition-all duration-300 relative overflow-hidden ${
                isTriggered
                  ? 'bg-gradient-to-r from-[#DC2626] via-[#FF7A2F] to-[#FBBF24]'
                  : 'bg-gradient-to-r from-[#0EA5E9] via-[#38BDF8] to-[#34D399]'
              }`}
              style={{ width: `${hasSignal ? Math.max(4, Math.min(100, metric)) : 0}%` }}
            >
              <div className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/35 to-transparent" />
            </div>
          </div>

          {/* Electrode Micro Contact Indicator & Click-Through Button */}
          <div className="flex items-center justify-between text-xs pt-1 gap-2">
            <div className="flex items-center gap-1.5" title="Контакт электродов (T3, T4, O1, O2)">
              <span className="text-[10px] text-slate-400">Датчики:</span>
              {SENSOR_CHANNELS.map((ch) => {
                const ok = streamActive && sensors[ch];
                return (
                  <span
                    key={ch}
                    className={`w-2 h-2 rounded-full border ${
                      ok
                        ? 'bg-emerald-400 border-emerald-300 shadow-[0_0_6px_rgba(52,211,153,0.8)]'
                        : 'bg-rose-500 border-rose-400'
                    }`}
                    title={`${ch.toUpperCase()}: ${ok ? 'Контакт ОК' : 'Нет контакта'}`}
                  />
                );
              })}
            </div>

            <button
              type="button"
              onClick={props.onToggleClickThrough}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-all cursor-pointer ${
                isClickThrough
                  ? 'bg-[#38BDF8]/20 text-[#7DD3FC] border-[#38BDF8]/40 shadow-[0_0_12px_rgba(56,189,248,0.25)]'
                  : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/10'
              }`}
              title="Сквозной клик HUD: клики мыши проходят сквозь мини-панель (возврат по Ctrl+Shift+G или из трея)"
            >
              <MousePointerClick className="w-3 h-3" />
              <span>{isClickThrough ? 'Сквозной клик' : 'Интерактивный'}</span>
            </button>
          </div>

          {/* Quick Simulator Shortcuts Helper */}
          {isSimulator && (
            <div className="mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between text-[10px] text-slate-400 gap-1.5">
              <span className="flex items-center gap-1 shrink-0">
                <Zap className="w-3 h-3 text-amber-400" />
                Пресеты:
              </span>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {PRESET_BUTTONS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    title={p.title}
                    onClick={() => {
                      if (p.preset === 'artifact') {
                        props.onInjectArtifact();
                      } else {
                        props.onSetPreset(p.preset);
                      }
                    }}
                    className={`px-1.5 py-0.5 rounded border text-[10px] transition-colors cursor-pointer ${
                      activePreset === p.preset
                        ? 'bg-[#FF7A2F]/30 text-[#FFB085] border-[#FF7A2F]/50'
                        : 'bg-white/5 hover:bg-white/10 text-slate-400 border-white/10'
                    }`}
                  >
                    <kbd className="font-mono font-bold text-white/90">{p.key}</kbd>:{p.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </GlassPanel>
      </div>
    );
  }
);
FocusBarHUDView.displayName = 'FocusBarHUDView';
