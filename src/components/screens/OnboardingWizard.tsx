import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Bluetooth,
  Play,
  RotateCw,
  Check,
  ChevronRight,
  ChevronLeft,
  User,
  Eye,
  VolumeX,
  Zap,
  Leaf,
  Info,
  Flame,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
  Activity,
  Loader2,
  TrendingDown,
  TrendingUp,
  X,
  Waves,
} from 'lucide-react';
import { useFocusStore } from '../../stores/useFocusStore';
import { tauriBridge } from '../../services/tauriBridge';
import type {
  CalibrationResult,
  DiscoveredBrainBitDevice,
} from '../../services/eegTypes';
import {
  classifyElectrodeImpedance,
  diagnoseHeadbandFit,
  FIT_HOLD_REQUIRED_MS,
  type ElectrodeFitTier,
} from '../../services/headbandFitCheck';
import type { EEGChannel } from '../../services/signalQuality';
import headbandHero from '../../assets/headband-hero.webp';

function isCalibrationValid(result: CalibrationResult | null): boolean {
  return Boolean(
    result && (result.sampleCount ?? 0) >= 20 && result.confidence > 0
  );
}

function tierDotColor(
  tier: ElectrodeFitTier,
  isStreamReady: boolean,
  channelOk: boolean
): string {
  if (!isStreamReady) return '#F87171';
  switch (tier) {
    case 'good':
      return '#34D399';
    case 'acceptable':
      return '#FBBF24';
    case 'poor':
    case 'open':
      return '#F87171';
    case 'unmeasured':
    default:
      return channelOk ? '#34D399' : '#F87171';
  }
}

function tierBadgeMeta(
  tier: ElectrodeFitTier,
  isStreamReady: boolean,
  channelOk: boolean
): { label: string; badgeClass: string; chipClass: string; showCheck: boolean } {
  if (!isStreamReady) {
    return {
      label: 'Нет связи',
      badgeClass: 'bg-[#F87171]/10 text-[#FCA5A5]',
      chipClass: 'bg-[#F87171]/15 text-[#F87171]',
      showCheck: false,
    };
  }
  switch (tier) {
    case 'good':
      return {
        label: 'Хороший контакт',
        badgeClass: 'bg-[#34D399]/10 text-[#34D399]',
        chipClass: 'bg-[#34D399]/15 text-[#34D399]',
        showCheck: true,
      };
    case 'acceptable':
      return {
        label: 'Слабый (допустим)',
        badgeClass: 'bg-[#FBBF24]/15 text-[#FCD34D]',
        chipClass: 'bg-[#FBBF24]/15 text-[#FCD34D]',
        showCheck: true,
      };
    case 'poor':
      return {
        label: 'Высокий импеданс',
        badgeClass: 'bg-[#F87171]/10 text-[#FCA5A5]',
        chipClass: 'bg-[#F87171]/15 text-[#F87171]',
        showCheck: false,
      };
    case 'open':
      return {
        label: 'Нет контакта',
        badgeClass: 'bg-[#F87171]/10 text-[#FCA5A5]',
        chipClass: 'bg-[#F87171]/15 text-[#F87171]',
        showCheck: false,
      };
    case 'unmeasured':
    default:
      return channelOk
        ? {
            label: 'Контакт ОК (ЭЭГ)',
            badgeClass: 'bg-[#34D399]/10 text-[#34D399]',
            chipClass: 'bg-[#34D399]/15 text-[#34D399]',
            showCheck: true,
          }
        : {
            label: 'Нет контакта',
            badgeClass: 'bg-[#F87171]/10 text-[#FCA5A5]',
            chipClass: 'bg-[#F87171]/15 text-[#F87171]',
            showCheck: false,
          };
  }
}

export const OnboardingWizard: React.FC = () => {
  const {
    onboardingStep,
    setOnboardingStep,
    setActiveNav,
    startNewSession,
    settings,
    updateSettings,
    deviceStatus,
    feedbackState,
    fitHoldMs,
    fitVerified,
    lastFitResistance,
    connectBrainBitDevice,
    startFitCheck,
    startEegStreamFromFitCheck,
    setElectrodeContact,
    calibrationDurationSeconds,
    setCalibrationDuration,
    startCalibration,
    cancelCalibration,
    isCalibrating,
    calibrationRemainingSeconds,
    calibrationProgress,
    calibrationResult,
    applyCalibration,
    telemetry,
  } = useFocusStore();

  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredBrainBitDevice[]>([]);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanSdkAvailable, setScanSdkAvailable] = useState<boolean | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [isStartingStream, setIsStartingStream] = useState(false);
  const [isRestartingFitCheck, setIsRestartingFitCheck] = useState(false);
  const [sensorsError, setSensorsError] = useState<string | null>(null);
  const [calibrationFailureNote, setCalibrationFailureNote] = useState<string | null>(null);

  const wasCalibratingRef = useRef(false);

  const isSimulator = settings.deviceSource === 'simulator';
  const isBleConnected = settings.deviceSource === 'bluetooth' && deviceStatus.connected;
  const isStreamReady = isSimulator || isBleConnected;

  const handleCloseWizard = () => {
    wasCalibratingRef.current = false;
    if (isCalibrating) {
      cancelCalibration();
    }
    setActiveNav('session');
  };
  const streamMode = deviceStatus.streamMode ?? 'idle';
  const isFitCheckMode = isBleConnected && streamMode === 'resist';
  const sdkAvailable =
    deviceStatus.sdkAvailable !== false &&
    deviceStatus.connectionState !== 'sdk_unavailable' &&
    scanSdkAvailable !== false;

  const handleStartSearching = useCallback(async () => {
    setIsSearching(true);
    setScanMessage(null);
    setConnectError(null);
    try {
      const res = await tauriBridge.scanBrainBitDevices(4000);
      setScanSdkAvailable(res.sdkAvailable);
      setDiscoveredDevices(res.devices);
      setScanMessage(res.message);
      setSelectedAddress((prev) => {
        if (prev && res.devices.some((d) => d.address.toUpperCase() === prev.toUpperCase())) {
          return prev;
        }
        return res.devices[0]?.address ?? null;
      });
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSearching(false);
    }
  }, []);

  // Auto-scan when entering step 'connect' in Bluetooth mode
  useEffect(() => {
    if (onboardingStep === 'connect' && !isSimulator) {
      void handleStartSearching();
    }
  }, [onboardingStep, isSimulator, handleStartSearching]);

  // Reset per-step transient banners when leaving steps
  useEffect(() => {
    if (onboardingStep !== 'connect') {
      setConnectError(null);
    }
    if (onboardingStep !== 'sensors') {
      setSensorsError(null);
    }
    if (onboardingStep !== 'calibrating') {
      wasCalibratingRef.current = false;
      setCalibrationFailureNote(null);
    }
  }, [onboardingStep]);

  // Track active calibration run and guard transition to 'done'
  useEffect(() => {
    if (onboardingStep !== 'calibrating') return;

    if (isCalibrating) {
      wasCalibratingRef.current = true;
      setCalibrationFailureNote(null);
      return;
    }

    if (wasCalibratingRef.current) {
      wasCalibratingRef.current = false;
      if (isCalibrationValid(calibrationResult)) {
        setCalibrationFailureNote(null);
        setOnboardingStep('done');
      } else if (calibrationResult) {
        const cleanCount = calibrationResult.sampleCount ?? 0;
        const validPct = Math.round((calibrationResult.validSampleRatio ?? 0) * 100);
        const confPct = Math.round(calibrationResult.confidence * 100);
        setCalibrationFailureNote(
          `Недостаточно чистого сигнала для расчёта личной нормы (чистых кадров: ${cleanCount}, валидность: ${validPct}%, уверенность: ${confPct}%). Проверьте посадку электродов, постарайтесь не моргать и повторите калибровку.`
        );
      } else {
        setCalibrationFailureNote(
          'Калибровка была прервана до завершения. Убедитесь, что поток ЭЭГ активен, и повторите попытку.'
        );
      }
    }
  }, [calibrationDurationSeconds, calibrationResult, isCalibrating, onboardingStep, setOnboardingStep]);

  const handleConnectAndContinue = async () => {
    if (isSimulator) {
      setOnboardingStep('sensors');
      return;
    }

    setConnectError(null);

    const alreadyConnectedToSelected =
      isBleConnected &&
      (!selectedAddress ||
        deviceStatus.deviceAddress?.toUpperCase() === selectedAddress.toUpperCase());

    if (alreadyConnectedToSelected) {
      setIsConnecting(true);
      try {
        if (deviceStatus.streamMode !== 'resist') {
          await startFitCheck();
        }
        setOnboardingStep('sensors');
      } catch (err) {
        setConnectError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsConnecting(false);
      }
      return;
    }

    if (!selectedAddress) {
      setConnectError('Выберите найденный обруч BrainBit из списка выше.');
      return;
    }

    setIsConnecting(true);
    try {
      const status = await connectBrainBitDevice(selectedAddress, 'resist');
      if (!status.connected) {
        setConnectError(
          status.statusMessage || 'Не удалось установить BLE-соединение с обручем BrainBit.'
        );
        return;
      }
      setOnboardingStep('sensors');
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsConnecting(false);
    }
  };

  const handleRestartFitCheck = async () => {
    setSensorsError(null);
    setIsRestartingFitCheck(true);
    try {
      await startFitCheck();
    } catch (err) {
      setSensorsError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRestartingFitCheck(false);
    }
  };

  const handleEnterCalibration = async (durationOverride?: 10 | 30) => {
    const duration = durationOverride ?? calibrationDurationSeconds;
    setSensorsError(null);
    setCalibrationFailureNote(null);

    if (!isSimulator) {
      if (!deviceStatus.connected) {
        setSensorsError('Обруч BrainBit не подключён. Вернитесь к шагу подключения.');
        return;
      }
      if (deviceStatus.streamMode !== 'signal') {
        setIsStartingStream(true);
        try {
          await startEegStreamFromFitCheck();
        } catch (err) {
          setSensorsError(err instanceof Error ? err.message : String(err));
          return;
        } finally {
          setIsStartingStream(false);
        }
      }
    }

    wasCalibratingRef.current = false;
    setCalibrationDuration(duration);
    startCalibration(duration);
    wasCalibratingRef.current = useFocusStore.getState().isCalibrating;
    setOnboardingStep('calibrating');
  };

  const handleSelectCalibrationDuration = (sec: 10 | 30) => {
    if (sec === calibrationDurationSeconds) return;
    setCalibrationDuration(sec);
    if (onboardingStep === 'calibrating' && isCalibrating && isStreamReady) {
      wasCalibratingRef.current = false;
      cancelCalibration();
      startCalibration(sec);
      wasCalibratingRef.current = useFocusStore.getState().isCalibrating;
    }
  };

  const handleFinishCalibrationAndStartSession = () => {
    if (!isCalibrationValid(calibrationResult)) {
      setCalibrationFailureNote(
        'Нет валидного результата калибровки. Пройдите калибровку повторно.'
      );
      setOnboardingStep('calibrating');
      return;
    }
    applyCalibration();
    startNewSession();
  };

  // --- Real Electrode Fit Check computation ---
  const quality = !isStreamReady
    ? { t3: false, t4: false, o1: false, o2: false }
    : telemetry?.signalQuality ??
      (isSimulator
        ? { t3: true, t4: true, o1: true, o2: true }
        : { t3: false, t4: false, o1: false, o2: false });

  const resistance = !isStreamReady
    ? undefined
    : isSimulator
      ? telemetry?.resistanceKOhm
      : isFitCheckMode
        ? telemetry?.resistanceKOhm
        : lastFitResistance ?? undefined;

  const liveGoodCount = isStreamReady
    ? [quality.t3, quality.t4, quality.o1, quality.o2].filter(Boolean).length
    : 0;
  const allQualityOk = isStreamReady && liveGoodCount === 4;

  const effectiveHoldMs = isSimulator
    ? allQualityOk
      ? FIT_HOLD_REQUIRED_MS
      : 0
    : isFitCheckMode
      ? fitHoldMs
      : allQualityOk
        ? Math.max(fitHoldMs, FIT_HOLD_REQUIRED_MS)
        : 0;

  const diagnostic = diagnoseHeadbandFit(
    isStreamReady ? resistance : undefined,
    quality,
    effectiveHoldMs
  );

  const isSignalModeWithoutResist =
    isBleConnected && streamMode === 'signal' && !lastFitResistance;

  const usableCount = isSignalModeWithoutResist ? liveGoodCount : diagnostic.usableCount;
  const allContactOk = isStreamReady && (
    isFitCheckMode
      ? diagnostic.usableCount === 4
      : isSimulator
        ? diagnostic.usableCount === 4 || (diagnostic.status === 'unmeasured' && allQualityOk)
        : allQualityOk
  );
  const isFitConfirmed =
    isFitCheckMode
      ? fitVerified || diagnostic.status === 'verified'
      : isSimulator
        ? allContactOk
        : fitVerified || allQualityOk;

  const formatResistance = (ch: EEGChannel): string => {
    if (!isStreamReady) return '—';
    const val = resistance?.[ch];
    if (val === undefined) {
      if (isBleConnected && streamMode === 'signal') {
        return quality[ch] ? '— (ЭЭГ активен)' : 'обрыв';
      }
      return '—';
    }
    if (val === null || !Number.isFinite(val)) {
      return 'обрыв (∞)';
    }
    return `${Math.round(val)} кОм`;
  };

  const sensorRows: Array<{
    key: EEGChannel;
    id: string;
    name: string;
    ok: boolean;
    tier: ElectrodeFitTier;
    val: string;
  }> = [
    {
      key: 't3',
      id: 'T3',
      name: 'Левый висок',
      ok: isStreamReady && quality.t3,
      tier: classifyElectrodeImpedance(resistance?.t3, quality.t3),
      val: formatResistance('t3'),
    },
    {
      key: 't4',
      id: 'T4',
      name: 'Правый висок',
      ok: isStreamReady && quality.t4,
      tier: classifyElectrodeImpedance(resistance?.t4, quality.t4),
      val: formatResistance('t4'),
    },
    {
      key: 'o1',
      id: 'O1',
      name: 'Затылок слева',
      ok: isStreamReady && quality.o1,
      tier: classifyElectrodeImpedance(resistance?.o1, quality.o1),
      val: formatResistance('o1'),
    },
    {
      key: 'o2',
      id: 'O2',
      name: 'Затылок справа',
      ok: isStreamReady && quality.o2,
      tier: classifyElectrodeImpedance(resistance?.o2, quality.o2),
      val: formatResistance('o2'),
    },
  ];

  const diagnosticBannerStyle = !isStreamReady
    ? 'bg-[#F87171]/10 border-[#F87171]/25 text-[#FCA5A5]'
    : isSignalModeWithoutResist
      ? allQualityOk
        ? 'bg-[#34D399]/10 border-[#34D399]/25 text-[#6EE7B7]'
        : 'bg-[#F87171]/10 border-[#F87171]/25 text-[#FCA5A5]'
      : diagnostic.status === 'verified'
        ? 'bg-[#34D399]/10 border-[#34D399]/25 text-[#6EE7B7]'
        : diagnostic.status === 'stabilizing'
          ? 'bg-[#38BDF8]/10 border-[#38BDF8]/30 text-[#BAE6FD]'
          : diagnostic.status === 'unmeasured'
            ? 'bg-white/5 border-white/10 text-[#C9D1E3]'
            : 'bg-[#F59E0B]/10 border-[#F59E0B]/30 text-[#FDE68A]';

  const validDoneResult =
    calibrationResult && isCalibrationValid(calibrationResult) ? calibrationResult : null;

  return (
    <div className="min-h-full flex flex-col justify-start items-center p-6 max-w-5xl mx-auto animate-in fade-in duration-200">
      {/* Persistent Top Wizard Bar with Stepper + Always-Accessible Close Button */}
      <div className="w-full flex items-center justify-between gap-4 mb-6">
        {onboardingStep === 'welcome' ? (
          <span className="text-xs font-semibold text-[#6E7891]">
            Мастер настройки FocusGlass
          </span>
        ) : (
          <div className="flex items-center flex-wrap gap-3 sm:gap-4 text-xs font-semibold">
            {/* Step 1: Подключение */}
            <div className="flex items-center gap-2">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs ${
                  onboardingStep === 'connect'
                    ? 'bg-[#FF7A2F] text-white'
                    : 'bg-[#34D399] text-[#0B0F1A]'
                }`}
              >
                {onboardingStep === 'connect' ? '1' : <Check className="w-3.5 h-3.5 stroke-[3]" />}
              </span>
              <span className={onboardingStep === 'connect' ? 'text-[#EEF1F8]' : 'text-[#34D399]'}>
                Подключение
              </span>
            </div>

            <div
              className={`w-6 sm:w-8 h-0.5 ${
                onboardingStep === 'connect' ? 'bg-[#1A2236]' : 'bg-[#34D399]'
              }`}
            />

            {/* Step 2: Проверка датчиков */}
            <div className="flex items-center gap-2">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs ${
                  onboardingStep === 'sensors'
                    ? 'bg-[#FF7A2F] text-white'
                    : onboardingStep === 'calibrating' || onboardingStep === 'done'
                      ? 'bg-[#34D399] text-[#0B0F1A]'
                      : 'bg-[#1A2236] text-[#6E7891]'
                }`}
              >
                {onboardingStep === 'calibrating' || onboardingStep === 'done' ? (
                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                ) : (
                  '2'
                )}
              </span>
              <span
                className={
                  onboardingStep === 'sensors'
                    ? 'text-[#EEF1F8]'
                    : onboardingStep === 'calibrating' || onboardingStep === 'done'
                      ? 'text-[#34D399]'
                      : 'text-[#6E7891]'
                }
              >
                Проверка датчиков
              </span>
            </div>

            <div
              className={`w-6 sm:w-8 h-0.5 ${
                onboardingStep === 'done' ? 'bg-[#34D399]' : 'bg-[#1A2236]'
              }`}
            />

            {/* Step 3: Калибровка */}
            <div className="flex items-center gap-2">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs ${
                  onboardingStep === 'calibrating'
                    ? 'bg-[#FF7A2F] text-white'
                    : onboardingStep === 'done'
                      ? 'bg-[#34D399] text-[#0B0F1A]'
                      : 'bg-[#1A2236] text-[#6E7891]'
                }`}
              >
                {onboardingStep === 'done' ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : '3'}
              </span>
              <span
                className={
                  onboardingStep === 'calibrating'
                    ? 'text-[#EEF1F8]'
                    : onboardingStep === 'done'
                      ? 'text-[#34D399]'
                      : 'text-[#6E7891]'
                }
              >
                Калибровка
              </span>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={handleCloseWizard}
          aria-label="Закрыть мастер настройки"
          title="Закрыть мастер настройки и вернуться к сессии"
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#131A2A] hover:bg-[#1A2236] border border-white/10 text-xs font-semibold text-[#C9D1E3] hover:text-[#EEF1F8] transition-colors cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
          <span>Закрыть</span>
        </button>
      </div>

      <div className="w-full flex-1 flex flex-col justify-center items-center">

      {/* STEP 1: 01 Приветствие */}
      {onboardingStep === 'welcome' && (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-center w-full">
          {/* Left Column */}
          <div className="md:col-span-7 space-y-6">
            <div className="space-y-3">
              <span className="text-[11px] font-bold text-[#FF7A2F] uppercase tracking-wider">
                БИООБРАТНАЯ СВЯЗЬ ДЛЯ РАБОТЫ ЗА КОМПЬЮТЕРОМ
              </span>
              <h1 className="text-3xl lg:text-4xl font-extrabold text-[#EEF1F8] leading-tight">
                Экран, который замечает усталость{' '}
                <span className="text-[#FF7A2F]">раньше вас</span>
              </h1>
              <p className="text-sm text-[#A3ACC2] leading-relaxed">
                FocusGlass читает сигнал нейрообруча BrainBit. Когда внимание падает, экран мягко
                тускнеет — это подсказка вернуться к задаче или сделать паузу.
              </p>
            </div>

            {/* 3 Step Cards */}
            <div className="grid grid-cols-3 gap-3">
              <div className="p-3.5 rounded-2xl bg-[#131A2A] border border-white/5 space-y-1">
                <span className="w-5 h-5 rounded-full bg-[#FF7A2F] text-white flex items-center justify-center text-[10px] font-bold">
                  1
                </span>
                <div className="text-xs font-semibold text-[#EEF1F8]">Подключите обруч</div>
                <div className="text-[11px] text-[#6E7891]">Bluetooth LE, около минуты</div>
              </div>

              <div className="p-3.5 rounded-2xl bg-[#131A2A] border border-white/5 space-y-1">
                <span className="w-5 h-5 rounded-full bg-[#1A2236] text-[#A3ACC2] flex items-center justify-center text-[10px] font-bold">
                  2
                </span>
                <div className="text-xs font-semibold text-[#EEF1F8]">Калибровка</div>
                <div className="text-[11px] text-[#6E7891]">10 или 30 секунд в покое</div>
              </div>

              <div className="p-3.5 rounded-2xl bg-[#131A2A] border border-white/5 space-y-1">
                <span className="w-5 h-5 rounded-full bg-[#1A2236] text-[#A3ACC2] flex items-center justify-center text-[10px] font-bold">
                  3
                </span>
                <div className="text-xs font-semibold text-[#EEF1F8]">Работайте как обычно</div>
                <div className="text-[11px] text-[#6E7891]">подсказки — поверх любых окон</div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    updateSettings({ deviceSource: 'bluetooth' });
                    setOnboardingStep('connect');
                  }}
                  className="flex items-center gap-2 px-6 py-3 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-sm font-semibold shadow-[0_4px_16px_rgba(255,122,47,0.35)] transition-all cursor-pointer"
                >
                  <Bluetooth className="w-4 h-4" />
                  <span>Подключить BrainBit</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateSettings({ deviceSource: 'simulator' });
                    setOnboardingStep('connect');
                  }}
                  className="flex items-center gap-2 px-5 py-3 rounded-xl bg-[#131A2A] hover:bg-[#1A2236] border border-white/10 text-sm font-semibold text-[#EEF1F8] transition-colors cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  <span>Демо без обруча</span>
                </button>
              </div>
              <p className="text-[11px] text-[#6E7891]">
                Демо-режим использует синтетический сигнал 250 Гц — удобно, чтобы посмотреть, как
                всё работает.
              </p>
            </div>
          </div>

          {/* Right Column: Hero Photo */}
          <div className="md:col-span-5 flex flex-col items-center">
            <div className="relative rounded-[24px] overflow-hidden border border-white/10 bg-[#131A2A] shadow-2xl max-w-sm">
              <img
                src={headbandHero}
                alt="Нейрообруч BrainBit"
                className="w-full h-auto object-cover"
              />
            </div>
            <span className="text-xs text-[#6E7891] mt-3 flex items-center gap-1.5">
              <Info className="w-3.5 h-3.5" />
              Нейрообруч BrainBit · 4 сухих электрода
            </span>
          </div>
        </div>
      )}

      {/* STEP 2: 02 Подключение обруча */}
      {onboardingStep === 'connect' && (
        <div className="w-full max-w-xl p-8 rounded-[24px] bg-[#131A2A] border border-white/5 shadow-2xl space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-[#EEF1F8]">Найдите свой обруч</h2>
              <p className="text-xs text-[#A3ACC2] mt-1 leading-relaxed">
                Вставьте заряженный аккумулятор в ободок. Не добавляйте BrainBit в настройках
                Bluetooth системы — подключайтесь напрямую здесь.
              </p>
            </div>
            {!isSimulator && (
              <button
                type="button"
                onClick={() => void handleStartSearching()}
                disabled={isSearching || isConnecting || !sdkAvailable}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1A2236] hover:bg-white/10 text-xs font-semibold text-[#EEF1F8] border border-white/5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isSearching ? 'animate-spin' : ''}`} />
                <span>{isSearching ? 'Поиск (4 с)...' : 'Искать снова'}</span>
              </button>
            )}
          </div>

          {/* SDK unavailability banner */}
          {!isSimulator && !sdkAvailable && (
            <div className="p-3.5 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/30 text-xs text-[#FDE68A] flex items-start gap-2.5 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-[#FEF3C7]">NeuroSDK2 BLE недоступен</div>
                <p className="text-[11px] opacity-90">
                  {deviceStatus.statusMessage ||
                    'Не найдена библиотека neurosdk2-x64.dll (или приложение запущено в браузере). Запустите scripts/fetch-neurosdk2.ps1 или положите DLL рядом с приложением.'}
                </p>
              </div>
            </div>
          )}

          {/* Already connected banner */}
          {isBleConnected && (
            <div className="p-3.5 rounded-xl bg-[#34D399]/10 border border-[#34D399]/25 text-xs text-[#6EE7B7] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Check className="w-4 h-4 stroke-[3] shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold truncate">
                    Уже подключён: {deviceStatus.deviceName}
                  </div>
                  <div className="text-[11px] text-[#A7F3D0]/80 font-mono truncate">
                    {deviceStatus.deviceAddress}
                    {deviceStatus.serialNumber ? ` · S/N ${deviceStatus.serialNumber}` : ''}
                    {` · Заряд ${deviceStatus.batteryPercentage}%`}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Connection error banner */}
          {connectError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[#F87171]/10 border border-[#F87171]/30 text-xs text-[#FCA5A5] flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
              <span>{connectError}</span>
            </div>
          )}

          {/* Search indicator / Status */}
          {isSimulator ? (
            <div className="p-4 rounded-xl bg-[#FF7A2F]/10 border border-[#FF7A2F]/30 text-xs text-[#EEF1F8] space-y-2">
              <div className="font-semibold text-[#FF7A2F]">
                Выбран демо-режим (симулятор 250 Гц)
              </div>
              <p className="text-[#A3ACC2] leading-relaxed">
                Можно сразу перейти к проверке виртуальных датчиков или переключиться на поиск
                физического обруча BrainBit по BLE.
              </p>
              <button
                type="button"
                onClick={() => {
                  setScanSdkAvailable(null);
                  setConnectError(null);
                  updateSettings({ deviceSource: 'bluetooth' });
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#38BDF8] hover:underline cursor-pointer"
              >
                <Bluetooth className="w-3.5 h-3.5" />
                <span>Переключиться на поиск BrainBit BLE</span>
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 text-xs text-[#38BDF8]">
                {isSearching && (
                  <span className="w-2 h-2 rounded-full bg-[#38BDF8] animate-ping" />
                )}
                <span>
                  {isSearching
                    ? 'Идёт сканирование BrainBit BLE (4 с)...'
                    : discoveredDevices.length > 0
                      ? `Найдено устройств: ${discoveredDevices.length}`
                      : 'Устройства BrainBit BLE не найдены'}
                </span>
              </div>

              {discoveredDevices.length > 0 ? (
                <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                  {discoveredDevices.map((dev) => {
                    const isSelected =
                      selectedAddress?.toUpperCase() === dev.address.toUpperCase();
                    const isThisConnected =
                      isBleConnected &&
                      deviceStatus.deviceAddress?.toUpperCase() === dev.address.toUpperCase();
                    return (
                      <div
                        key={dev.address}
                        onClick={() => {
                          setSelectedAddress(dev.address);
                          setConnectError(null);
                        }}
                        className={`p-3.5 rounded-xl flex items-center justify-between transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[#1A2236] border-2 border-[#FF7A2F] shadow-sm'
                            : 'bg-[#1A2236] border border-white/5 hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-lg bg-[#131A2A] flex items-center justify-center text-[#FF7A2F] shrink-0">
                            <Bluetooth className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-[#EEF1F8] truncate">
                                {dev.name}
                              </span>
                              {dev.family && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#38BDF8]/15 text-[#7DD3FC] font-mono">
                                  {dev.family}
                                </span>
                              )}
                              {isThisConnected && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#34D399]/15 text-[#6EE7B7] font-medium">
                                  Подключён
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#6E7891] font-mono truncate">
                              {dev.address}
                              {dev.serialNumber ? ` · S/N ${dev.serialNumber}` : ''}
                              {typeof dev.rssi === 'number' ? ` · ${dev.rssi} dBm` : ''}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ml-2 ${
                            isSelected ? 'border-[#FF7A2F] bg-[#FF7A2F]' : 'border-white/20'
                          }`}
                        >
                          {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#1A2236] border border-white/10 text-xs text-[#A3ACC2] leading-relaxed">
                  {scanMessage ||
                    'Нажмите «Искать снова» после включения обруча или запустите демо-режим ниже.'}
                </div>
              )}
            </>
          )}

          {/* Action Row */}
          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              disabled={isConnecting}
              onClick={() => setOnboardingStep('welcome')}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1A2236] hover:bg-white/10 text-xs font-semibold text-[#EEF1F8] border border-white/10 transition-colors cursor-pointer disabled:opacity-45"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Назад</span>
            </button>
            <button
              type="button"
              disabled={
                isConnecting ||
                (!isSimulator &&
                  !isBleConnected &&
                  (!selectedAddress || !sdkAvailable))
              }
              onClick={() => void handleConnectAndContinue()}
              className="flex items-center gap-1.5 px-6 py-2.5 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-xs font-semibold shadow-[0_4px_16px_rgba(255,122,47,0.35)] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isConnecting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Подключение...</span>
                </>
              ) : (
                <>
                  <span>
                    {isSimulator
                      ? 'Продолжить в демо-режиме'
                      : isBleConnected &&
                          (!selectedAddress ||
                            deviceStatus.deviceAddress?.toUpperCase() ===
                              selectedAddress.toUpperCase())
                        ? 'Проверить датчики'
                        : 'Подключить'}
                  </span>
                  <ChevronRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>

          {!isSimulator && (
            <div className="text-center">
              <span className="text-xs text-[#6E7891]">Нет обруча под рукой? </span>
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => {
                  setConnectError(null);
                  updateSettings({ deviceSource: 'simulator' });
                  setOnboardingStep('sensors');
                }}
                className="text-xs text-[#FF7A2F] hover:underline font-medium cursor-pointer disabled:opacity-50"
              >
                Запустить демо-режим
              </button>
            </div>
          )}
        </div>
      )}

      {/* STEP 3: 03 Проверка датчиков (Real Fit Check) */}
      {onboardingStep === 'sensors' && (
        <div className="w-full max-w-3xl p-8 rounded-[24px] bg-[#131A2A] border border-white/5 shadow-2xl space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-2xl font-bold text-[#EEF1F8]">Проверим посадку и контакт</h2>
              <p className="text-xs text-[#A3ACC2] mt-1">
                Сухие электроды BrainBit (10-20): норма ≤ 800 кОм (отлично ≤ 500 кОм). Удерживайте
                стабильный контакт 3 секунды.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {isFitConfirmed && isStreamReady && (
                <span className="px-2.5 py-1 rounded-full bg-[#34D399]/15 border border-[#34D399]/30 text-[#6EE7B7] text-[11px] font-semibold flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Посадка ОК</span>
                </span>
              )}
              {isBleConnected && !isFitCheckMode && (
                <button
                  type="button"
                  disabled={isRestartingFitCheck || isStartingStream}
                  onClick={() => void handleRestartFitCheck()}
                  className="px-3 py-1 rounded-lg bg-[#1A2236] hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-[#EEF1F8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
                >
                  <RotateCw
                    className={`w-3 h-3 ${isRestartingFitCheck ? 'animate-spin' : ''}`}
                  />
                  <span>Замерить кОм</span>
                </button>
              )}
            </div>
          </div>

          {sensorsError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[#F87171]/10 border border-[#F87171]/30 text-xs text-[#FCA5A5] flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
              <span>{sensorsError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
            {/* Left Column: Head Map Schematic */}
            <div className="md:col-span-5 p-4 rounded-2xl bg-[#0B0F1A] border border-white/5 flex flex-col items-center justify-center">
              <svg className="w-48 h-48" viewBox="0 0 200 200" aria-label="Схема контакта электродов">
                {/* Head circle */}
                <ellipse
                  cx="100"
                  cy="105"
                  rx="75"
                  ry="85"
                  fill="#131A2A"
                  stroke="#1A2236"
                  strokeWidth="2"
                />
                {/* Nose */}
                <path d="M 90 22 Q 100 12 110 22" fill="none" stroke="#1A2236" strokeWidth="2" />
                <text x="100" y="65" textAnchor="middle" fill="#6E7891" fontSize="11">
                  лоб
                </text>
                <text x="100" y="105" textAnchor="middle" fill="#6E7891" fontSize="10">
                  вид сверху
                </text>

                {/* Headband arc */}
                <path
                  d="M 38 100 Q 100 150 162 100"
                  fill="none"
                  stroke="#FF7A2F"
                  strokeWidth="4"
                  opacity="0.8"
                />

                {/* T3 */}
                <circle
                  cx="38"
                  cy="98"
                  r="10"
                  fill={tierDotColor(sensorRows[0].tier, isStreamReady, sensorRows[0].ok)}
                />
                <text x="38" y="101.5" textAnchor="middle" fill="#0B0F1A" fontSize="9" fontWeight="bold">
                  T3
                </text>

                {/* T4 */}
                <circle
                  cx="162"
                  cy="98"
                  r="10"
                  fill={tierDotColor(sensorRows[1].tier, isStreamReady, sensorRows[1].ok)}
                />
                <text x="162" y="101.5" textAnchor="middle" fill="#0B0F1A" fontSize="9" fontWeight="bold">
                  T4
                </text>

                {/* O1 */}
                <circle
                  cx="75"
                  cy="142"
                  r="10"
                  fill={tierDotColor(sensorRows[2].tier, isStreamReady, sensorRows[2].ok)}
                />
                <text x="75" y="145.5" textAnchor="middle" fill="#0B0F1A" fontSize="9" fontWeight="bold">
                  O1
                </text>

                {/* O2 */}
                <circle
                  cx="125"
                  cy="142"
                  r="10"
                  fill={tierDotColor(sensorRows[3].tier, isStreamReady, sensorRows[3].ok)}
                />
                <text x="125" y="145.5" textAnchor="middle" fill="#0B0F1A" fontSize="9" fontWeight="bold">
                  O2
                </text>
              </svg>

              {/* Legend */}
              <div className="flex items-center gap-3.5 text-[11px] text-[#6E7891] mt-2">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#34D399]" />
                  ≤500 кОм
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#FBBF24]" />
                  500–800
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#F87171]" />
                  обрыв
                </span>
              </div>
            </div>

            {/* Right Column: Sensor list + real diagnoseHeadbandFit + 3s progress bar */}
            <div className="md:col-span-7 space-y-2.5">
              {sensorRows.map((s) => {
                const badge = tierBadgeMeta(s.tier, isStreamReady, s.ok);
                return (
                  <div
                    key={s.id}
                    onClick={() => {
                      if (isSimulator) {
                        setElectrodeContact(s.key, !s.ok);
                      }
                    }}
                    title={
                      isSimulator
                        ? 'Симулятор: нажмите, чтобы переключить контакт канала'
                        : 'Сопротивление измеряется физическим обручем BrainBit'
                    }
                    className={`p-3 rounded-xl bg-[#1A2236] border border-white/5 flex items-center justify-between ${
                      isSimulator ? 'cursor-pointer hover:border-white/15' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={`px-2 py-1 rounded font-mono text-xs font-bold ${badge.chipClass}`}
                      >
                        {s.id}
                      </span>
                      <div>
                        <div className="text-xs font-semibold text-[#EEF1F8]">{s.name}</div>
                        <div className="text-[11px] text-[#6E7891] font-mono">
                          сопротивление: {s.val}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${badge.badgeClass}`}
                    >
                      {badge.showCheck && <Check className="w-3 h-3 stroke-[3]" />}
                      {badge.label}
                    </span>
                  </div>
                );
              })}

              {/* Fit Check Diagnostic Banner + 3 s Stability Progress */}
              <div className={`p-3.5 rounded-xl border text-xs space-y-2 ${diagnosticBannerStyle}`}>
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="flex items-center gap-1.5">
                    {isFitConfirmed && isStreamReady ? (
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                    ) : (
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                    )}
                    <span>
                      {!isStreamReady
                        ? 'Поток BrainBit не активен'
                        : isSignalModeWithoutResist
                          ? allQualityOk
                            ? 'Поток ЭЭГ 250 Гц активен — все 4 электрода в контакте'
                            : 'Потеря контакта в потоке ЭЭГ'
                          : diagnostic.headline}
                    </span>
                  </span>
                  <span className="font-mono shrink-0">{usableCount}/4 ОК</span>
                </div>

                <p className="text-[11px] leading-relaxed opacity-90">
                  {!isStreamReady
                    ? 'Вернитесь к шагу подключения, чтобы подключить обруч BrainBit или выбрать демо-режим.'
                    : isSignalModeWithoutResist
                      ? allQualityOk
                        ? 'Можно переходить к калибровке или нажать «Замерить кОм» для проверки точного сопротивления.'
                        : 'Поправьте прилегание ободка или запустите замер сопротивления для диагностики каналов.'
                      : diagnostic.guidance}
                </p>

                {isFitCheckMode && (
                  <div className="space-y-1 pt-0.5">
                    <div className="flex items-center justify-between text-[10px] font-mono opacity-85">
                      <span>Стабильность посадки (3 с)</span>
                      <span>
                        {(Math.min(fitHoldMs, FIT_HOLD_REQUIRED_MS) / 1000).toFixed(1)} / 3.0 с
                        {isFitConfirmed ? ' · Подтверждено ✓' : ''}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-black/35 rounded-full overflow-hidden border border-white/10">
                      <div
                        className={`h-full transition-all duration-150 ${
                          isFitConfirmed ? 'bg-[#34D399]' : 'bg-[#38BDF8]'
                        }`}
                        style={{ width: `${Math.round(diagnostic.progress * 100)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Action Row + 10s / 30s Calibration Duration Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/5">
            <button
              type="button"
              disabled={isStartingStream}
              onClick={() => setOnboardingStep('connect')}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1A2236] hover:bg-white/10 text-xs font-semibold text-[#EEF1F8] border border-white/10 transition-colors cursor-pointer disabled:opacity-45"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Назад</span>
            </button>

            <div className="flex flex-wrap items-center gap-3">
              {/* 10s / 30s duration toggle */}
              <div className="flex items-center gap-1.5 text-xs text-[#A3ACC2]">
                <span>Калибровка:</span>
                <div className="flex items-center p-0.5 rounded-lg bg-[#0E1322] border border-white/10">
                  {([10, 30] as const).map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={isStartingStream}
                      onClick={() => setCalibrationDuration(sec)}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        calibrationDurationSeconds === sec
                          ? 'bg-[#FF7A2F] text-[#1A0E06]'
                          : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
                      }`}
                    >
                      {sec} с
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={!allContactOk || isStartingStream}
                onClick={() => void handleEnterCalibration()}
                className="flex items-center gap-1.5 px-6 py-2.5 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-xs font-semibold shadow-[0_4px_16px_rgba(255,122,47,0.35)] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isStartingStream ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Запуск ЭЭГ 250 Гц...</span>
                  </>
                ) : (
                  <>
                    {isFitCheckMode && <Activity className="w-3.5 h-3.5" />}
                    <span>
                      {isFitCheckMode
                        ? isFitConfirmed
                          ? 'Поток ЭЭГ → Калибровка'
                          : 'К потоку ЭЭГ и калибровке'
                        : 'Далее: калибровка'}
                    </span>
                    <ChevronRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: 04 Калибровка */}
      {onboardingStep === 'calibrating' && (
        <div className="w-full max-w-2xl p-8 rounded-[24px] bg-[#131A2A] border border-white/5 shadow-2xl space-y-6">
          {/* Failed / Aborted Calibration Guard Banner */}
          {calibrationFailureNote && !isCalibrating && (
            <div
              role="alert"
              className="p-4 rounded-2xl bg-[#F87171]/10 border border-[#F87171]/30 space-y-3"
            >
              <div className="flex items-start gap-2.5 text-xs text-[#FCA5A5]">
                <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold text-[#FEE2E2]">
                    Калибровка не завершена — норма не обновлена
                  </div>
                  <p className="leading-relaxed">{calibrationFailureNote}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={!isStreamReady || isStartingStream}
                  onClick={() => void handleEnterCalibration()}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>Повторить калибровку ({calibrationDurationSeconds} с)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCalibrationFailureNote(null);
                    if (isBleConnected) {
                      void startFitCheck();
                    }
                    setOnboardingStep('sensors');
                  }}
                  className="px-4 py-2 rounded-xl bg-[#1A2236] hover:bg-white/10 border border-white/10 text-xs font-semibold text-[#EEF1F8] transition-colors cursor-pointer"
                >
                  Проверить датчики
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
            {/* Left Column: Countdown Circle */}
            <div className="md:col-span-5 flex flex-col items-center justify-center gap-3">
              <div className="relative w-44 h-44 flex items-center justify-center">
                <svg className="w-full h-full -rotate-90" viewBox="0 0 160 160">
                  <circle
                    cx="80"
                    cy="80"
                    r="64"
                    className="stroke-[#1A2236]"
                    strokeWidth="8"
                    fill="transparent"
                  />
                  <circle
                    cx="80"
                    cy="80"
                    r="64"
                    className={
                      calibrationFailureNote && !isCalibrating
                        ? 'stroke-[#F87171]'
                        : 'stroke-[#38BDF8]'
                    }
                    strokeWidth="8"
                    strokeDasharray={2 * Math.PI * 64}
                    strokeDashoffset={
                      2 * Math.PI * 64 -
                      ((isCalibrating ? calibrationProgress : 0) / 100) * (2 * Math.PI * 64)
                    }
                    strokeLinecap="round"
                    fill="transparent"
                    style={{ transition: 'stroke-dashoffset 200ms linear' }}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-4xl font-bold text-[#EEF1F8] font-mono">
                    {isCalibrating
                      ? calibrationRemainingSeconds > 0
                        ? calibrationRemainingSeconds
                        : 0
                      : calibrationDurationSeconds}
                    <span className="text-base text-[#A3ACC2]"> с</span>
                  </span>
                  <span className="text-xs text-[#6E7891] mt-0.5">
                    {isCalibrating
                      ? 'осталось'
                      : calibrationFailureNote
                        ? 'нужен повтор'
                        : 'готово к старту'}
                  </span>
                </div>
              </div>

              {!isCalibrating && !calibrationFailureNote && isStreamReady && (
                <button
                  type="button"
                  disabled={isStartingStream}
                  onClick={() => void handleEnterCalibration()}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Начать ({calibrationDurationSeconds} с)</span>
                </button>
              )}
            </div>

            {/* Right Column: Guidance */}
            <div className="md:col-span-7 space-y-4">
              <div>
                <span className="text-[11px] font-bold text-[#FF7A2F] uppercase tracking-wider">
                  КАЛИБРОВКА · {calibrationDurationSeconds} СЕКУНД (
                  {settings.mode === 'concentration' ? 'ФОКУС · БЕТА' : 'СПОКОЙСТВИЕ · АЛЬФА'})
                </span>
                <h2 className="text-xl font-bold text-[#EEF1F8] mt-1">
                  Запоминаем вашу личную норму
                </h2>
                <p className="text-xs text-[#A3ACC2] mt-1">
                  Учитываются только чистые кадры со стабильным контактом по всем 4 электродам.
                  Вторая половина пробы имеет вес 65% для учёта текущей усталости.
                </p>
              </div>

              {/* Instructions list */}
              <div className="space-y-2">
                <div className="p-3 rounded-xl bg-[#1A2236] border border-white/5 flex items-center gap-3 text-xs text-[#EEF1F8]">
                  <User className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <span>Сядьте удобно и расслабьте плечи</span>
                </div>
                <div className="p-3 rounded-xl bg-[#1A2236] border border-white/5 flex items-center gap-3 text-xs text-[#EEF1F8]">
                  <Eye className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <span>Смотрите в центр экрана, старайтесь не моргать часто</span>
                </div>
                <div className="p-3 rounded-xl bg-[#1A2236] border border-white/5 flex items-center gap-3 text-xs text-[#EEF1F8]">
                  <VolumeX className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <span>Не разговаривайте и не сжимайте челюсть (ЭМГ-помехи)</span>
                </div>
              </div>

              {/* Live Signal Quality */}
              {!isStreamReady ? (
                <div className="p-3 rounded-xl bg-[#F87171]/10 border border-[#F87171]/25 text-xs text-[#FCA5A5] space-y-2">
                  <div>Поток ЭЭГ не активен — подключите BrainBit или включите демо-режим.</div>
                  <button
                    type="button"
                    onClick={() => {
                      updateSettings({ deviceSource: 'simulator' });
                      wasCalibratingRef.current = false;
                      setCalibrationFailureNote(null);
                      startCalibration(calibrationDurationSeconds);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#FF7A2F] text-white font-semibold cursor-pointer"
                  >
                    Включить демо-режим и начать калибровку
                  </button>
                </div>
              ) : (
                <div
                  className={`flex items-center gap-2 text-xs font-medium ${
                    !feedbackState.isContactOk
                      ? 'text-[#F87171]'
                      : telemetry?.isArtifact
                        ? 'text-[#FBBF24]'
                        : 'text-[#34D399]'
                  }`}
                >
                  {!feedbackState.isContactOk || telemetry?.isArtifact ? (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Check className="w-3.5 h-3.5 stroke-[3] shrink-0" />
                  )}
                  <span>
                    {!feedbackState.isContactOk
                      ? 'Потерян контакт одного из электродов — кадры не засчитываются'
                      : telemetry?.isArtifact
                        ? 'Обнаружен артефакт (моргание/ЭМГ) — кадры отфильтровываются'
                        : 'Качество сигнала: хорошее · артефактов нет'}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Action Row with 10s / 30s switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/5">
            <button
              type="button"
              onClick={() => {
                wasCalibratingRef.current = false;
                cancelCalibration();
                setCalibrationFailureNote(null);
                setOnboardingStep('sensors');
              }}
              className="px-4 py-2.5 rounded-xl bg-[#1A2236] hover:bg-white/10 text-xs font-semibold text-[#EEF1F8] border border-white/10 transition-colors cursor-pointer"
            >
              {isCalibrating ? 'Отменить' : 'К датчикам'}
            </button>

            <div className="flex items-center gap-2 text-xs text-[#A3ACC2]">
              <span>Длительность:</span>
              <div className="flex items-center p-0.5 rounded-lg bg-[#0E1322] border border-white/10">
                {([10, 30] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => handleSelectCalibrationDuration(sec)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      calibrationDurationSeconds === sec
                        ? 'bg-[#FF7A2F] text-[#1A0E06]'
                        : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
                    }`}
                  >
                    {sec} с
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 5: 05 Калибровка завершена */}
      {onboardingStep === 'done' && (
        <div className="w-full max-w-2xl p-8 rounded-[24px] bg-[#131A2A] border border-white/5 shadow-2xl space-y-6">
          {!validDoneResult ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-[#F87171]/20 text-[#F87171] flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-[#EEF1F8]">
                    Калибровка не подтверждена
                  </h2>
                  <p className="text-xs text-[#A3ACC2] mt-0.5">
                    Недостаточно чистых кадров для применения персонального порога. Повторите пробу.
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setOnboardingStep('sensors')}
                  className="px-4 py-2.5 rounded-xl bg-[#1A2236] hover:bg-white/10 text-xs font-semibold text-[#EEF1F8] border border-white/10 transition-colors cursor-pointer"
                >
                  Проверить датчики
                </button>
                <button
                  type="button"
                  disabled={!isStreamReady}
                  onClick={() => void handleEnterCalibration()}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>Повторить калибровку ({calibrationDurationSeconds} с)</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-[#34D399]/20 text-[#34D399] flex items-center justify-center shrink-0">
                  <Check className="w-5 h-5 stroke-[3]" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold text-[#EEF1F8]">Калибровка завершена</h2>
                  <p className="text-xs text-[#A3ACC2] mt-0.5">
                    Личная норма вычислена. Нажмите «Начать сессию», чтобы применить её и перейти к
                    работе.
                  </p>
                </div>
              </div>

              {/* 3 Core Metric Result Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                {/* Focus */}
                <div className="p-4 rounded-2xl bg-[#1A2236] border border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs text-[#A3ACC2]">
                    <Flame className="w-3.5 h-3.5 text-[#FF7A2F]" />
                    <span>Ваш фокус</span>
                  </div>
                  <div className="text-3xl font-extrabold text-[#FF7A2F] font-mono">
                    {Math.round(validDoneResult.baselineFocus)}%
                  </div>
                  <div className="text-[11px] text-[#6E7891]">
                    разброс ±{validDoneResult.variabilityFocus.toFixed(1)} пт
                  </div>
                </div>

                {/* Calm */}
                <div className="p-4 rounded-2xl bg-[#1A2236] border border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs text-[#A3ACC2]">
                    <Leaf className="w-3.5 h-3.5 text-[#9B8CFF]" />
                    <span>Спокойствие</span>
                  </div>
                  <div className="text-3xl font-extrabold text-[#9B8CFF] font-mono">
                    {Math.round(validDoneResult.baselineRelaxation)}%
                  </div>
                  <div className="text-[11px] text-[#6E7891]">
                    разброс ±{validDoneResult.variabilityRelaxation.toFixed(1)} пт
                  </div>
                </div>

                {/* Threshold */}
                <div className="p-4 rounded-2xl bg-[#1A2236] border border-white/5 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs text-[#A3ACC2]">
                    <Zap className="w-3.5 h-3.5 text-[#EEF1F8]" />
                    <span>Рекомендуемый порог</span>
                  </div>
                  <div className="text-3xl font-extrabold text-[#EEF1F8] font-mono">
                    {Math.round(validDoneResult.recommendedThreshold)}%
                  </div>
                  <div className="text-[11px] text-[#6E7891]">ниже порога экран тускнеет</div>
                </div>
              </div>

              {/* Real Quality Metrics: Confidence & Fatigue Drift */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-[#0E1322] border border-white/5 flex items-center justify-between">
                  <span className="text-[11px] text-[#A3ACC2]">Уверенность</span>
                  <span className="text-xs font-mono font-bold text-[#34D399]">
                    {Math.round(validDoneResult.confidence * 100)}%
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#0E1322] border border-white/5 flex items-center justify-between">
                  <span className="text-[11px] text-[#A3ACC2] flex items-center gap-1">
                    {validDoneResult.fatigueDrift < 0 ? (
                      <TrendingDown className="w-3.5 h-3.5 text-[#FBBF24]" />
                    ) : (
                      <TrendingUp className="w-3.5 h-3.5 text-[#34D399]" />
                    )}
                    Дрейф фокуса
                  </span>
                  <span
                    className={`text-xs font-mono font-bold ${
                      validDoneResult.fatigueDrift < 0 ? 'text-[#FCD34D]' : 'text-[#EEF1F8]'
                    }`}
                  >
                    {validDoneResult.fatigueDrift > 0 ? '+' : ''}
                    {validDoneResult.fatigueDrift.toFixed(1)} пт
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#0E1322] border border-white/5 flex items-center justify-between">
                  <span className="text-[11px] text-[#A3ACC2]">Чистые кадры</span>
                  <span className="text-xs font-mono font-semibold text-[#C9D1E3]">
                    {validDoneResult.sampleCount ?? 0} (
                    {Math.round((validDoneResult.validSampleRatio ?? 0) * 100)}%)
                  </span>
                </div>
              </div>

              {/* Personal Individual Alpha Frequency (IAF) Callout */}
              {typeof validDoneResult.iafHz === 'number' &&
                Number.isFinite(validDoneResult.iafHz) && (
                  <div className="p-3.5 rounded-xl bg-[#A78BFA]/10 border border-[#A78BFA]/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-[#DDD6FE]">
                      <Waves className="w-4 h-4 text-[#A78BFA] shrink-0" />
                      <span className="font-semibold">
                        Личная альфа-частота (IAF): {validDoneResult.iafHz.toFixed(1)} Гц
                      </span>
                    </div>
                    <span className="text-[11px] text-[#C4B5FD]">
                      Частотные полосы θ/α/β сдвинуты под ваш пик альфа-ритма
                    </span>
                  </div>
                )}

              {/* Info Callout */}
              <div className="p-4 rounded-xl bg-[#1A2236] border border-white/5 flex items-start gap-3 text-xs text-[#A3ACC2] leading-relaxed">
                <Info className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
                <span>
                  Как это работает: пока показатель выше порога — экран чистый. Если опускается
                  ниже — экран плавно затемняется. Когда внимание возвращается, затемнение исчезает
                  само.
                </span>
              </div>

              {/* Action Row */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => void handleEnterCalibration()}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A2236] hover:bg-white/10 text-xs font-semibold text-[#EEF1F8] border border-white/10 transition-colors cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>Повторить ({calibrationDurationSeconds} с)</span>
                </button>
                <button
                  type="button"
                  onClick={handleFinishCalibrationAndStartSession}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#FF7A2F] hover:bg-[#ff8944] text-white text-xs font-semibold shadow-[0_4px_16px_rgba(255,122,47,0.35)] transition-all cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Применить и начать сессию</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}
      </div>
    </div>
  );
};
