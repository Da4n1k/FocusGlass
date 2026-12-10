import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSessionInsightRu,
  computeInFocusPct,
  getDistractionIntervalLabel,
  getFocusDeltaSummary,
} from '../../src/services/sessionSummaryMetrics.ts';
import type { FocusTimelinePoint, SessionRecord } from '../../src/services/eegTypes.ts';

function makeRecord(overrides: Partial<SessionRecord>): SessionRecord {
  return {
    id: 'rec-1',
    startedAt: '2026-11-26T10:00:00.000Z',
    endedAt: '2026-11-26T10:52:00.000Z',
    mode: 'concentration',
    deviceSource: 'simulator',
    threshold: 55,
    durationSeconds: 52 * 60,
    timeInFocusSeconds: Math.round(52 * 60 * 0.78),
    timeInDimmingSeconds: Math.round(52 * 60 * 0.22),
    distractionEventsCount: 5,
    averageFocusScore: 69,
    minFocusScore: 42,
    maxFocusScore: 91,
    artifactCount: 2,
    ...overrides,
  };
}

test('Summary Metrics: focus percentage delta against previous valid session', () => {
  const prev72 = makeRecord({
    id: 'prev',
    durationSeconds: 1000,
    timeInFocusSeconds: 720,
  });
  const curr78 = makeRecord({
    id: 'curr',
    durationSeconds: 1000,
    timeInFocusSeconds: 780,
  });

  const positive = getFocusDeltaSummary(78, curr78.id, [curr78, prev72], true);
  assert.deepStrictEqual(positive, {
    text: '+6% к прошлой',
    tone: 'positive',
    deltaPct: 6,
  });

  const negative = getFocusDeltaSummary(64, curr78.id, [curr78, prev72], true);
  assert.deepStrictEqual(negative, {
    text: '-8% к прошлой',
    tone: 'negative',
    deltaPct: -8,
  });

  const equal = getFocusDeltaSummary(72, curr78.id, [curr78, prev72], true);
  assert.deepStrictEqual(equal, {
    text: '0% к прошлой',
    tone: 'neutral',
    deltaPct: 0,
  });

  const firstSession = getFocusDeltaSummary(78, curr78.id, [curr78], true);
  assert.deepStrictEqual(firstSession, {
    text: 'первая сессия',
    tone: 'neutral',
    deltaPct: null,
  });
});

test('Summary Metrics: skips corrupted zero-duration sessions when computing delta', () => {
  const curr = makeRecord({ id: 'curr', durationSeconds: 600, timeInFocusSeconds: 540 }); // 90%
  const brokenPrev = makeRecord({ id: 'broken', durationSeconds: 0, timeInFocusSeconds: 0 });
  const validPrev = makeRecord({ id: 'valid-prev', durationSeconds: 1000, timeInFocusSeconds: 750 }); // 75%

  const result = getFocusDeltaSummary(90, curr.id, [curr, brokenPrev, validPrev], true);
  assert.deepStrictEqual(result, {
    text: '+15% к прошлой',
    tone: 'positive',
    deltaPct: 15,
  });

  assert.strictEqual(computeInFocusPct(0, 0), 0);
  assert.strictEqual(computeInFocusPct(120, 100), 100);
});

test('Summary Metrics: distraction interval adapts cleanly across zero, seconds, minutes, and hours', () => {
  assert.strictEqual(getDistractionIntervalLabel(0, 3120), 'без отвлечений');
  assert.strictEqual(getDistractionIntervalLabel(0, 0), 'без отвлечений');
  assert.strictEqual(getDistractionIntervalLabel(4, 60), 'в среднем раз в 15 сек');
  assert.strictEqual(getDistractionIntervalLabel(5, 52 * 60), 'в среднем раз в 10 мин');
  assert.strictEqual(getDistractionIntervalLabel(1, 30 * 60), 'в среднем раз в 30 мин');
  assert.strictEqual(getDistractionIntervalLabel(1, 90 * 60), 'в среднем раз в 2 ч');
});

test('Summary Metrics: buildSessionInsightRu adapts insight to session metrics and trend', () => {
  const shortRec = makeRecord({ durationSeconds: 18, averageFocusScore: 73 });
  assert.ok(buildSessionInsightRu(shortRec, []).includes('Короткая сессия'));

  const fadingPoints: FocusTimelinePoint[] = [82, 80, 78, 52, 48, 45].map((focus, i) => ({
    time: `10:0${i}`,
    timestamp: i * 1000,
    focus,
    isDip: focus < 55,
  }));
  const fadingRec = makeRecord({ durationSeconds: 1800, timeInFocusSeconds: 900 });
  assert.ok(buildSessionInsightRu(fadingRec, fadingPoints).includes('первой половине'));

  const risingPoints: FocusTimelinePoint[] = [45, 48, 52, 76, 80, 84].map((focus, i) => ({
    time: `10:0${i}`,
    timestamp: i * 1000,
    focus,
    isDip: focus < 55,
  }));
  const risingFocusRec = makeRecord({ durationSeconds: 1800, mode: 'concentration' });
  assert.ok(buildSessionInsightRu(risingFocusRec, risingPoints).includes('фокус вырос'));
  const risingCalmRec = makeRecord({ durationSeconds: 1800, mode: 'relaxation' });
  assert.ok(buildSessionInsightRu(risingCalmRec, risingPoints).includes('спокойствие выросло'));

  const steadyRec = makeRecord({
    durationSeconds: 1800,
    timeInFocusSeconds: 1620,
    distractionEventsCount: 1,
    mode: 'relaxation',
  });
  assert.ok(buildSessionInsightRu(steadyRec, []).includes('90% времени'));
});

test('Summary Metrics: buildSessionInsightRu surfaces fleeting peak vs strong sustained streak notes', () => {
  const baseTs = Date.UTC(2026, 11, 10, 10, 0, 0);
  const makeBlockPoints = (blocks: Array<{ seconds: number; focus: number }>, threshold: number) => {
    const pts: FocusTimelinePoint[] = [];
    let t = baseTs;
    for (const b of blocks) {
      for (let i = 0; i < b.seconds; i++) {
        pts.push({ time: '10:00', timestamp: t, focus: b.focus, isDip: b.focus < threshold });
        t += 1000;
      }
    }
    return pts;
  };

  // Fleeting 6s spike to 99% alongside a 5-minute sustained focus block at 78%
  const spikePoints = makeBlockPoints(
    [
      { seconds: 5, focus: 40 },
      { seconds: 300, focus: 78 },
      { seconds: 10, focus: 40 },
      { seconds: 6, focus: 99 },
      { seconds: 10, focus: 40 },
    ],
    60
  );
  const spikeRec = makeRecord({
    threshold: 60,
    durationSeconds: 331,
    timeInFocusSeconds: 306,
    distractionEventsCount: 2,
    averageFocusScore: 76,
    maxFocusScore: 99,
  });
  const spikeInsight = buildSessionInsightRu(spikeRec, spikePoints);
  assert.ok(spikeInsight.includes('кратковременным (6 с)'), `Got: ${spikeInsight}`);
  assert.ok(spikeInsight.includes('5 мин'), `Got: ${spikeInsight}`);

  // Fleeting peak WITHOUT a sustained >=60s streak
  const fleetingOnlyPoints = makeBlockPoints(
    [
      { seconds: 25, focus: 45 },
      { seconds: 6, focus: 99 },
      { seconds: 25, focus: 45 },
    ],
    60
  );
  const fleetingOnlyRec = makeRecord({
    threshold: 60,
    durationSeconds: 56,
    timeInFocusSeconds: 6,
    distractionEventsCount: 3,
    averageFocusScore: 51,
  });
  const fleetingOnlyInsight = buildSessionInsightRu(fleetingOnlyRec, fleetingOnlyPoints);
  assert.ok(fleetingOnlyInsight.includes('кратковременным (6 с)'), `Got: ${fleetingOnlyInsight}`);
  assert.ok(fleetingOnlyInsight.includes('разовый всплеск'), `Got: ${fleetingOnlyInsight}`);

  // Strong sustained peak (>=60s) + sustained streak
  const sustainedPoints = makeBlockPoints(
    [
      { seconds: 5, focus: 45 },
      { seconds: 90, focus: 92 },
      { seconds: 5, focus: 45 },
    ],
    60
  );
  const sustainedRec = makeRecord({
    threshold: 60,
    durationSeconds: 100,
    timeInFocusSeconds: 90,
    distractionEventsCount: 1,
    averageFocusScore: 87,
  });
  const sustainedInsight = buildSessionInsightRu(sustainedRec, sustainedPoints);
  assert.ok(sustainedInsight.includes('Устойчивый пик 92%'), `Got: ${sustainedInsight}`);
  assert.ok(sustainedInsight.includes('1 мин 30 с'), `Got: ${sustainedInsight}`);

  // Inverted reaction wording adapts for single-threshold and corridor modes
  const invertedSteady = makeRecord({
    threshold: 60,
    invertReaction: true,
    durationSeconds: 600,
    timeInFocusSeconds: 540,
    distractionEventsCount: 1,
  });
  assert.ok(buildSessionInsightRu(invertedSteady, []).includes('не выше порога 60%'));

  const invertedCorridorDips = makeRecord({
    threshold: 40,
    corridorEnabled: true,
    upperThreshold: 80,
    invertReaction: true,
    durationSeconds: 600,
    timeInFocusSeconds: 300,
    distractionEventsCount: 6,
  });
  const invCorridorInsight = buildSessionInsightRu(invertedCorridorDips, []);
  assert.ok(invCorridorInsight.includes('попаданий в коридор 40–80%'), `Got: ${invCorridorInsight}`);
  assert.ok(invCorridorInsight.includes('скорректировать порог'), `Got: ${invCorridorInsight}`);
});
