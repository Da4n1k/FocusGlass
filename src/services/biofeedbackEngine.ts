import type {
  EEGTelemetry,
  FocusGlassSettings,
  BiofeedbackFeedbackState,
  SessionStatistics,
  CalibrationResult,
  ExternalBridgeFrame,
  SpectrumBin,
} from './eegTypes';
import { areAllElectrodesUsable, isTelemetryUsable } from './signalQuality';
import { EEGSignalProcessor } from './eegSignalProcessor';

export interface PersonalScore {
  /** Signed deviation from the personal norm, clamped to -100…+100. */
  deviation: number;
  /** 0…100 display score; personal baseline (deviation 0) maps to 50%. */
  percentage: number;
}

export function mapMetricToPersonalScore(
  value: number,
  baseline: number,
  variability: number
): PersonalScore {
  const robustScale = Math.max(4, Number.isFinite(variability) ? variability : 0);
  const deviation = Math.max(-100, Math.min(100, ((value - baseline) / (2.5 * robustScale)) * 100));
  return {
    deviation: Number(deviation.toFixed(2)),
    percentage: Number(((deviation + 100) / 2).toFixed(2)),
  };
}

import { DEFAULT_SETTINGS, sanitizeSettings } from './settingsSchema';

export { DEFAULT_SETTINGS };

function computeTargetDeficit(
  metric: number,
  lower: number,
  upper: number,
  corridorActive: boolean,
  invert: boolean
): number {
  if (!corridorActive) {
    if (invert) {
      return metric > lower ? (metric - lower) / Math.max(1, 100 - lower) : 0;
    }
    return metric < lower ? (lower - metric) / Math.max(1, lower) : 0;
  }

  const lo = Math.max(0, Math.min(100, lower));
  const hi = Math.max(lo, Math.min(100, upper));

  if (!invert) {
    const deficitBelow = metric < lo ? (lo - metric) / Math.max(1, lo) : 0;
    const excessAbove = metric > hi ? (metric - hi) / Math.max(1, 100 - hi) : 0;
    return Math.max(deficitBelow, excessAbove);
  }

  // Inverted corridor: penalize staying INSIDE [lo..hi], stay clear OUTSIDE.
  if (hi >= 100 && lo > 0) {
    return metric > lo ? (metric - lo) / Math.max(1, 100 - lo) : 0;
  }
  if (lo <= 0 && hi < 100) {
    return metric < hi ? (hi - metric) / Math.max(1, hi) : 0;
  }
  if (metric > lo && metric < hi) {
    const halfWidth = Math.max(1, (hi - lo) / 2);
    const distFromEdge = Math.min(metric - lo, hi - metric);
    return Math.max(0, Math.min(1, distFromEdge / halfWidth));
  }
  return 0;
}

export class BiofeedbackEngine {
  private settings: FocusGlassSettings;
  private sampleRateHz: number;
  private metricBuffer: number[] = [];
  private maxBufferSize: number = 500;
  private lastState: BiofeedbackFeedbackState;
  private sessionStats: SessionStatistics;
  private isCurrentlyDimmed: boolean = false;
  private personalCalibration: CalibrationResult | null = null;
  private lastExternalTimestampMs: number | null = null;

  constructor(customSettings?: Partial<FocusGlassSettings>, sampleRateHz: number = 250) {
    this.sampleRateHz = Math.max(1, sampleRateHz);
    this.settings = sanitizeSettings(customSettings, DEFAULT_SETTINGS);
    this.recomputeBufferSize();
    this.lastState = this.createInitialState();
    this.sessionStats = this.createInitialStats();
  }

  private createInitialState(): BiofeedbackFeedbackState {
    const corridorActive = Boolean(this.settings.corridorEnabled);
    return {
      currentMetric: 100,
      smoothedMetric: 100,
      effectiveThreshold: this.settings.threshold,
      effectiveUpperThreshold: corridorActive ? this.settings.upperThreshold : 100,
      corridorActive,
      personalDeviation: 0,
      deficit: 0,
      overlayOpacity: 0,
      blurRadius: 0,
      audioVolume: 0,
      isDimmingActive: false,
      isContactOk: true,
      isArtifactFrozen: false,
    };
  }

  private createInitialStats(): SessionStatistics {
    return {
      durationSeconds: 0,
      timeInFocusSeconds: 0,
      timeInDimmingSeconds: 0,
      distractionEventsCount: 0,
      averageFocusScore: 0,
      minFocusScore: 100,
      maxFocusScore: 0,
      artifactCount: 0,
    };
  }

  public getSettings(): Readonly<FocusGlassSettings> {
    return { ...this.settings };
  }

  public setPersonalCalibration(calibration: CalibrationResult | null): void {
    this.personalCalibration = calibration && (calibration.sampleCount ?? 0) > 0
      ? { ...calibration }
      : null;
    this.metricBuffer = [];
    const { lower, upper, corridorActive } = this.getEffectiveBounds();
    this.lastState = {
      ...this.lastState,
      effectiveThreshold: lower,
      effectiveUpperThreshold: upper,
      corridorActive,
      personalDeviation: 0,
    };
  }

  public getPersonalCalibration(): CalibrationResult | null {
    return this.personalCalibration ? { ...this.personalCalibration } : null;
  }

  private isManualOverrideActive(): boolean {
    return this.settings.deviceSource === 'simulator' && this.settings.manualControlEnabled;
  }

  private getEffectiveBounds(): {
    lower: number;
    upper: number;
    corridorActive: boolean;
  } {
    const corridorActive = Boolean(this.settings.corridorEnabled);
    if (this.isManualOverrideActive() || !this.personalCalibration) {
      return {
        lower: this.settings.threshold,
        upper: corridorActive ? this.settings.upperThreshold : 100,
        corridorActive,
      };
    }
    const calibration = this.personalCalibration;
    const baseline = this.settings.mode === 'concentration'
      ? calibration.baselineFocus
      : calibration.baselineRelaxation;
    const variability = this.settings.mode === 'concentration'
      ? calibration.variabilityFocus
      : calibration.variabilityRelaxation;
    const lower = mapMetricToPersonalScore(this.settings.threshold, baseline, variability).percentage;
    const upper = !corridorActive
      ? 100
      : this.settings.upperThreshold >= 100
        ? 100
        : Math.max(
            lower,
            mapMetricToPersonalScore(this.settings.upperThreshold, baseline, variability).percentage
          );
    return { lower, upper, corridorActive };
  }

  public updateSettings(newSettings: Partial<FocusGlassSettings>): void {
    const prevMode = this.settings.mode;
    const prevSource = this.settings.deviceSource;
    const prevManual = this.settings.manualControlEnabled;
    this.settings = sanitizeSettings(newSettings, this.settings);

    if (
      (newSettings.mode !== undefined && newSettings.mode !== prevMode) ||
      (newSettings.deviceSource !== undefined && newSettings.deviceSource !== prevSource) ||
      (newSettings.manualControlEnabled !== undefined &&
        newSettings.manualControlEnabled !== prevManual)
    ) {
      // Clear smoothing window when switching target rhythm, source, or manual override mode
      this.metricBuffer = [];
      this.lastExternalTimestampMs = null;
    }

    this.recomputeBufferSize();
    const { lower, upper, corridorActive } = this.getEffectiveBounds();
    this.lastState = {
      ...this.lastState,
      effectiveThreshold: lower,
      effectiveUpperThreshold: upper,
      corridorActive,
    };
  }

  private recomputeBufferSize(): void {
    this.maxBufferSize = Math.max(1, Math.round(this.settings.sensitivitySeconds * this.sampleRateHz));
    if (this.metricBuffer.length > this.maxBufferSize) {
      this.metricBuffer = this.metricBuffer.slice(-this.maxBufferSize);
    }
  }

  public clearSmoothingWindow(): void {
    this.metricBuffer = [];
    this.isCurrentlyDimmed = false;
    this.lastExternalTimestampMs = null;
    this.lastState = {
      ...this.lastState,
      smoothedMetric: this.lastState.currentMetric,
      deficit: 0,
      overlayOpacity: 0,
      blurRadius: 0,
      audioVolume: 0,
      isDimmingActive: false,
      isArtifactFrozen: false,
    };
  }

  /** Clear feedback without counting a fabricated sample or a focus event. */
  public suspendFeedback(): void {
    this.clearSmoothingWindow();
    this.lastState = { ...this.lastState, isContactOk: false };
  }

  public resetSession(): void {
    this.metricBuffer = [];
    this.isCurrentlyDimmed = false;
    this.lastExternalTimestampMs = null;
    this.lastState = this.createInitialState();
    this.sessionStats = this.createInitialStats();
  }

  private recordStatsAndBuildState(params: {
    rawMetric: number;
    smoothedMetric: number;
    lower: number;
    upper: number;
    corridorActive: boolean;
    invert: boolean;
    personalDeviation: number;
    dtSeconds: number;
  }): BiofeedbackFeedbackState {
    const rawDeficit = computeTargetDeficit(
      params.smoothedMetric,
      params.lower,
      params.upper,
      params.corridorActive,
      params.invert
    );
    const deficit = Math.max(0, Math.min(1, rawDeficit));

    let overlayOpacity = 0;
    let blurRadius = 0;
    let audioVolume = 0;
    let isDimmingActive = false;

    if (deficit > 0) {
      overlayOpacity = deficit * this.settings.dimmingMaxOpacity;
      blurRadius = deficit * this.settings.blurRadius;
      isDimmingActive = overlayOpacity > 0.01;

      if (this.settings.audioFeedbackEnabled) {
        audioVolume = deficit * this.settings.audioVolume;
      }
    }

    const dtSeconds = Math.max(1 / 1000, params.dtSeconds);
    this.sessionStats.durationSeconds += dtSeconds;

    if (isDimmingActive) {
      this.sessionStats.timeInDimmingSeconds += dtSeconds;
      if (!this.isCurrentlyDimmed) {
        this.sessionStats.distractionEventsCount++;
        this.isCurrentlyDimmed = true;
      }
    } else {
      this.sessionStats.timeInFocusSeconds += dtSeconds;
      this.isCurrentlyDimmed = false;
    }

    const clampedMetric = Math.max(0, Math.min(100, params.rawMetric));
    this.sessionStats.minFocusScore = Math.min(this.sessionStats.minFocusScore, clampedMetric);
    this.sessionStats.maxFocusScore = Math.max(this.sessionStats.maxFocusScore, clampedMetric);

    const prevDuration = this.sessionStats.durationSeconds - dtSeconds;
    const currentAvg = this.sessionStats.averageFocusScore;
    this.sessionStats.averageFocusScore =
      prevDuration > 0
        ? (currentAvg * prevDuration + clampedMetric * dtSeconds) / this.sessionStats.durationSeconds
        : clampedMetric;

    this.lastState = {
      currentMetric: Number(params.rawMetric.toFixed(2)),
      smoothedMetric: Number(params.smoothedMetric.toFixed(2)),
      effectiveThreshold: Number(params.lower.toFixed(2)),
      effectiveUpperThreshold: Number(params.upper.toFixed(2)),
      corridorActive: params.corridorActive,
      personalDeviation: params.personalDeviation,
      deficit: Number(deficit.toFixed(4)),
      overlayOpacity: Number(overlayOpacity.toFixed(4)),
      blurRadius: Number(blurRadius.toFixed(2)),
      audioVolume: Number(audioVolume.toFixed(4)),
      isDimmingActive,
      isContactOk: true,
      isArtifactFrozen: false,
    };

    return this.lastState;
  }

  /**
   * Processes an external UDP/WebSocket biofeedback frame ([lowerBound, upperBound, currentValue])
   * directly through the corridor and overlay opacity pipeline.
   */
  public processExternalFrame(frame: ExternalBridgeFrame): BiofeedbackFeedbackState {
    if (
      !Number.isFinite(frame.lowerBound) ||
      !Number.isFinite(frame.upperBound) ||
      !Number.isFinite(frame.currentValue)
    ) {
      this.suspendFeedback();
      return this.lastState;
    }

    const clampedA = Math.max(0, Math.min(100, frame.lowerBound));
    const clampedB = Math.max(0, Math.min(100, frame.upperBound));
    const lower = Math.min(clampedA, clampedB);
    const upper = Math.max(clampedA, clampedB);
    const currentValue = Math.max(0, Math.min(100, frame.currentValue));
    const invert = frame.invert !== undefined ? Boolean(frame.invert) : this.settings.invertReaction;
    const corridorActive = upper < 100 || this.settings.corridorEnabled;

    let dtSeconds = 0.1;
    if (
      Number.isFinite(frame.timestampMs) &&
      this.lastExternalTimestampMs !== null &&
      frame.timestampMs > this.lastExternalTimestampMs
    ) {
      dtSeconds = Math.max(0.004, Math.min(0.5, (frame.timestampMs - this.lastExternalTimestampMs) / 1000));
    }
    if (Number.isFinite(frame.timestampMs)) {
      this.lastExternalTimestampMs = frame.timestampMs;
    }

    return this.recordStatsAndBuildState({
      rawMetric: currentValue,
      smoothedMetric: currentValue,
      lower,
      upper,
      corridorActive,
      invert,
      personalDeviation: 0,
      dtSeconds,
    });
  }

  public processTelemetry(telemetry: EEGTelemetry): BiofeedbackFeedbackState {
    const isContactOk = areAllElectrodesUsable(
      telemetry.signalQuality,
      telemetry.resistanceKOhm
    );

    const manualOverride = this.isManualOverrideActive();
    const metric = manualOverride
      ? this.settings.manualMetricValue
      : this.settings.mode === 'concentration'
        ? telemetry.concentration
        : telemetry.relaxation;
    const metricValid = Number.isFinite(metric) && metric >= 0 && metric <= 100;

    // Invalid contact must win over artifact hold: never preserve dimming on a
    // detached sensor, even if the same packet is also flagged as an artifact.
    if (!isContactOk || !metricValid) {
      this.suspendFeedback();
      return this.lastState;
    }

    if (!manualOverride && telemetry.isArtifact) {
      this.sessionStats.artifactCount++;
      if (this.settings.artifactFilterEnabled !== false) {
        this.lastState = {
          ...this.lastState,
          isArtifactFrozen: true,
          isContactOk,
        };
        return this.lastState;
      }
    }

    const { lower: activeThreshold, upper: activeUpperThreshold, corridorActive } =
      this.getEffectiveBounds();

    let rawMetric: number;
    let personalDeviation = 0;

    if (manualOverride) {
      rawMetric = Math.max(0, Math.min(100, this.settings.manualMetricValue));
    } else {
      const sourceMetric =
        this.settings.mode === 'concentration' ? telemetry.concentration : telemetry.relaxation;
      const calibration = this.personalCalibration;
      const baseline = calibration
        ? this.settings.mode === 'concentration'
          ? calibration.baselineFocus
          : calibration.baselineRelaxation
        : null;
      const variability = calibration
        ? this.settings.mode === 'concentration'
          ? calibration.variabilityFocus
          : calibration.variabilityRelaxation
        : 0;
      const personalScore = baseline === null
        ? null
        : mapMetricToPersonalScore(sourceMetric, baseline, variability);
      rawMetric = personalScore?.percentage ?? sourceMetric;
      personalDeviation = personalScore?.deviation ?? 0;
    }

    this.metricBuffer.push(rawMetric);
    if (this.metricBuffer.length > this.maxBufferSize) {
      this.metricBuffer.shift();
    }

    const sum = this.metricBuffer.reduce((acc, v) => acc + v, 0);
    const smoothedMetric = sum / this.metricBuffer.length;

    return this.recordStatsAndBuildState({
      rawMetric,
      smoothedMetric,
      lower: activeThreshold,
      upper: activeUpperThreshold,
      corridorActive,
      invert: this.settings.invertReaction,
      personalDeviation,
      dtSeconds: 1 / this.sampleRateHz,
    });
  }

  public getLastState(): Readonly<BiofeedbackFeedbackState> {
    return { ...this.lastState };
  }

  public getSessionStats(): Readonly<SessionStatistics> {
    const hasSamples = this.sessionStats.durationSeconds > 0;
    return {
      durationSeconds: Number(this.sessionStats.durationSeconds.toFixed(2)),
      timeInFocusSeconds: Number(this.sessionStats.timeInFocusSeconds.toFixed(2)),
      timeInDimmingSeconds: Number(this.sessionStats.timeInDimmingSeconds.toFixed(2)),
      distractionEventsCount: this.sessionStats.distractionEventsCount,
      averageFocusScore: Number(this.sessionStats.averageFocusScore.toFixed(2)),
      minFocusScore: hasSamples ? Number(this.sessionStats.minFocusScore.toFixed(2)) : 0,
      maxFocusScore: hasSamples ? Number(this.sessionStats.maxFocusScore.toFixed(2)) : 0,
      artifactCount: this.sessionStats.artifactCount,
    };
  }

  public static calibrateBaseline(
    frames: EEGTelemetry[],
    mode: 'concentration' | 'relaxation' = 'concentration'
  ): CalibrationResult {
    const validFrames = frames.filter((frame) =>
      isTelemetryUsable(frame) &&
      Number.isFinite(frame.concentration) && frame.concentration >= 0 && frame.concentration <= 100 &&
      Number.isFinite(frame.relaxation) && frame.relaxation >= 0 && frame.relaxation <= 100
    );
    const validSampleRatio = frames.length === 0 ? 0 : validFrames.length / frames.length;
    const minimumSamples = Math.max(20, Math.ceil(frames.length * 0.5));

    if (validFrames.length < minimumSamples || validSampleRatio < 0.5) {
      return {
        baselineFocus: 60,
        baselineRelaxation: 60,
        variabilityFocus: 0,
        variabilityRelaxation: 0,
        fatigueDrift: 0,
        recommendedThreshold: 50,
        confidence: 0,
        validSampleRatio: Number(validSampleRatio.toFixed(3)),
        mode,
        sampleCount: validFrames.length,
      };
    }

    const median = (values: number[]): number => {
      const ordered = [...values].sort((a, b) => a - b);
      const middle = Math.floor(ordered.length / 2);
      return ordered.length % 2 === 0
        ? (ordered[middle - 1] + ordered[middle]) / 2
        : ordered[middle];
    };
    const summarize = (values: number[]) => {
      const split = Math.max(1, Math.floor(values.length / 2));
      const firstHalf = values.slice(0, split);
      const secondHalf = values.slice(split);
      const firstMedian = median(firstHalf);
      const secondMedian = median(secondHalf.length > 0 ? secondHalf : firstHalf);
      // Slightly weight the later half so the norm reflects current fatigue,
      // while retaining enough early data to resist a transient end-of-trial dip.
      const baseline = firstMedian * 0.35 + secondMedian * 0.65;
      const center = median(values);
      const mad = median(values.map((value) => Math.abs(value - center)));
      const variability = 1.4826 * mad;
      return {
        baseline: Math.max(0, Math.min(100, baseline)),
        variability,
        drift: secondMedian - firstMedian,
      };
    };

    const focus = summarize(validFrames.map((frame) => frame.concentration));
    const relaxation = summarize(validFrames.map((frame) => frame.relaxation));
    const selected = mode === 'concentration' ? focus : relaxation;
    const recommendedThreshold = Math.max(
      10,
      Math.min(95, Math.round(selected.baseline - 0.5 * selected.variability))
    );
    const coverage = Math.min(1, validSampleRatio);
    const stability = Math.max(0.35, 1 - selected.variability / 50);
    const confidence = Math.max(0, Math.min(1, coverage * stability));
    const iafHz = BiofeedbackEngine.estimateCalibrationIaf(validFrames);

    return {
      baselineFocus: Number(focus.baseline.toFixed(2)),
      baselineRelaxation: Number(relaxation.baseline.toFixed(2)),
      variabilityFocus: Number(focus.variability.toFixed(2)),
      variabilityRelaxation: Number(relaxation.variability.toFixed(2)),
      fatigueDrift: Number(focus.drift.toFixed(2)),
      recommendedThreshold,
      confidence: Number(confidence.toFixed(2)),
      validSampleRatio: Number(validSampleRatio.toFixed(3)),
      mode,
      sampleCount: validFrames.length,
      ...(iafHz !== null ? { iafHz } : {}),
    };
  }

  private static estimateCalibrationIaf(validFrames: EEGTelemetry[]): number | null {
    const binSums = new Map<number, number>();
    let binFrameCount = 0;

    for (const frame of validFrames) {
      if (frame.spectrumBins && frame.spectrumBins.length >= 10) {
        for (const bin of frame.spectrumBins) {
          if (Number.isFinite(bin.freqHz) && Number.isFinite(bin.powerUv2)) {
            binSums.set(bin.freqHz, (binSums.get(bin.freqHz) ?? 0) + bin.powerUv2);
          }
        }
        binFrameCount++;
      }
    }

    // Fallback: compute spectrum bins directly from 250 Hz rawChannels if frames didn't carry bins
    if (binFrameCount === 0 && validFrames.length >= 125) {
      const dsp = new EEGSignalProcessor(250, { updateRateHz: 25 });
      for (let i = 0; i < validFrames.length; i++) {
        const frame = validFrames[i];
        const snap = dsp.processSample(frame.rawChannels, frame.signalQuality);
        if (i >= 125 && !snap.bothSidesArtifacted && snap.spectrumBins.length >= 10) {
          for (const bin of snap.spectrumBins) {
            binSums.set(bin.freqHz, (binSums.get(bin.freqHz) ?? 0) + bin.powerUv2);
          }
          binFrameCount++;
        }
      }
    }

    if (binFrameCount === 0) return null;

    const avgBins: SpectrumBin[] = [];
    for (const [freqHz, totalPower] of binSums.entries()) {
      avgBins.push({ freqHz, powerUv2: totalPower / binFrameCount });
    }
    avgBins.sort((a, b) => a.freqHz - b.freqHz);
    return EEGSignalProcessor.estimateIafFromBins(avgBins);
  }

}
