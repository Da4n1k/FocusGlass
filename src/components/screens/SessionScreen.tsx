import React, { useState } from 'react';
import {
  Clock,
  AlertTriangle,
  Sun,
  Play,
  ChevronRight,
  ChevronDown,
  Check,
  Activity,
  Sparkles,
  ScanEye,
  PauseCircle,
  ShieldBan,
  Zap,
  SlidersHorizontal,
  Radio,
  Waves,
} from 'lucide-react';
import { useFocusStore } from '../../stores/useFocusStore';
import { DENSE_BLUR_MIN_PX } from '../../services/overlayVisualPolicy';
import { EEGOscilloscope } from '../dashboard/EEGOscilloscope';
import { EEGDumpRecorderCard } from '../dashboard/EEGDumpRecorderCard';

// Exact Figma Mode Switch Icons
const ModeFocusIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none">
    <circle cx="8" cy="8" r="5.625" stroke="currentColor" strokeWidth="1.25" />
    <circle cx="8" cy="8" r="2.75" stroke="currentColor" strokeWidth="1.25" />
    <circle cx="8" cy="8" r="0.75" fill="currentColor" />
  </svg>
);

const ModeCalmIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} viewBox="0 0 18 18" fill="none">
    <path
      d="M8.12 13.75C7.03 13.75 5.97 13.34 5.16 12.6C4.35 11.86 3.85 10.84 3.75 9.75C3.66 8.66 3.98 7.57 4.65 6.7C5.32 5.83 6.29 5.25 7.37 5.06C10.94 4.38 11.87 4.06 13.12 2.5C13.75 3.75 14.37 5.13 14.37 7.5C14.37 10.94 11.37 13.75 8.12 13.75Z"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M2.5 14.38C2.5 12.5 3.69 11 5.69 10.63"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const SIMULATOR_PRESETS = [
  { key: '1', label: 'Фокус 92%', preset: 'high_focus' as const },
  { key: '2', label: 'Поток 78%', preset: 'calm_flow' as const },
  { key: '3', label: 'Спад 42%', preset: 'attention_drift' as const },
  { key: '5', label: 'Медитация 94%', preset: 'meditation' as const },
] as const;

export const SessionScreen: React.FC = () => {
  const {
    settings,
    updateSettings,
    feedbackState,
    sessionStats,
    deviceStatus,
    telemetry,
    activeCalibration,
    networkBridgeStatus,
    dumpStatus,
    isPaused,
    togglePause,
    setViewMode,
    setActiveNav,
    finishSession,
    focusTimeline,
    activePreset,
    setPreset,
    injectArtifact,
  } = useFocusStore();

  const [isEegToolsOpen, setIsEegToolsOpen] = useState(false);

  const isSimulator = settings.deviceSource === 'simulator';
  const isExternal = settings.deviceSource === 'external';
  const isExternalListening = Boolean(
    networkBridgeStatus?.udpActive || networkBridgeStatus?.wsActive
  );
  const isExternalLive =
    isExternal &&
    Boolean(networkBridgeStatus?.lastFrame || (networkBridgeStatus?.packetsReceived ?? 0) > 0);
  const hasSignalData =
    isSimulator ||
    (settings.deviceSource === 'bluetooth' && deviceStatus.connected) ||
    isExternalLive ||
    sessionStats.durationSeconds > 0 ||
    focusTimeline.length > 0;

  const currentMetric = hasSignalData ? Math.round(feedbackState.smoothedMetric) : 0;
  const isConcentration = settings.mode === 'concentration';
  const rawThreshold = settings.threshold;
  const rawUpperThreshold = Math.max(
    rawThreshold + 5,
    Math.min(100, Math.round(settings.upperThreshold ?? 100))
  );
  const effectiveThresholdExact = feedbackState.effectiveThreshold ?? settings.threshold;
  const effectiveThreshold = Math.round(effectiveThresholdExact);
  const effectiveUpperExact =
    feedbackState.effectiveUpperThreshold ?? settings.upperThreshold ?? 100;
  const effectiveUpper = Math.round(effectiveUpperExact);
  const isCorridorActive = Boolean(feedbackState.corridorActive || settings.corridorEnabled);

  const isMetricTriggered = (value: number) => {
    if (isCorridorActive) {
      const inside = value >= effectiveThresholdExact && value <= effectiveUpperExact;
      return settings.invertReaction ? inside : !inside;
    }
    return settings.invertReaction
      ? value > effectiveThresholdExact
      : value < effectiveThresholdExact;
  };

  const isBelowThreshold =
    hasSignalData && feedbackState.isContactOk && isMetricTriggered(feedbackState.smoothedMetric);

  const manualControlEnabled = Boolean(settings.manualControlEnabled);
  const manualMetricValue = Math.max(
    0,
    Math.min(100, Math.round(settings.manualMetricValue ?? 70))
  );

  const activeOverlayMode = settings.overlayMode;
  const maxDimPct = Math.round(settings.dimmingMaxOpacity * 100);
  const overlaySummary =
    activeOverlayMode === 'vignette_blur'
      ? {
          title: 'Виньетка по краям',
          detail: `края до ${settings.blurRadius} px · центр чёткий`,
          icon: <ScanEye className="w-[18px] h-[18px] text-[#38BDF8]" />,
        }
      : activeOverlayMode === 'threshold_blur'
        ? {
            title: 'Блюр по порогу + Пауза',
            detail: `плотный блюр ≥${Math.max(DENSE_BLUR_MIN_PX, settings.blurRadius)} px`,
            icon: <PauseCircle className="w-[18px] h-[18px] text-[#A78BFA]" />,
          }
        : activeOverlayMode === 'distractors'
          ? {
              title: 'Только отвлекающие окна',
              detail:
                settings.blurRadius > 0
                  ? `до ${maxDimPct}% · блюр ${settings.blurRadius} px`
                  : `до ${maxDimPct}% · только затемнение`,
              icon: <ShieldBan className="w-[18px] h-[18px] text-[#22D3EE]" />,
            }
          : {
              title: 'Плавное затемнение',
              detail: `до ${maxDimPct}% · без размытия`,
              icon: <Sun className="w-[18px] h-[18px] text-[#FF7A2F]" />,
            };

  // Format session duration
  const formatTime = (totalSeconds: number) => {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // SVG circular gauge calculations matching Figma
  const gaugeRadius = 90;
  const circumference = 2 * Math.PI * gaugeRadius;
  const strokeDashoffset = circumference - (currentMetric / 100) * circumference;

  // Dynamic threshold needle(s) on circular gauge (uses effectiveThreshold & effectiveUpper)
  // The gauge SVG has className="-rotate-90".
  // Inside this rotated coordinate system, 0 rad (+X) maps to visual 12 o'clock (0%).
  const thresholdAngleRad = (effectiveThresholdExact / 100) * 2 * Math.PI;
  const upperAngleRad = (effectiveUpperExact / 100) * 2 * Math.PI;
  const needleInnerR = 76;
  const needleOuterR = 104;
  const needleX1 = (110 + needleInnerR * Math.cos(thresholdAngleRad)).toFixed(1);
  const needleY1 = (110 + needleInnerR * Math.sin(thresholdAngleRad)).toFixed(1);
  const needleX2 = (110 + needleOuterR * Math.cos(thresholdAngleRad)).toFixed(1);
  const needleY2 = (110 + needleOuterR * Math.sin(thresholdAngleRad)).toFixed(1);
  const upperNeedleX1 = (110 + needleInnerR * Math.cos(upperAngleRad)).toFixed(1);
  const upperNeedleY1 = (110 + needleInnerR * Math.sin(upperAngleRad)).toFixed(1);
  const upperNeedleX2 = (110 + needleOuterR * Math.cos(upperAngleRad)).toFixed(1);
  const upperNeedleY2 = (110 + needleOuterR * Math.sin(upperAngleRad)).toFixed(1);

  // Generate SVG path for 10-minute focus chart
  const chartWidth = 380;
  const chartHeight = 110;
  const paddingX = 10;
  const paddingY = 10;

  const points = focusTimeline.slice(-600);
  const stepX = (chartWidth - paddingX * 2) / Math.max(1, points.length - 1);

  const getCoord = (idx: number, val: number) => {
    const x = paddingX + idx * stepX;
    const y = chartHeight - paddingY - (val / 100) * (chartHeight - paddingY * 2);
    return { x, y };
  };

  const pathD =
    points.length >= 2
      ? points
          .map((p, i) => {
            const { x, y } = getCoord(i, p.focus);
            return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : '';

  const areaD =
    points.length >= 2
      ? `${pathD} L ${(paddingX + (points.length - 1) * stepX).toFixed(1)} ${chartHeight} L ${paddingX} ${chartHeight} Z`
      : '';

  const thresholdY =
    chartHeight - paddingY - (effectiveThresholdExact / 100) * (chartHeight - paddingY * 2);
  const upperThresholdY =
    chartHeight - paddingY - (effectiveUpperExact / 100) * (chartHeight - paddingY * 2);

  const handleThresholdChange = (val: number) => {
    if (settings.corridorEnabled && rawUpperThreshold < val + 5) {
      updateSettings({
        threshold: val,
        upperThreshold: Math.min(100, val + 5),
      });
      return;
    }
    updateSettings({
      threshold: val,
    });
  };

  const spectrum = telemetry?.spectrum ?? telemetry?.bandPowers;
  const lowBetaPct = spectrum?.lowBeta;
  const highBetaPct = spectrum?.highBeta;
  const emgHighBetaRatio = telemetry?.emgHighBetaRatio;
  const detectedIafHz = activeCalibration?.iafHz ?? telemetry?.iafHz;
  const isHighEmg =
    (typeof emgHighBetaRatio === 'number' && emgHighBetaRatio > 1.2) ||
    (typeof highBetaPct === 'number' && highBetaPct >= 28);

  return (
    <div className="pt-7 px-8 pb-6 min-h-full flex flex-col justify-between gap-5 animate-in fade-in duration-200">
      <div className="space-y-5">
        {/* Screen Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-bold tracking-tight text-[#EEF1F8]">Сессия</h1>
            <p className="text-[13px] text-[#A3ACC2] mt-1">
              Работайте как обычно — FocusGlass подскажет, когда внимание снизится.
            </p>
          </div>

          {/* Mode Selector Segmented Pill */}
          <div className="h-[46px] p-1 rounded-xl bg-[#131A2A] border border-white/[0.07] flex items-center self-start sm:self-auto">
            <button
              type="button"
              onClick={() => updateSettings({ mode: 'concentration' })}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-[9px] text-[13px] font-semibold transition-all cursor-pointer ${
                isConcentration
                  ? 'bg-[#FF7A2F] text-[#1A0E06] shadow-[0_0_12px_rgba(255,122,47,0.35)]'
                  : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
              }`}
            >
              <ModeFocusIcon
                className={`w-3.5 h-3.5 shrink-0 ${
                  isConcentration ? 'text-[#1A0E06]' : 'text-[#A3ACC2]'
                }`}
              />
              <span className="leading-none">Фокус</span>
            </button>
            <button
              type="button"
              onClick={() => updateSettings({ mode: 'relaxation' })}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-[9px] text-[13px] font-medium transition-all cursor-pointer ${
                !isConcentration
                  ? 'bg-[#FF7A2F] text-[#1A0E06] shadow-[0_0_12px_rgba(255,122,47,0.35)]'
                  : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
              }`}
            >
              <ModeCalmIcon
                className={`w-4 h-4 shrink-0 ${
                  !isConcentration ? 'text-[#1A0E06]' : 'text-[#A3ACC2]'
                }`}
              />
              <span className="leading-none">Спокойствие</span>
            </button>
          </div>
        </div>

        {/* Main Grid: Left Primary Card + Right Control Cards */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Large Card: Circular Focus Gauge + 10-Minute Trend */}
          <div className="lg:col-span-8 p-6 rounded-[20px] bg-[#131A2A] border border-white/[0.06] flex flex-col md:flex-row items-center gap-7 justify-between shadow-xl relative overflow-hidden">
            {/* Subtle ambient back-glow */}
            <div className="absolute top-0 left-1/4 w-48 h-48 bg-[#FF7A2F]/5 rounded-full blur-3xl pointer-events-none" />

            {/* Left: Circular Focus Gauge */}
            <div className="flex flex-col items-center shrink-0 w-full md:w-auto">
              <div className="relative w-[204px] h-[204px] flex items-center justify-center">
                <svg className="w-full h-full -rotate-90 overflow-visible" viewBox="0 0 220 220">
                  {/* Background track circle */}
                  <circle
                    cx="110"
                    cy="110"
                    r={gaugeRadius}
                    stroke="white"
                    strokeOpacity="0.07"
                    strokeWidth="15"
                    fill="none"
                  />
                  {/* Progress arc */}
                  <circle
                    cx="110"
                    cy="110"
                    r={gaugeRadius}
                    stroke={isConcentration ? '#FF7A2F' : '#34D399'}
                    strokeWidth="15"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    strokeLinecap="round"
                    fill="none"
                    style={{ transition: 'stroke-dashoffset 300ms ease-out' }}
                  />

                  {/* White indicator needle tick dynamically placed at effective threshold */}
                  <line
                    x1={needleX1}
                    y1={needleY1}
                    x2={needleX2}
                    y2={needleY2}
                    stroke="#EEF1F8"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    style={{ transition: 'all 150ms ease-out' }}
                  />

                  {/* Emerald upper corridor indicator needle */}
                  {isCorridorActive && (
                    <line
                      x1={upperNeedleX1}
                      y1={upperNeedleY1}
                      x2={upperNeedleX2}
                      y2={upperNeedleY2}
                      stroke="#34D399"
                      strokeWidth="3.2"
                      strokeLinecap="round"
                      style={{ transition: 'all 150ms ease-out' }}
                    />
                  )}
                </svg>

                {/* Centered Metric Text */}
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center select-none pointer-events-none">
                  <span className="text-[52px] font-bold tracking-tight text-[#EEF1F8] font-mono leading-none">
                    {currentMetric}
                    <span className="text-[26px] font-bold text-[#EEF1F8] ml-0.5">%</span>
                  </span>
                  <span className="text-[13px] text-[#A3ACC2] lowercase tracking-normal font-medium mt-1">
                    {isConcentration ? 'фокус' : 'спокойствие'}
                  </span>
                </div>
              </div>

              {/* Status Pill Badge + Corridor Badge */}
              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5">
                {!hasSignalData ? (
                  <div className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-[#A3ACC2] text-[13px] font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#6E7891]" />
                    <span>
                      {isExternal
                        ? 'Ожидание пакетов UDP/WS'
                        : 'Ожидание сигнала BrainBit'}
                    </span>
                  </div>
                ) : !feedbackState.isContactOk ? (
                  <div className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#F87171]/12 border border-[#F87171]/25 text-[#FCA5A5] text-[13px] font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#F87171] animate-pulse" />
                    <span>Нет контакта электродов</span>
                  </div>
                ) : isBelowThreshold ? (
                  <div className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#FBBF24]/12 border border-[#FBBF24]/20 text-[#FBBF24] text-[13px] font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#FBBF24] animate-pulse" />
                    <span>
                      {isCorridorActive
                        ? settings.invertReaction
                          ? 'Внутри коридора (реакция)'
                          : feedbackState.smoothedMetric > effectiveUpperExact
                            ? 'Выше целевого коридора'
                            : 'Ниже целевого коридора'
                        : settings.invertReaction
                          ? isConcentration
                            ? 'Фокус выше порога'
                            : 'Спокойствие выше порога'
                          : isConcentration
                            ? 'Фокус ниже порога'
                            : 'Спокойствие ниже порога'}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#34D399]/12 border border-[#34D399]/20 text-[#6EE7B7] text-[13px] font-medium">
                    <Check className="w-3.5 h-3.5 text-[#34D399]" />
                    <span>
                      {isCorridorActive
                        ? settings.invertReaction
                          ? 'Вне коридора (норма)'
                          : 'В целевом коридоре'
                        : isConcentration
                          ? 'Внимание в норме'
                          : 'Спокойствие в норме'}
                    </span>
                  </div>
                )}

                {isCorridorActive && (
                  <div className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#34D399]/10 border border-[#34D399]/30 text-[#6EE7B7] text-[11px] font-mono font-semibold">
                    <span>
                      [{effectiveThreshold}% — {effectiveUpper}%]
                    </span>
                  </div>
                )}

                {hasSignalData && feedbackState.isContactOk && feedbackState.isArtifactFrozen && (
                  <div className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FF7A2F]/15 border border-[#FF7A2F]/30 text-[#FFB085] text-[11px] font-medium">
                    <Zap className="w-3 h-3" />
                    <span>Артефакт</span>
                  </div>
                )}
              </div>
            </div>

            {/* Right: 10-Minute Line Chart */}
            <div className="flex-1 w-full flex flex-col justify-start self-stretch pt-1">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h3 className="text-[15px] font-semibold text-[#EEF1F8]">
                    {isConcentration ? 'Фокус за последние 10 минут' : 'Релаксация за 10 минут'}
                  </h3>
                  <p className="text-[12px] text-[#A3ACC2] mt-0.5">
                    {isCorridorActive
                      ? `целевой коридор [${effectiveThreshold}% — ${effectiveUpper}%]`
                      : `пунктир — ваш порог ${effectiveThreshold}%`}
                    {activeCalibration ? ' (калибр.)' : ''}
                  </p>
                </div>
                <span className="px-2.5 py-0.5 text-xs font-medium rounded-full bg-white/[0.06] text-[#C9D1E3]">
                  10 мин
                </span>
              </div>

              {/* Chart Area */}
              <div className="relative h-[125px] w-full my-1">
                <svg
                  className="w-full h-full overflow-visible"
                  viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                  preserveAspectRatio="none"
                >
                  <defs>
                    <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor={isConcentration ? '#FF7A2F' : '#34D399'}
                        stopOpacity="0.25"
                      />
                      <stop
                        offset="100%"
                        stopColor={isConcentration ? '#FF7A2F' : '#34D399'}
                        stopOpacity="0.00"
                      />
                    </linearGradient>
                  </defs>

                  {/* Horizontal grid lines at 75%, 50%, and 25% */}
                  <line
                    x1={paddingX}
                    y1={32.5}
                    x2={chartWidth - paddingX}
                    y2={32.5}
                    stroke="white"
                    strokeOpacity="0.05"
                  />
                  <line
                    x1={paddingX}
                    y1={55.0}
                    x2={chartWidth - paddingX}
                    y2={55.0}
                    stroke="white"
                    strokeOpacity="0.05"
                  />
                  <line
                    x1={paddingX}
                    y1={77.5}
                    x2={chartWidth - paddingX}
                    y2={77.5}
                    stroke="white"
                    strokeOpacity="0.05"
                  />

                  {/* Translucent Emerald Target Corridor Band [lower..upper] */}
                  {isCorridorActive && (
                    <>
                      <rect
                        x={paddingX}
                        y={Math.min(thresholdY, upperThresholdY)}
                        width={chartWidth - paddingX * 2}
                        height={Math.max(1, Math.abs(thresholdY - upperThresholdY))}
                        fill="#34D399"
                        fillOpacity="0.12"
                      />
                      <line
                        x1={paddingX}
                        y1={upperThresholdY}
                        x2={chartWidth - paddingX}
                        y2={upperThresholdY}
                        stroke="#34D399"
                        strokeWidth="1.2"
                        strokeDasharray="5 5"
                        strokeOpacity="0.7"
                      />
                    </>
                  )}

                  {/* Effective Lower Threshold line */}
                  <line
                    x1={paddingX}
                    y1={thresholdY}
                    x2={chartWidth - paddingX}
                    y2={thresholdY}
                    stroke="#EEF1F8"
                    strokeWidth="1.2"
                    strokeDasharray="5 5"
                    strokeOpacity="0.55"
                  />

                  {points.length >= 2 && (
                    <>
                      {/* Filled area */}
                      <path d={areaD} fill="url(#chartGradient)" />

                      {/* Smooth stroke line */}
                      <path
                        d={pathD}
                        fill="none"
                        stroke={isConcentration ? '#FF7A2F' : '#34D399'}
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />

                      {/* Dip markers compared against effectiveThreshold */}
                      {points.map((p, i) => {
                        if (!isMetricTriggered(p.focus)) return null;
                        const { x, y } = getCoord(i, p.focus);
                        return (
                          <circle
                            key={i}
                            cx={x}
                            cy={y}
                            r="4"
                            fill="#0B0F1A"
                            stroke="#FBBF24"
                            strokeWidth="2"
                          />
                        );
                      })}
                    </>
                  )}
                  {points.length === 1 && (
                    <circle
                      cx={getCoord(0, points[0].focus).x}
                      cy={getCoord(0, points[0].focus).y}
                      r="4"
                      fill="#0B0F1A"
                      stroke={
                        isMetricTriggered(points[0].focus)
                          ? '#FBBF24'
                          : isConcentration
                            ? '#FF7A2F'
                            : '#34D399'
                      }
                      strokeWidth="2.5"
                    />
                  )}
                </svg>
                {points.length === 0 && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="text-[12px] text-[#6E7891]">
                      {hasSignalData
                        ? 'Сбор первых точек тренда…'
                        : isExternal
                          ? 'Ожидание данных внешнего ПО (UDP/WS)…'
                          : 'Ожидание данных с обруча BrainBit…'}
                    </span>
                  </div>
                )}
              </div>

              {/* Labels snuggly underneath chart */}
              <div className="flex items-center justify-between text-[11px] text-[#A3ACC2] mt-1.5">
                <span>10 мин назад</span>
                <span>сейчас</span>
              </div>
            </div>
          </div>

          {/* Right Stack: Threshold Slider + Notification Mode */}
          <div className="lg:col-span-4 flex flex-col justify-between p-[22px] rounded-[20px] bg-[#131A2A] border border-white/[0.06] shadow-xl">
            {/* Threshold / Corridor Section */}
            <div>
              <h3 className="text-base font-semibold text-[#EEF1F8]">
                {isCorridorActive ? 'Целевой коридор' : 'Порог срабатывания'}
              </h3>
              <div className="flex items-center justify-between gap-2 mt-2.5">
                <span className="text-[13px] text-[#A3ACC2]">
                  {isCorridorActive
                    ? settings.invertReaction
                      ? 'Внутри коридора экран реагирует'
                      : 'Вне коридора экран тускнеет'
                    : settings.invertReaction
                      ? 'Выше порога экран реагирует'
                      : 'Ниже порога экран тускнеет'}
                </span>
                <div className="flex items-baseline gap-1.5 shrink-0">
                  <span className="text-lg font-bold text-[#EEF1F8] tabular-nums">
                    {isCorridorActive
                      ? `${effectiveThreshold}–${effectiveUpper}%`
                      : `${effectiveThreshold}%`}
                  </span>
                  {activeCalibration && !isCorridorActive && effectiveThreshold !== rawThreshold && (
                    <span className="text-[11px] font-mono text-[#6E7891]">
                      (исх. {rawThreshold}%)
                    </span>
                  )}
                </div>
              </div>

              <div className="my-3.5 space-y-2.5">
                <div>
                  {isCorridorActive && (
                    <div className="flex justify-between text-[11px] text-[#A3ACC2] mb-1">
                      <span>Нижняя граница</span>
                      <span className="font-mono text-[#EEF1F8]">{rawThreshold}%</span>
                    </div>
                  )}
                  <input
                    type="range"
                    min="10"
                    max="95"
                    value={rawThreshold}
                    onChange={(e) => handleThresholdChange(Number(e.target.value))}
                    aria-label={isCorridorActive ? 'Нижняя граница коридора' : 'Порог срабатывания'}
                    className="w-full figma-slider cursor-pointer"
                    style={{
                      background: `linear-gradient(to right, #FF7A2F 0%, #FF7A2F ${((rawThreshold - 10) / (95 - 10)) * 100}%, #232C42 ${((rawThreshold - 10) / (95 - 10)) * 100}%, #232C42 100%)`,
                    }}
                  />
                  {!isCorridorActive && (
                    <div className="flex justify-between text-[12px] text-[#A3ACC2] mt-1 font-medium">
                      <span>мягче</span>
                      <span>строже</span>
                    </div>
                  )}
                </div>

                {settings.corridorEnabled && (
                  <div>
                    <div className="flex justify-between text-[11px] text-[#A3ACC2] mb-1">
                      <span>Верхняя граница</span>
                      <span className="font-mono text-[#34D399]">{rawUpperThreshold}%</span>
                    </div>
                    <input
                      type="range"
                      min={Math.min(100, rawThreshold + 5)}
                      max={100}
                      value={rawUpperThreshold}
                      onChange={(e) =>
                        updateSettings({ upperThreshold: Number(e.target.value) })
                      }
                      aria-label="Верхняя граница коридора"
                      className="w-full figma-slider cursor-pointer"
                      style={{
                        background: `linear-gradient(to right, #34D399 0%, #34D399 ${
                          100 - Math.min(100, rawThreshold + 5) <= 0
                            ? 100
                            : ((rawUpperThreshold - Math.min(100, rawThreshold + 5)) /
                                (100 - Math.min(100, rawThreshold + 5))) *
                              100
                        }%, #232C42 ${
                          100 - Math.min(100, rawThreshold + 5) <= 0
                            ? 100
                            : ((rawUpperThreshold - Math.min(100, rawThreshold + 5)) /
                                (100 - Math.min(100, rawThreshold + 5))) *
                              100
                        }%, #232C42 100%)`,
                      }}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Feedback Mode Quick-Card */}
            <div className="pt-2">
              <h3 className="text-base font-semibold text-[#EEF1F8]">Как подсказывать</h3>

              <button
                type="button"
                onClick={() => setActiveNav('settings')}
                className="w-full text-left mt-3 p-3.5 rounded-[14px] bg-[#1A2236] border border-transparent hover:border-white/10 transition-all cursor-pointer flex items-start gap-3 group"
              >
                <div className="pt-0.5 shrink-0">{overlaySummary.icon}</div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-[#EEF1F8] group-hover:text-[#FF7A2F] transition-colors">
                    {overlaySummary.title}
                  </div>
                  <div className="text-[12.5px] text-[#A3ACC2] mt-0.5 truncate">
                    {overlaySummary.detail} · настройки
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#A3ACC2] group-hover:text-white transition-colors shrink-0 mt-0.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Compact Simulator Presets + Manual 0..100 Control Bar (Simulator mode only) */}
        {isSimulator && (
          <div className="px-4 py-3 rounded-[16px] bg-[#131A2A] border border-white/[0.06] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="text-[12.5px] font-medium text-[#A3ACC2] flex items-center gap-1.5 shrink-0">
                <Sparkles className="w-3.5 h-3.5 text-[#FF7A2F]" />
                <span>Пресеты симулятора:</span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {SIMULATOR_PRESETS.slice(0, 3).map((p) => {
                  const isSelected = !manualControlEnabled && activePreset === p.preset;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => {
                        if (manualControlEnabled) {
                          updateSettings({ manualControlEnabled: false });
                        }
                        setPreset(p.preset);
                      }}
                      className={`h-[30px] px-2.5 rounded-[9px] text-[12px] font-medium border transition-all cursor-pointer flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-[#FF7A2F]/20 text-[#FFB085] border-[#FF7A2F]/50 shadow-[0_0_10px_rgba(255,122,47,0.2)]'
                          : 'bg-[#1A2236] hover:bg-[#232D46] text-[#C9D1E3] border-white/[0.07]'
                      }`}
                    >
                      <kbd className="font-mono text-[11px] text-[#A3ACC2]">{p.key}</kbd>
                      <span>{p.label}</span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={injectArtifact}
                  title="Инъекция кратковременного ЭМГ/моргательного артефакта (~240 мс)"
                  className="h-[30px] px-2.5 rounded-[9px] text-[12px] font-medium border bg-[#FBBF24]/[0.1] hover:bg-[#FBBF24]/[0.18] text-[#FDE68A] border-[#FBBF24]/25 transition-all cursor-pointer flex items-center gap-1.5"
                >
                  <kbd className="font-mono text-[11px] text-[#FBBF24]">4</kbd>
                  <span>Артефакт</span>
                </button>

                {SIMULATOR_PRESETS.slice(3).map((p) => {
                  const isSelected = !manualControlEnabled && activePreset === p.preset;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => {
                        if (manualControlEnabled) {
                          updateSettings({ manualControlEnabled: false });
                        }
                        setPreset(p.preset);
                      }}
                      className={`h-[30px] px-2.5 rounded-[9px] text-[12px] font-medium border transition-all cursor-pointer flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-[#34D399]/20 text-[#6EE7B7] border-[#34D399]/50 shadow-[0_0_10px_rgba(52,211,153,0.2)]'
                          : 'bg-[#1A2236] hover:bg-[#232D46] text-[#C9D1E3] border-white/[0.07]'
                      }`}
                    >
                      <kbd className="font-mono text-[11px] text-[#A3ACC2]">{p.key}</kbd>
                      <span>{p.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Continuous Manual 0..100 Slider for Smooth Demo Testing */}
            <div className="pt-2.5 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={manualControlEnabled}
                  aria-label="Ручной регулятор (0..100)"
                  onClick={() =>
                    updateSettings({ manualControlEnabled: !manualControlEnabled })
                  }
                  className={`w-[38px] h-[22px] rounded-full transition-colors relative shrink-0 cursor-pointer ${
                    manualControlEnabled ? 'bg-[#FF7A2F]' : 'bg-[#2A3350]'
                  }`}
                >
                  <span
                    className={`block w-[16px] h-[16px] rounded-full transition-all duration-200 absolute top-[3px] ${
                      manualControlEnabled ? 'left-[19px] bg-white' : 'left-[3px] bg-[#C9D1E3]'
                    }`}
                  />
                </button>
                <span className="text-[12.5px] font-medium text-[#EEF1F8] flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Ручной регулятор (0..100)</span>
                </span>
                <span className="hidden md:inline text-[11px] text-[#6E7891]">
                  плавный тест затемнения, блюра и коридора без обруча
                </span>
              </div>

              <div className="flex items-center gap-3 flex-1 sm:flex-none min-w-[200px]">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={manualMetricValue}
                  onChange={(e) =>
                    updateSettings({
                      manualControlEnabled: true,
                      manualMetricValue: Number(e.target.value),
                    })
                  }
                  aria-label="Значение ручного регулятора"
                  className="figma-slider flex-1 sm:w-[210px] cursor-pointer"
                  style={{
                    background: `linear-gradient(to right, ${
                      manualControlEnabled ? '#38BDF8' : '#6E7891'
                    } 0%, ${
                      manualControlEnabled ? '#38BDF8' : '#6E7891'
                    } ${manualMetricValue}%, #232C42 ${manualMetricValue}%, #232C42 100%)`,
                  }}
                />
                <span
                  className={`text-[13px] font-mono font-bold tabular-nums w-11 text-right ${
                    manualControlEnabled ? 'text-[#38BDF8]' : 'text-[#6E7891]'
                  }`}
                >
                  {manualMetricValue}%
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Compact External Network Bridge Live Badge (External mode only) */}
        {isExternal && (
          <div className="px-4 py-2.5 rounded-[16px] bg-[#131A2A] border border-[#38BDF8]/25 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#EEF1F8]">
                <Radio
                  className={`w-3.5 h-3.5 ${
                    isExternalListening ? 'text-[#34D399]' : 'text-[#6E7891]'
                  }`}
                />
                <span>Внешнее ПО · UDP/WS</span>
              </span>
              <span
                className={`px-2 py-0.5 rounded-full font-mono text-[11px] ${
                  isExternalListening
                    ? 'bg-[#34D399]/15 text-[#6EE7B7]'
                    : 'bg-white/[0.06] text-[#A3ACC2]'
                }`}
              >
                {isExternalListening
                  ? `UDP:${networkBridgeStatus?.udpPort ?? 17890} / WS:${networkBridgeStatus?.wsPort ?? 17891}`
                  : 'мост выключен'}
              </span>
              {networkBridgeStatus?.lastFrame ? (
                <span className="px-2 py-0.5 rounded-lg bg-[#0E1322] border border-white/[0.07] font-mono text-[11px] text-[#C9D1E3]">
                  коридор [{Math.round(networkBridgeStatus.lastFrame.lowerBound)}%–
                  {Math.round(networkBridgeStatus.lastFrame.upperBound)}%] · тек.{' '}
                  <strong className="text-[#34D399]">
                    {networkBridgeStatus.lastFrame.currentValue.toFixed(0)}%
                  </strong>
                </span>
              ) : (
                <span className="text-[11px] text-[#6E7891]">ожидание пакетов…</span>
              )}
              <span className="font-mono text-[11px] text-[#A3ACC2]">
                Пакетов:{' '}
                <strong className="text-[#EEF1F8]">
                  {(networkBridgeStatus?.packetsReceived ?? 0).toLocaleString('ru-RU')}
                </strong>
              </span>
            </div>

            <button
              type="button"
              onClick={() => setActiveNav('device')}
              className="px-2.5 py-1 rounded-lg bg-[#1A2236] hover:bg-[#232D46] border border-white/[0.08] text-[11.5px] font-medium text-[#BAE6FD] transition-colors cursor-pointer"
            >
              Настроить мост
            </button>
          </div>
        )}

        {/* 4 Metric Cards Row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {/* Duration */}
          <div className="h-[76px] px-[18px] py-3.5 rounded-[18px] bg-[#131A2A] border border-white/[0.06] flex items-center gap-3.5 shadow-md">
            <div className="p-2 rounded-xl bg-[#1A2236] text-[#A3ACC2]">
              <Clock className="w-[18px] h-[18px] text-[#A3ACC2]" />
            </div>
            <div>
              <div className="text-[13px] text-[#A3ACC2]">Длительность</div>
              <div className="text-[22px] font-bold text-[#EEF1F8] font-mono leading-tight">
                {formatTime(sessionStats.durationSeconds)}
              </div>
            </div>
          </div>

          {/* Time In Focus */}
          <div className="h-[76px] px-[18px] py-3.5 rounded-[18px] bg-[#131A2A] border border-white/[0.06] flex items-center gap-3.5 shadow-md">
            <div className="p-2 rounded-xl bg-[#1A2236]">
              <svg className="w-[18px] h-[18px]" viewBox="0 0 18 18" fill="none">
                <circle cx="9" cy="9" r="6.75" stroke="#FF7A2F" strokeWidth="1.35" />
                <circle cx="9" cy="9" r="3" stroke="#FF7A2F" strokeWidth="1.35" />
                <circle cx="9" cy="9" r="0.8" fill="#FF7A2F" />
              </svg>
            </div>
            <div>
              <div className="text-[13px] text-[#A3ACC2]">Время в фокусе</div>
              <div className="text-[22px] font-bold text-[#EEF1F8] font-mono leading-tight">
                {sessionStats.durationSeconds > 0
                  ? Math.round(
                      (sessionStats.timeInFocusSeconds / sessionStats.durationSeconds) * 100
                    )
                  : 0}
                %
              </div>
            </div>
          </div>

          {/* Distractions */}
          <div className="h-[76px] px-[18px] py-3.5 rounded-[18px] bg-[#131A2A] border border-white/[0.06] flex items-center gap-3.5 shadow-md">
            <div className="p-2 rounded-xl bg-[#1A2236] text-[#FBBF24]">
              <AlertTriangle className="w-[18px] h-[18px] text-[#FBBF24]" />
            </div>
            <div>
              <div className="text-[13px] text-[#A3ACC2]">Отвлечения</div>
              <div className="text-[22px] font-bold text-[#EEF1F8] font-mono leading-tight">
                {sessionStats.distractionEventsCount}
              </div>
            </div>
          </div>

          {/* Average Focus */}
          <div className="h-[76px] px-[18px] py-3.5 rounded-[18px] bg-[#131A2A] border border-white/[0.06] flex items-center gap-3.5 shadow-md">
            <div className="p-2 rounded-xl bg-[#1A2236] text-[#A3ACC2]">
              <svg className="w-[18px] h-[18px]" viewBox="0 0 18 18" fill="none">
                <path
                  d="M3 3V15H15"
                  stroke="#A3ACC2"
                  strokeWidth="1.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M6 12L9 9L11.25 11.25L15 6"
                  stroke="#A3ACC2"
                  strokeWidth="1.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div>
              <div className="text-[13px] text-[#A3ACC2]">Средний фокус</div>
              <div className="text-[22px] font-bold text-[#EEF1F8] font-mono leading-tight">
                {sessionStats.durationSeconds > 0
                  ? Math.round(sessionStats.averageFocusScore)
                  : 0}
                %
              </div>
            </div>
          </div>
        </div>

        {/* Collapsible EEG Oscilloscope (60 FPS 4-ch + spectrum) & 250 Hz CSV Dump Recorder */}
        <div className="rounded-[20px] bg-[#131A2A] border border-white/[0.06] overflow-hidden">
          <button
            type="button"
            aria-expanded={isEegToolsOpen}
            onClick={() => setIsEegToolsOpen((open) => !open)}
            className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 rounded-xl bg-[#1A2236] text-[#38BDF8] shrink-0">
                <Activity className="w-[18px] h-[18px]" />
              </div>
              <div className="min-w-0">
                <div className="text-[14.5px] font-semibold text-[#EEF1F8]">
                  ЭЭГ-монитор и запись дампа (250 Гц)
                </div>
                <div className="text-[12px] text-[#A3ACC2] mt-0.5 truncate">
                  Осциллограф 4 каналов (60 FPS, θ / α / Low-β / High-β ЭМГ) и запись CSV-дампа
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {dumpStatus.recording && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F87171]/15 border border-[#F87171]/35 text-[#FCA5A5] text-[11px] font-mono font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#F87171] animate-pulse" />
                  ЗАПИСЬ · {formatTime(dumpStatus.durationSeconds)}
                </span>
              )}
              {typeof detectedIafHz === 'number' && Number.isFinite(detectedIafHz) && (
                <span
                  title="Индивидуальная альфа-частота (IAF)"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#A78BFA]/15 border border-[#A78BFA]/30 text-[#DDD6FE] text-[11px] font-mono font-semibold"
                >
                  <Waves className="w-3 h-3 text-[#A78BFA]" />
                  <span>IAF {detectedIafHz.toFixed(1)} Гц</span>
                </span>
              )}
              {hasSignalData && (typeof highBetaPct === 'number' || typeof emgHighBetaRatio === 'number') && (
                <span
                  title="High-β (22–30 Гц, мышечная ЭМГ-активность висков) отделена от когнитивной Low-β (13–21 Гц)"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-mono font-semibold ${
                    isHighEmg
                      ? 'bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FDE68A]'
                      : 'bg-[#0B0F1A]/80 border-white/[0.08] text-[#C9D1E3]'
                  }`}
                >
                  <span>High-β ЭМГ</span>
                  {typeof highBetaPct === 'number' && <span>{highBetaPct.toFixed(0)}%</span>}
                </span>
              )}
              {hasSignalData && spectrum && (
                <span className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#0B0F1A]/80 border border-white/[0.07] text-[11px] font-mono text-[#A3ACC2]">
                  <span className="text-[#FBBF24]">θ {spectrum.theta.toFixed(0)}%</span>
                  <span className="text-[#A78BFA]">α {spectrum.alpha.toFixed(0)}%</span>
                  <span className="text-[#38BDF8]">
                    {typeof lowBetaPct === 'number'
                      ? `Low-β ${lowBetaPct.toFixed(0)}%`
                      : `β ${spectrum.beta.toFixed(0)}%`}
                  </span>
                </span>
              )}
              <ChevronDown
                className={`w-4 h-4 text-[#A3ACC2] transition-transform duration-200 ${
                  isEegToolsOpen ? 'rotate-180 text-[#EEF1F8]' : ''
                }`}
              />
            </div>
          </button>

          {isEegToolsOpen && (
            <div className="px-5 pb-5 pt-3 border-t border-white/[0.06] space-y-4">
              <EEGOscilloscope />
              <EEGDumpRecorderCard />
            </div>
          )}
        </div>
      </div>

      {/* Bottom Session Action Ribbon - Docked at the bottom with top border line */}
      <div className="mt-auto pt-4 border-t border-white/[0.06] flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 w-full sm:w-auto">
          {/* Пауза */}
          <button
            type="button"
            onClick={togglePause}
            className="flex-1 sm:flex-none h-[44px] px-[18px] rounded-xl bg-[#1F2840] hover:bg-[#283556] border border-white/[0.08] text-[15px] font-semibold text-[#EEF1F8] flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {isPaused ? (
              <Play className="w-4 h-4 text-[#34D399]" />
            ) : (
              <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none">
                <path
                  d="M5.5 3.5V12.5M10.5 3.5V12.5"
                  stroke="#EEF1F8"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
            <span>{isPaused ? 'Продолжить' : 'Пауза'}</span>
          </button>

          {/* Завершить сессию */}
          <button
            type="button"
            onClick={finishSession}
            className="flex-1 sm:flex-none h-[44px] px-[18px] rounded-xl bg-[#F87171]/[0.08] hover:bg-[#F87171]/[0.15] border border-[#F87171]/25 text-[15px] font-semibold text-[#FCA5A5] flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 14 14" fill="none">
              <rect
                x="2"
                y="2"
                width="10"
                height="10"
                rx="1.5"
                stroke="#FCA5A5"
                strokeWidth="1.35"
              />
            </svg>
            <span>Завершить сессию</span>
          </button>
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
          <span className="h-[27px] px-2 py-0.5 rounded-lg border border-white/10 text-[12px] font-mono text-[#6E7891] flex items-center">
            Ctrl + Shift + F
          </span>
          <button
            type="button"
            onClick={() => setViewMode('hud')}
            className="w-full sm:w-auto h-[44px] px-[18px] rounded-xl bg-[#FF7A2F] hover:bg-[#FF8D4D] text-[#1A0E06] text-[15px] font-semibold flex items-center justify-center gap-2 shadow-[0_4px_16px_rgba(255,122,47,0.35)] transition-all cursor-pointer"
          >
            {/* Inward shrink/collapse icon from Figma */}
            <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none">
              <path
                d="M10 13V9.5H13.5M10 9.5L14 13.5M6 3V6.5H2.5M6 6.5L2 2.5"
                stroke="#1A0E06"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>Свернуть в мини-панель</span>
          </button>
        </div>
      </div>
    </div>
  );
};
