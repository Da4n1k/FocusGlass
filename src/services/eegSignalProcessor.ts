import type {
  EEGTelemetry,
  ElectrodeSignalQuality,
  ChannelResistanceKOhm,
  RawEEGChannels,
  SpectralBandPowers,
  SpectrumBin,
} from './eegTypes';

class BiquadHighPass {
  private z1 = 0;
  private z2 = 0;
  private initialized = false;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(
    sampleRateHz: number = 250,
    cutoffHz: number = 1.5,
    q: number = Math.SQRT1_2
  ) {
    const w0 = (2 * Math.PI * cutoffHz) / sampleRateHz;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;

    this.b0 = ((1 + cosW0) / 2) / a0;
    this.b1 = -(1 + cosW0) / a0;
    this.b2 = ((1 + cosW0) / 2) / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public process(x: number): number {
    if (!Number.isFinite(x)) return 0;
    // Exact DC steady-state seed: eliminates startup ringing even on ±150 mV BrainBit DC offsets.
    if (!this.initialized) {
      this.z1 = -this.b0 * x;
      this.z2 = this.b2 * x;
      this.initialized = true;
    }
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  public reset(): void {
    this.z1 = 0;
    this.z2 = 0;
    this.initialized = false;
  }
}

class BiquadNotch50Hz {
  private z1 = 0;
  private z2 = 0;
  private readonly enabled: boolean;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(sampleRateHz: number = 250, notchFreqHz: number = 50, q: number = 6) {
    this.enabled = sampleRateHz > notchFreqHz * 2.1;
    if (!this.enabled) {
      this.b0 = 1;
      this.b1 = 0;
      this.b2 = 0;
      this.a1 = 0;
      this.a2 = 0;
      return;
    }
    const w0 = (2 * Math.PI * notchFreqHz) / sampleRateHz;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;

    this.b0 = 1 / a0;
    this.b1 = (-2 * cosW0) / a0;
    this.b2 = 1 / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public process(x: number): number {
    if (!this.enabled) return x;
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  public reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

class BiquadLowPass {
  private z1 = 0;
  private z2 = 0;
  private readonly enabled: boolean;
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;

  constructor(
    sampleRateHz: number = 250,
    cutoffHz: number = 35,
    q: number = Math.SQRT1_2
  ) {
    this.enabled = sampleRateHz > cutoffHz * 2.2;
    if (!this.enabled) {
      this.b0 = 1;
      this.b1 = 0;
      this.b2 = 0;
      this.a1 = 0;
      this.a2 = 0;
      return;
    }
    const w0 = (2 * Math.PI * cutoffHz) / sampleRateHz;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;

    this.b0 = ((1 - cosW0) / 2) / a0;
    this.b1 = (1 - cosW0) / a0;
    this.b2 = ((1 - cosW0) / 2) / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public process(x: number): number {
    if (!this.enabled) return x;
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  public reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

/** Canonical 4th-order Butterworth low-pass cascade (maximally flat 4–30 Hz EEG passband, -24 dB/oct rolloff). */
class ButterworthLowPass4 {
  private readonly stage1: BiquadLowPass;
  private readonly stage2: BiquadLowPass;

  constructor(sampleRateHz: number = 250, cutoffHz: number = 35) {
    this.stage1 = new BiquadLowPass(sampleRateHz, cutoffHz, 0.541196100146197);
    this.stage2 = new BiquadLowPass(sampleRateHz, cutoffHz, 1.3065629648763766);
  }

  public process(x: number): number {
    return this.stage2.process(this.stage1.process(x));
  }

  public reset(): void {
    this.stage1.reset();
    this.stage2.reset();
  }
}

export interface BipolarProcessingSnapshot {
  bipolarLeftUv: number;
  bipolarRightUv: number;
  leftArtifact: boolean;
  rightArtifact: boolean;
  bothSidesArtifacted: boolean;
  spectrum: SpectralBandPowers;
  spectrumBins: SpectrumBin[];
  iafHz?: number;
  emgHighBetaRatio: number;
  estimatedConcentration: number;
  estimatedRelaxation: number;
}

export interface FrequencyBandBounds {
  theta: readonly [number, number];
  alpha: readonly [number, number];
  lowBeta: readonly [number, number];
  highBeta: readonly [number, number];
}

const IAF_MIN_HZ = 7.5;
const IAF_MAX_HZ = 13.5;

/**
 * Real-time 4-channel BrainBit signal processor:
 * - Differential bipolar derivations: Left (O1 - T3) and Right (O2 - T4)
 * - 2nd-order 1.5 Hz Butterworth HPF per hemisphere (removes dry-electrode DC offset & drift)
 * - 2nd-order 50 Hz IIR notch filter (Q=6, covers 49.5–50.5 Hz mains spread)
 * - 4th-order 35 Hz Butterworth LPF per hemisphere (rejects out-of-band EMI & high-frequency EMG)
 * - Per-hemisphere amplitude (> 110 uV, BrainBit SDK art_bord) & step (> 75 uV) artifact rejection
 * - 1-second (250-sample) Hamming-windowed Goertzel spectrum (4–30 Hz) with:
 *   * Personal IAF (7.5–13.5 Hz) dynamic Alpha/Theta shifting
 *   * Cognitive Low/Mid-Beta (13–21 Hz) vs High-Beta / Temporalis EMG (22–30 Hz) separation
 */
export class EEGSignalProcessor {
  private readonly sampleRateHz: number;
  private readonly windowSize: number;
  private readonly stepSamples: number;
  private readonly amplitudeBorderUv: number;
  private readonly stepJumpBorderUv: number;

  private readonly hpfLeft: BiquadHighPass;
  private readonly hpfRight: BiquadHighPass;
  private readonly notchLeft: BiquadNotch50Hz;
  private readonly notchRight: BiquadNotch50Hz;
  private readonly lpfLeft: ButterworthLowPass4;
  private readonly lpfRight: ButterworthLowPass4;
  private readonly hamming: Float64Array;
  private readonly goertzelCoeffs: Map<number, { coeff: number; cosW: number; sinW: number }> =
    new Map();

  private leftBuffer: number[] = [];
  private rightBuffer: number[] = [];
  private prevLeftFiltered: number | null = null;
  private prevRightFiltered: number | null = null;
  private samplesSinceSpectrumUpdate: number = 0;

  private personalIafHz: number | null = null;
  private latestSpectrumBins: SpectrumBin[] = [];
  private lastEmgHighBetaRatio: number = 0;

  private lastSpectrum: SpectralBandPowers = {
    theta: 25,
    alpha: 35,
    beta: 40,
    lowBeta: 32,
    highBeta: 8,
  };
  private lastEstimatedConcentration: number = 60;
  private lastEstimatedRelaxation: number = 60;

  constructor(
    sampleRateHz: number = 250,
    options?: {
      amplitudeBorderUv?: number;
      stepJumpBorderUv?: number;
      updateRateHz?: number;
      personalIafHz?: number | null;
    }
  ) {
    this.sampleRateHz = sampleRateHz;
    this.windowSize = sampleRateHz; // 1.0 s window -> 1 Hz frequency resolution
    const updateRate = options?.updateRateHz ?? 25; // Matches EmotionalMath process_win_freq = 25 Hz
    this.stepSamples = Math.max(1, Math.round(sampleRateHz / updateRate));
    this.amplitudeBorderUv = options?.amplitudeBorderUv ?? 110;
    this.stepJumpBorderUv = options?.stepJumpBorderUv ?? 75;

    this.hpfLeft = new BiquadHighPass(sampleRateHz, 1.5, Math.SQRT1_2);
    this.hpfRight = new BiquadHighPass(sampleRateHz, 1.5, Math.SQRT1_2);
    this.notchLeft = new BiquadNotch50Hz(sampleRateHz, 50, 6);
    this.notchRight = new BiquadNotch50Hz(sampleRateHz, 50, 6);
    this.lpfLeft = new ButterworthLowPass4(sampleRateHz, 35);
    this.lpfRight = new ButterworthLowPass4(sampleRateHz, 35);

    this.hamming = new Float64Array(this.windowSize);
    for (let n = 0; n < this.windowSize; n++) {
      this.hamming[n] = 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (this.windowSize - 1));
    }

    for (let freq = 4; freq <= 30; freq++) {
      const omega = (2 * Math.PI * freq) / this.sampleRateHz;
      this.goertzelCoeffs.set(freq, {
        coeff: 2 * Math.cos(omega),
        cosW: Math.cos(omega),
        sinW: Math.sin(omega),
      });
    }

    if (options?.personalIafHz !== undefined) {
      this.setPersonalIafHz(options.personalIafHz);
    }
  }

  public setPersonalIafHz(iafHz: number | null): void {
    if (iafHz === null || !Number.isFinite(iafHz)) {
      this.personalIafHz = null;
    } else {
      this.personalIafHz = Math.max(IAF_MIN_HZ, Math.min(IAF_MAX_HZ, Number(iafHz.toFixed(2))));
    }
    if (this.latestSpectrumBins.length > 0) {
      this.updateMetricsFromBins(this.latestSpectrumBins);
    }
  }

  public getPersonalIafHz(): number | null {
    return this.personalIafHz;
  }

  public getBandBounds(): FrequencyBandBounds {
    if (this.personalIafHz === null) {
      return {
        theta: [4, 7],
        alpha: [8, 13],
        lowBeta: [14, 21],
        highBeta: [22, 30],
      };
    }

    const alphaLow = Math.round(this.personalIafHz - 2);
    const alphaHigh = Math.round(this.personalIafHz + 2);
    const thetaLow = Math.max(4, alphaLow - 4);
    const thetaHigh = Math.max(thetaLow, alphaLow - 1);
    const lowBetaLow = Math.max(13, alphaHigh + 1);

    return {
      theta: [thetaLow, thetaHigh],
      alpha: [alphaLow, alphaHigh],
      lowBeta: [lowBetaLow, 21],
      highBeta: [22, 30],
    };
  }

  public getLatestSpectrumBins(): SpectrumBin[] {
    return this.latestSpectrumBins.map((bin) => ({ ...bin }));
  }

  /**
   * Estimates Individual Alpha Frequency (7.5 - 13.5 Hz) via parabolic peak interpolation
   * over the latest 4..30 Hz spectrum bins, or null if no prominent alpha peak exists.
   */
  public estimateIafHz(): number | null {
    return EEGSignalProcessor.estimateIafFromBins(this.latestSpectrumBins);
  }

  /**
   * Quadratic peak interpolation over averaged 4..30 Hz spectrum bins.
   * Rejects monotonic 1/f slopes, flat noise, and non-alpha dominant signals.
   */
  public static estimateIafFromBins(bins: ReadonlyArray<SpectrumBin>): number | null {
    if (bins.length === 0) return null;

    const powerByFreq = new Map<number, number>();
    for (const bin of bins) {
      if (Number.isFinite(bin.freqHz) && Number.isFinite(bin.powerUv2) && bin.powerUv2 >= 0) {
        powerByFreq.set(Math.round(bin.freqHz), bin.powerUv2);
      }
    }

    // Require bins covering 6..15 Hz so all alpha candidates (8..13 Hz) have +/-2 Hz flanks
    for (let f = 6; f <= 15; f++) {
      if (!powerByFreq.has(f)) return null;
    }

    let alphaSum = 0;
    for (let f = 8; f <= 13; f++) {
      alphaSum += powerByFreq.get(f) ?? 0;
    }

    let cognitiveTotal = 0;
    for (let f = 4; f <= 21; f++) {
      cognitiveTotal += powerByFreq.get(f) ?? 0;
    }
    if (cognitiveTotal <= 1e-9 || alphaSum / cognitiveTotal < 0.14) {
      return null;
    }

    // Find true local maxima inside 8..13 Hz (also inspect 7 and 14 if interpolated peak lands in 7.5..13.5)
    let bestFreq = -1;
    let bestPower = -1;

    for (let f = 7; f <= 14; f++) {
      const yPrev = powerByFreq.get(f - 1);
      const yCurr = powerByFreq.get(f);
      const yNext = powerByFreq.get(f + 1);
      if (yPrev === undefined || yCurr === undefined || yNext === undefined) continue;
      if (yCurr < yPrev || yCurr < yNext) continue;
      if (yCurr <= Math.min(yPrev, yNext)) continue;

      const denom = yPrev - 2 * yCurr + yNext;
      const delta =
        denom < -1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (yPrev - yNext)) / denom)) : 0;
      const candidateHz = f + delta;
      if (candidateHz < IAF_MIN_HZ || candidateHz > IAF_MAX_HZ) continue;

      if (yCurr > bestPower) {
        bestPower = yCurr;
        bestFreq = f;
      }
    }

    if (bestFreq < 0 || bestPower <= 1e-4) {
      return null;
    }

    const yPrev = powerByFreq.get(bestFreq - 1) ?? 0;
    const yPeak = bestPower;
    const yNext = powerByFreq.get(bestFreq + 1) ?? 0;
    const yFlankLow = powerByFreq.get(Math.max(4, bestFreq - 2)) ?? yPrev;
    const yFlankHigh = powerByFreq.get(Math.min(21, bestFreq + 2)) ?? yNext;
    const flankAvg = 0.5 * (yFlankLow + yFlankHigh);

    // Clear peak prominence over +/-2 Hz shoulders and immediate valley
    if (yPeak < flankAvg * 1.25 || yPeak < Math.min(yPrev, yNext) * 1.12) {
      return null;
    }

    const denom = yPrev - 2 * yPeak + yNext;
    const delta =
      denom < -1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (yPrev - yNext)) / denom)) : 0;
    const peakHz = Math.max(IAF_MIN_HZ, Math.min(IAF_MAX_HZ, bestFreq + delta));
    return Number(peakHz.toFixed(1));
  }

  public reset(): void {
    this.hpfLeft.reset();
    this.hpfRight.reset();
    this.notchLeft.reset();
    this.notchRight.reset();
    this.lpfLeft.reset();
    this.lpfRight.reset();
    this.leftBuffer = [];
    this.rightBuffer = [];
    this.prevLeftFiltered = null;
    this.prevRightFiltered = null;
    this.samplesSinceSpectrumUpdate = 0;
    this.latestSpectrumBins = [];
    this.lastEmgHighBetaRatio = 0;
  }

  public processSample(
    rawChannels: RawEEGChannels,
    signalQuality: ElectrodeSignalQuality
  ): BipolarProcessingSnapshot {
    const leftRaw = rawChannels.o1 - rawChannels.t3;
    const rightRaw = rawChannels.o2 - rawChannels.t4;

    const leftFiltered = this.lpfLeft.process(this.notchLeft.process(this.hpfLeft.process(leftRaw)));
    const rightFiltered = this.lpfRight.process(
      this.notchRight.process(this.hpfRight.process(rightRaw))
    );

    const leftContactOk = signalQuality.t3 && signalQuality.o1;
    const rightContactOk = signalQuality.t4 && signalQuality.o2;

    const leftJump =
      this.prevLeftFiltered !== null ? Math.abs(leftFiltered - this.prevLeftFiltered) : 0;
    const rightJump =
      this.prevRightFiltered !== null ? Math.abs(rightFiltered - this.prevRightFiltered) : 0;

    this.prevLeftFiltered = leftFiltered;
    this.prevRightFiltered = rightFiltered;

    const leftArtifact =
      !leftContactOk ||
      Math.abs(leftFiltered) > this.amplitudeBorderUv ||
      leftJump > this.stepJumpBorderUv;
    const rightArtifact =
      !rightContactOk ||
      Math.abs(rightFiltered) > this.amplitudeBorderUv ||
      rightJump > this.stepJumpBorderUv;
    const bothSidesArtifacted = leftArtifact && rightArtifact;

    if (!leftArtifact) {
      this.leftBuffer.push(leftFiltered);
      if (this.leftBuffer.length > this.windowSize) {
        this.leftBuffer.shift();
      }
    }

    if (!rightArtifact) {
      this.rightBuffer.push(rightFiltered);
      if (this.rightBuffer.length > this.windowSize) {
        this.rightBuffer.shift();
      }
    }

    this.samplesSinceSpectrumUpdate++;
    if (this.samplesSinceSpectrumUpdate >= this.stepSamples && !bothSidesArtifacted) {
      this.samplesSinceSpectrumUpdate = 0;
      this.recomputeSpectrum(!leftArtifact, !rightArtifact);
    }

    return {
      bipolarLeftUv: Number(leftFiltered.toFixed(2)),
      bipolarRightUv: Number(rightFiltered.toFixed(2)),
      leftArtifact,
      rightArtifact,
      bothSidesArtifacted,
      spectrum: { ...this.lastSpectrum },
      spectrumBins: this.latestSpectrumBins,
      ...(this.personalIafHz !== null ? { iafHz: this.personalIafHz } : {}),
      emgHighBetaRatio: this.lastEmgHighBetaRatio,
      estimatedConcentration: this.lastEstimatedConcentration,
      estimatedRelaxation: this.lastEstimatedRelaxation,
    };
  }

  /**
   * Converts a raw 4-channel NeuroSDK2 sample into full EEGTelemetry when EmotionalMath DLL is absent.
   */
  public toTelemetryFrame(params: {
    timestamp: number;
    rawChannels: RawEEGChannels;
    signalQuality: ElectrodeSignalQuality;
    resistanceKOhm?: ChannelResistanceKOhm;
  }): EEGTelemetry {
    const snap = this.processSample(params.rawChannels, params.signalQuality);
    return {
      timestamp: params.timestamp,
      rawChannels: { ...params.rawChannels },
      concentration: snap.estimatedConcentration,
      relaxation: snap.estimatedRelaxation,
      signalQuality: { ...params.signalQuality },
      resistanceKOhm: params.resistanceKOhm,
      spectrum: snap.spectrum,
      bandPowers: snap.spectrum,
      ...(snap.spectrumBins.length > 0 ? { spectrumBins: snap.spectrumBins } : {}),
      ...(snap.iafHz !== undefined ? { iafHz: snap.iafHz } : {}),
      emgHighBetaRatio: snap.emgHighBetaRatio,
      isArtifact: snap.bothSidesArtifacted,
    };
  }

  private recomputeSpectrum(useLeft: boolean, useRight: boolean): void {
    const minSamples = 64;
    const canLeft = useLeft && this.leftBuffer.length >= minSamples;
    const canRight = useRight && this.rightBuffer.length >= minSamples;
    if (!canLeft && !canRight) return;

    let bins: SpectrumBin[];
    if (canLeft && canRight) {
      const l = this.computeSpectrumBins(this.leftBuffer);
      const r = this.computeSpectrumBins(this.rightBuffer);
      bins = l.map((bin, idx) => ({
        freqHz: bin.freqHz,
        powerUv2: 0.5 * (bin.powerUv2 + r[idx].powerUv2),
      }));
    } else if (canLeft) {
      bins = this.computeSpectrumBins(this.leftBuffer);
    } else {
      bins = this.computeSpectrumBins(this.rightBuffer);
    }

    this.latestSpectrumBins = bins;
    this.updateMetricsFromBins(bins);
  }

  private updateMetricsFromBins(bins: ReadonlyArray<SpectrumBin>): void {
    const bounds = this.getBandBounds();
    let thetaPower = 0;
    let alphaPower = 0;
    let lowBetaPower = 0;
    let highBetaPower = 0;

    for (const bin of bins) {
      const f = bin.freqHz;
      if (f >= bounds.theta[0] && f <= bounds.theta[1]) {
        thetaPower += bin.powerUv2;
      } else if (f >= bounds.alpha[0] && f <= bounds.alpha[1]) {
        alphaPower += bin.powerUv2;
      } else if (f >= bounds.lowBeta[0] && f <= bounds.lowBeta[1]) {
        lowBetaPower += bin.powerUv2;
      } else if (f >= bounds.highBeta[0] && f <= bounds.highBeta[1]) {
        highBetaPower += bin.powerUv2;
      }
    }

    const total = thetaPower + alphaPower + lowBetaPower + highBetaPower;
    if (total <= 1e-9) return;

    const thetaPct = Number(((thetaPower / total) * 100).toFixed(1));
    const alphaPct = Number(((alphaPower / total) * 100).toFixed(1));
    const remainingBetaPct = Number(Math.max(0, 100 - thetaPct - alphaPct).toFixed(1));
    const rawLowBetaPct = Number(((lowBetaPower / total) * 100).toFixed(1));
    const lowBetaPct = Number(Math.min(remainingBetaPct, rawLowBetaPct).toFixed(1));
    const highBetaPct = Number(Math.max(0, remainingBetaPct - lowBetaPct).toFixed(1));
    const betaPct = Number((lowBetaPct + highBetaPct).toFixed(1));

    this.lastSpectrum = {
      theta: thetaPct,
      alpha: alphaPct,
      beta: betaPct,
      lowBeta: lowBetaPct,
      highBeta: highBetaPct,
    };

    const rawEmgRatio = highBetaPower <= 1e-6 ? 0 : highBetaPower / (lowBetaPower + 1e-6);
    this.lastEmgHighBetaRatio = Number(Math.min(99.99, rawEmgRatio).toFixed(2));

    // Cognitive engagement & relaxation use Low/Mid-Beta (13-21 Hz) so tonic temporalis EMG
    // (22-30 Hz) does not inflate Focus or suppress Calm.
    const engagementRatio = lowBetaPower / (alphaPower + thetaPower + 1e-6);
    const calmRatio = alphaPower / (lowBetaPower + 0.6 * thetaPower + 1e-6);

    const conc = 100 * (engagementRatio / (engagementRatio + 0.75));
    const relax = 100 * (calmRatio / (calmRatio + 0.75));

    this.lastEstimatedConcentration = Number(Math.max(0, Math.min(100, conc)).toFixed(2));
    this.lastEstimatedRelaxation = Number(Math.max(0, Math.min(100, relax)).toFixed(2));
  }

  private computeSpectrumBins(samples: number[]): SpectrumBin[] {
    const N = samples.length;
    let mean = 0;
    for (let i = 0; i < N; i++) {
      mean += samples[i];
    }
    mean /= N;

    const windowed = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const w =
        N === this.windowSize
          ? this.hamming[i]
          : 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / Math.max(1, N - 1));
      windowed[i] = (samples[i] - mean) * w;
    }

    const bins: SpectrumBin[] = [];
    for (let freq = 4; freq <= 30; freq++) {
      bins.push({
        freqHz: freq,
        powerUv2: this.binPower(windowed, freq),
      });
    }
    return bins;
  }

  private binPower(windowed: Float64Array, freqHz: number): number {
    const params = this.goertzelCoeffs.get(freqHz);
    if (!params) return 0;

    let s1 = 0;
    let s2 = 0;
    const { coeff, cosW, sinW } = params;

    for (let i = 0; i < windowed.length; i++) {
      const s0 = windowed[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }

    const real = s1 - s2 * cosW;
    const imag = s2 * sinW;
    const norm = windowed.length * windowed.length;
    return (real * real + imag * imag) / Math.max(1, norm);
  }
}
