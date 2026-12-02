import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Volume2,
  Keyboard,
  RefreshCw,
  Plus,
  Monitor,
  X,
  ShieldCheck,
} from 'lucide-react';
import { useFocusStore } from '../../stores/useFocusStore';
import { tauriBridge } from '../../services/tauriBridge';
import {
  DENSE_BLUR_MIN_PX,
  THRESHOLD_BLUR_ON_DEFICIT,
} from '../../services/overlayVisualPolicy';
import type {
  LinuxBlurStatus,
  OverlayVisualMode,
  RunningWindowInfo,
} from '../../services/eegTypes';
import { LinuxBlurStatusPanel } from '../settings/LinuxBlurStatusPanel';

function SunModeIcon({ className }: { className?: string }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M14.667 11C14.667 13.025 13.025 14.667 11 14.667C8.975 14.667 7.333 13.025 7.333 11C7.333 8.975 8.975 7.333 11 7.333C13.025 7.333 14.667 8.975 14.667 11Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11 1.833V3.667M11 18.333V20.167M4.492 4.492L5.775 5.775M16.225 16.225L17.508 17.508M1.833 11H3.667M18.333 11H20.167M4.492 17.508L5.775 16.225M16.225 5.775L17.508 4.492"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BlurModeIcon({ className }: { className?: string }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M19.25 11C19.25 15.556 15.556 19.25 11 19.25C6.444 19.25 2.75 15.556 2.75 11C2.75 6.444 6.444 2.75 11 2.75C15.556 2.75 19.25 6.444 19.25 11Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M15.496 10.106C15.554 10.395 15.584 10.694 15.584 11C15.584 11.306 15.554 11.605 15.496 11.895M14.812 8.454C14.477 7.954 14.047 7.523 13.547 7.189M11.895 6.504C11.606 6.447 11.306 6.417 11 6.417C10.694 6.417 10.395 6.447 10.106 6.504M8.454 7.189C7.954 7.523 7.524 7.954 7.189 8.454M6.504 10.106C6.447 10.395 6.417 10.694 6.417 11C6.417 11.306 6.447 11.605 6.504 11.895M7.189 13.547C7.524 14.046 7.954 14.477 8.454 14.811M10.106 15.496C10.395 15.553 10.694 15.583 11 15.583C11.306 15.583 11.606 15.553 11.895 15.496M13.547 14.811C14.047 14.477 14.477 14.046 14.812 13.547"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PauseThresholdIcon({ className }: { className?: string }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <circle
        cx="11"
        cy="11"
        r="8.25"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.75 8.25V13.75M13.25 8.25V13.75"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DistractingWindowModeIcon({ className }: { className?: string }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M4.583 3.667H17.417C18.429 3.667 19.25 4.488 19.25 5.5V16.5C19.25 17.513 18.429 18.333 17.417 18.333H4.583C3.571 18.333 2.75 17.513 2.75 16.5V5.5C2.75 4.488 3.571 3.667 4.583 3.667Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.75 8.25H19.25"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.417 5.958H6.426M9.167 5.958H9.176"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FigmaToggle({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={onChange}
      className={`w-[46px] h-[26px] rounded-full transition-colors relative shrink-0 cursor-pointer ${
        checked ? 'bg-[#FF7A2F]' : 'bg-[#2A3350]'
      }`}
    >
      <span
        className={`block w-[20px] h-[20px] rounded-full transition-all duration-200 absolute top-[3px] ${
          checked
            ? 'left-[23px] bg-white shadow-sm'
            : 'left-[3px] bg-[#C9D1E3]'
        }`}
      />
    </button>
  );
}

function sliderBackground(value: number, min: number, max: number): string {
  const ratio =
    max <= min ? 100 : Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return `linear-gradient(to right, #FF7A2F 0%, #FF7A2F ${ratio}%, #232C42 ${ratio}%, #232C42 100%)`;
}

export const SettingsScreen: React.FC = () => {
  const {
    settings,
    updateSettings,
    resetSettings,
    settingsSubTab,
    setSettingsSubTab,
    isClickThrough,
    setClickThrough,
    isTauri,
    distractionSupported,
    foregroundWindow,
    activeCalibration,
  } = useFocusStore();

  const [savedToast, setSavedToast] = useState(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [linuxBlurStatus, setLinuxBlurStatus] = useState<LinuxBlurStatus | null>(null);
  const [runningWindows, setRunningWindows] = useState<RunningWindowInfo[]>([]);
  const [loadingWindows, setLoadingWindows] = useState(false);
  const [newPatternInput, setNewPatternInput] = useState('');

  const nativeLinuxBlur = linuxBlurStatus?.linux === true;
  const activeMode = settings.overlayMode;
  const visibleDistractorCount = foregroundWindow?.distractorRegions?.length ?? 0;

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const refreshRunningWindows = useCallback(async () => {
    if (!distractionSupported) return;
    setLoadingWindows(true);
    try {
      const list = await tauriBridge.listRunningWindows();
      setRunningWindows(list);
    } catch (err) {
      console.warn('[SettingsScreen] listRunningWindows failed:', err);
    } finally {
      setLoadingWindows(false);
    }
  }, [distractionSupported]);

  useEffect(() => {
    if (
      settingsSubTab === 'feedback' &&
      settings.overlayMode === 'distractors' &&
      distractionSupported
    ) {
      void refreshRunningWindows();
    }
  }, [
    settingsSubTab,
    settings.overlayMode,
    distractionSupported,
    settings.distractorPatterns,
    refreshRunningWindows,
  ]);

  const toggleRunningWindowPattern = (win: RunningWindowInfo) => {
    const current = settings.distractorPatterns
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    if (win.isDistractor && win.matchedPattern) {
      const next = current.filter((p) => p !== win.matchedPattern);
      updateSettings({ distractorPatterns: next });
      return;
    }
    const candidate = win.suggestedPattern.trim().toLowerCase();
    if (!candidate) return;
    if (!current.includes(candidate)) {
      updateSettings({ distractorPatterns: [...current, candidate] });
    }
  };

  const addPatternsFromInput = () => {
    const incoming = newPatternInput
      .split(/[\n,]+/)
      .map((p) => p.trim().toLowerCase())
      .filter((p) => p.length > 0);
    if (incoming.length === 0) return;
    const merged = Array.from(
      new Set([
        ...settings.distractorPatterns.map((p) => p.trim().toLowerCase()).filter(Boolean),
        ...incoming,
      ])
    );
    updateSettings({ distractorPatterns: merged });
    setNewPatternInput('');
  };

  const removePattern = (patternToRemove: string) => {
    const next = settings.distractorPatterns.filter((p) => p !== patternToRemove);
    updateSettings({ distractorPatterns: next });
  };

  const handleSave = () => {
    updateSettings({ ...settings });
    setSavedToast(true);
    if (savedTimerRef.current) {
      clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = setTimeout(() => setSavedToast(false), 2000);
  };

  const handleReset = () => {
    resetSettings();
    void setClickThrough(false);
  };

  const tabs = [
    { id: 'feedback' as const, label: 'Подсказки' },
    { id: 'sensitivity' as const, label: 'Чувствительность' },
    { id: 'sound' as const, label: 'Звук' },
    { id: 'hotkeys' as const, label: 'Горячие клавиши' },
  ];

  const distractorsDisabled = isTauri && !distractionSupported;

  const overlayModes: ReadonlyArray<{
    id: OverlayVisualMode;
    title: string;
    badge: string;
    desc: string;
    Icon: React.FC<{ className?: string }>;
    color: string;
    activeBg: string;
    disabled?: boolean;
  }> = [
    {
      id: 'fullscreen_dim',
      title: 'Плавное затемнение',
      badge: 'База по ТЗ',
      desc: 'Экран плавно притухает как снижение яркости (0 px блюра). Текст всегда чёткий — глаза не напрягаются.',
      Icon: SunModeIcon,
      color: '#FF7A2F',
      activeBg: 'rgba(255, 122, 47, 0.08)',
    },
    {
      id: 'vignette_blur',
      title: 'Виньетка по краям',
      badge: 'Чёткий центр',
      desc: 'Рабочая область в центре остаётся на 100% резкой; затемняются и мягко размываются только края экрана.',
      Icon: BlurModeIcon,
      color: '#38BDF8',
      activeBg: 'rgba(56, 189, 248, 0.08)',
    },
    {
      id: 'threshold_blur',
      title: nativeLinuxBlur ? 'Блюр по порогу · Linux' : 'Блюр по порогу + Пауза',
      badge: nativeLinuxBlur ? 'Нативный Linux' : 'Без «мыла»',
      desc: nativeLinuxBlur
        ? linuxBlurStatus?.adjustableRadius
          ? 'Сквозной GPU-блюр и волна частиц при падении внимания ниже порога. Нативный бэкенд защищает окно приложения, HUD и панели.'
          : 'Сквозной блюр при падении внимания ниже порога. В резервном Wayland-режиме силу задаёт композитор; защита HUD не гарантируется.'
        : `При лёгком спаде — только мягкое затемнение. Ниже −${Math.round(THRESHOLD_BLUR_ON_DEFICIT * 100)}% дефицита сразу плотный блюр ≥${DENSE_BLUR_MIN_PX} px и плашка «Сделай паузу».`,
      Icon: PauseThresholdIcon,
      color: '#A78BFA',
      activeBg: 'rgba(167, 139, 250, 0.08)',
    },
    {
      id: 'distractors',
      title: 'Только отвлекающие окна',
      badge: 'Часть экрана · Z-order',
      desc: distractorsDisabled
        ? 'Доступно в десктопном приложении FocusGlass на Windows (монитор активных окон и Z-order).'
        : 'Рабочие окна (IDE, документы) всегда чёткие. Затемняются и размываются только выбранные окна мессенджеров и соцсетей — включая split-screen.',
      Icon: DistractingWindowModeIcon,
      color: '#22D3EE',
      activeBg: 'rgba(34, 211, 238, 0.08)',
      disabled: distractorsDisabled,
    },
  ];

  const dimPct = Math.round(settings.dimmingMaxOpacity * 100);
  const sensitivityVal = Math.max(
    0.5,
    Math.min(10, Math.round(settings.sensitivitySeconds * 2) / 2)
  );
  const sensitivityLabel =
    sensitivityVal % 1 === 0 ? `${sensitivityVal.toFixed(0)} сек` : `${sensitivityVal.toFixed(1)} сек`;
  const thresholdVal = Math.max(10, Math.min(95, Math.round(settings.threshold)));
  const corridorEnabled = Boolean(settings.corridorEnabled);
  const upperMin = Math.min(100, thresholdVal + 5);
  const upperThresholdVal = Math.max(
    upperMin,
    Math.min(100, Math.round(settings.upperThreshold ?? 100))
  );
  const blurRadiusVal = Math.max(0, Math.min(32, Math.round(settings.blurRadius)));
  const audioVolumePct = Math.max(0, Math.min(100, Math.round(settings.audioVolume * 100)));
  const artifactFilterEnabled = settings.artifactFilterEnabled ?? true;

  const effectiveBlurMin = activeMode === 'threshold_blur' ? DENSE_BLUR_MIN_PX : 0;
  const effectiveBlurVal =
    activeMode === 'threshold_blur'
      ? Math.max(DENSE_BLUR_MIN_PX, blurRadiusVal)
      : blurRadiusVal;
  const linuxGpuBlurPx = Math.max(0, Math.min(16, Math.round(settings.blurRadius / 2)));

  return (
    <div className="w-full min-h-full flex flex-col justify-between pt-7 px-8 pb-6 animate-in fade-in duration-200">
      <div className="w-full">
        {/* Header */}
        <div>
          <h1 className="text-[28px] leading-[1.15] font-bold tracking-tight text-[#EEF1F8]">
            Настройки
          </h1>
          <p className="text-[15px] text-[#A3ACC2] mt-1.5">
            Настройте, как FocusGlass будет подсказывать.
          </p>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-2 mt-5 border-b border-white/[0.07]">
          {tabs.map((tab) => {
            const isActive = settingsSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSettingsSubTab(tab.id)}
                className={`px-4 pb-3 pt-1 text-[15px] font-semibold transition-colors relative cursor-pointer ${
                  isActive ? 'text-[#EEF1F8]' : 'text-[#A3ACC2] hover:text-[#EEF1F8]'
                }`}
              >
                <span>{tab.label}</span>
                {isActive && (
                  <span className="absolute -bottom-px left-0 right-0 h-[2px] bg-[#FF7A2F]" />
                )}
              </button>
            );
          })}
        </div>

        {/* Tab content */}
        {settingsSubTab === 'feedback' && (
          <div className="mt-6 space-y-[18px]">
            {/* Native Linux KWin/Wayland diagnostics (safe no-op returning null on Windows/browser) */}
            <LinuxBlurStatusPanel onStatus={setLinuxBlurStatus} />

            {/* 4 Neurotech «Не навреди» Overlay Visual Mode Cards */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
                <h2 className="text-[16px] font-semibold text-[#EEF1F8]">
                  Как показывать снижение фокуса
                </h2>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full bg-[#34D399]/10 border border-[#34D399]/25 text-[#6EE7B7]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#34D399]" />
                  <span>Правило «не навреди» · без «полумыла» на тексте</span>
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {overlayModes.map((mode) => {
                  const Icon = mode.Icon;
                  const isActive = activeMode === mode.id;
                  const isDisabled = Boolean(mode.disabled);
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => updateSettings({ overlayMode: mode.id })}
                      style={{
                        backgroundColor: isActive ? mode.activeBg : '#131A2A',
                        borderColor: isActive ? mode.color : 'rgba(255, 255, 255, 0.07)',
                      }}
                      className={`min-h-[132px] p-5 rounded-[18px] border text-left transition-all relative flex flex-col justify-between ${
                        isDisabled
                          ? 'opacity-45 cursor-not-allowed'
                          : 'cursor-pointer hover:border-white/[0.16]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span
                            style={{ color: isActive ? mode.color : '#EEF1F8' }}
                            className="transition-colors shrink-0"
                          >
                            <Icon />
                          </span>
                          <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-md bg-[#0B0F1A]/80 border border-white/[0.08] text-[#A3ACC2]">
                            {mode.badge}
                          </span>
                        </div>

                        {isActive && (
                          <span
                            className="w-[22px] h-[22px] rounded-full flex items-center justify-center shrink-0"
                            style={{ backgroundColor: mode.color }}
                          >
                            <Check className="w-3.5 h-3.5 text-[#0B0F1A]" strokeWidth={2.5} />
                          </span>
                        )}
                      </div>

                      <div className="mt-3">
                        <div className="text-[15px] font-semibold text-[#EEF1F8]">
                          {mode.title}
                        </div>
                        <p className="text-[12.5px] text-[#A3ACC2] mt-1 leading-[1.45]">
                          {mode.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live Running Windows Picker + Distractor Patterns Tag/Input Editor */}
            {activeMode === 'distractors' && (
              <div className="rounded-[20px] bg-[#131A2A] border border-[#22D3EE]/25 p-5 space-y-4">
                {/* Running Windows Picker */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-[#22D3EE] shrink-0" />
                      <span className="text-[14px] font-semibold text-[#EEF1F8]">
                        Запущенные программы и окна
                      </span>
                    </div>
                    {distractionSupported && (
                      <button
                        type="button"
                        disabled={loadingWindows}
                        onClick={() => void refreshRunningWindows()}
                        className="h-[32px] px-3 rounded-[10px] bg-[#1A2236] hover:bg-[#232E47] border border-white/[0.08] text-[12px] font-medium text-[#C9D1E3] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${loadingWindows ? 'animate-spin' : ''}`}
                        />
                        <span>Обновить</span>
                      </button>
                    )}
                  </div>

                  {!distractionSupported ? (
                    <p className="text-[12px] text-[#A3ACC2] p-3 rounded-xl bg-[#0B0F1A]/70 border border-white/[0.06]">
                      Список запущенных окон Windows доступен в десктопном приложении FocusGlass (.exe). Ниже можно заранее отредактировать список правил.
                    </p>
                  ) : runningWindows.length === 0 ? (
                    <p className="text-[12px] text-[#A3ACC2] p-3 rounded-xl bg-[#0B0F1A]/70 border border-white/[0.06]">
                      {loadingWindows
                        ? 'Читаю список открытых окон Windows...'
                        : 'Открытые сторонние окна не обнаружены. Нажмите «Обновить».'}
                    </p>
                  ) : (
                    <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                      {runningWindows.map((win, idx) => (
                        <div
                          key={`${win.exe}-${idx}`}
                          className={`flex items-center justify-between gap-3 p-2.5 rounded-xl border text-xs transition-colors ${
                            win.isDistractor
                              ? 'bg-[#FF7A2F]/[0.08] border-[#FF7A2F]/35'
                              : 'bg-[#0B0F1A]/65 border-white/[0.06]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono text-[12px] text-[#EEF1F8] font-semibold truncate">
                                {win.exe || 'окно'}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.07] text-[#A3ACC2] shrink-0">
                                {win.isBrowser ? 'вкладка' : 'приложение'}
                              </span>
                              {win.isDistractor && win.matchedPattern && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FF7A2F]/20 text-[#FFB085] font-mono shrink-0">
                                  «{win.matchedPattern}»
                                </span>
                              )}
                            </div>
                            <p
                              className="text-[11px] text-[#A3ACC2] truncate mt-0.5"
                              title={win.title}
                            >
                              {win.title}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => toggleRunningWindowPattern(win)}
                            className={`h-[30px] px-2.5 rounded-lg text-[11.5px] font-semibold border flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
                              win.isDistractor
                                ? 'bg-[#FF7A2F]/20 hover:bg-[#F87171]/20 text-[#FFB085] hover:text-[#FCA5A5] border-[#FF7A2F]/40 hover:border-[#F87171]/40'
                                : 'bg-[#1A2236] hover:bg-[#22D3EE]/15 text-[#EEF1F8] border-white/[0.1] hover:border-[#22D3EE]/40'
                            }`}
                            title={
                              win.isDistractor
                                ? `Удалить правило «${win.matchedPattern ?? ''}»`
                                : `Добавить правило «${win.suggestedPattern}»`
                            }
                          >
                            {win.isDistractor ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>Отвлекатель</span>
                              </>
                            ) : (
                              <>
                                <Plus className="w-3.5 h-3.5" />
                                <span className="max-w-[140px] truncate">
                                  {win.suggestedPattern}
                                </span>
                              </>
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Distractor Patterns Tag + Input Editor */}
                <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="settings-distractor-input"
                      className="text-[13px] font-semibold text-[#EEF1F8]"
                    >
                      Правила отвлекающих окон ({settings.distractorPatterns.length})
                    </label>
                    <span className="text-[11.5px] text-[#6E7891]">
                      имя процесса или часть заголовка вкладки
                    </span>
                  </div>

                  {/* Active Pattern Chips */}
                  <div className="flex flex-wrap gap-1.5">
                    {settings.distractorPatterns.length === 0 ? (
                      <span className="text-[12px] text-[#6E7891]">
                        Список правил пуст — добавьте правило ниже или выберите окно сверху.
                      </span>
                    ) : (
                      settings.distractorPatterns.map((pattern) => (
                        <span
                          key={pattern}
                          className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-[#1A2236] border border-white/[0.08] text-[12px] font-mono text-[#EEF1F8]"
                        >
                          <span>{pattern}</span>
                          <button
                            type="button"
                            onClick={() => removePattern(pattern)}
                            aria-label={`Удалить правило ${pattern}`}
                            className="p-0.5 rounded text-[#A3ACC2] hover:text-[#F87171] hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>

                  {/* Add Pattern Input */}
                  <div className="flex items-center gap-2">
                    <input
                      id="settings-distractor-input"
                      type="text"
                      value={newPatternInput}
                      onChange={(e) => setNewPatternInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addPatternsFromInput();
                        }
                      }}
                      placeholder="Например: telegram, youtube, discord (через запятую или Enter)"
                      spellCheck={false}
                      className="flex-1 h-[38px] px-3.5 rounded-[11px] bg-[#0B0F1A] border border-white/[0.1] focus:border-[#22D3EE]/50 outline-none text-[13px] font-mono text-[#EEF1F8] placeholder:text-[#6E7891] select-text"
                    />
                    <button
                      type="button"
                      disabled={!newPatternInput.trim()}
                      onClick={addPatternsFromInput}
                      className="h-[38px] px-4 rounded-[11px] bg-[#1F2840] hover:bg-[#283556] border border-white/[0.09] text-[13px] font-semibold text-[#EEF1F8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Добавить</span>
                    </button>
                  </div>

                  {/* Live Foreground Window Monitor Status */}
                  {distractionSupported && (
                    <p className="text-[12px] text-[#A3ACC2]">
                      Активное окно:{' '}
                      {foregroundWindow ? (
                        <span
                          className={
                            foregroundWindow.isDistractor
                              ? 'text-[#FF7A2F] font-medium'
                              : 'text-[#34D399] font-medium'
                          }
                        >
                          {foregroundWindow.exe || 'неизвестно'} —{' '}
                          {foregroundWindow.isDistractor
                            ? `отвлекатель («${foregroundWindow.matchedPattern ?? ''}»)`
                            : 'рабочее (чёткое)'}
                          {visibleDistractorCount > 0
                            ? ` · видимых зон отвлекателей: ${visibleDistractorCount}`
                            : ''}
                        </span>
                      ) : (
                        <span className="text-[#6E7891]">ожидание монитора окон…</span>
                      )}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Separate Settings Container */}
            <div className="rounded-[20px] bg-[#131A2A] border border-white/[0.06] divide-y divide-white/[0.05] px-6">
              {/* Max Dimming */}
              <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Максимальное затемнение
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    насколько сильно темнеет экран при сильном падении фокуса
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <input
                    type="range"
                    min={10}
                    max={95}
                    value={dimPct}
                    onChange={(e) =>
                      updateSettings({ dimmingMaxOpacity: Number(e.target.value) / 100 })
                    }
                    aria-label="Максимальное затемнение"
                    className="figma-slider w-[200px]"
                    style={{ background: sliderBackground(dimPct, 10, 95) }}
                  />
                  <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                    {dimPct}%
                  </span>
                </div>
              </div>

              {/* Contextual Blur Control (mode-aware per Neurotech «не навреди») */}
              {activeMode === 'fullscreen_dim' ? (
                <div className="py-3.5">
                  <p className="text-[12.5px] text-[#6EE7B7] px-3.5 py-2.5 rounded-xl bg-[#34D399]/[0.08] border border-[#34D399]/20 leading-relaxed">
                    Размытие отключено (0 px): в базовом режиме «Плавное затемнение» текст всегда остаётся резким по принципу «не навреди». Для размытия краёв, плотной паузы или окон-отвлекателей выберите соответствующую концепцию выше.
                  </p>
                </div>
              ) : nativeLinuxBlur && activeMode === 'threshold_blur' ? (
                <div className="py-3.5 space-y-2.5">
                  {linuxBlurStatus?.adjustableRadius && (
                    <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                      <div className="min-w-0">
                        <div className="text-[15px] font-semibold text-[#EEF1F8]">
                          Радиус GPU-размытия (Linux)
                        </div>
                        <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                          0 — выключено; 4–8 px — заметное; 12–16 px — сильное размытие
                        </div>
                      </div>
                      <div className="flex items-center gap-4 shrink-0">
                        <input
                          type="range"
                          min={0}
                          max={16}
                          step={1}
                          value={linuxGpuBlurPx}
                          onChange={(e) =>
                            updateSettings({ blurRadius: Number(e.target.value) * 2 })
                          }
                          aria-label="Радиус GPU-размытия"
                          className="figma-slider w-[200px]"
                          style={{ background: sliderBackground(linuxGpuBlurPx, 0, 16) }}
                        />
                        <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                          {linuxGpuBlurPx} px
                        </span>
                      </div>
                    </div>
                  )}
                  {settings.blurRadius === 0 && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/10 p-3 text-[12.5px] text-[#FDE68A] flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>
                        Радиус 0: размытие по порогу выключено, даже если метрика пересекла порог.
                      </span>
                      <button
                        type="button"
                        onClick={() => updateSettings({ blurRadius: 16 })}
                        className="px-2.5 py-1 rounded-lg bg-[#FBBF24]/20 hover:bg-[#FBBF24]/30 text-[#FEF3C7] font-semibold cursor-pointer"
                      >
                        Включить · 8 px
                      </button>
                    </div>
                  )}
                  <p className="text-[12px] text-[#A3ACC2]">
                    {linuxBlurStatus?.adjustableRadius
                      ? 'Сцена размывается GPU-шейдером; собственные окна и панели исключаются из эффекта.'
                      : 'Для управления радиусом нужен плагин KWin на Wayland или focusglass-x11 на X11. Резервный Wayland-протокол не задаёт силу размытия.'}
                  </p>
                </div>
              ) : (
                <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[#EEF1F8]">
                      {activeMode === 'vignette_blur'
                        ? 'Сила размытия краёв (виньетка)'
                        : activeMode === 'threshold_blur'
                          ? `Плотность размытия «Сделай паузу» (мин. ${DENSE_BLUR_MIN_PX} px)`
                          : 'Размытие окон-отвлекателей (0 = только затемнение)'}
                    </div>
                    <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                      {activeMode === 'vignette_blur'
                        ? 'применяется только по периметру экрана — центр всегда остаётся резким'
                        : activeMode === 'threshold_blur'
                          ? 'включается скачком при глубоком спаде фокуса, чтобы не читать сквозь размытый текст'
                          : isTauri
                            ? 'применяется строго внутри видимых прямоугольников окон-отвлекателей'
                            : 'радиус размытия в режиме предпросмотра'}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <input
                      type="range"
                      min={effectiveBlurMin}
                      max={32}
                      step={2}
                      value={effectiveBlurVal}
                      onChange={(e) => updateSettings({ blurRadius: Number(e.target.value) })}
                      aria-label="Интенсивность размытия"
                      className="figma-slider w-[200px]"
                      style={{
                        background: sliderBackground(effectiveBlurVal, effectiveBlurMin, 32),
                      }}
                    />
                    <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                      {effectiveBlurVal} px
                    </span>
                  </div>
                </div>
              )}

              {/* Reaction Speed */}
              <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Скорость реакции
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    сглаживание сигнала: больше — реже ложные срабатывания
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <input
                    type="range"
                    min={0.5}
                    max={10}
                    step={0.5}
                    value={sensitivityVal}
                    onChange={(e) =>
                      updateSettings({ sensitivitySeconds: Number(e.target.value) })
                    }
                    aria-label="Скорость реакции"
                    className="figma-slider w-[200px]"
                    style={{ background: sliderBackground(sensitivityVal, 0.5, 10) }}
                  />
                  <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                    {sensitivityLabel}
                  </span>
                </div>
              </div>

              {/* Click-through */}
              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Клики проходят сквозь плавающий HUD
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    на Windows оверлей затемнения всегда пропускает клики, а этот переключатель
                    управляет кликабельностью самого HUD-виджета; возврат по{' '}
                    <span className="font-mono text-[#C9D1E3]">Ctrl+Shift+G</span>
                  </div>
                </div>
                <FigmaToggle
                  checked={isClickThrough}
                  onChange={() => void setClickThrough(!isClickThrough)}
                  ariaLabel="Клики проходят сквозь плавающий HUD"
                />
              </div>

              {/* Audio Feedback */}
              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Звуковая подсказка
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    мягкий природный шум усиливается при падении фокуса
                  </div>
                </div>
                <FigmaToggle
                  checked={settings.audioFeedbackEnabled}
                  onChange={() =>
                    updateSettings({ audioFeedbackEnabled: !settings.audioFeedbackEnabled })
                  }
                  ariaLabel="Звуковая подсказка"
                />
              </div>

              {/* Audio Volume Slider (visible when audio feedback is enabled) */}
              {settings.audioFeedbackEnabled && (
                <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[#EEF1F8]">
                      Громкость аудио-БОС
                    </div>
                    <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                      максимальная громкость розового шума при полном дефиците внимания
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={audioVolumePct}
                      onChange={(e) =>
                        updateSettings({ audioVolume: Number(e.target.value) / 100 })
                      }
                      aria-label="Громкость звуковой подсказки"
                      className="figma-slider w-[200px]"
                      style={{ background: sliderBackground(audioVolumePct, 0, 100) }}
                    />
                    <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                      {audioVolumePct}%
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {settingsSubTab === 'sensitivity' && (
          <div className="mt-6">
            <h2 className="text-[16px] font-semibold text-[#EEF1F8] mb-3.5">
              Пороги и обработка ЭЭГ-сигнала
            </h2>
            <div className="rounded-[20px] bg-[#131A2A] border border-white/[0.06] divide-y divide-white/[0.05] px-6">
              <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    {corridorEnabled
                      ? 'Нижняя граница коридора'
                      : activeCalibration
                        ? 'Базовый порог (исходная шкала индекса)'
                        : 'Базовый порог концентрации'}
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    {corridorEnabled
                      ? `целевой диапазон: [${thresholdVal}% — ${upperThresholdVal}%]`
                      : activeCalibration
                        ? 'персональная калибровка переводит этот порог в вашу норму 0–100%'
                        : settings.invertReaction
                          ? 'выше этого значения включается визуальная обратная связь'
                          : 'ниже этого значения включается визуальная обратная связь'}
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <input
                    type="range"
                    min={10}
                    max={95}
                    value={thresholdVal}
                    onChange={(e) => {
                      const nextThreshold = Number(e.target.value);
                      if (corridorEnabled && upperThresholdVal < nextThreshold + 5) {
                        updateSettings({
                          threshold: nextThreshold,
                          upperThreshold: Math.min(100, nextThreshold + 5),
                        });
                      } else {
                        updateSettings({ threshold: nextThreshold });
                      }
                    }}
                    aria-label={corridorEnabled ? 'Нижняя граница коридора' : 'Базовый порог концентрации'}
                    className="figma-slider w-[200px]"
                    style={{ background: sliderBackground(thresholdVal, 10, 95) }}
                  />
                  <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                    {thresholdVal}%
                  </span>
                </div>
              </div>

              {/* Two-Sided Target Corridor Toggle */}
              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Двусторонний целевой коридор [нижняя..верхняя]
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    удерживать показатель внутри заданного диапазона — обратная связь срабатывает
                    при выходе ниже нижней или выше верхней границы
                  </div>
                </div>
                <FigmaToggle
                  checked={corridorEnabled}
                  onChange={() => {
                    const nextEnabled = !corridorEnabled;
                    if (nextEnabled) {
                      const nextUpper =
                        (settings.upperThreshold ?? 100) >= 100 && thresholdVal <= 80
                          ? Math.min(95, thresholdVal + 25)
                          : Math.max(thresholdVal + 5, Math.min(100, settings.upperThreshold ?? 100));
                      updateSettings({
                        corridorEnabled: true,
                        upperThreshold: nextUpper,
                      });
                    } else {
                      updateSettings({ corridorEnabled: false });
                    }
                  }}
                  ariaLabel="Двусторонний целевой коридор"
                />
              </div>

              {/* Upper Corridor Threshold Slider */}
              {corridorEnabled && (
                <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[#EEF1F8]">
                      Верхняя граница коридора
                    </div>
                    <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                      выше этого уровня включается обратная связь (минимум {upperMin}%)
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <input
                      type="range"
                      min={upperMin}
                      max={100}
                      value={upperThresholdVal}
                      onChange={(e) =>
                        updateSettings({ upperThreshold: Number(e.target.value) })
                      }
                      aria-label="Верхняя граница коридора"
                      className="figma-slider w-[200px]"
                      style={{ background: sliderBackground(upperThresholdVal, upperMin, 100) }}
                    />
                    <span className="text-[15px] font-bold text-[#34D399] tabular-nums w-14 text-right">
                      {upperThresholdVal}%
                    </span>
                  </div>
                </div>
              )}

              {/* Invert Reaction Toggle */}
              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Инвертировать реакцию
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    {corridorEnabled
                      ? `срабатывать при нахождении внутри коридора [${thresholdVal}–${upperThresholdVal}%] вместо выхода за его пределы`
                      : 'срабатывать при превышении порога вместо падения ниже него'}
                  </div>
                </div>
                <FigmaToggle
                  checked={settings.invertReaction}
                  onChange={() =>
                    updateSettings({ invertReaction: !settings.invertReaction })
                  }
                  ariaLabel="Инвертировать реакцию"
                />
              </div>

              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Фильтр артефактов (моргание и мимика)
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    замораживать адаптацию при мышечных и глазодвигательных импульсах (ЭМГ / ЭОГ)
                  </div>
                </div>
                <FigmaToggle
                  checked={artifactFilterEnabled}
                  onChange={() =>
                    updateSettings({ artifactFilterEnabled: !artifactFilterEnabled })
                  }
                  ariaLabel="Фильтр артефактов"
                />
              </div>
            </div>
          </div>
        )}

        {settingsSubTab === 'sound' && (
          <div className="mt-6">
            <h2 className="text-[16px] font-semibold text-[#EEF1F8] mb-3.5">
              Аудиообратная связь (фильтрованный розовый шум)
            </h2>
            <div className="rounded-[20px] bg-[#131A2A] border border-white/[0.06] divide-y divide-white/[0.05] px-6">
              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="flex items-center gap-3.5 min-w-0">
                  <Volume2 className="w-5 h-5 text-[#FF7A2F] shrink-0" />
                  <div>
                    <div className="text-[15px] font-semibold text-[#EEF1F8]">
                      Розовый шум / Фоновая атмосфера
                    </div>
                    <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                      плавное нарастание мягкого звука при снижении концентрации
                    </div>
                  </div>
                </div>
                <FigmaToggle
                  checked={settings.audioFeedbackEnabled}
                  onChange={() =>
                    updateSettings({ audioFeedbackEnabled: !settings.audioFeedbackEnabled })
                  }
                  ariaLabel="Включить звуковую подсказку"
                />
              </div>

              {settings.audioFeedbackEnabled && (
                <div className="min-h-[68px] py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 sm:gap-6">
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[#EEF1F8]">
                      Громкость звуковой подсказки
                    </div>
                    <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                      максимальная громкость аудио-БОС при полном дефиците внимания
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={audioVolumePct}
                      onChange={(e) =>
                        updateSettings({ audioVolume: Number(e.target.value) / 100 })
                      }
                      aria-label="Громкость звуковой подсказки"
                      className="figma-slider w-[200px]"
                      style={{ background: sliderBackground(audioVolumePct, 0, 100) }}
                    />
                    <span className="text-[15px] font-bold text-[#EEF1F8] tabular-nums w-14 text-right">
                      {audioVolumePct}%
                    </span>
                  </div>
                </div>
              )}

              <div className="min-h-[68px] py-3.5 flex items-center justify-between gap-6">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-[#EEF1F8]">
                    Профиль целевого ритма
                  </div>
                  <div className="text-[13px] text-[#A3ACC2] mt-0.5">
                    частотная характеристика зависит от активного режима сессии
                  </div>
                </div>
                <span className="px-3 py-1 rounded-lg bg-[#0B0F1A] border border-white/[0.07] text-[13px] font-medium text-[#EEF1F8]">
                  {settings.mode === 'concentration'
                    ? 'Фокус (Low-β 13–21 Гц)'
                    : 'Спокойствие (α 8–13 Гц)'}
                </span>
              </div>
            </div>
          </div>
        )}

        {settingsSubTab === 'hotkeys' && (
          <div className="mt-6">
            <h2 className="text-[16px] font-semibold text-[#EEF1F8] mb-3.5">
              Горячие клавиши и управление симуляцией
            </h2>
            <div className="rounded-[20px] bg-[#131A2A] border border-white/[0.06] divide-y divide-white/[0.05] px-6">
              {[
                { key: 'Ctrl + Shift + F', label: 'Переключить режим окна / Мини-панель (HUD)' },
                {
                  key: 'Ctrl + Shift + G',
                  label: 'Аварийный выход из режима сквозного клика HUD',
                },
                { key: '1', label: 'Пресет: Глубокий фокус (~92%, симулятор)' },
                { key: '2', label: 'Пресет: Рабочий поток (~78%, симулятор)' },
                { key: '3', label: 'Пресет: Рассеивание внимания (~42%, симулятор)' },
                { key: '4', label: 'Инъекция артефакта (моргание / ЭМГ ~240 мс, симулятор)' },
                { key: '5', label: 'Пресет: Медитация / Спокойствие (~94% альфа, симулятор)' },
                { key: 'Пробел', label: 'Пауза / Продолжить поток (симулятор)' },
              ].map((hk) => (
                <div
                  key={hk.key}
                  className="min-h-[58px] py-3 flex items-center justify-between gap-6"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Keyboard className="w-4 h-4 text-[#FF7A2F] shrink-0" />
                    <span className="text-[14px] text-[#EEF1F8]">{hk.label}</span>
                  </div>
                  <kbd className="px-2.5 py-1 rounded-lg bg-[#0B0F1A] border border-white/10 text-xs font-mono text-[#A3ACC2] shrink-0">
                    {hk.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Actions Bar separated by translucent border */}
      <div className="w-full flex items-center justify-between pt-4 mt-6 border-t border-white/[0.06]">
        <button
          type="button"
          onClick={handleReset}
          className="h-[44px] px-7 rounded-[12px] bg-transparent hover:bg-white/[0.04] border border-white/[0.12] text-[15px] font-semibold text-[#C9D1E3] transition-colors cursor-pointer"
        >
          Сбросить по умолчанию
        </button>

        <button
          type="button"
          onClick={handleSave}
          className="h-[44px] px-6 rounded-[12px] bg-[#FF7A2F] hover:bg-[#FF8B47] text-[#1A0E06] text-[15px] font-semibold flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Check className="w-4 h-4 text-[#1A0E06]" strokeWidth={2.2} />
          <span>{savedToast ? 'Сохранено' : 'Сохранить'}</span>
        </button>
      </div>
    </div>
  );
};
