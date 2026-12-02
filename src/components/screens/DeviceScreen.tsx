import React, { useEffect, useState } from 'react';
import {
  RotateCw,
  Bluetooth,
  Battery,
  Headphones,
  Play,
  Check,
  Target,
  ArrowRight,
  AlertTriangle,
  Link2,
  Unlink,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Activity,
  Waves,
  ChevronDown,
  ChevronUp,
  Loader2,
  TrendingDown,
  TrendingUp,
  SlidersHorizontal,
  Radio,
  RotateCcw,
  Terminal,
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
import { EEGRecordingPlayer } from '../settings/EEGRecordingPlayer';
import { SignalQualityGuide } from '../settings/SignalQualityGuide';
import headbandHero from '../../assets/headband-hero.webp';

function isCalibrationValid(result: CalibrationResult | null): boolean {
  return Boolean(
    result && (result.sampleCount ?? 0) >= 20 && result.confidence > 0
  );
}

function tierColorHex(
  tier: ElectrodeFitTier,
  isStreamActive: boolean,
  channelOk: boolean
): string {
  if (!isStreamActive) return '#F87171';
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

function tierChipClasses(
  tier: ElectrodeFitTier,
  isStreamActive: boolean,
  channelOk: boolean
): { chip: string; value: string } {
  if (!isStreamActive) {
    return {
      chip: 'bg-[#F87171]/[0.12] text-[#FCA5A5]',
      value: 'text-[#6E7891]',
    };
  }
  switch (tier) {
    case 'good':
      return {
        chip: 'bg-[#34D399]/[0.12] text-[#6EE7B7]',
        value: 'text-[#6EE7B7]',
      };
    case 'acceptable':
      return {
        chip: 'bg-[#F59E0B]/[0.15] text-[#FCD34D]',
        value: 'text-[#FCD34D]',
      };
    case 'poor':
    case 'open':
      return {
        chip: 'bg-[#F87171]/[0.12] text-[#FCA5A5]',
        value: 'text-[#FCA5A5]',
      };
    case 'unmeasured':
    default:
      return channelOk
        ? {
            chip: 'bg-[#34D399]/[0.12] text-[#6EE7B7]',
            value: 'text-[#A3ACC2]',
          }
        : {
            chip: 'bg-[#F87171]/[0.12] text-[#FCA5A5]',
            value: 'text-[#FCA5A5]',
          };
  }
}

export const DeviceScreen: React.FC = () => {
  const {
    isTauri,
    settings,
    updateSettings,
    deviceStatus,
    telemetry,
    fitHoldMs,
    fitVerified,
    lastFitResistance,
    connectBrainBitDevice,
    disconnectBrainBitDevice,
    startFitCheck,
    startEegStreamFromFitCheck,
    setElectrodeContact,
    isCalibrating,
    calibrationDurationSeconds,
    setCalibrationDuration,
    calibrationProgress,
    calibrationRemainingSeconds,
    startCalibration,
    cancelCalibration,
    applyCalibration,
    resetCalibration,
    calibrationResult,
    activeCalibration,
    networkBridgeStatus,
    refreshNetworkBridgeStatus,
    setNetworkBridgeConfig,
    recording,
    recordingStatus,
    setOnboardingStep,
    setActiveNav,
  } = useFocusStore();

  const [isScanning, setIsScanning] = useState(false);
  const [connectingAddress, setConnectingAddress] = useState<string | null>(null);
  const [isSwitchingMode, setIsSwitchingMode] = useState(false);
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredBrainBitDevice[]>([]);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanSdkAvailable, setScanSdkAvailable] = useState<boolean | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [fitActionError, setFitActionError] = useState<string | null>(null);
  const [openToolTab, setOpenToolTab] = useState<'none' | 'player' | 'guide'>('none');
  const [udpPortInput, setUdpPortInput] = useState<string>(
    String(networkBridgeStatus?.udpPort ?? 17890)
  );
  const [wsPortInput, setWsPortInput] = useState<string>(
    String(networkBridgeStatus?.wsPort ?? 17891)
  );
  const [isApplyingBridge, setIsApplyingBridge] = useState(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [bridgePanelOpen, setBridgePanelOpen] = useState(false);

  const isSimulator = settings.deviceSource === 'simulator';
  const isExternal = settings.deviceSource === 'external';
  const isBluetooth = settings.deviceSource === 'bluetooth';
  const isBleConnected = isBluetooth && deviceStatus.connected;
  const isExternalListening = Boolean(
    networkBridgeStatus?.udpActive || networkBridgeStatus?.wsActive
  );
  const isStreamActive = isSimulator || isBleConnected;
  const isSourceActive = isStreamActive || (isExternal && isExternalListening);
  const streamMode = deviceStatus.streamMode ?? 'idle';
  const isFitCheckMode = isBleConnected && streamMode === 'resist';
  const isBleSignalMode = isBleConnected && streamMode === 'signal';
  const sdkAvailable =
    deviceStatus.sdkAvailable !== false &&
    deviceStatus.connectionState !== 'sdk_unavailable' &&
    scanSdkAvailable !== false;

  useEffect(() => {
    void refreshNetworkBridgeStatus();
  }, [refreshNetworkBridgeStatus]);

  useEffect(() => {
    if (networkBridgeStatus) {
      setUdpPortInput(String(networkBridgeStatus.udpPort));
      setWsPortInput(String(networkBridgeStatus.wsPort));
    }
  }, [networkBridgeStatus?.udpPort, networkBridgeStatus?.wsPort]);

  const parsePort = (raw: string, fallback: number): number | null => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1024 || parsed > 65535) {
      return null;
    }
    return parsed || fallback;
  };

  const handleApplyBridgeConfig = async (enabledOverride?: boolean) => {
    setBridgeError(null);
    const udpPort = parsePort(udpPortInput, 17890);
    const wsPort = parsePort(wsPortInput, 17891);
    if (udpPort === null || wsPort === null) {
      setBridgeError('Порты UDP и WebSocket должны быть целыми числами в диапазоне 1024–65535.');
      return;
    }
    const nextEnabled = enabledOverride ?? Boolean(networkBridgeStatus?.enabled);
    setIsApplyingBridge(true);
    try {
      await setNetworkBridgeConfig({ enabled: nextEnabled, udpPort, wsPort });
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsApplyingBridge(false);
    }
  };

  const sourceLabelFor = (src?: 'simulator' | 'bluetooth' | 'external'): string => {
    if (src === 'bluetooth') return 'BrainBit BLE';
    if (src === 'external') return 'Внешнее ПО';
    return 'Симулятор';
  };

  // --- BLE Actions ---
  const handleScan = async () => {
    setIsScanning(true);
    setScanMessage(null);
    setActionError(null);
    try {
      const res = await tauriBridge.scanBrainBitDevices(4000);
      setScanSdkAvailable(res.sdkAvailable);
      setDiscoveredDevices(res.devices);
      setScanMessage(res.message);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsScanning(false);
    }
  };

  const handleConnect = async (address: string) => {
    setConnectingAddress(address);
    setActionError(null);
    setFitActionError(null);
    try {
      const status = await connectBrainBitDevice(address, 'resist');
      if (!status.connected) {
        setActionError(
          status.statusMessage || 'Не удалось установить соединение с BrainBit BLE.'
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnectingAddress(null);
    }
  };

  const handleDisconnect = async () => {
    setConnectingAddress(deviceStatus.deviceAddress ?? 'disconnect');
    setActionError(null);
    setFitActionError(null);
    try {
      await disconnectBrainBitDevice();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnectingAddress(null);
    }
  };

  // --- Fit Check & EEG Stream Switch Actions ---
  const handleSwitchMode = async (mode: 'resist' | 'signal') => {
    setIsSwitchingMode(true);
    setFitActionError(null);
    try {
      if (mode === 'resist') {
        await startFitCheck();
      } else {
        await startEegStreamFromFitCheck();
      }
    } catch (err) {
      setFitActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSwitchingMode(false);
    }
  };

  const handleStartRecalibrate = async () => {
    setFitActionError(null);
    if (isExternal) {
      setFitActionError(
        'В режиме внешнего ПО пороги [нижняя..верхняя] передаются внешним приложением. Калибровка ЭЭГ доступна для BrainBit BLE и Симулятора.'
      );
      return;
    }
    if (!isSimulator && !isBleConnected) {
      setOnboardingStep('connect');
      setActiveNav('onboarding');
      return;
    }
    if (isBleConnected && streamMode !== 'signal') {
      setIsSwitchingMode(true);
      try {
        await startEegStreamFromFitCheck();
      } catch (err) {
        setFitActionError(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setIsSwitchingMode(false);
      }
    }
    startCalibration(calibrationDurationSeconds);
    setOnboardingStep('calibrating');
    setActiveNav('onboarding');
  };

  // --- Real Electrode & Fit Check State (matching ElectrodeCard.tsx) ---
  const quality = !isStreamActive
    ? { t3: false, t4: false, o1: false, o2: false }
    : telemetry?.signalQuality ??
      (isSimulator
        ? { t3: true, t4: true, o1: true, o2: true }
        : { t3: false, t4: false, o1: false, o2: false });

  const resistance = !isStreamActive
    ? undefined
    : isSimulator
      ? telemetry?.resistanceKOhm
      : isFitCheckMode
        ? telemetry?.resistanceKOhm
        : lastFitResistance ?? undefined;

  const liveGoodCount = isStreamActive
    ? [quality.t3, quality.t4, quality.o1, quality.o2].filter(Boolean).length
    : 0;
  const allQualityOk = isStreamActive && liveGoodCount === 4;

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
    isStreamActive ? resistance : undefined,
    quality,
    effectiveHoldMs
  );

  // During active BLE signal mode, display real live contact count (e.g. 4/4 OK)
  // even when Fit Check was skipped or resistance is not currently streaming.
  const isBleSignalWithoutFitData = isBleSignalMode && !lastFitResistance;
  const displayedOkCount = isBleSignalMode
    ? liveGoodCount
    : isFitCheckMode
      ? diagnostic.usableCount
      : isSimulator && diagnostic.status !== 'unmeasured'
        ? diagnostic.usableCount
        : liveGoodCount;

  const formatResistance = (ch: EEGChannel): string => {
    if (!isStreamActive) return '—';
    const val = resistance?.[ch];
    if (val === undefined) {
      if (isBleSignalMode) {
        return quality[ch] ? '—' : 'Обрыв';
      }
      return '—';
    }
    if (val === null || !Number.isFinite(val)) {
      return 'Обрыв (∞)';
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
    isSignalOkFallback: boolean;
  }> = [
    {
      key: 't3',
      id: 'T3',
      name: 'Левый висок',
      ok: isStreamActive && quality.t3,
      tier: classifyElectrodeImpedance(resistance?.t3, quality.t3),
      val: formatResistance('t3'),
      isSignalOkFallback: isBleSignalMode && resistance?.t3 === undefined && quality.t3,
    },
    {
      key: 't4',
      id: 'T4',
      name: 'Правый висок',
      ok: isStreamActive && quality.t4,
      tier: classifyElectrodeImpedance(resistance?.t4, quality.t4),
      val: formatResistance('t4'),
      isSignalOkFallback: isBleSignalMode && resistance?.t4 === undefined && quality.t4,
    },
    {
      key: 'o1',
      id: 'O1',
      name: 'Затылок слева',
      ok: isStreamActive && quality.o1,
      tier: classifyElectrodeImpedance(resistance?.o1, quality.o1),
      val: formatResistance('o1'),
      isSignalOkFallback: isBleSignalMode && resistance?.o1 === undefined && quality.o1,
    },
    {
      key: 'o2',
      id: 'O2',
      name: 'Затылок справа',
      ok: isStreamActive && quality.o2,
      tier: classifyElectrodeImpedance(resistance?.o2, quality.o2),
      val: formatResistance('o2'),
      isSignalOkFallback: isBleSignalMode && resistance?.o2 === undefined && quality.o2,
    },
  ];

  // --- Calibration state ---
  const matchesCurrentSource = (cal: CalibrationResult | null): boolean =>
    Boolean(cal && (!cal.deviceSource || cal.deviceSource === settings.deviceSource));

  const appliedForSource =
    activeCalibration &&
    matchesCurrentSource(activeCalibration) &&
    isCalibrationValid(activeCalibration)
      ? activeCalibration
      : null;
  const latestResultForSource =
    calibrationResult && matchesCurrentSource(calibrationResult) ? calibrationResult : null;
  const latestValidForSource =
    latestResultForSource && isCalibrationValid(latestResultForSource)
      ? latestResultForSource
      : null;
  const latestFailedForSource =
    latestResultForSource && !isCalibrationValid(latestResultForSource)
      ? latestResultForSource
      : null;

  const displayedCalibration = latestValidForSource ?? appliedForSource;
  const isDisplayedApplied = Boolean(
    displayedCalibration &&
      appliedForSource &&
      displayedCalibration.calibratedAt === appliedForSource.calibratedAt &&
      displayedCalibration.recommendedThreshold === appliedForSource.recommendedThreshold
  );

  const formatCalibrationDate = (iso?: string) => {
    const dt = iso ? new Date(iso) : new Date();
    return `калибровка от ${dt.toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
    })}, ${dt.toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
    })}`;
  };

  const baselineLabel = displayedCalibration
    ? `${formatCalibrationDate(displayedCalibration.calibratedAt)} · ${
        displayedCalibration.mode === 'relaxation' ? 'Спокойствие' : 'Фокус'
      }`
    : isSimulator
      ? 'демо-режим · калибровка ещё не проводилась'
      : isExternal
        ? 'внешнее ПО · границы коридора задаются входящими пакетами UDP/WS'
        : 'индивидуальные пороги ещё не настроены';

  const statusPillStyle = !isSourceActive
    ? isExternal && !networkBridgeStatus?.enabled
      ? 'bg-white/[0.06] text-[#A3ACC2]'
      : 'bg-[#F87171]/[0.12] text-[#FCA5A5]'
    : isFitCheckMode
      ? 'bg-[#F59E0B]/[0.15] text-[#FCD34D]'
      : 'bg-[#34D399]/[0.12] text-[#6EE7B7]';

  const statusDotStyle = !isSourceActive
    ? isExternal && !networkBridgeStatus?.enabled
      ? 'bg-[#6E7891]'
      : 'bg-[#F87171] shadow-[0_0_0_3px_rgba(248,113,113,0.18)]'
    : isFitCheckMode
      ? 'bg-[#FBBF24] shadow-[0_0_0_3px_rgba(251,191,36,0.18)]'
      : 'bg-[#34D399] shadow-[0_0_0_3px_rgba(52,211,153,0.18)]';

  const countBadgeStyle =
    displayedOkCount === 4
      ? 'bg-[#34D399]/[0.12] text-[#6EE7B7]'
      : displayedOkCount > 0
        ? 'bg-[#F59E0B]/[0.12] text-[#FCD34D]'
        : 'bg-[#F87171]/[0.12] text-[#FCA5A5]';

  const diagnosticBannerStyle = !isStreamActive
    ? 'bg-white/[0.03] border-white/[0.08] text-[#A3ACC2]'
    : isBleSignalMode
      ? allQualityOk
        ? 'bg-[#34D399]/[0.10] border-[#34D399]/[0.25] text-[#A7F3D0]'
        : 'bg-[#F87171]/[0.10] border-[#F87171]/[0.30] text-[#FCA5A5]'
      : diagnostic.status === 'verified'
        ? 'bg-[#34D399]/[0.10] border-[#34D399]/[0.25] text-[#A7F3D0]'
        : diagnostic.status === 'stabilizing'
          ? 'bg-[#38BDF8]/[0.10] border-[#38BDF8]/[0.30] text-[#BAE6FD]'
          : diagnostic.status === 'unmeasured'
            ? 'bg-white/[0.03] border-white/[0.08] text-[#C9D1E3]'
            : 'bg-[#F59E0B]/[0.10] border-[#F59E0B]/[0.30] text-[#FDE68A]';

  const toggleToolTab = (tab: 'player' | 'guide') => {
    setOpenToolTab((prev) => (prev === tab ? 'none' : tab));
  };

  const renderExternalBridgeControls = () => {
    const lastFrame = networkBridgeStatus?.lastFrame;
    const enabled = Boolean(networkBridgeStatus?.enabled);
    const udpActive = Boolean(networkBridgeStatus?.udpActive);
    const wsActive = Boolean(networkBridgeStatus?.wsActive);
    const packetsReceived = networkBridgeStatus?.packetsReceived ?? 0;

    return (
      <div className="p-4 rounded-xl bg-[#0E1322] border border-[#38BDF8]/25 space-y-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Radio className={`w-4 h-4 shrink-0 ${isExternalListening ? 'text-[#34D399]' : 'text-[#38BDF8]'}`} />
            <div>
              <div className="text-[13px] font-semibold text-[#EEF1F8]">
                Внешнее ПО (UDP / WebSocket мост)
              </div>
              <div className="text-[11px] text-[#6E7891]">
                Приём <span className="font-mono text-[#A3ACC2]">[нижняя, верхняя, текущее]</span> строго на{' '}
                <span className="font-mono text-[#A3ACC2]">127.0.0.1</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-[11px] text-[#A3ACC2]">
              {enabled ? 'Включён' : 'Выключен'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Включить локальный UDP/WS мост"
              disabled={isApplyingBridge}
              onClick={() => void handleApplyBridgeConfig(!enabled)}
              className={`w-[42px] h-[24px] rounded-full transition-colors relative shrink-0 cursor-pointer disabled:opacity-50 ${
                enabled ? 'bg-[#34D399]' : 'bg-[#2A3350]'
              }`}
            >
              <span
                className={`block w-[18px] h-[18px] rounded-full transition-all duration-200 absolute top-[3px] ${
                  enabled ? 'left-[21px] bg-[#0B0F1A]' : 'left-[3px] bg-[#C9D1E3]'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Listening status badges & Packet Counter */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] flex items-center gap-1.5 ${
              udpActive
                ? 'bg-[#34D399]/10 border-[#34D399]/30 text-[#6EE7B7]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#A3ACC2]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${udpActive ? 'bg-[#34D399]' : 'bg-[#6E7891]'}`}
            />
            UDP :{networkBridgeStatus?.udpPort ?? 17890} · {udpActive ? 'слушает' : 'выкл'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] flex items-center gap-1.5 ${
              wsActive
                ? 'bg-[#34D399]/10 border-[#34D399]/30 text-[#6EE7B7]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#A3ACC2]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${wsActive ? 'bg-[#34D399]' : 'bg-[#6E7891]'}`}
            />
            WS :{networkBridgeStatus?.wsPort ?? 17891} · {wsActive ? 'слушает' : 'выкл'}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-[#131A2A] border border-white/[0.07] font-mono text-[11px] text-[#C9D1E3]">
            Пакетов: <strong className="text-[#EEF1F8]">{packetsReceived.toLocaleString('ru-RU')}</strong>
          </span>
        </div>

        {/* Ports Config + Apply */}
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10.5px] text-[#A3ACC2]">Порт UDP</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={udpPortInput}
              onChange={(e) => setUdpPortInput(e.target.value)}
              aria-label="Порт UDP моста"
              className="w-24 h-[32px] px-2.5 rounded-lg bg-[#131A2A] border border-white/10 focus:border-[#38BDF8]/50 outline-none font-mono text-xs text-[#EEF1F8]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10.5px] text-[#A3ACC2]">Порт WebSocket</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={wsPortInput}
              onChange={(e) => setWsPortInput(e.target.value)}
              aria-label="Порт WebSocket моста"
              className="w-24 h-[32px] px-2.5 rounded-lg bg-[#131A2A] border border-white/10 focus:border-[#38BDF8]/50 outline-none font-mono text-xs text-[#EEF1F8]"
            />
          </label>
          <button
            type="button"
            disabled={isApplyingBridge}
            onClick={() => void handleApplyBridgeConfig()}
            className="h-[32px] px-3.5 rounded-lg bg-[#FF7A2F] hover:bg-[#ff8944] text-[#1A0E06] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isApplyingBridge && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>Применить</span>
          </button>
          <button
            type="button"
            disabled={isApplyingBridge}
            onClick={() => void refreshNetworkBridgeStatus()}
            title="Обновить статус моста"
            className="h-[32px] px-2.5 rounded-lg bg-[#1A2236] hover:bg-[#232D46] border border-white/[0.08] text-[#C9D1E3] hover:text-[#EEF1F8] flex items-center gap-1 text-xs cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Статус</span>
          </button>
        </div>

        {/* Last received frame readout */}
        <div className="p-2.5 rounded-lg bg-[#131A2A] border border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="text-[#A3ACC2]">Последний кадр [нижн., верхн., тек.]:</span>
          {lastFrame ? (
            <span className="font-mono text-[#EEF1F8] flex items-center gap-1.5 flex-wrap">
              <span className="px-1.5 py-0.5 rounded bg-[#38BDF8]/15 text-[#7DD3FC] uppercase text-[10px]">
                {lastFrame.protocol}
              </span>
              <span>
                [{Math.round(lastFrame.lowerBound)}%, {Math.round(lastFrame.upperBound)}%,{' '}
                <strong className="text-[#34D399]">{lastFrame.currentValue.toFixed(1)}%</strong>]
              </span>
              {lastFrame.invert && (
                <span className="px-1.5 py-0.5 rounded bg-[#FBBF24]/15 text-[#FDE68A] text-[10px]">
                  инверсия
                </span>
              )}
            </span>
          ) : (
            <span className="font-mono text-[#6E7891]">ожидание пакетов…</span>
          )}
        </div>

        {/* Bridge Error */}
        {(bridgeError || networkBridgeStatus?.lastError) && (
          <div
            role="alert"
            className="p-2.5 rounded-lg bg-[#F87171]/10 border border-[#F87171]/30 text-[11px] text-[#FCA5A5] flex items-start gap-2"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-[#F87171] shrink-0 mt-0.5" />
            <span>{bridgeError || networkBridgeStatus?.lastError}</span>
          </div>
        )}

        {/* 1-line CLI test hint */}
        <div className="p-2.5 rounded-lg bg-[#0B0F1A] border border-white/[0.07] space-y-1">
          <div className="flex items-center gap-1.5 text-[10.5px] text-[#A3ACC2]">
            <Terminal className="w-3 h-3 text-[#38BDF8]" />
            <span>Быстрый тест из терминала (10 Гц по UDP):</span>
          </div>
          <code className="block font-mono text-[11px] text-[#7DD3FC] select-text break-all">
            node scripts/external-bridge-demo.mjs
          </code>
        </div>

        {!isTauri && (
          <p className="text-[10.5px] text-[#6E7891]">
            Локальные сокеты UDP/WS активны в десктопном приложении FocusGlass (.exe).
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="w-full pt-7 px-8 pb-8 space-y-4 animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h1 className="text-[28px] leading-[1.15] font-bold tracking-tight text-[#EEF1F8]">
            Устройство
          </h1>
          <p className="text-[15px] text-[#A3ACC2] mt-1.5">
            Подключение BrainBit BLE, проверка посадки электродов и личная калибровка.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setOnboardingStep('connect');
            setActiveNav('onboarding');
          }}
          className="h-[36px] px-4 rounded-[10px] bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.10] text-[#C9D1E3] hover:text-[#EEF1F8] text-[13px] font-medium flex items-center gap-2 transition-colors cursor-pointer"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#FF7A2F]" />
          <span>Мастер настройки</span>
        </button>
      </div>

      {/* Asymmetric 2-column grid matching Liquid Glass 2.0 layout */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,459fr)_minmax(0,521fr)] gap-4 items-start">
        {/* Left: Connection & Real BrainBit BLE Discovery Card */}
        <div className="p-6 rounded-[20px] bg-[#131A2A] border border-white/[0.06] flex flex-col justify-between space-y-5">
          <div className="space-y-5">
            {/* Device identity & pills */}
            <div className="flex items-center gap-4">
              <div className="w-[116px] h-[88px] rounded-[16px] bg-[#0E1322] p-2 flex items-center justify-center shrink-0">
                <img
                  src={headbandHero}
                  alt="BrainBit"
                  className="w-full h-full object-contain rounded-[6px]"
                />
              </div>

              <div className="min-w-0 flex-1">
                <h2 className="text-[19px] leading-[1.2] font-bold tracking-tight text-[#EEF1F8] truncate">
                  {isSimulator
                    ? 'Симулятор ЭЭГ'
                    : isExternal
                      ? 'Внешнее ПО (UDP/WS)'
                      : deviceStatus.deviceName || 'BrainBit BLE'}
                </h2>
                {isBluetooth && (deviceStatus.deviceAddress || deviceStatus.serialNumber) && (
                  <p className="text-[11px] text-[#6E7891] font-mono mt-1 truncate">
                    {deviceStatus.deviceAddress}
                    {deviceStatus.serialNumber ? ` · S/N ${deviceStatus.serialNumber}` : ''}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 mt-2.5">
                  <span
                    className={`h-[26px] px-3 rounded-full flex items-center gap-2 text-[12px] font-medium ${statusPillStyle}`}
                  >
                    <span className={`w-2 h-2 rounded-full ${statusDotStyle}`} />
                    <span>
                      {isSimulator
                        ? 'Демо-поток'
                        : isExternal
                          ? isExternalListening
                            ? 'Мост слушает'
                            : networkBridgeStatus?.enabled
                              ? 'Мост запускается'
                              : 'Мост выключен'
                          : isBleConnected
                            ? isFitCheckMode
                              ? 'Проверка посадки'
                              : isBleSignalMode
                                ? 'ЭЭГ 250 Гц'
                                : 'Подключён'
                            : 'Отключён'}
                    </span>
                  </span>

                  {!isExternal && (
                    <span className="h-[26px] px-3 rounded-full bg-white/[0.06] text-[#C9D1E3] flex items-center gap-1.5 text-[12px] font-medium tabular-nums">
                      <Battery className="w-3.5 h-3.5 text-[#C9D1E3]" />
                      <span>
                        {isStreamActive ? `${deviceStatus.batteryPercentage}%` : '—'}
                      </span>
                    </span>
                  )}

                  <span className="h-[26px] px-3 rounded-full bg-white/[0.06] text-[#C9D1E3] flex items-center text-[12px] font-medium tabular-nums">
                    {isExternal
                      ? `UDP ${networkBridgeStatus?.udpPort ?? 17890}`
                      : `${deviceStatus.samplingRateHz || 250} Гц`}
                  </span>
                </div>
              </div>
            </div>

            <div className="h-px bg-white/[0.07]" />

            {/* Signal Source Selector (3 Options: BrainBit BLE / Симулятор / Внешнее ПО) */}
            <div>
              <div className="text-[14px] font-semibold text-[#EEF1F8]">Источник сигнала</div>
              <div className="mt-2.5 p-[4px] rounded-[12px] bg-[#0E1322] border border-white/[0.07] grid grid-cols-1 sm:grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    setFitActionError(null);
                    setScanSdkAvailable(null);
                    updateSettings({ deviceSource: 'bluetooth' });
                  }}
                  className={`min-h-[38px] px-2.5 rounded-[9px] flex items-center justify-center gap-1.5 text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isBluetooth
                      ? 'bg-[#FF7A2F] text-[#1A0E06]'
                      : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
                  }`}
                >
                  <Headphones className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">BrainBit BLE</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanMessage(null);
                    setActionError(null);
                    setFitActionError(null);
                    updateSettings({ deviceSource: 'simulator' });
                  }}
                  className={`min-h-[38px] px-2.5 rounded-[9px] flex items-center justify-center gap-1.5 text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isSimulator
                      ? 'bg-[#FF7A2F] text-[#1A0E06]'
                      : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
                  }`}
                >
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Симулятор</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanMessage(null);
                    setActionError(null);
                    setFitActionError(null);
                    updateSettings({ deviceSource: 'external' });
                    void refreshNetworkBridgeStatus();
                  }}
                  className={`min-h-[38px] px-2.5 rounded-[9px] flex items-center justify-center gap-1.5 text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isExternal
                      ? 'bg-[#FF7A2F] text-[#1A0E06]'
                      : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Внешнее ПО (UDP/WS)</span>
                </button>
              </div>
            </div>

            {/* Status message & errors */}
            {deviceStatus.statusMessage && (
              <div
                className={`p-3 rounded-xl border text-[11px] leading-relaxed flex items-start gap-2 ${
                  isSimulator || isExternal || isBleConnected || sdkAvailable
                    ? 'bg-white/[0.03] border-white/[0.08] text-[#A3ACC2]'
                    : 'bg-[#F59E0B]/[0.10] border-[#F59E0B]/[0.30] text-[#FDE68A]'
                }`}
              >
                {isBluetooth && !isBleConnected && !sdkAvailable && (
                  <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                )}
                <span>{deviceStatus.statusMessage}</span>
              </div>
            )}

            {actionError && (
              <div
                role="alert"
                className="p-3 rounded-xl border bg-[#F87171]/[0.10] border-[#F87171]/[0.30] text-[12px] text-[#FCA5A5] flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
                <span>{actionError}</span>
              </div>
            )}

            {/* Source-Specific Panel: BrainBit BLE / Simulator / External Bridge */}
            {isBluetooth ? (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[#EEF1F8]">
                      Поиск BrainBit по Bluetooth LE
                    </div>
                    <p className="text-[11px] text-[#6E7891] mt-0.5 leading-relaxed">
                      Вставьте заряженный аккумулятор. Не добавляйте BrainBit в настройках
                      Bluetooth ОС — подключайтесь напрямую здесь.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleScan()}
                    disabled={isScanning || connectingAddress !== null || !sdkAvailable}
                    className="h-[36px] px-4 rounded-[10px] bg-[#1F2840] hover:bg-[#273250] border border-white/[0.10] text-[13px] font-medium text-[#EEF1F8] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                    <span>{isScanning ? 'Сканирование (4 с)...' : 'Найти BrainBit BLE'}</span>
                  </button>

                  {isBleConnected && (
                    <button
                      type="button"
                      onClick={() => void handleDisconnect()}
                      disabled={connectingAddress !== null}
                      className="h-[36px] px-4 rounded-[10px] bg-[#F87171]/[0.10] hover:bg-[#F87171]/[0.18] border border-[#F87171]/[0.28] text-[#FCA5A5] text-[13px] font-medium flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {connectingAddress !== null ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Unlink className="w-3.5 h-3.5" />
                      )}
                      <span>{connectingAddress !== null ? 'Отключение...' : 'Отключить'}</span>
                    </button>
                  )}
                </div>

                {!sdkAvailable && (
                  <p className="text-[11px] text-[#FDE68A] p-2.5 rounded-xl bg-[#F59E0B]/[0.10] border border-[#F59E0B]/[0.30] leading-relaxed">
                    Не найдена библиотека <code className="font-mono">neurosdk2-x64.dll</code>.
                    Запустите <code className="font-mono">scripts/fetch-neurosdk2.ps1</code> или
                    положите DLL рядом с приложением.
                  </p>
                )}

                {scanMessage && (
                  <p className="text-[11px] text-[#A3ACC2] p-2.5 rounded-xl bg-[#0E1322] border border-white/[0.08]">
                    {scanMessage}
                  </p>
                )}

                {discoveredDevices.length > 0 && (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                    {discoveredDevices.map((dev) => {
                      const isThisConnected =
                        isBleConnected &&
                        deviceStatus.deviceAddress?.toUpperCase() === dev.address.toUpperCase();
                      const isConnectingThis =
                        connectingAddress?.toUpperCase() === dev.address.toUpperCase();

                      return (
                        <div
                          key={dev.address}
                          className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#0E1322] border border-white/[0.08] text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Bluetooth className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                              <span className="font-mono font-semibold text-[#EEF1F8] truncate">
                                {dev.name}
                              </span>
                              {dev.family && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#38BDF8]/15 text-[#7DD3FC] font-mono">
                                  {dev.family}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#6E7891] font-mono mt-0.5 truncate">
                              {dev.address}
                              {dev.serialNumber ? ` · S/N ${dev.serialNumber}` : ''}
                              {typeof dev.rssi === 'number' ? ` · ${dev.rssi} dBm` : ''}
                            </div>
                          </div>

                          {isThisConnected ? (
                            <button
                              type="button"
                              disabled={connectingAddress !== null}
                              onClick={() => void handleDisconnect()}
                              className="h-[30px] px-3 rounded-lg bg-[#F87171]/15 hover:bg-[#F87171]/25 border border-[#F87171]/30 text-[#FCA5A5] text-[11px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45"
                            >
                              <Unlink className="w-3 h-3" />
                              <span>Отключить</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={connectingAddress !== null}
                              onClick={() => void handleConnect(dev.address)}
                              className="h-[30px] px-3 rounded-lg bg-[#FF7A2F] hover:bg-[#ff8944] text-[#1A0E06] text-[11px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45"
                            >
                              {isConnectingThis ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Link2 className="w-3 h-3" />
                              )}
                              <span>{isConnectingThis ? 'Подключение...' : 'Подключить'}</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : isExternal ? (
              renderExternalBridgeControls()
            ) : (
              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.06] space-y-2.5 text-xs text-[#A3ACC2]">
                <p className="leading-relaxed">
                  Активен синтетический генератор 250 Гц (альфа / бета / тета). Используйте клавиши{' '}
                  <span className="font-mono text-[#EEF1F8]">1–5</span> для смены состояний и
                  нажимайте на электроды справа, чтобы проверить реакцию на обрыв контакта.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setScanSdkAvailable(null);
                      setActionError(null);
                      updateSettings({ deviceSource: 'bluetooth' });
                    }}
                    className="h-[34px] px-3.5 rounded-[10px] bg-[#1F2840] hover:bg-[#273250] border border-white/[0.10] text-[#EEF1F8] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Bluetooth className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>Подключить физический BrainBit</span>
                  </button>
                </div>
              </div>
            )}

            {/* Collapsible External Bridge Card when BLE/Simulator is selected */}
            {!isExternal && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setBridgePanelOpen((open) => !open)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#0E1322] hover:bg-[#161F34] border border-white/[0.07] flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-[#C9D1E3] font-medium">
                    <Radio
                      className={`w-3.5 h-3.5 ${
                        isExternalListening ? 'text-[#34D399]' : 'text-[#38BDF8]'
                      }`}
                    />
                    <span>Сетевой мост внешнего ПО (UDP/WS)</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono ${
                        isExternalListening
                          ? 'bg-[#34D399]/15 text-[#6EE7B7]'
                          : 'bg-white/[0.06] text-[#6E7891]'
                      }`}
                    >
                      {isExternalListening
                        ? `активен · ${networkBridgeStatus?.packetsReceived ?? 0}`
                        : 'выкл'}
                    </span>
                  </span>
                  {bridgePanelOpen ? (
                    <ChevronUp className="w-3.5 h-3.5 text-[#A3ACC2]" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-[#A3ACC2]" />
                  )}
                </button>
                {bridgePanelOpen && <div className="mt-2.5">{renderExternalBridgeControls()}</div>}
              </div>
            )}
          </div>
        </div>

        {/* Right: Real Sensors & Fit Check Card */}
        <div className="p-6 rounded-[20px] bg-[#131A2A] border border-white/[0.06] flex flex-col justify-between space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold text-[#EEF1F8]">
                Датчики и проверка посадки
              </h2>
              <p className="text-[11px] text-[#6E7891] mt-0.5">
                BrainBit 10-20 · норма ≤ 800 кОм (отлично ≤ 500 кОм)
              </p>
            </div>
            <div className="flex items-center gap-2">
              {isFitCheckMode && (fitVerified || diagnostic.status === 'verified') && (
                <span className="h-[26px] px-2.5 rounded-full bg-[#34D399]/[0.15] text-[#6EE7B7] text-[11px] font-semibold flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Посадка ОК</span>
                </span>
              )}
              <span
                className={`h-[26px] px-3 rounded-full text-[12px] font-medium flex items-center gap-1.5 ${countBadgeStyle}`}
              >
                {displayedOkCount === 4 ? (
                  <Check className="w-3 h-3" strokeWidth={2.5} />
                ) : (
                  <AlertTriangle className="w-3 h-3" />
                )}
                <span>{displayedOkCount} из 4</span>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[185px_1fr] gap-5 items-center">
            {/* Top-down Head Schematic */}
            <div className="flex flex-col items-center">
              <svg className="w-[176px] h-[176px]" viewBox="0 0 200 200" aria-label="Схема электродов">
                {/* Nose */}
                <path
                  d="M 86 31 L 100 10 L 114 31"
                  fill="#1A2236"
                  stroke="#3A4560"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                {/* Ears */}
                <ellipse
                  cx="22"
                  cy="100"
                  rx="10"
                  ry="22"
                  fill="#1A2236"
                  stroke="#3A4560"
                  strokeWidth="2"
                />
                <ellipse
                  cx="178"
                  cy="100"
                  rx="10"
                  ry="22"
                  fill="#1A2236"
                  stroke="#3A4560"
                  strokeWidth="2"
                />
                {/* Head circumference */}
                <circle
                  cx="100"
                  cy="100"
                  r="72"
                  fill="#151C2E"
                  stroke="#3A4560"
                  strokeWidth="2"
                />
                {/* Headband strap */}
                <path
                  d="M 29.456 96.4 C 76.496 173.2 123.536 173.2 170.576 96.4"
                  fill="none"
                  stroke="#FF7A2F"
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeOpacity="0.45"
                />
                <text x="100" y="67" textAnchor="middle" fill="#6E7891" fontSize="11" fontWeight="500">
                  лоб
                </text>
                <text
                  x="100"
                  y="111"
                  textAnchor="middle"
                  fill="#6E7891"
                  fontSize="10.5"
                  fontWeight="500"
                >
                  вид сверху
                </text>

                {/* Electrode T3 */}
                <circle
                  cx="29.4"
                  cy="96.4"
                  r="17"
                  fill={tierColorHex(sensorRows[0].tier, isStreamActive, sensorRows[0].ok)}
                  fillOpacity="0.18"
                />
                <circle
                  cx="29.4"
                  cy="96.4"
                  r="11"
                  fill={tierColorHex(sensorRows[0].tier, isStreamActive, sensorRows[0].ok)}
                />
                <text x="29.4" y="99.8" textAnchor="middle" fill="#0B0F1A" fontSize="9.5" fontWeight="700">
                  T3
                </text>

                {/* Electrode T4 */}
                <circle
                  cx="170.6"
                  cy="96.4"
                  r="17"
                  fill={tierColorHex(sensorRows[1].tier, isStreamActive, sensorRows[1].ok)}
                  fillOpacity="0.18"
                />
                <circle
                  cx="170.6"
                  cy="96.4"
                  r="11"
                  fill={tierColorHex(sensorRows[1].tier, isStreamActive, sensorRows[1].ok)}
                />
                <text x="170.6" y="99.8" textAnchor="middle" fill="#0B0F1A" fontSize="9.5" fontWeight="700">
                  T4
                </text>

                {/* Electrode O1 */}
                <circle
                  cx="69.8"
                  cy="164.8"
                  r="17"
                  fill={tierColorHex(sensorRows[2].tier, isStreamActive, sensorRows[2].ok)}
                  fillOpacity="0.18"
                />
                <circle
                  cx="69.8"
                  cy="164.8"
                  r="11"
                  fill={tierColorHex(sensorRows[2].tier, isStreamActive, sensorRows[2].ok)}
                />
                <text x="69.8" y="168.2" textAnchor="middle" fill="#0B0F1A" fontSize="9.5" fontWeight="700">
                  O1
                </text>

                {/* Electrode O2 */}
                <circle
                  cx="130.2"
                  cy="164.8"
                  r="17"
                  fill={tierColorHex(sensorRows[3].tier, isStreamActive, sensorRows[3].ok)}
                  fillOpacity="0.18"
                />
                <circle
                  cx="130.2"
                  cy="164.8"
                  r="11"
                  fill={tierColorHex(sensorRows[3].tier, isStreamActive, sensorRows[3].ok)}
                />
                <text x="130.2" y="168.2" textAnchor="middle" fill="#0B0F1A" fontSize="9.5" fontWeight="700">
                  O2
                </text>
              </svg>
            </div>

            {/* Real Sensor Rows (no fake fallback kOhm values) */}
            <div className="space-y-2">
              {sensorRows.map((sensor) => {
                const classes = tierChipClasses(sensor.tier, isStreamActive, sensor.ok);
                return (
                  <div
                    key={sensor.id}
                    onClick={() => {
                      if (isSimulator) {
                        setElectrodeContact(sensor.key, !sensor.ok);
                      }
                    }}
                    title={
                      isSimulator
                        ? 'Симулятор: нажмите, чтобы переключить контакт электрода'
                        : 'Контакт измеряется физическим обручем BrainBit'
                    }
                    className={`h-[38px] px-2.5 rounded-xl flex items-center justify-between gap-3 border border-transparent transition-colors ${
                      isSimulator
                        ? 'hover:bg-white/[0.04] hover:border-white/[0.08] cursor-pointer'
                        : 'bg-white/[0.02]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-[9px] flex items-center justify-center text-[12px] font-bold shrink-0 ${classes.chip}`}
                      >
                        {sensor.id}
                      </span>
                      <span className="text-[13px] font-medium text-[#C9D1E3] truncate">
                        {sensor.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {sensor.isSignalOkFallback && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#34D399]/15 text-[#6EE7B7] font-medium">
                          ОК
                        </span>
                      )}
                      <span className={`text-[13px] font-mono tabular-nums ${classes.value}`}>
                        {sensor.val}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Real Fit Check Diagnostic Banner + 3 s Stability Progress */}
          <div className={`p-3.5 rounded-xl border text-[12px] space-y-2 ${diagnosticBannerStyle}`}>
            <div className="flex items-center justify-between gap-2 font-semibold">
              <span className="flex items-center gap-1.5">
                {isStreamActive &&
                ((isBleSignalMode && allQualityOk) ||
                  (!isBleSignalMode && diagnostic.status === 'verified')) ? (
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                ) : (
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {isExternal
                    ? 'Режим внешнего ПО (UDP/WS мост)'
                    : !isStreamActive
                      ? 'Нет активного подключения BrainBit'
                      : isBleSignalMode
                        ? allQualityOk
                          ? 'Поток ЭЭГ 250 Гц активен — контакт стабилен'
                          : 'Потеря контакта в потоке ЭЭГ'
                        : diagnostic.headline}
                </span>
              </span>
              <span className="font-mono shrink-0">
                {isExternal ? 'UDP/WS' : `${displayedOkCount}/4 ОК`}
              </span>
            </div>

            <p className="text-[11px] leading-relaxed opacity-90">
              {isExternal
                ? 'В режиме внешнего ПО FocusGlass получает готовые значения [нижняя, верхняя, текущее] по локальному мосту — проверка сухих электродов T3/T4/O1/O2 выполняется на стороне внешнего приложения.'
                : !isStreamActive
                  ? 'Подключите обруч BrainBit в карточке слева, чтобы запустить живую проверку посадки (кОм).'
                  : isBleSignalMode
                    ? allQualityOk
                      ? isBleSignalWithoutFitData
                        ? 'Все 4 электрода передают сигнал. Нажмите «Проверить посадку (Импеданс)», чтобы измерить сопротивление в кОм.'
                        : 'Все 4 электрода передают сигнал · отображаются значения последнего замера посадки.'
                      : 'Один или несколько электродов потеряли контакт. Нажмите «Проверить посадку (Импеданс)», чтобы поправить обруч.'
                    : diagnostic.guidance}
            </p>

            {/* 3 s Fit Check hold progress bar during live resist mode */}
            {isFitCheckMode && (
              <div className="space-y-1 pt-0.5">
                <div className="flex items-center justify-between text-[10px] font-mono opacity-85">
                  <span>Удержание стабильного контакта (3 с)</span>
                  <span>
                    {(Math.min(fitHoldMs, FIT_HOLD_REQUIRED_MS) / 1000).toFixed(1)} / 3.0 с
                    {fitVerified || diagnostic.status === 'verified' ? ' · Подтверждено ✓' : ''}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-black/35 rounded-full overflow-hidden border border-white/10">
                  <div
                    className={`h-full transition-all duration-150 ${
                      fitVerified || diagnostic.status === 'verified'
                        ? 'bg-[#34D399]'
                        : 'bg-[#38BDF8]'
                    }`}
                    style={{ width: `${Math.round(diagnostic.progress * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {fitActionError && (
            <div
              role="alert"
              className="p-2.5 rounded-xl border bg-[#F87171]/[0.10] border-[#F87171]/[0.30] text-[11px] text-[#FCA5A5] flex items-start gap-2"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-[#F87171] shrink-0 mt-0.5" />
              <span>{fitActionError}</span>
            </div>
          )}

          {/* Real Fit Check & Stream Switch Actions */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {isBleConnected ? (
              <>
                <button
                  type="button"
                  disabled={isSwitchingMode || isFitCheckMode}
                  onClick={() => void handleSwitchMode('resist')}
                  className={`h-[36px] px-4 rounded-[10px] text-[13px] font-medium flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    isFitCheckMode
                      ? 'bg-[#FF7A2F]/20 border border-[#FF7A2F]/40 text-[#FFB085]'
                      : 'bg-[#1F2840] hover:bg-[#273250] border border-white/[0.08] text-[#EEF1F8]'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    {fitVerified
                      ? 'Повторить проверку посадки'
                      : 'Проверить посадку (Импеданс)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isSwitchingMode || isBleSignalMode}
                  onClick={() => void handleSwitchMode('signal')}
                  className={`h-[36px] px-4 rounded-[10px] text-[13px] font-semibold flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    isFitCheckMode && (fitVerified || diagnostic.status === 'verified')
                      ? 'bg-[#FF7A2F] hover:bg-[#ff8944] text-[#1A0E06] shadow-[0_4px_14px_rgba(255,122,47,0.3)]'
                      : 'bg-[#38BDF8]/15 hover:bg-[#38BDF8]/25 border border-[#38BDF8]/30 text-[#BAE6FD]'
                  }`}
                >
                  {isSwitchingMode ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Activity className="w-3.5 h-3.5" />
                  )}
                  <span>Перейти к потоку ЭЭГ (250 Гц)</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={!isSimulator}
                onClick={() => void handleSwitchMode('resist')}
                className="h-[36px] px-4 rounded-[10px] bg-[#1F2840] hover:bg-[#273250] border border-white/[0.08] text-[13px] font-medium text-[#EEF1F8] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Проверить посадку</span>
              </button>
            )}

            <button
              type="button"
              disabled={isSwitchingMode || isCalibrating || isExternal}
              onClick={() => void handleStartRecalibrate()}
              className="h-[36px] px-4 rounded-[10px] bg-[#1F2840] hover:bg-[#273250] border border-white/[0.08] text-[13px] font-medium text-[#EEF1F8] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Target className="w-3.5 h-3.5 text-[#FF7A2F]" />
              <span>Калибровка ({calibrationDurationSeconds} с)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Calibration Card: "Ваша норма" with 10s / 30s toggle + IAF + Reset Calibration */}
      <div className="p-6 rounded-[20px] bg-[#131A2A] border border-white/[0.06] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-[16px] font-semibold text-[#EEF1F8]">
                Ваша норма и калибровка
              </h3>
              <span
                className={`h-[22px] px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 ${
                  appliedForSource
                    ? 'bg-[#34D399]/[0.12] text-[#6EE7B7]'
                    : 'bg-white/[0.06] text-[#A3ACC2]'
                }`}
              >
                {appliedForSource ? 'Применена' : 'Не применена'}
              </span>
              <span className="h-[22px] px-2.5 rounded-full bg-[#38BDF8]/[0.12] border border-[#38BDF8]/25 text-[#BAE6FD] text-[11px] font-medium inline-flex items-center">
                Источник: {sourceLabelFor(displayedCalibration?.deviceSource ?? settings.deviceSource)}
              </span>
              {typeof displayedCalibration?.iafHz === 'number' &&
                Number.isFinite(displayedCalibration.iafHz) && (
                  <span className="h-[22px] px-2.5 rounded-full bg-[#A78BFA]/[0.15] border border-[#A78BFA]/30 text-[#DDD6FE] text-[11px] font-mono font-semibold inline-flex items-center">
                    IAF {displayedCalibration.iafHz.toFixed(1)} Гц
                  </span>
                )}
            </div>
            <p className="text-[13px] text-[#A3ACC2] mt-1">{baselineLabel}</p>
          </div>

          {/* 10 s / 30 s Duration Selector */}
          <div className="flex items-center gap-2.5">
            <span className="text-[12px] text-[#A3ACC2]">Длительность пробы:</span>
            <div className="flex items-center p-0.5 rounded-[10px] bg-[#0E1322] border border-white/[0.08]">
              {([10, 30] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  disabled={isCalibrating}
                  onClick={() => setCalibrationDuration(sec)}
                  className={`px-3 py-1 rounded-[8px] text-[12px] font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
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

        {/* Active calibration progress (if running while on DeviceScreen) */}
        {isCalibrating && (
          <div className="p-4 rounded-xl bg-[#FF7A2F]/[0.08] border border-[#FF7A2F]/[0.25] space-y-2.5">
            <div className="flex items-center justify-between text-xs text-[#FFB085] font-medium">
              <span>
                Идёт запись личной нормы (осталось {calibrationRemainingSeconds} с)...
              </span>
              <span className="font-mono">{calibrationProgress}%</span>
            </div>
            <div className="h-2 w-full bg-[#0E1322] rounded-full overflow-hidden border border-white/10">
              <div
                className="h-full bg-gradient-to-r from-[#FF7A2F] to-[#38BDF8] transition-all duration-200"
                style={{ width: `${calibrationProgress}%` }}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => cancelCalibration()}
                className="px-3 py-1 rounded-lg bg-[#1A2236] hover:bg-white/10 border border-white/10 text-xs text-[#EEF1F8] cursor-pointer"
              >
                Отменить
              </button>
            </div>
          </div>
        )}

        {/* Warning if the latest calibration run failed */}
        {!isCalibrating && latestFailedForSource && (
          <div className="p-3.5 rounded-xl bg-[#F87171]/[0.10] border border-[#F87171]/[0.30] flex flex-wrap items-center justify-between gap-3 text-xs text-[#FCA5A5]">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
              <span>
                Последняя попытка калибровки не удалась: недостаточно чистого сигнала (чистых
                кадров: {latestFailedForSource.sampleCount ?? 0}, валидность:{' '}
                {Math.round((latestFailedForSource.validSampleRatio ?? 0) * 100)}%, уверенность:{' '}
                {Math.round(latestFailedForSource.confidence * 100)}%).
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleStartRecalibrate()}
              className="px-3 py-1.5 rounded-lg bg-[#FF7A2F] hover:bg-[#ff8944] text-[#1A0E06] font-semibold cursor-pointer shrink-0"
            >
              Повторить ({calibrationDurationSeconds} с)
            </button>
          </div>
        )}

        {/* Valid Calibration Metrics or CTA */}
        {displayedCalibration ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.05]">
                <span className="text-[11px] text-[#A3ACC2]">Фокус</span>
                <div className="text-[22px] leading-[1.2] font-bold text-[#FF7A2F] tabular-nums mt-0.5">
                  {Math.round(displayedCalibration.baselineFocus)}%
                </div>
                <span className="text-[10px] text-[#6E7891] font-mono">
                  ±{displayedCalibration.variabilityFocus.toFixed(1)} пт
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.05]">
                <span className="text-[11px] text-[#A3ACC2]">Спокойствие</span>
                <div className="text-[22px] leading-[1.2] font-bold text-[#9B8CFF] tabular-nums mt-0.5">
                  {Math.round(displayedCalibration.baselineRelaxation)}%
                </div>
                <span className="text-[10px] text-[#6E7891] font-mono">
                  ±{displayedCalibration.variabilityRelaxation.toFixed(1)} пт
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.05]">
                <span className="text-[11px] text-[#A3ACC2]">Порог</span>
                <div className="text-[22px] leading-[1.2] font-bold text-[#EEF1F8] tabular-nums mt-0.5">
                  {Math.round(displayedCalibration.recommendedThreshold)}%
                </div>
                <span className="text-[10px] text-[#6E7891]">рекомендуемый</span>
              </div>

              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.05]">
                <span className="text-[11px] text-[#A3ACC2]">IAF (Гц)</span>
                <div className="text-[22px] leading-[1.2] font-bold text-[#A78BFA] tabular-nums mt-0.5">
                  {typeof displayedCalibration.iafHz === 'number' &&
                  Number.isFinite(displayedCalibration.iafHz)
                    ? `${displayedCalibration.iafHz.toFixed(1)}`
                    : '—'}
                </div>
                <span className="text-[10px] text-[#6E7891]">
                  {typeof displayedCalibration.iafHz === 'number' &&
                  Number.isFinite(displayedCalibration.iafHz)
                    ? 'личная α-частота'
                    : 'станд. 8–13 Гц'}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.05]">
                <span className="text-[11px] text-[#A3ACC2]">Уверенность</span>
                <div className="text-[22px] leading-[1.2] font-bold text-[#34D399] tabular-nums mt-0.5">
                  {Math.round(displayedCalibration.confidence * 100)}%
                </div>
                <span className="text-[10px] text-[#6E7891] font-mono">
                  {displayedCalibration.sampleCount ?? 0} кадр. ·{' '}
                  {Math.round((displayedCalibration.validSampleRatio ?? 0) * 100)}%
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-[#0E1322] border border-white/[0.05]">
                <span className="text-[11px] text-[#A3ACC2] flex items-center gap-1">
                  {displayedCalibration.fatigueDrift < 0 ? (
                    <TrendingDown className="w-3 h-3 text-[#FBBF24]" />
                  ) : (
                    <TrendingUp className="w-3 h-3 text-[#34D399]" />
                  )}
                  <span>Дрейф фокуса</span>
                </span>
                <div
                  className={`text-[22px] leading-[1.2] font-bold tabular-nums mt-0.5 ${
                    displayedCalibration.fatigueDrift < 0
                      ? 'text-[#FCD34D]'
                      : 'text-[#EEF1F8]'
                  }`}
                >
                  {displayedCalibration.fatigueDrift > 0 ? '+' : ''}
                  {displayedCalibration.fatigueDrift.toFixed(1)}
                </div>
                <span className="text-[10px] text-[#6E7891]">пт · индикатор усталости</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5">
              {activeCalibration && (
                <button
                  type="button"
                  onClick={() => resetCalibration()}
                  className="h-[34px] px-4 rounded-[10px] bg-[#F87171]/[0.10] hover:bg-[#F87171]/[0.18] border border-[#F87171]/[0.28] text-[12px] font-medium text-[#FCA5A5] flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Сбросить калибровку</span>
                </button>
              )}
              {!isDisplayedApplied && latestValidForSource && (
                <button
                  type="button"
                  onClick={() => applyCalibration()}
                  className="h-[34px] px-4 rounded-[10px] bg-[#FF7A2F] hover:bg-[#ff8944] text-[#1A0E06] text-[12px] font-semibold transition-colors cursor-pointer"
                >
                  Применить норму ({Math.round(latestValidForSource.recommendedThreshold)}%)
                </button>
              )}
              <button
                type="button"
                disabled={isCalibrating || isSwitchingMode || isExternal}
                onClick={() => void handleStartRecalibrate()}
                className="h-[34px] px-4 rounded-[10px] bg-[#1F2840] hover:bg-[#273250] border border-white/[0.08] text-[12px] font-medium text-[#EEF1F8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Повторить калибровку ({calibrationDurationSeconds} с)</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <span className="h-[28px] px-3 rounded-full bg-[#F59E0B]/[0.12] text-[#FCD34D] text-[13px] font-medium inline-flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
              <span>{isExternal ? 'Калибровка не требуется' : 'Нужна калибровка'}</span>
            </span>
            <div className="flex flex-wrap items-center gap-3">
              {activeCalibration && (
                <button
                  type="button"
                  onClick={() => resetCalibration()}
                  className="h-[34px] px-3.5 rounded-[10px] bg-[#F87171]/[0.10] hover:bg-[#F87171]/[0.18] border border-[#F87171]/[0.28] text-[12px] font-medium text-[#FCA5A5] flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Сбросить калибровку</span>
                </button>
              )}
              {!isExternal && (
                <button
                  type="button"
                  disabled={isCalibrating || isSwitchingMode}
                  onClick={() => void handleStartRecalibrate()}
                  className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#FF7A2F] hover:text-[#FF8B47] underline underline-offset-4 transition-colors cursor-pointer disabled:opacity-45"
                >
                  <span>Пройти калибровку ({calibrationDurationSeconds} с)</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible / Tabbed Tools: EEG Recording Player & Signal Quality Guide */}
      <div className="rounded-[20px] bg-[#131A2A] border border-white/[0.06] overflow-hidden">
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => toggleToolTab('player')}
              className={`h-[36px] px-4 rounded-[10px] text-[13px] font-semibold flex items-center gap-2 border transition-colors cursor-pointer ${
                openToolTab === 'player'
                  ? 'bg-[#38BDF8]/15 border-[#38BDF8]/35 text-[#BAE6FD]'
                  : 'bg-[#0E1322] border-white/[0.08] text-[#A3ACC2] hover:text-[#EEF1F8] hover:border-white/15'
              }`}
            >
              <Waves className="w-4 h-4 text-[#38BDF8]" />
              <span>Плеер записей ЭЭГ</span>
              {recording && (
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                    recordingStatus === 'playing'
                      ? 'bg-[#34D399]/20 text-[#6EE7B7]'
                      : 'bg-white/10 text-[#C9D1E3]'
                  }`}
                >
                  {recordingStatus === 'playing'
                    ? 'Воспроизведение'
                    : recordingStatus === 'paused'
                      ? 'Пауза'
                      : 'Файл загружен'}
                </span>
              )}
              {openToolTab === 'player' ? (
                <ChevronUp className="w-3.5 h-3.5 opacity-75" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 opacity-75" />
              )}
            </button>

            <button
              type="button"
              onClick={() => toggleToolTab('guide')}
              className={`h-[36px] px-4 rounded-[10px] text-[13px] font-semibold flex items-center gap-2 border transition-colors cursor-pointer ${
                openToolTab === 'guide'
                  ? 'bg-[#34D399]/15 border-[#34D399]/35 text-[#A7F3D0]'
                  : 'bg-[#0E1322] border-white/[0.08] text-[#A3ACC2] hover:text-[#EEF1F8] hover:border-white/15'
              }`}
            >
              <ShieldCheck className="w-4 h-4 text-[#34D399]" />
              <span>Инструкция по электродам и качеству сигнала</span>
              {openToolTab === 'guide' ? (
                <ChevronUp className="w-3.5 h-3.5 opacity-75" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 opacity-75" />
              )}
            </button>
          </div>

          <span className="text-[11px] text-[#6E7891]">
            {openToolTab === 'none'
              ? 'Нажмите на вкладку, чтобы воспроизвести CSV/JSON-дамп или открыть пороги импеданса'
              : 'Нажмите повторно на активную вкладку, чтобы свернуть'}
          </span>
        </div>

        {openToolTab !== 'none' && (
          <div className="px-6 pb-6 pt-2 border-t border-white/[0.06]">
            {openToolTab === 'player' && <EEGRecordingPlayer />}
            {openToolTab === 'guide' && <SignalQualityGuide />}
          </div>
        )}
      </div>
    </div>
  );
};
