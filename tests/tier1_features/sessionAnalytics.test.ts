import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSessionDiagnostics,
  computeSessionRecordDiagnostics,
  formatDiagnosticDurationRu,
  formatPeakMetricRu,
  getDiagnosticLabelsRu,
  isCorridorSessionRecord,
  isValueInTargetZone,
} from '../../src/services/sessionAnalytics.ts';
import type { FocusTimelinePoint, SessionRecord } from '../../src/services/eegTypes.ts';

const BASE_TS = Date.UTC(2026, 11, 10, 10, 0, 0);

/**
 * Builds a 1 Hz timeline from contiguous `(seconds, focus)` blocks.
 */
function buildBlocks(
  blocks: Array<{ seconds: number; focus: number; isDip?: boolean }>,
  threshold: number = 60,
  startTs: number = BASE_TS,
  stepMs: number = 1000
): FocusTimelinePoint[] {
  const points: FocusTimelinePoint[] = [];
  let t = startTs;
  for (const block of blocks) {
    for (let i = 0; i < block.seconds; i++) {
      const d = new Date(t);
      const time = `${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
      points.push({
        time,
        timestamp: t,
        focus: block.focus,
        isDip: block.isDip !== undefined ? block.isDip : block.focus < threshold,
      });
      t += stepMs;
    }
  }
  return points;
}

function makeRecord(overrides: Partial<SessionRecord>): SessionRecord {
  return {
    id: 'diag-rec-1',
    startedAt: '2026-12-10T10:00:00.000Z',
    endedAt: '2026-12-10T10:15:00.000Z',
    mode: 'concentration',
    deviceSource: 'simulator',
    threshold: 60,
    durationSeconds: 900,
    timeInFocusSeconds: 720,
    timeInDimmingSeconds: 180,
    distractionEventsCount: 3,
    averageFocusScore: 74,
    minFocusScore: 38,
    maxFocusScore: 96,
    artifactCount: 0,
    ...overrides,
  };
}

test('Session Analytics: multi-interval timeline distinguishes longest uninterrupted streak from total focus time', () => {
  // 120 s focus -> 20 s dip -> 240 s focus -> 15 s dip -> 90 s focus
  // Total in-focus time = 450 s, but longest uninterrupted streak MUST be 240 s.
  const points = buildBlocks(
    [
      { seconds: 10, focus: 40 },
      { seconds: 120, focus: 74 },
      { seconds: 20, focus: 42 },
      { seconds: 240, focus: 76 },
      { seconds: 15, focus: 35 },
      { seconds: 90, focus: 72 },
      { seconds: 10, focus: 40 },
    ],
    60
  );

  const diag = computeSessionDiagnostics(points, { threshold: 60 });
  assert.strictEqual(diag.hasTimelineData, true);
  assert.strictEqual(diag.longestFocusStreakSec, 240);
  assert.strictEqual(diag.hasSustainedStreak, true);
  assert.strictEqual(diag.peakValue, 76);
  // Peak band: >= max(76 - 5, 60) = 71 -> spans the 240 s block at 76% (and 120 s at 74%, 90 s at 72%)
  assert.strictEqual(diag.peakBandLower, 71);
  assert.strictEqual(diag.peakDurationSec, 240);
  assert.strictEqual(diag.isPeakSustained, true);
  assert.strictEqual(diag.isPeakFleeting, false);
});

test('Session Analytics: brief random spike (99% for 6 s) vs sustained block (78% for 300 s)', () => {
  const points = buildBlocks(
    [
      { seconds: 5, focus: 40 },
      { seconds: 300, focus: 78 },
      { seconds: 10, focus: 40 },
      { seconds: 6, focus: 99 },
      { seconds: 10, focus: 40 },
    ],
    60
  );

  const diag = computeSessionDiagnostics(points, { threshold: 60 });
  assert.strictEqual(diag.hasTimelineData, true);
  assert.strictEqual(diag.longestFocusStreakSec, 300);
  assert.strictEqual(diag.peakValue, 99);
  assert.strictEqual(diag.peakBandLower, 94);
  assert.strictEqual(diag.peakDurationSec, 6);
  assert.strictEqual(diag.isPeakFleeting, true);
  assert.strictEqual(diag.isPeakSustained, false);
  assert.strictEqual(diag.hasSustainedStreak, true);
  assert.strictEqual(formatPeakMetricRu(diag.peakValue, diag.peakDurationSec), '99% · 6 с');
  assert.strictEqual(formatDiagnosticDurationRu(diag.longestFocusStreakSec), '5 мин');
});

test('Session Analytics: sustained high peak (96% for 78 s) formats cleanly and flags sustained retention', () => {
  const points = buildBlocks(
    [
      { seconds: 10, focus: 50 },
      { seconds: 30, focus: 70 },
      { seconds: 40, focus: 96 },
      { seconds: 38, focus: 92 }, // within [max(96 - 5, 60) = 91 .. 96]
      { seconds: 20, focus: 72 },
      { seconds: 10, focus: 45 },
    ],
    60
  );

  const diag = computeSessionDiagnostics(points, { threshold: 60 });
  assert.strictEqual(diag.longestFocusStreakSec, 128);
  assert.strictEqual(diag.peakValue, 96);
  assert.strictEqual(diag.peakBandLower, 91);
  assert.strictEqual(diag.peakDurationSec, 78);
  assert.strictEqual(diag.isPeakSustained, true);
  assert.strictEqual(diag.isPeakFleeting, false);
  assert.strictEqual(formatPeakMetricRu(diag.peakValue, diag.peakDurationSec), '96% · 1 мин 18 с');
});

test('Session Analytics: two-sided corridor mode breaks streaks above upper bound and supports SQLite-reloaded timelines', () => {
  // Corridor [40, 80]:
  // 50 s inside (65%) -> 15 s ABOVE upper bound (92%) -> 90 s inside (70%) -> 10 s below lower (25%)
  const points = buildBlocks(
    [
      { seconds: 5, focus: 25, isDip: true },
      { seconds: 50, focus: 65, isDip: false },
      { seconds: 15, focus: 92, isDip: true },
      { seconds: 90, focus: 70, isDip: false },
      { seconds: 10, focus: 25, isDip: true },
    ],
    40
  );

  // Explicit corridor evaluation
  const explicitDiag = computeSessionDiagnostics(points, {
    threshold: 40,
    corridorEnabled: true,
    upperThreshold: 80,
    mode: 'concentration',
  });
  assert.strictEqual(explicitDiag.longestFocusStreakSec, 90);
  assert.strictEqual(explicitDiag.peakValue, 92);
  assert.strictEqual(explicitDiag.peakDurationSec, 15);
  assert.strictEqual(explicitDiag.isPeakFleeting, false);

  // Single-threshold evaluation of the same points treats 92% as in-focus -> 50 + 15 + 90 = 155 s
  const singleDiag = computeSessionDiagnostics(points, {
    threshold: 40,
    corridorEnabled: false,
  });
  assert.strictEqual(singleDiag.longestFocusStreakSec, 155);

  // SQLite-reloaded record (no corridorEnabled/upperThreshold columns in SQLite, only saved timeline isDip)
  const sqliteRecord = makeRecord({
    threshold: 40,
    mode: 'concentration',
    timeline: points,
  });
  assert.strictEqual(isCorridorSessionRecord(sqliteRecord), true);
  const reloadedDiag = computeSessionRecordDiagnostics(sqliteRecord);
  assert.strictEqual(reloadedDiag.longestFocusStreakSec, 90);
  assert.strictEqual(reloadedDiag.peakValue, 92);
  assert.strictEqual(reloadedDiag.peakDurationSec, 15);

  // Inverted corridor checks mirror BiofeedbackEngine
  assert.strictEqual(isValueInTargetZone(20, 40, true, 80, true), true);
  assert.strictEqual(isValueInTargetZone(90, 40, true, 80, true), true);
  assert.strictEqual(isValueInTargetZone(60, 40, true, 80, true), false);
});

test('Session Analytics: relaxation mode computes metrics identically and adapts Russian UI labels', () => {
  const calmPoints = buildBlocks(
    [
      { seconds: 5, focus: 35 },
      { seconds: 185, focus: 82 },
      { seconds: 10, focus: 40 },
    ],
    55
  );

  const calmRecord = makeRecord({
    mode: 'relaxation',
    threshold: 55,
    timeline: calmPoints,
  });

  const diag = computeSessionRecordDiagnostics(calmRecord);
  assert.strictEqual(diag.longestFocusStreakSec, 185);
  assert.strictEqual(diag.peakValue, 82);
  assert.strictEqual(diag.peakDurationSec, 185);
  assert.strictEqual(formatDiagnosticDurationRu(diag.longestFocusStreakSec), '3 мин 5 с');

  const calmLabels = getDiagnosticLabelsRu('relaxation', false);
  assert.strictEqual(calmLabels.streakLabel, 'Макс. серия спокойствия');
  assert.strictEqual(calmLabels.peakLabel, 'Пик спокойствия');
  assert.strictEqual(calmLabels.inTargetLabel, 'Время в спокойствии');

  const calmCorridorLabels = getDiagnosticLabelsRu('relaxation', true);
  assert.strictEqual(calmCorridorLabels.streakLabel, 'Макс. серия в норме');

  const focusLabels = getDiagnosticLabelsRu('concentration', false);
  assert.strictEqual(focusLabels.streakLabel, 'Макс. серия в фокусе');
  assert.strictEqual(focusLabels.peakLabel, 'Пиковый фокус');

  const focusCorridorLabels = getDiagnosticLabelsRu('concentration', true);
  assert.strictEqual(focusCorridorLabels.streakLabel, 'Макс. серия в норме');
});

test('Session Analytics: handles empty, single-point, all-below-threshold, NaN, and recording gaps safely', () => {
  // 1. Empty & undefined timeline (e.g. legacy SQLite v1 session)
  const emptyDiag = computeSessionDiagnostics([], { threshold: 60 });
  assert.strictEqual(emptyDiag.hasTimelineData, false);
  assert.strictEqual(emptyDiag.longestFocusStreakSec, 0);
  assert.strictEqual(emptyDiag.peakValue, 0);
  assert.strictEqual(emptyDiag.peakDurationSec, 0);
  assert.strictEqual(emptyDiag.isPeakFleeting, false);
  assert.strictEqual(formatDiagnosticDurationRu(emptyDiag.longestFocusStreakSec), '0 с');

  const legacyRecord = makeRecord({ timeline: undefined });
  const legacyDiag = computeSessionRecordDiagnostics(legacyRecord);
  assert.strictEqual(legacyDiag.hasTimelineData, false);
  assert.strictEqual(legacyDiag.longestFocusStreakSec, 0);
  assert.strictEqual(legacyDiag.peakDurationSec, 0);

  // 2. Single-point timeline -> safe 0 с durations, no NaN
  const singleDiag = computeSessionDiagnostics(
    [{ time: '10:00', timestamp: BASE_TS, focus: 88, isDip: false }],
    { threshold: 60 }
  );
  assert.strictEqual(singleDiag.hasTimelineData, true);
  assert.strictEqual(singleDiag.longestFocusStreakSec, 0);
  assert.strictEqual(singleDiag.peakValue, 88);
  assert.strictEqual(singleDiag.peakDurationSec, 0);
  assert.strictEqual(Number.isNaN(singleDiag.longestFocusStreakSec), false);
  assert.strictEqual(Number.isNaN(singleDiag.peakDurationSec), false);

  // 3. All below threshold -> 0 с focus streak, peak band falls back to peak - 5
  const belowPoints = buildBlocks(
    [
      { seconds: 10, focus: 30 },
      { seconds: 12, focus: 48 },
      { seconds: 10, focus: 32 },
    ],
    60
  );
  const belowDiag = computeSessionDiagnostics(belowPoints, { threshold: 60 });
  assert.strictEqual(belowDiag.longestFocusStreakSec, 0);
  assert.strictEqual(belowDiag.peakValue, 48);
  assert.strictEqual(belowDiag.peakBandLower, 43); // 48 - 5 when peak < threshold
  assert.strictEqual(belowDiag.peakDurationSec, 12);
  assert.strictEqual(belowDiag.isPeakFleeting, false); // never reached threshold

  // 4. Peak near high threshold clamps band lower bound to threshold: max(peak - 5, threshold)
  const highThresholdPoints = buildBlocks(
    [
      { seconds: 5, focus: 80 },
      { seconds: 10, focus: 93 }, // below threshold 95, excluded from peak band!
      { seconds: 8, focus: 97 },
      { seconds: 5, focus: 80 },
    ],
    95
  );
  const highThreshDiag = computeSessionDiagnostics(highThresholdPoints, { threshold: 95 });
  assert.strictEqual(highThreshDiag.peakValue, 97);
  assert.strictEqual(highThreshDiag.peakBandLower, 95);
  assert.strictEqual(highThreshDiag.peakDurationSec, 8);
  assert.strictEqual(highThreshDiag.longestFocusStreakSec, 8);

  // 5. Recording gap (pause/disconnect of 45 s on 1 Hz stream) breaks continuity
  const beforePause = buildBlocks([{ seconds: 20, focus: 80 }], 60, BASE_TS);
  const afterPause = buildBlocks([{ seconds: 30, focus: 80 }], 60, BASE_TS + 65_000);
  const gapDiag = computeSessionDiagnostics([...beforePause, ...afterPause], { threshold: 60 });
  assert.strictEqual(gapDiag.longestFocusStreakSec, 29); // 30 points -> 29 intervals, NOT 95 s!

  // 6. NaN / Infinity points are safely filtered out
  const noisyPoints: FocusTimelinePoint[] = [
    { time: '00:00', timestamp: BASE_TS, focus: Number.NaN, isDip: false },
    { time: '00:01', timestamp: Number.POSITIVE_INFINITY, focus: 99, isDip: false },
    { time: '00:02', timestamp: BASE_TS + 2000, focus: 75, isDip: false },
    { time: '00:03', timestamp: BASE_TS + 3000, focus: 80, isDip: false },
    { time: '00:04', timestamp: BASE_TS + 4000, focus: 120, isDip: false }, // clamped to 100
  ];
  const noisyDiag = computeSessionDiagnostics(noisyPoints, { threshold: 60 });
  assert.strictEqual(noisyDiag.hasTimelineData, true);
  assert.strictEqual(noisyDiag.longestFocusStreakSec, 2);
  assert.strictEqual(noisyDiag.peakValue, 100);
  assert.strictEqual(Number.isFinite(noisyDiag.peakDurationSec), true);
});

test('Session Analytics: Russian duration formatting handles zero, seconds, minutes, and hours', () => {
  assert.strictEqual(formatDiagnosticDurationRu(0), '0 с');
  assert.strictEqual(formatDiagnosticDurationRu(-12), '0 с');
  assert.strictEqual(formatDiagnosticDurationRu(Number.NaN), '0 с');
  assert.strictEqual(formatDiagnosticDurationRu(6), '6 с');
  assert.strictEqual(formatDiagnosticDurationRu(45), '45 с');
  assert.strictEqual(formatDiagnosticDurationRu(60), '1 мин');
  assert.strictEqual(formatDiagnosticDurationRu(78), '1 мин 18 с');
  assert.strictEqual(formatDiagnosticDurationRu(754), '12 мин 34 с');
  assert.strictEqual(formatDiagnosticDurationRu(3600), '1 ч');
  assert.strictEqual(formatDiagnosticDurationRu(3665), '1 ч 1 мин 5 с');
});

test('Session Analytics: calibrated corridor session computes identical streak in-memory and after SQLite reload', () => {
  // Calibrated personal-score timeline: raw settings threshold=60, corridor=[60..85],
  // while personal baseline ~50% shifts effectiveThreshold below 50 so points at 50% have isDip=false.
  const calibratedPoints = buildBlocks(
    [
      { seconds: 5, focus: 32, isDip: true },
      { seconds: 120, focus: 50, isDip: false },
      { seconds: 5, focus: 92, isDip: true },
    ],
    60
  );

  const inMemoryRecord = makeRecord({
    threshold: 60,
    corridorEnabled: true,
    upperThreshold: 85,
    timeline: calibratedPoints,
  });

  // Simulated SQLite reload omits optional corridorEnabled/upperThreshold fields
  const sqliteReloadedRecord = makeRecord({
    threshold: 60,
    timeline: calibratedPoints,
  });

  const inMemoryDiag = computeSessionRecordDiagnostics(inMemoryRecord);
  const sqliteDiag = computeSessionRecordDiagnostics(sqliteReloadedRecord);

  assert.strictEqual(inMemoryDiag.longestFocusStreakSec, 120);
  assert.strictEqual(sqliteDiag.longestFocusStreakSec, 120);
  assert.deepStrictEqual(inMemoryDiag, sqliteDiag);

  // Explicit rule overrides still re-evaluate raw thresholds when requested
  const overridden = computeSessionRecordDiagnostics(inMemoryRecord, {
    threshold: 60,
    corridorEnabled: true,
    upperThreshold: 85,
  });
  assert.strictEqual(overridden.longestFocusStreakSec, 0);
});

test('Session Analytics: short steady session (< 15 s) is not falsely flagged as fleeting spike', () => {
  // 10 one-second samples held steadily at 90% (timeline span = 9 s, 100% in-target & at peak)
  const shortSteadyPoints = buildBlocks([{ seconds: 10, focus: 90 }], 60);

  const diag = computeSessionDiagnostics(shortSteadyPoints, { threshold: 60 });
  assert.strictEqual(diag.hasTimelineData, true);
  assert.strictEqual(diag.timelineSpanSec, 9);
  assert.strictEqual(diag.longestFocusStreakSec, 9);
  assert.strictEqual(diag.peakValue, 90);
  assert.strictEqual(diag.peakDurationSec, 9);
  assert.strictEqual(diag.isPeakFleeting, false);
});
