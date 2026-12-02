import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EEGSignalProcessor } from '../../src/services/eegSignalProcessor.ts';
import { BiofeedbackEngine } from '../../src/services/biofeedbackEngine.ts';
import { SimulationEngine } from '../../src/services/simulationEngine.ts';
import type { EEGTelemetry } from '../../src/services/eegTypes.ts';

const ALL_OK = { t3: true, t4: true, o1: true, o2: true };

describe('EEGSignalProcessor — Bipolar Montage, 50 Hz Notch & Spectral Powers', () => {
  it('suppresses 50 Hz power-line interference while preserving 10 Hz occipital Alpha', () => {
    const dsp = new EEGSignalProcessor(250);
    const fs = 250;
    let lastSnap = dsp.processSample({ t3: 0, t4: 0, o1: 0, o2: 0 }, ALL_OK);

    // 1.5 seconds (375 samples): 25 uV 10 Hz Alpha + 95 uV 50 Hz mains interference
    // Raw sum reaches 120 uV (> 110 uV border), but after 50 Hz notch steady-state amplitude is ~25 uV
    for (let n = 0; n < 375; n++) {
      const t = n / fs;
      const alpha10 = 25 * Math.sin(2 * Math.PI * 10 * t);
      const hum50 = 95 * Math.sin(2 * Math.PI * 50 * t);
      lastSnap = dsp.processSample(
        {
          t3: 0,
          t4: 0,
          o1: alpha10 + hum50,
          o2: alpha10 + hum50,
        },
        ALL_OK
      );
    }

    assert.equal(lastSnap.bothSidesArtifacted, false);
    assert.ok(
      Math.abs(lastSnap.bipolarLeftUv) <= 28,
      `Expected filtered amplitude <= 28 uV after 50 Hz notch, got ${lastSnap.bipolarLeftUv}`
    );
    assert.ok(
      lastSnap.spectrum.alpha > 90,
      `Expected Alpha relative power > 90%, got ${lastSnap.spectrum.alpha}%`
    );
    assert.ok(
      lastSnap.estimatedRelaxation > 70,
      `Expected high estimated relaxation from dominant Alpha, got ${lastSnap.estimatedRelaxation}`
    );
  });

  it('distinguishes 6 Hz Theta, 10 Hz Alpha, and 20 Hz Beta rhythms', () => {
    const fs = 250;

    const runPureSine = (freqHz: number) => {
      const dsp = new EEGSignalProcessor(fs);
      let snap = dsp.processSample({ t3: 0, t4: 0, o1: 0, o2: 0 }, ALL_OK);
      for (let n = 0; n < 300; n++) {
        const val = 22 * Math.sin((2 * Math.PI * freqHz * n) / fs);
        snap = dsp.processSample({ t3: -val * 0.5, t4: -val * 0.5, o1: val * 0.5, o2: val * 0.5 }, ALL_OK);
      }
      return snap;
    };

    const thetaSnap = runPureSine(6);
    assert.ok(thetaSnap.spectrum.theta > 85, `Expected dominant Theta, got ${JSON.stringify(thetaSnap.spectrum)}`);
    assert.ok(thetaSnap.estimatedConcentration < 20);

    const alphaSnap = runPureSine(10);
    assert.ok(alphaSnap.spectrum.alpha > 85, `Expected dominant Alpha, got ${JSON.stringify(alphaSnap.spectrum)}`);

    const betaSnap = runPureSine(20);
    assert.ok(betaSnap.spectrum.beta > 85, `Expected dominant Beta, got ${JSON.stringify(betaSnap.spectrum)}`);
    assert.ok(betaSnap.estimatedConcentration > 80);
  });

  it('falls back to clean hemisphere on unilateral contact loss and flags bilateral >110 uV artifacts', () => {
    const dsp = new EEGSignalProcessor(250);
    const fs = 250;
    let snap = dsp.processSample({ t3: 0, t4: 0, o1: 0, o2: 0 }, ALL_OK);

    // Left T3 detached, Right O2-T4 carries clean 20 Hz Beta
    for (let n = 0; n < 300; n++) {
      const beta20 = 24 * Math.sin((2 * Math.PI * 20 * n) / fs);
      snap = dsp.processSample(
        { t3: 90, t4: 0, o1: 0, o2: beta20 },
        { t3: false, t4: true, o1: true, o2: true }
      );
    }

    assert.equal(snap.leftArtifact, true);
    assert.equal(snap.rightArtifact, false);
    assert.equal(snap.bothSidesArtifacted, false);
    assert.ok(snap.spectrum.beta > 85);

    // Bilateral EOG blink pulse > 110 uV (realistic 24 ms sustained rise through 1.5–35 Hz bandpass)
    let spikeSnap = snap;
    for (let n = 0; n < 6; n++) {
      spikeSnap = dsp.processSample(
        { t3: -95, t4: -95, o1: 95, o2: 95 },
        ALL_OK
      );
    }
    assert.equal(spikeSnap.leftArtifact, true);
    assert.equal(spikeSnap.rightArtifact, true);
    assert.equal(spikeSnap.bothSidesArtifacted, true);
  });

  it('drives SimulationEngine.ingestRawBrainBitPacket without EmotionalMath indices', () => {
    const engine = new SimulationEngine();
    engine.updateSettings({
      deviceSource: 'bluetooth',
      mode: 'concentration',
      threshold: 65,
      sensitivitySeconds: 1.0,
    });

    let lastFeedback = engine.ingestRawBrainBitPacket({
      timestamp: 1000,
      rawChannels: { t3: 0, t4: 0, o1: 0, o2: 0 },
    });

    // Feed 1.5 seconds of dominant 6 Hz Theta (attention drift) -> estimated concentration drops below 65%
    for (let n = 1; n <= 375; n++) {
      const theta6 = 25 * Math.sin((2 * Math.PI * 6 * n) / 250);
      lastFeedback = engine.ingestRawBrainBitPacket({
        timestamp: 1000 + n * 4,
        rawChannels: { t3: 0, t4: 0, o1: theta6, o2: theta6 },
        signalQuality: ALL_OK,
      });
    }

    assert.equal(lastFeedback.isContactOk, true);
    assert.equal(lastFeedback.isDimmingActive, true);
    assert.ok(lastFeedback.overlayOpacity > 0.15);
  });

  it('removes realistic ±120 mV BrainBit dry-electrode DC offset without false artifact freeze', () => {
    const dsp = new EEGSignalProcessor(250);
    const fs = 250;
    let lastSnap = dsp.processSample({ t3: -35_000, t4: 42_000, o1: 85_000, o2: -60_000 }, ALL_OK);

    // 120 mV differential DC offset (O1 - T3 = +120,000 uV, O2 - T4 = -102,000 uV) + 25 uV 10 Hz Alpha
    for (let n = 1; n < 375; n++) {
      const t = n / fs;
      const alpha10 = 25 * Math.sin(2 * Math.PI * 10 * t);
      lastSnap = dsp.processSample(
        {
          t3: -35_000,
          t4: 42_000,
          o1: 85_000 + alpha10,
          o2: -60_000 + alpha10,
        },
        ALL_OK
      );
    }

    assert.equal(lastSnap.bothSidesArtifacted, false);
    assert.ok(
      Math.abs(lastSnap.bipolarLeftUv) <= 28,
      `Expected DC-removed Alpha <= 28 uV, got ${lastSnap.bipolarLeftUv}`
    );
    assert.ok(
      lastSnap.spectrum.alpha > 90,
      `Expected Alpha relative power > 90% despite 120 mV DC offset, got ${lastSnap.spectrum.alpha}%`
    );
  });

  it('rejects out-of-band switching-PSU EMI (66.75 Hz + 116.5 Hz + 50.25 Hz) without false artifact freeze', () => {
    const dsp = new EEGSignalProcessor(250);
    const fs = 250;
    let lastSnap = dsp.processSample({ t3: 0, t4: 0, o1: 0, o2: 0 }, ALL_OK);
    let postSettleArtifacts = 0;

    // 2.0 s of 22 uV 20 Hz Beta overlaid with severe EMI seen on real dry BrainBit T4
    for (let n = 1; n < 500; n++) {
      const t = n / fs;
      const beta20 = 22 * Math.sin(2 * Math.PI * 20 * t);
      const emi =
        90 * Math.sin(2 * Math.PI * 50.25 * t) +
        90 * Math.sin(2 * Math.PI * 66.75 * t) +
        60 * Math.sin(2 * Math.PI * 116.5 * t);
      lastSnap = dsp.processSample(
        { t3: 0, t4: -emi, o1: beta20, o2: beta20 },
        ALL_OK
      );
      if (n >= 100 && lastSnap.rightArtifact) {
        postSettleArtifacts += 1;
      }
    }

    assert.equal(
      postSettleArtifacts,
      0,
      `Out-of-band EMI must not trigger false artifacts after settle (got ${postSettleArtifacts})`
    );
    assert.ok(
      Math.abs(lastSnap.bipolarRightUv) <= 32,
      `Expected heavily attenuated EMI on right hemisphere <= 32 uV, got ${lastSnap.bipolarRightUv}`
    );
    assert.ok(
      lastSnap.spectrum.beta > 85,
      `Expected 20 Hz Beta passband preserved (> 85%), got ${lastSnap.spectrum.beta}%`
    );
  });

  it('isolates 25 Hz High-Beta temporalis EMG so it does NOT inflate Focus or crush Calm', () => {
    const dsp = new EEGSignalProcessor(250);
    const fs = 250;
    let lastSnap = dsp.processSample({ t3: 0, t4: 0, o1: 0, o2: 0 }, ALL_OK);

    // 1.5 s of 18 uV 10 Hz occipital Alpha + strong 32 uV 25 Hz temporalis EMG spike
    for (let n = 1; n < 375; n++) {
      const t = n / fs;
      const alpha10 = 18 * Math.sin(2 * Math.PI * 10 * t);
      const emg25 = 32 * Math.sin(2 * Math.PI * 25 * t);
      lastSnap = dsp.processSample(
        {
          t3: -emg25,
          t4: -emg25,
          o1: alpha10,
          o2: alpha10,
        },
        ALL_OK
      );
    }

    const s = lastSnap.spectrum;
    assert.ok((s.highBeta ?? 0) > 60, `Expected dominant High-Beta EMG > 60%, got ${s.highBeta}%`);
    assert.ok((s.lowBeta ?? 100) < 10, `Expected low cognitive Low-Beta < 10%, got ${s.lowBeta}%`);
    assert.ok(
      Math.abs((s.lowBeta ?? 0) + (s.highBeta ?? 0) - s.beta) <= 0.15,
      `Expected beta === lowBeta + highBeta (${s.lowBeta} + ${s.highBeta} vs ${s.beta})`
    );
    assert.ok(
      Math.abs(s.theta + s.alpha + s.beta - 100) <= 0.2,
      `Expected theta + alpha + beta === 100% (got ${s.theta + s.alpha + s.beta})`
    );
    assert.ok(lastSnap.emgHighBetaRatio > 5, `Expected elevated emgHighBetaRatio, got ${lastSnap.emgHighBetaRatio}`);
    assert.ok(
      lastSnap.estimatedConcentration < 15,
      `25 Hz EMG must NOT inflate Focus (got ${lastSnap.estimatedConcentration})`
    );
    assert.ok(
      lastSnap.estimatedRelaxation > 70,
      `25 Hz EMG must NOT crush Alpha Calm (got ${lastSnap.estimatedRelaxation})`
    );
  });

  it('auto-detects 11.0 Hz occipital Alpha IAF during calibration and dynamically shifts personal bands', () => {
    const dsp = new EEGSignalProcessor(250);
    const fs = 250;
    const framesWithBins: EEGTelemetry[] = [];
    const rawOnlyFrames: EEGTelemetry[] = [];

    // 2.0 s (500 samples) of prominent 11.0 Hz occipital Alpha + mild 6 Hz Theta and 17 Hz Low-Beta
    for (let n = 0; n < 500; n++) {
      const t = n / fs;
      const alpha11 = 26 * Math.sin(2 * Math.PI * 11.0 * t);
      const theta6 = 7 * Math.sin(2 * Math.PI * 6.0 * t);
      const lowBeta17 = 6 * Math.sin(2 * Math.PI * 17.0 * t);
      const rawChannels = {
        t3: -lowBeta17,
        t4: -lowBeta17,
        o1: alpha11 + theta6,
        o2: alpha11 + theta6,
      };
      const frame = dsp.toTelemetryFrame({
        timestamp: 1000 + n * 4,
        rawChannels,
        signalQuality: ALL_OK,
      });
      framesWithBins.push(frame);
      rawOnlyFrames.push({
        timestamp: frame.timestamp,
        rawChannels,
        concentration: frame.concentration,
        relaxation: frame.relaxation,
        signalQuality: ALL_OK,
        isArtifact: false,
      });
    }

    const bins = dsp.getLatestSpectrumBins();
    assert.equal(bins.length, 27, 'Expected 27 integer Goertzel bins (4..30 Hz)');
    assert.equal(bins[0].freqHz, 4);
    assert.equal(bins[bins.length - 1].freqHz, 30);

    const directIaf = dsp.estimateIafHz();
    assert.ok(
      directIaf !== null && Math.abs(directIaf - 11.0) <= 0.3,
      `Expected direct IAF ≈ 11.0 Hz, got ${directIaf}`
    );

    const calFromBins = BiofeedbackEngine.calibrateBaseline(framesWithBins, 'relaxation');
    assert.ok(
      calFromBins.iafHz !== undefined && Math.abs(calFromBins.iafHz - 11.0) <= 0.3,
      `Expected calibration IAF (from bins) ≈ 11.0 Hz, got ${calFromBins.iafHz}`
    );

    const calFromRaw = BiofeedbackEngine.calibrateBaseline(rawOnlyFrames, 'relaxation');
    assert.ok(
      calFromRaw.iafHz !== undefined && Math.abs(calFromRaw.iafHz - 11.0) <= 0.3,
      `Expected calibration IAF (raw fallback) ≈ 11.0 Hz, got ${calFromRaw.iafHz}`
    );

    // Apply personal IAF = 11.0 Hz -> Alpha [9..13], Theta [5..8], LowBeta [14..21], HighBeta [22..30]
    dsp.setPersonalIafHz(11.0);
    assert.equal(dsp.getPersonalIafHz(), 11.0);
    assert.deepEqual(dsp.getBandBounds(), {
      theta: [5, 8],
      alpha: [9, 13],
      lowBeta: [14, 21],
      highBeta: [22, 30],
    });
    dsp.setPersonalIafHz(null);
    assert.equal(dsp.getPersonalIafHz(), null);
    assert.deepEqual(dsp.getBandBounds(), {
      theta: [4, 7],
      alpha: [8, 13],
      lowBeta: [14, 21],
      highBeta: [22, 30],
    });
  });
});
