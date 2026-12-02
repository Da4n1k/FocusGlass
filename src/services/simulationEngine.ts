import type {
  EEGTelemetry,
  FocusGlassSettings,
  BiofeedbackFeedbackState,
  SessionStatistics,
  PresetState,
  ElectrodeSignalQuality,
  ChannelResistanceKOhm,
  RawBrainBitPacket,
  CalibrationResult,
  BrainBitResistUpdate,
  ExternalBridgeFrame,
  SpectrumBin,
} from './eegTypes';
import { BiofeedbackEngine, DEFAULT_SETTINGS } from './biofeedbackEngine';
import { EEGSignalProcessor } from './eegSignalProcessor';

/** Software timeout, not a physiological or manufacturer limit. */
export const LIVE_SIGNAL_TIMEOUT_MS = 1500;

/** Fail-open timeout for external UDP/WebSocket biofeedback frames (ms). */
export const EXTERNAL_BRIDGE_TIMEOUT_MS = 2000;

const monotonicNow = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

type TelemetrySubscriber = (
  telemetry: EEGTelemetry,
  state: BiofeedbackFeedbackState,
  stats: SessionStatistics
) => void;

export class SimulationEngine {
  private readonly sampleRateHz: number = 250;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private isPaused: boolean = false;
  private currentPreset: PresetState = 'calm_flow';
  private recordingPlaybackActive: boolean = false;

  // Multi-frame physiological artifact burst (~240 ms = 60 samples at 250 Hz)
  private artifactRemainingFrames: number = 0;
  private artifactTotalFrames: number = 60;

  private phaseAlpha: number = 0;
  private phaseBeta: number = 0;
  private phaseHighBeta: number = 0;
  private phaseTheta: number = 0;
  private phaseMains50Hz: number = 0;
  private currentTimestamp: number = Date.now();

  private signalQuality: ElectrodeSignalQuality = {
    t3: true,
    t4: true,
    o1: true,
    o2: true,
  };

  private settings: FocusGlassSettings = { ...DEFAULT_SETTINGS };
  private biofeedback: BiofeedbackEngine = new BiofeedbackEngine(DEFAULT_SETTINGS, 250);
  private signalProcessor: EEGSignalProcessor = new EEGSignalProcessor(250);
  private latestTelemetry: EEGTelemetry | null = null;

  private subscribers: Set<TelemetrySubscriber> = new Set();
  private simulatorSampleListener: ((samples: EEGTelemetry[]) => void) | null = null;
  private rawBatchBuffer: EEGTelemetry[] = [];

  private lastLiveArrivalMs: number | null = null;
  private liveSignalExpired = false;
  private lastExternalArrivalMs: number | null = null;
  private externalSignalExpired = false;

  constructor(private readonly nowMs: () => number = monotonicNow) {
    this.setupKeyboardShortcuts();
  }

  private setupKeyboardShortcuts() {
    if (typeof window === 'undefined') return;

    window.addEventListener('keydown', (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (this.settings.deviceSource !== 'simulator' || this.recordingPlaybackActive) return;

      switch (e.key) {
        case '1':
          this.setPreset('high_focus');
          break;
        case '2':
          this.setPreset('calm_flow');
          break;
        case '3':
          this.setPreset('attention_drift');
          break;
        case '4':
          this.injectArtifact();
          break;
        case '5':
          this.setPreset('meditation');
          break;
        case ' ':
          e.preventDefault();
          this.togglePause();
          break;
      }
    });
  }

  public subscribe(callback: TelemetrySubscriber): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  public setSimulatorSampleListener(listener: ((samples: EEGTelemetry[]) => void) | null): void {
    this.simulatorSampleListener = listener;
  }

  public start(initialSettings?: Partial<FocusGlassSettings>) {
    if (initialSettings) {
      this.updateSettings(initialSettings);
    }
    if (this.timerId !== null) return;

    const intervalMs = 16;
    // Do not catch up more than 2 seconds of signal per tick (system sleep / frozen tab).
    const maxCatchUpSamples = this.sampleRateHz * 2;
    let lastTickAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let sampleDebt = 0;

    this.timerId = globalThis.setInterval(() => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsedMs = Math.max(0, now - lastTickAt);
      lastTickAt = now;

      this.checkLiveSignal();
      this.checkExternalBridgeSignal();

      if (this.isPaused || this.settings.deviceSource !== 'simulator') {
        sampleDebt = 0;
        return;
      }

      // Compensate WebView timer throttling when the dashboard window is hidden in the tray.
      sampleDebt = Math.min(
        maxCatchUpSamples,
        sampleDebt + (elapsedMs * this.sampleRateHz) / 1000
      );
      const due = Math.floor(sampleDebt);
      if (due <= 0) return;
      sampleDebt -= due;
      this.stepSamples(due);
    }, intervalMs);
  }

  public stop() {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  public stepSamples(sampleCount: number = 4): BiofeedbackFeedbackState {
    let latestState = this.biofeedback.getLastState();
    const count = Math.max(1, sampleCount);
    const stepBatch: EEGTelemetry[] | null = this.simulatorSampleListener ? [] : null;

    for (let i = 0; i < count; i++) {
      const telemetry = this.generateSample();
      latestState = this.biofeedback.processTelemetry(telemetry);
      this.latestTelemetry = telemetry;
      this.rawBatchBuffer.push(telemetry);
      stepBatch?.push(telemetry);
    }

    if (stepBatch && stepBatch.length > 0 && this.simulatorSampleListener) {
      this.simulatorSampleListener(stepBatch);
    }

    if (this.rawBatchBuffer.length > 1000) {
      this.rawBatchBuffer = this.rawBatchBuffer.slice(-1000);
    }

    if (this.latestTelemetry) {
      this.notify(this.latestTelemetry, latestState, this.biofeedback.getSessionStats());
    }

    return latestState;
  }

  /**
   * Entry point for full EEGTelemetry packets (e.g. NeuroSDK2 + EmotionalMath).
   */
  public ingestExternalTelemetry(telemetry: EEGTelemetry): BiofeedbackFeedbackState {
    this.markLiveArrival();
    let enriched = telemetry;
    if (!telemetry.spectrum) {
      const snap = this.signalProcessor.processSample(
        telemetry.rawChannels,
        telemetry.signalQuality
      );
      enriched = {
        ...telemetry,
        spectrum: snap.spectrum,
        bandPowers: snap.spectrum,
        ...(snap.spectrumBins.length > 0 ? { spectrumBins: snap.spectrumBins } : {}),
        ...(snap.iafHz !== undefined ? { iafHz: snap.iafHz } : {}),
        emgHighBetaRatio: snap.emgHighBetaRatio,
        isArtifact: telemetry.isArtifact || snap.bothSidesArtifacted,
      };
    } else if (!telemetry.bandPowers) {
      enriched = {
        ...telemetry,
        bandPowers: telemetry.spectrum,
      };
    }

    const state = this.biofeedback.processTelemetry(enriched);
    this.latestTelemetry = enriched;
    this.rawBatchBuffer.push(enriched);

    if (this.rawBatchBuffer.length > 1000) {
      this.rawBatchBuffer = this.rawBatchBuffer.slice(-1000);
    }

    this.notify(enriched, state, this.biofeedback.getSessionStats());
    return state;
  }

  /**
   * Entry point for raw 4-channel NeuroSDK2 SignalData when EmotionalMath DLL is not linked:
   * computes bipolar derivations, 50 Hz notch, 110 uV artifact flag, and spectral indices.
   */
  public ingestRawBrainBitPacket(packet: RawBrainBitPacket): BiofeedbackFeedbackState {
    const quality = packet.signalQuality ?? { t3: true, t4: true, o1: true, o2: true };
    const frame = this.signalProcessor.toTelemetryFrame({
      timestamp: packet.timestamp ?? Date.now(),
      rawChannels: packet.rawChannels,
      signalQuality: quality,
      resistanceKOhm: packet.resistanceKOhm,
    });
    return this.ingestExternalTelemetry(frame);
  }

  /**
   * Processes a batched slice of live 250 Hz BrainBit packets, computing DSP and
   * biofeedback on every sample while notifying UI subscribers once per batch (~50 Hz).
   */
  public ingestRawBrainBitBatch(packets: RawBrainBitPacket[]): BiofeedbackFeedbackState {
    if (packets.length === 0) {
      return this.biofeedback.getLastState();
    }
    this.markLiveArrival();
    let latestState = this.biofeedback.getLastState();
    for (const packet of packets) {
      const quality = packet.signalQuality ?? { t3: true, t4: true, o1: true, o2: true };
      const telemetry = this.signalProcessor.toTelemetryFrame({
        timestamp: packet.timestamp ?? Date.now(),
        rawChannels: packet.rawChannels,
        signalQuality: quality,
        resistanceKOhm: packet.resistanceKOhm,
      });
      latestState = this.biofeedback.processTelemetry(telemetry);
      this.latestTelemetry = telemetry;
      this.rawBatchBuffer.push(telemetry);
    }
    if (this.rawBatchBuffer.length > 1000) {
      this.rawBatchBuffer = this.rawBatchBuffer.slice(-1000);
    }
    if (this.latestTelemetry) {
      this.notify(this.latestTelemetry, latestState, this.biofeedback.getSessionStats());
    }
    return latestState;
  }

  /**
   * Entry point for external UDP/WebSocket biofeedback frames ([lowerBound, upperBound, currentValue]).
   * Arms the 2000 ms fail-open watchdog while deviceSource === 'external'.
   */
  public ingestExternalFrame(frame: ExternalBridgeFrame): BiofeedbackFeedbackState {
    if (this.settings.deviceSource === 'external') {
      this.lastExternalArrivalMs = this.nowMs();
      this.externalSignalExpired = false;
    }

    const state = this.biofeedback.processExternalFrame(frame);
    const metric = state.currentMetric;
    const timestamp =
      Number.isFinite(frame.timestampMs) && frame.timestampMs > 0 ? frame.timestampMs : Date.now();
    const telemetry: EEGTelemetry = {
      timestamp,
      rawChannels: { t3: 0, t4: 0, o1: 0, o2: 0 },
      concentration: this.settings.mode === 'concentration' ? metric : 50,
      relaxation: this.settings.mode === 'relaxation' ? metric : 50,
      signalQuality: {
        t3: state.isContactOk,
        t4: state.isContactOk,
        o1: state.isContactOk,
        o2: state.isContactOk,
      },
      isArtifact: false,
    };

    this.latestTelemetry = telemetry;
    this.notify(telemetry, state, this.biofeedback.getSessionStats());
    return state;
  }

  /**
   * Fail-open watchdog for external UDP/WS frames (2000 ms silent timeout).
   * Public so tests can verify the exact timeout boundary with an injected clock.
   */
  public checkExternalBridgeSignal(): boolean {
    if (
      this.settings.deviceSource !== 'external' ||
      this.lastExternalArrivalMs === null ||
      this.externalSignalExpired ||
      this.nowMs() - this.lastExternalArrivalMs < EXTERNAL_BRIDGE_TIMEOUT_MS
    ) {
      return false;
    }

    this.externalSignalExpired = true;
    this.biofeedback.suspendFeedback();
    const telemetry: EEGTelemetry = {
      ...(this.latestTelemetry ?? {
        timestamp: Date.now(),
        rawChannels: { t3: 0, t4: 0, o1: 0, o2: 0 },
        concentration: 0,
        relaxation: 0,
      }),
      signalQuality: { t3: false, t4: false, o1: false, o2: false },
      resistanceKOhm: { t3: null, t4: null, o1: null, o2: null },
      isArtifact: false,
    };
    this.latestTelemetry = telemetry;
    this.notify(telemetry, this.biofeedback.getLastState(), this.biofeedback.getSessionStats());
    return true;
  }

  private markLiveArrival(): void {
    if (this.settings.deviceSource !== 'bluetooth' || this.recordingPlaybackActive) return;
    this.lastLiveArrivalMs = this.nowMs();
    this.liveSignalExpired = false;
  }

  /**
   * Fail open on a silent BLE/SDK stream. Called by the engine timer; public so
   * the boundary can also be tested with an injected clock, without sleeping.
   * The status notification is not added to raw EEG or session statistics.
   */
  public checkLiveSignal(): boolean {
    if (this.settings.deviceSource !== 'bluetooth' || this.recordingPlaybackActive ||
        this.lastLiveArrivalMs === null || this.liveSignalExpired || !this.latestTelemetry ||
        this.nowMs() - this.lastLiveArrivalMs < LIVE_SIGNAL_TIMEOUT_MS) return false;

    this.liveSignalExpired = true;
    this.biofeedback.suspendFeedback();
    this.signalProcessor.reset();
    const telemetry: EEGTelemetry = {
      ...this.latestTelemetry,
      signalQuality: { t3: false, t4: false, o1: false, o2: false },
      resistanceKOhm: { t3: null, t4: null, o1: null, o2: null },
      isArtifact: false,
    };
    this.latestTelemetry = telemetry;
    this.notify(telemetry, this.biofeedback.getLastState(), this.biofeedback.getSessionStats());
    return true;
  }

  /**
   * Publishes live Fit Check impedance updates (`CommandStartResist`) to UI subscribers
   * while keeping dimming and audio biofeedback safely suspended.
   */
  public applyBrainBitResistUpdate(update: BrainBitResistUpdate): void {
    this.lastLiveArrivalMs = null;
    this.liveSignalExpired = false;
    this.biofeedback.suspendFeedback();
    const allOk =
      update.signalQuality.t3 &&
      update.signalQuality.t4 &&
      update.signalQuality.o1 &&
      update.signalQuality.o2;

    const prev = this.latestTelemetry;
    const telemetry: EEGTelemetry = {
      timestamp: update.timestamp,
      rawChannels: prev?.rawChannels ?? { t3: 0, t4: 0, o1: 0, o2: 0 },
      concentration: prev?.concentration ?? 0,
      relaxation: prev?.relaxation ?? 0,
      signalQuality: update.signalQuality,
      resistanceKOhm: update.resistanceKOhm,
      spectrum: prev?.spectrum,
      isArtifact: false,
    };

    const safeState: BiofeedbackFeedbackState = {
      ...this.biofeedback.getLastState(),
      deficit: 0,
      overlayOpacity: 0,
      blurRadius: 0,
      audioVolume: 0,
      isDimmingActive: false,
      isContactOk: allOk,
      isArtifactFrozen: false,
    };

    this.latestTelemetry = telemetry;
    this.notify(telemetry, safeState, this.biofeedback.getSessionStats());
  }

  /** Process every recorded sample while publishing only the newest frame per UI batch. */
  public ingestRecordedFrames(
    packets: Array<RawBrainBitPacket & { isArtifact?: boolean }>
  ): BiofeedbackFeedbackState {
    let latestState = this.biofeedback.getLastState();
    for (const packet of packets) {
      const quality = packet.signalQuality ?? { t3: true, t4: true, o1: true, o2: true };
      const processed = this.signalProcessor.toTelemetryFrame({
        timestamp: packet.timestamp ?? Date.now(),
        rawChannels: packet.rawChannels,
        signalQuality: quality,
        resistanceKOhm: packet.resistanceKOhm,
      });
      const telemetry = packet.isArtifact
        ? { ...processed, isArtifact: true }
        : processed;
      latestState = this.biofeedback.processTelemetry(telemetry);
      this.latestTelemetry = telemetry;
      this.rawBatchBuffer.push(telemetry);
    }
    if (this.rawBatchBuffer.length > 1000) {
      this.rawBatchBuffer = this.rawBatchBuffer.slice(-1000);
    }
    if (this.latestTelemetry) {
      this.notify(this.latestTelemetry, latestState, this.biofeedback.getSessionStats());
    }
    return latestState;
  }

  public updateSettings(newSettings: Partial<FocusGlassSettings>): void {
    const prevSource = this.settings.deviceSource;
    this.settings = { ...this.settings, ...newSettings };
    this.biofeedback.updateSettings(newSettings);
    this.settings = { ...this.biofeedback.getSettings() };

    if (prevSource !== this.settings.deviceSource) {
      this.lastLiveArrivalMs = null;
      this.liveSignalExpired = false;
      this.lastExternalArrivalMs = null;
      this.externalSignalExpired = false;
      this.signalProcessor.reset();
    }

    if (
      prevSource !== this.settings.deviceSource &&
      (this.settings.deviceSource === 'bluetooth' || this.settings.deviceSource === 'external')
    ) {
      this.rawBatchBuffer = [];
      if (this.settings.deviceSource === 'external') {
        this.biofeedback.suspendFeedback();
      }
      if (this.latestTelemetry) {
        const safeState: BiofeedbackFeedbackState = {
          ...this.biofeedback.getLastState(),
          deficit: 0,
          overlayOpacity: 0,
          blurRadius: 0,
          audioVolume: 0,
          isDimmingActive: false,
          isContactOk: false,
          isArtifactFrozen: false,
        };
        this.notify(
          {
            ...this.latestTelemetry,
            signalQuality: { t3: false, t4: false, o1: false, o2: false },
            resistanceKOhm: { t3: null, t4: null, o1: null, o2: null },
          },
          safeState,
          this.biofeedback.getSessionStats()
        );
      }
    }
  }

  public updateBufferSize(sensitivitySeconds: number) {
    this.updateSettings({ sensitivitySeconds });
  }

  public resetSession(): void {
    this.biofeedback.resetSession();
    this.signalProcessor.reset();
    this.rawBatchBuffer = [];
    if (this.latestTelemetry) {
      this.notify(
        this.latestTelemetry,
        this.biofeedback.getLastState(),
        this.biofeedback.getSessionStats()
      );
    }
  }

  public setPreset(preset: PresetState) {
    this.currentPreset = preset;
  }

  public getPreset(): PresetState {
    return this.currentPreset;
  }

  public injectArtifact(durationFrames: number = 60) {
    const frames = Math.max(4, Math.round(durationFrames));
    this.artifactTotalFrames = frames;
    this.artifactRemainingFrames = frames;
  }

  public togglePause(): boolean {
    this.isPaused = !this.isPaused;
    return this.isPaused;
  }

  public getIsPaused(): boolean {
    return this.isPaused;
  }

  public setElectrodeQuality(channel: keyof ElectrodeSignalQuality, isOk: boolean) {
    this.signalQuality[channel] = isOk;
  }

  public getElectrodeQuality(): ElectrodeSignalQuality {
    return { ...this.signalQuality };
  }

  public getRawBuffer(): EEGTelemetry[] {
    return this.rawBatchBuffer;
  }

  public getSessionStats(): SessionStatistics {
    return this.biofeedback.getSessionStats();
  }

  public setPersonalCalibration(calibration: CalibrationResult | null): void {
    this.biofeedback.setPersonalCalibration(calibration);
  }

  public setPersonalIafHz(iafHz: number | null): void {
    this.signalProcessor.setPersonalIafHz(iafHz);
  }

  public getPersonalIafHz(): number | null {
    return this.signalProcessor.getPersonalIafHz();
  }

  public getLatestSpectrumBins(): SpectrumBin[] {
    return this.signalProcessor.getLatestSpectrumBins();
  }

  public setRecordingPlaybackActive(active: boolean): void {
    this.recordingPlaybackActive = active;
    this.lastLiveArrivalMs = null;
    this.liveSignalExpired = false;
  }

  public resetRecordedSignalPipeline(): void {
    this.signalProcessor.reset();
    this.biofeedback.clearSmoothingWindow();
    this.rawBatchBuffer = [];
  }

  public getSettings(): FocusGlassSettings {
    return { ...this.settings };
  }

  private computeDryResistance(): ChannelResistanceKOhm {
    const drift = Math.sin(this.phaseTheta * 0.25) * 4;
    return {
      t3: this.signalQuality.t3 ? Math.round(134 + drift) : null,
      t4: this.signalQuality.t4 ? Math.round(128 - drift) : null,
      o1: this.signalQuality.o1 ? Math.round(115 + drift * 0.8) : null,
      o2: this.signalQuality.o2 ? Math.round(121 - drift * 0.8) : null,
    };
  }

  private generateSample(): EEGTelemetry {
    const dt = 1 / this.sampleRateHz;
    this.currentTimestamp += Math.round(dt * 1000);

    this.phaseAlpha += 2 * Math.PI * 10.0 * dt;
    this.phaseBeta += 2 * Math.PI * 18.0 * dt;
    this.phaseHighBeta += 2 * Math.PI * 26.0 * dt;
    this.phaseTheta += 2 * Math.PI * 6.0 * dt;
    this.phaseMains50Hz += 2 * Math.PI * 50.0 * dt;

    let targetConcentration = 78;
    let targetRelaxation = 65;
    let thetaAmp = 10;
    let alphaAmp = 18;
    let betaAmp = 22;

    switch (this.currentPreset) {
      case 'high_focus':
        targetConcentration = 92;
        targetRelaxation = 40;
        thetaAmp = 6;
        alphaAmp = 8;
        betaAmp = 36;
        break;
      case 'calm_flow':
        targetConcentration = 78;
        targetRelaxation = 72;
        thetaAmp = 10;
        alphaAmp = 24;
        betaAmp = 24;
        break;
      case 'attention_drift':
        targetConcentration = 42;
        targetRelaxation = 48;
        thetaAmp = 26;
        alphaAmp = 16;
        betaAmp = 9;
        break;
      case 'distracted':
        targetConcentration = 22;
        targetRelaxation = 28;
        thetaAmp = 34;
        alphaAmp = 12;
        betaAmp = 6;
        break;
      case 'meditation':
        targetConcentration = 35;
        targetRelaxation = 94;
        thetaAmp = 12;
        alphaAmp = 44;
        betaAmp = 6;
        break;
    }

    const noise =
      Math.sin(this.phaseTheta * 2.8) * 2.5 + Math.cos(this.phaseBeta * 0.4) * 1.5;
    let finalConcentration = Math.max(0, Math.min(100, targetConcentration + noise));
    let finalRelaxation = Math.max(0, Math.min(100, targetRelaxation - noise));
    if (this.settings.manualControlEnabled) {
      const manualVal = Math.max(0, Math.min(100, this.settings.manualMetricValue));
      if (this.settings.mode === 'concentration') {
        finalConcentration = manualVal;
      } else {
        finalRelaxation = manualVal;
      }
    }

    const highBetaAmp = 3.0;
    // Temporal leads carry stronger Beta + subtle tonic High-Beta EMG; Occipital leads carry posterior Alpha
    let t3 =
      Math.sin(this.phaseBeta) * betaAmp +
      Math.sin(this.phaseHighBeta) * highBetaAmp +
      Math.cos(this.phaseAlpha) * (alphaAmp * 0.4) +
      Math.sin(this.phaseTheta) * (thetaAmp * 0.5);
    let t4 =
      Math.sin(this.phaseBeta + 0.35) * betaAmp +
      Math.sin(this.phaseHighBeta + 0.4) * highBetaAmp +
      Math.cos(this.phaseAlpha + 0.35) * (alphaAmp * 0.4) +
      Math.sin(this.phaseTheta + 0.2) * (thetaAmp * 0.5);
    let o1 =
      Math.sin(this.phaseAlpha) * (alphaAmp * 1.5) +
      Math.cos(this.phaseBeta) * (betaAmp * 0.35) -
      Math.sin(this.phaseTheta) * (thetaAmp * 0.9);
    let o2 =
      Math.sin(this.phaseAlpha + 0.25) * (alphaAmp * 1.5) +
      Math.cos(this.phaseBeta + 0.25) * (betaAmp * 0.35) -
      Math.sin(this.phaseTheta + 0.2) * (thetaAmp * 0.9);

    const hum50 = Math.sin(this.phaseMains50Hz) * 95;
    if (!this.signalQuality.t3) t3 = hum50;
    if (!this.signalQuality.t4) t4 = hum50 * 0.95;
    if (!this.signalQuality.o1) o1 = hum50 * 1.05;
    if (!this.signalQuality.o2) o2 = hum50;

    let isArtifact = false;
    if (this.artifactRemainingFrames > 0) {
      isArtifact = true;
      const progress =
        (this.artifactTotalFrames - this.artifactRemainingFrames) / this.artifactTotalFrames;
      const envelope = Math.sin(Math.PI * progress);
      this.artifactRemainingFrames--;

      // Asymmetric EOG/EMG potential across temporal vs occipital sites
      t3 += 195 * envelope;
      t4 += 205 * envelope;
      o1 += 35 * envelope;
      o2 += 40 * envelope;
    }

    const rawChannels = {
      t3: Number(t3.toFixed(2)),
      t4: Number(t4.toFixed(2)),
      o1: Number(o1.toFixed(2)),
      o2: Number(o2.toFixed(2)),
    };

    const qualitySnapshot = { ...this.signalQuality };
    const dsp = this.signalProcessor.processSample(rawChannels, qualitySnapshot);

    return {
      timestamp: this.currentTimestamp,
      rawChannels,
      concentration: Number(finalConcentration.toFixed(2)),
      relaxation: Number(finalRelaxation.toFixed(2)),
      signalQuality: qualitySnapshot,
      resistanceKOhm: this.computeDryResistance(),
      spectrum: dsp.spectrum,
      bandPowers: dsp.spectrum,
      ...(dsp.spectrumBins.length > 0 ? { spectrumBins: dsp.spectrumBins } : {}),
      ...(dsp.iafHz !== undefined ? { iafHz: dsp.iafHz } : {}),
      emgHighBetaRatio: dsp.emgHighBetaRatio,
      isArtifact,
    };
  }

  private notify(
    telemetry: EEGTelemetry,
    state: BiofeedbackFeedbackState,
    stats: SessionStatistics
  ) {
    for (const sub of this.subscribers) {
      sub(telemetry, state, stats);
    }
  }
}

export const simulationEngine = new SimulationEngine();
