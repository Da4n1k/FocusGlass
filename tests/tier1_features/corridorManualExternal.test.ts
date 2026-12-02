import test from 'node:test';
import assert from 'node:assert/strict';
import { BiofeedbackEngine, DEFAULT_SETTINGS } from '../../src/services/biofeedbackEngine.ts';
import { sanitizeSettings } from '../../src/services/settingsSchema.ts';
import {
  EXTERNAL_BRIDGE_TIMEOUT_MS,
  SimulationEngine,
  simulationEngine,
} from '../../src/services/simulationEngine.ts';
import { LocalSessionRepository, type KeyValueStorage } from '../../src/services/sessionRepository.ts';
import { useFocusStore } from '../../src/stores/useFocusStore.ts';
import type { CalibrationResult, EEGTelemetry, ExternalBridgeFrame } from '../../src/services/eegTypes.ts';

test.after(() => {
  simulationEngine.stop();
});

function makeFrame(concentration: number, relaxation: number = 50): EEGTelemetry {
  return {
    timestamp: Date.now(),
    rawChannels: { t3: 10, t4: 10, o1: 10, o2: 10 },
    concentration,
    relaxation,
    signalQuality: { t3: true, t4: true, o1: true, o2: true },
    isArtifact: false,
  };
}

test('Settings schema: validates corridorEnabled, upperThreshold >= threshold + 5, manual controls, and external source', () => {
  const s1 = sanitizeSettings({
    deviceSource: 'external',
    corridorEnabled: true,
    threshold: 70,
    upperThreshold: 60, // violates >= threshold + 5
    manualControlEnabled: true,
    manualMetricValue: 140,
  });

  assert.strictEqual(s1.deviceSource, 'external');
  assert.strictEqual(s1.corridorEnabled, true);
  assert.strictEqual(s1.threshold, 70);
  assert.strictEqual(s1.upperThreshold, 75, 'upperThreshold must be clamped to >= threshold + 5');
  assert.strictEqual(s1.manualControlEnabled, true);
  assert.strictEqual(s1.manualMetricValue, 100, 'manualMetricValue must be clamped to [0, 100]');

  const s2 = sanitizeSettings({ threshold: 95, upperThreshold: 96 });
  assert.strictEqual(s2.upperThreshold, 100);
});

test('Corridor mode: two-sided [lower..upper] stays clear inside and dims both below lower and above upper', () => {
  const engine = new BiofeedbackEngine({
    threshold: 40,
    corridorEnabled: true,
    upperThreshold: 80,
    dimmingMaxOpacity: 0.8,
    blurRadius: 20,
    sensitivitySeconds: 0.001,
    invertReaction: false,
  });

  const inside = engine.processTelemetry(makeFrame(60));
  assert.strictEqual(inside.corridorActive, true);
  assert.strictEqual(inside.effectiveThreshold, 40);
  assert.strictEqual(inside.effectiveUpperThreshold, 80);
  assert.strictEqual(inside.deficit, 0);
  assert.strictEqual(inside.overlayOpacity, 0);
  assert.strictEqual(inside.isDimmingActive, false);

  const edgeLow = engine.processTelemetry(makeFrame(40));
  const edgeHigh = engine.processTelemetry(makeFrame(80));
  assert.strictEqual(edgeLow.deficit, 0);
  assert.strictEqual(edgeHigh.deficit, 0);

  // Below lower: (40 - 20) / 40 = 0.5 -> opacity 0.4
  const below = engine.processTelemetry(makeFrame(20));
  assert.strictEqual(below.deficit, 0.5);
  assert.strictEqual(below.overlayOpacity, 0.4);
  assert.strictEqual(below.blurRadius, 10);
  assert.strictEqual(below.isDimmingActive, true);

  // Above upper: (90 - 80) / (100 - 80) = 0.5 -> opacity 0.4
  const above = engine.processTelemetry(makeFrame(90));
  assert.strictEqual(above.deficit, 0.5);
  assert.strictEqual(above.overlayOpacity, 0.4);
  assert.strictEqual(above.isDimmingActive, true);

  // Disabling corridor restores single-threshold behavior even if upperThreshold remains 80
  engine.updateSettings({ corridorEnabled: false });
  const singleModeHigh = engine.processTelemetry(makeFrame(95));
  assert.strictEqual(singleModeHigh.corridorActive, false);
  assert.strictEqual(singleModeHigh.deficit, 0);
  assert.strictEqual(singleModeHigh.overlayOpacity, 0);
});

test('Corridor mode + invertReaction: penalizes staying inside [lower..upper] and clears outside', () => {
  const engine = new BiofeedbackEngine({
    threshold: 40,
    corridorEnabled: true,
    upperThreshold: 80,
    dimmingMaxOpacity: 0.8,
    sensitivitySeconds: 0.001,
    invertReaction: true,
  });

  // Outside corridor -> clear
  assert.strictEqual(engine.processTelemetry(makeFrame(20)).overlayOpacity, 0);
  assert.strictEqual(engine.processTelemetry(makeFrame(90)).overlayOpacity, 0);

  // Center of forbidden corridor (60) -> maximum penalty (deficit = 1.0)
  const center = engine.processTelemetry(makeFrame(60));
  assert.strictEqual(center.deficit, 1);
  assert.strictEqual(center.overlayOpacity, 0.8);
  assert.strictEqual(center.isDimmingActive, true);

  // Halfway into forbidden corridor (50 or 70) -> deficit = 0.5
  const halfIn = engine.processTelemetry(makeFrame(50));
  assert.strictEqual(halfIn.deficit, 0.5);
  assert.strictEqual(halfIn.overlayOpacity, 0.4);
});

test('Manual 0..100 slider override: directly drives metric, dimming, and corridor in simulator mode', () => {
  const sim = new SimulationEngine();
  sim.setPreset('high_focus'); // Synthetic focus ~92%
  sim.updateSettings({
    deviceSource: 'simulator',
    mode: 'concentration',
    threshold: 45,
    corridorEnabled: true,
    upperThreshold: 80,
    dimmingMaxOpacity: 0.8,
    sensitivitySeconds: 0.004,
    manualControlEnabled: true,
    manualMetricValue: 22.5,
  });

  // Below lower bound (45) -> deficit = 0.5 -> opacity 0.4 despite preset high_focus
  const lowState = sim.stepSamples(4);
  assert.strictEqual(lowState.smoothedMetric, 22.5);
  assert.strictEqual(lowState.deficit, 0.5);
  assert.strictEqual(lowState.overlayOpacity, 0.4);

  // Scrub inside corridor -> clears
  sim.updateSettings({ manualMetricValue: 65 });
  const midState = sim.stepSamples(4);
  assert.strictEqual(midState.smoothedMetric, 65);
  assert.strictEqual(midState.overlayOpacity, 0);

  // Scrub above upper bound (80) -> excess = (90 - 80) / 20 = 0.5 -> opacity 0.4
  sim.updateSettings({ manualMetricValue: 90 });
  const highState = sim.stepSamples(4);
  assert.strictEqual(highState.smoothedMetric, 90);
  assert.strictEqual(highState.deficit, 0.5);
  assert.strictEqual(highState.overlayOpacity, 0.4);
});

test('External Network Bridge: ingestExternalFrame applies [lower, upper, current, invert] and fails open after 2000 ms', () => {
  let now = 1000;
  const sim = new SimulationEngine(() => now);
  sim.updateSettings({
    deviceSource: 'external',
    dimmingMaxOpacity: 0.8,
    blurRadius: 24,
    audioFeedbackEnabled: true,
    audioVolume: 0.5,
  });

  let lastState = sim.ingestExternalFrame({
    lowerBound: 50,
    upperBound: 80,
    currentValue: 25,
    timestampMs: 1000,
    protocol: 'udp',
  });
  assert.strictEqual(lastState.isContactOk, true);
  assert.strictEqual(lastState.corridorActive, true);
  assert.strictEqual(lastState.effectiveThreshold, 50);
  assert.strictEqual(lastState.effectiveUpperThreshold, 80);
  assert.strictEqual(lastState.deficit, 0.5);
  assert.strictEqual(lastState.overlayOpacity, 0.4);
  assert.strictEqual(lastState.blurRadius, 12);
  assert.strictEqual(lastState.audioVolume, 0.25);

  // Above upper bound via WS
  now = 1200;
  lastState = sim.ingestExternalFrame({
    lowerBound: 50,
    upperBound: 80,
    currentValue: 90,
    timestampMs: 1200,
    protocol: 'ws',
  });
  assert.strictEqual(lastState.deficit, 0.5);
  assert.strictEqual(lastState.overlayOpacity, 0.4);

  // Inverted corridor inside [50..80]
  now = 1400;
  lastState = sim.ingestExternalFrame({
    lowerBound: 50,
    upperBound: 80,
    currentValue: 65,
    invert: true,
    timestampMs: 1400,
    protocol: 'ws',
  });
  assert.strictEqual(lastState.deficit, 1);
  assert.strictEqual(lastState.overlayOpacity, 0.8);

  // Watchdog boundary: 1999 ms stays active, 2000 ms fails open
  let notifiedState = lastState;
  sim.subscribe((_t, st) => {
    notifiedState = st;
  });

  now = 1400 + EXTERNAL_BRIDGE_TIMEOUT_MS - 1;
  assert.strictEqual(sim.checkExternalBridgeSignal(), false);
  assert.strictEqual(notifiedState.overlayOpacity, 0.8);

  now = 1400 + EXTERNAL_BRIDGE_TIMEOUT_MS;
  assert.strictEqual(sim.checkExternalBridgeSignal(), true);
  assert.strictEqual(notifiedState.overlayOpacity, 0);
  assert.strictEqual(notifiedState.blurRadius, 0);
  assert.strictEqual(notifiedState.audioVolume, 0);
  assert.strictEqual(notifiedState.isDimmingActive, false);
  assert.strictEqual(notifiedState.isContactOk, false);

  // Second check does not double-emit
  assert.strictEqual(sim.checkExternalBridgeSignal(), false);
});

test('Store: cross-source calibration isolation, IAF propagation, resetCalibration(), and resetSettings() preserve deviceSource', () => {
  simulationEngine.stop();
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => storageMap.clear(),
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
    get length() {
      return storageMap.size;
    },
  };

  const hadWindow = 'window' in globalThis;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { localStorage: mockLocalStorage };

  try {
    const store = useFocusStore;
    store.getState().updateSettings({ deviceSource: 'simulator' });
    store.getState().resetCalibration();

    const simCal: CalibrationResult = {
      baselineFocus: 74,
      baselineRelaxation: 66,
      variabilityFocus: 6,
      variabilityRelaxation: 5,
      fatigueDrift: -1,
      recommendedThreshold: 71,
      confidence: 0.92,
      validSampleRatio: 0.98,
      mode: 'concentration',
      sampleCount: 400,
      iafHz: 10.2,
    };

    store.setState({ calibrationResult: simCal });
    store.getState().applyCalibration();

    assert.strictEqual(store.getState().activeCalibration?.deviceSource, 'simulator');
    assert.strictEqual(store.getState().activeCalibration?.iafHz, 10.2);
    assert.strictEqual(simulationEngine.getPersonalIafHz(), 10.2);
    assert.ok(storageMap.has('focusglass.calibration.v2.simulator'));

    // Switch to BrainBit BLE -> must NOT inherit simulator calibration or IAF
    store.getState().updateSettings({ deviceSource: 'bluetooth' });
    assert.strictEqual(store.getState().activeCalibration, null);
    assert.strictEqual(store.getState().calibrationResult, null);
    assert.strictEqual(simulationEngine.getPersonalIafHz(), null);

    // Apply BrainBit-specific calibration (IAF = 11.0 Hz)
    const bleCal: CalibrationResult = {
      baselineFocus: 55,
      baselineRelaxation: 44,
      variabilityFocus: 8,
      variabilityRelaxation: 7,
      fatigueDrift: -2,
      recommendedThreshold: 51,
      confidence: 0.85,
      validSampleRatio: 0.94,
      mode: 'concentration',
      sampleCount: 500,
      iafHz: 11.0,
    };
    store.setState({ calibrationResult: bleCal });
    store.getState().applyCalibration();
    assert.strictEqual(store.getState().activeCalibration?.deviceSource, 'bluetooth');
    assert.strictEqual(store.getState().activeCalibration?.iafHz, 11.0);
    assert.strictEqual(simulationEngine.getPersonalIafHz(), 11.0);
    assert.ok(storageMap.has('focusglass.calibration.v2.bluetooth'));

    // Modify settings then call resetSettings() while on bluetooth -> preserves deviceSource!
    store.getState().updateSettings({
      threshold: 45,
      corridorEnabled: true,
      upperThreshold: 82,
      dimmingMaxOpacity: 0.9,
    });
    store.getState().resetSettings();
    assert.strictEqual(store.getState().settings.deviceSource, 'bluetooth', 'resetSettings must preserve deviceSource');
    assert.strictEqual(store.getState().settings.threshold, DEFAULT_SETTINGS.threshold);
    assert.strictEqual(store.getState().settings.corridorEnabled, false);
    assert.strictEqual(store.getState().settings.upperThreshold, 100);

    // Reset calibration on bluetooth -> clears ONLY bluetooth, keeps simulator intact!
    store.getState().resetCalibration();
    assert.strictEqual(store.getState().activeCalibration, null);
    assert.strictEqual(store.getState().calibrationResult, null);
    assert.strictEqual(simulationEngine.getPersonalIafHz(), null);
    assert.strictEqual(storageMap.has('focusglass.calibration.v2.bluetooth'), false);
    assert.strictEqual(storageMap.has('focusglass.calibration.v2.simulator'), true);

    // Switch back to simulator -> restores simulator calibration + IAF
    store.getState().updateSettings({ deviceSource: 'simulator' });
    assert.strictEqual(store.getState().activeCalibration?.deviceSource, 'simulator');
    assert.strictEqual(store.getState().activeCalibration?.iafHz, 10.2);
    assert.strictEqual(simulationEngine.getPersonalIafHz(), 10.2);

    // Cleanup state back to defaults
    store.getState().resetCalibration();
    store.getState().resetSettings();
  } finally {
    if (hadWindow) {
      (globalThis as Record<string, unknown>).window = prevWindow;
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  }
});

test('Session repository: accepts external deviceSource and preserves saved timeline points', async () => {
  const data = new Map<string, string>();
  const storage: KeyValueStorage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  };
  const repo = new LocalSessionRepository(storage);
  const timeline = [
    { time: '12:00', timestamp: 1000, focus: 72, isDip: false },
    { time: '12:01', timestamp: 2000, focus: 38, isDip: true },
  ];

  await repo.upsert({
    id: 'ext-1',
    startedAt: '2026-12-03T01:00:00.000Z',
    endedAt: '2026-12-03T01:05:00.000Z',
    mode: 'concentration',
    deviceSource: 'external',
    threshold: 50,
    durationSeconds: 300,
    timeInFocusSeconds: 240,
    timeInDimmingSeconds: 60,
    distractionEventsCount: 1,
    averageFocusScore: 68,
    minFocusScore: 38,
    maxFocusScore: 84,
    artifactCount: 0,
    timeline,
  });

  const restored = await new LocalSessionRepository(storage).list();
  assert.strictEqual(restored.length, 1);
  assert.strictEqual(restored[0].deviceSource, 'external');
  assert.deepStrictEqual(restored[0].timeline, timeline);
});

// Type-level smoke check on ExternalBridgeFrame optional invert field
const _sampleFrame: ExternalBridgeFrame = {
  lowerBound: 40,
  upperBound: 85,
  currentValue: 62,
  timestampMs: 1000,
  protocol: 'udp',
};
assert.ok(_sampleFrame.protocol === 'udp');
