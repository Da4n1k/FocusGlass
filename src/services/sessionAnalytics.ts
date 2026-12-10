import type { FocusTimelinePoint, SessionRecord } from './eegTypes';

export interface SessionDiagnosticOptions {
  /** Lower target threshold % [0, 100]. */
  threshold: number;
  /** Enable two-sided target corridor [threshold, upperThreshold]. */
  corridorEnabled?: boolean;
  /** Upper bound of target corridor % [threshold, 100]. */
  upperThreshold?: number;
  /** Inverted biofeedback reaction (penalizes above threshold / inside corridor). */
  invertReaction?: boolean;
  /** Session training mode. */
  mode?: 'concentration' | 'relaxation';
  /**
   * When true and no explicit corridor/invert override is supplied, respects the
   * live-recorded `point.isDip` flag so historical SQLite sessions preserve
   * corridor, inverted, and calibrated target-zone classification.
   */
  respectRecordedDip?: boolean;
}

export interface SessionDiagnostics {
  /** Longest uninterrupted continuous duration inside the target zone (seconds, rounded). */
  longestFocusStreakSec: number;
  /** Peak metric value reached during the session (0..100, rounded integer). */
  peakValue: number;
  /** Longest continuous duration spent near `peakValue` within the tight band (seconds, rounded). */
  peakDurationSec: number;
  /** Lower bound % of the tight peak-retention band (rounded integer). */
  peakBandLower: number;
  /** Total non-gap timeline duration covered by valid points (seconds, rounded). */
  timelineSpanSec: number;
  /** True when at least one valid timeline point was analyzed. */
  hasTimelineData: boolean;
  /** True when peak reached target threshold but lasted < 15 s (accidental/fleeting spike). */
  isPeakFleeting: boolean;
  /** True when peak band was held continuously for >= 60 s. */
  isPeakSustained: boolean;
  /** True when longest uninterrupted in-target streak lasted >= 60 s. */
  hasSustainedStreak: boolean;
}

export interface DiagnosticLabelsRu {
  streakLabel: string;
  peakLabel: string;
  metricName: string;
  inTargetLabel: string;
  averageLabel: string;
  chartTitle: string;
  legendMetricLabel: string;
}

/** Width (in percentage points) below peak defining the tight peak-retention band. */
export const PEAK_BAND_MARGIN_PCT = 5;
/** Peak duration below this threshold (s) is flagged as a fleeting spike. */
export const FLEETING_PEAK_THRESHOLD_SEC = 15;
/** Streak / peak duration at or above this threshold (s) is considered sustained. */
export const SUSTAINED_STREAK_THRESHOLD_SEC = 60;
/** Minimum gap cutoff (s) before breaking continuity on pauses/disconnects. */
const MIN_GAP_BREAK_SEC = 10;
/** Multiple of median sampling step above which an interval is treated as a recording gap. */
const GAP_STEP_MULTIPLIER = 5;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function median(sortedPositive: number[]): number {
  const n = sortedPositive.length;
  const mid = Math.floor(n / 2);
  return n % 2 === 0
    ? (sortedPositive[mid - 1] + sortedPositive[mid]) / 2
    : sortedPositive[mid];
}

interface NormalizedTimelinePoint {
  timestamp: number;
  focus: number;
  isDip: boolean;
}

/**
 * Evaluates whether a metric value is inside the target zone, mirroring
 * `BiofeedbackEngine`'s `computeTargetDeficit(...) === 0` rules.
 */
export function isValueInTargetZone(
  value: number,
  threshold: number,
  corridorEnabled: boolean = false,
  upperThreshold: number = 100,
  invertReaction: boolean = false
): boolean {
  if (!Number.isFinite(value)) return false;
  const v = clamp(value, 0, 100);
  const lo = clamp(Number.isFinite(threshold) ? threshold : 60, 0, 100);

  if (!corridorEnabled) {
    return invertReaction ? v <= lo : v >= lo;
  }

  const hi = Math.max(lo, clamp(Number.isFinite(upperThreshold) ? upperThreshold : 100, 0, 100));

  if (!invertReaction) {
    return v >= lo && v <= hi;
  }

  if (hi >= 100 && lo > 0) {
    return v <= lo;
  }
  if (lo <= 0 && hi < 100) {
    return v >= hi;
  }
  return v <= lo || v >= hi;
}

/**
 * Measures the longest uninterrupted continuous duration (seconds) where `predicate`
 * holds along timestamped timeline points using midpoint (Voronoi) interval attribution.
 *
 * Properties:
 * - Single-point or empty timelines yield `0` seconds.
 * - Recording gaps (`dt > max(10 s, 5 * medianStep)`) break continuity without attributing gap time.
 * - Sum of all matching and non-matching durations equals exact non-gap timeline span,
 *   so streaks can never exceed the recorded session span.
 * - An interior block of `K` 1 Hz samples measures exactly `K` seconds.
 */
function measureLongestContinuousRun(
  sortedPoints: readonly NormalizedTimelinePoint[],
  predicate: (point: NormalizedTimelinePoint) => boolean
): { longestSec: number; totalNonGapSpanSec: number } {
  if (sortedPoints.length < 2) {
    return { longestSec: 0, totalNonGapSpanSec: 0 };
  }

  const positiveDts: number[] = [];
  for (let i = 0; i < sortedPoints.length - 1; i++) {
    const dtSec = (sortedPoints[i + 1].timestamp - sortedPoints[i].timestamp) / 1000;
    if (dtSec > 0) {
      positiveDts.push(dtSec);
    }
  }

  if (positiveDts.length === 0) {
    return { longestSec: 0, totalNonGapSpanSec: 0 };
  }

  positiveDts.sort((a, b) => a - b);
  const medianStepSec = median(positiveDts);
  const gapThresholdSec = Math.max(MIN_GAP_BREAK_SEC, medianStepSec * GAP_STEP_MULTIPLIER);

  let currentRun = 0;
  let longestRun = 0;
  let totalNonGapSpanSec = 0;

  for (let i = 0; i < sortedPoints.length - 1; i++) {
    const dtSec = (sortedPoints[i + 1].timestamp - sortedPoints[i].timestamp) / 1000;
    if (dtSec < 0) continue;

    if (dtSec > gapThresholdSec) {
      if (currentRun > longestRun) longestRun = currentRun;
      currentRun = 0;
      continue;
    }

    totalNonGapSpanSec += dtSec;
    const a = predicate(sortedPoints[i]);
    const b = predicate(sortedPoints[i + 1]);

    if (a && b) {
      currentRun += dtSec;
    } else if (!a && b) {
      currentRun = dtSec / 2;
    } else if (a && !b) {
      currentRun += dtSec / 2;
      if (currentRun > longestRun) longestRun = currentRun;
      currentRun = 0;
    } else {
      if (currentRun > longestRun) longestRun = currentRun;
      currentRun = 0;
    }
  }

  if (currentRun > longestRun) {
    longestRun = currentRun;
  }

  return {
    longestSec: Math.round(longestRun),
    totalNonGapSpanSec: Math.round(totalNonGapSpanSec),
  };
}

/**
 * Computes post-session diagnostic metrics from a session timeline:
 * 1. `longestFocusStreakSec` — longest uninterrupted duration inside the target zone.
 * 2. `peakValue` & `peakDurationSec` — peak metric reached and longest continuous
 *    duration held within `[max(peak - 5, threshold), peak]` (or `[peak - 5, peak]`
 *    when `peak < threshold`).
 */
export function computeSessionDiagnostics(
  points: readonly FocusTimelinePoint[] | undefined | null,
  options: SessionDiagnosticOptions
): SessionDiagnostics {
  const safeThreshold = clamp(
    Number.isFinite(options.threshold) ? options.threshold : 60,
    0,
    100
  );
  const hasExplicitCorridor = options.corridorEnabled !== undefined;
  const corridorEnabled = Boolean(options.corridorEnabled);
  const safeUpper =
    hasExplicitCorridor && corridorEnabled
      ? Math.max(
          safeThreshold,
          clamp(Number.isFinite(options.upperThreshold) ? options.upperThreshold! : 100, 0, 100)
        )
      : 100;
  const invertReaction = Boolean(options.invertReaction);
  const useRecordedDip = Boolean(options.respectRecordedDip);

  const validPoints: NormalizedTimelinePoint[] = [];
  if (Array.isArray(points)) {
    for (const point of points) {
      if (
        point &&
        typeof point.focus === 'number' &&
        Number.isFinite(point.focus) &&
        typeof point.timestamp === 'number' &&
        Number.isFinite(point.timestamp)
      ) {
        validPoints.push({
          timestamp: point.timestamp,
          focus: clamp(point.focus, 0, 100),
          isDip: Boolean(point.isDip),
        });
      }
    }
  }

  if (validPoints.length === 0) {
    return {
      longestFocusStreakSec: 0,
      peakValue: 0,
      peakDurationSec: 0,
      peakBandLower: 0,
      timelineSpanSec: 0,
      hasTimelineData: false,
      isPeakFleeting: false,
      isPeakSustained: false,
      hasSustainedStreak: false,
    };
  }

  validPoints.sort((a, b) => a.timestamp - b.timestamp);

  let rawPeak = 0;
  for (const point of validPoints) {
    if (point.focus > rawPeak) {
      rawPeak = point.focus;
    }
  }
  const peakValue = Math.round(rawPeak);

  const rawBandLower =
    rawPeak >= safeThreshold
      ? Math.max(rawPeak - PEAK_BAND_MARGIN_PCT, safeThreshold)
      : rawPeak - PEAK_BAND_MARGIN_PCT;
  const peakBandLowerExact = clamp(Math.min(rawPeak, rawBandLower), 0, 100);
  const peakBandLower = Math.round(peakBandLowerExact);

  const inTarget = (point: NormalizedTimelinePoint): boolean =>
    useRecordedDip
      ? !point.isDip
      : isValueInTargetZone(
          point.focus,
          safeThreshold,
          corridorEnabled,
          safeUpper,
          invertReaction
        );

  const inPeakBand = (point: NormalizedTimelinePoint): boolean =>
    point.focus >= peakBandLowerExact;

  const streakResult = measureLongestContinuousRun(validPoints, inTarget);
  const peakResult = measureLongestContinuousRun(validPoints, inPeakBand);

  const longestFocusStreakSec = streakResult.longestSec;
  const peakDurationSec = peakResult.longestSec;
  const timelineSpanSec = streakResult.totalNonGapSpanSec;

  const isPeakFleeting =
    timelineSpanSec >= FLEETING_PEAK_THRESHOLD_SEC &&
    peakDurationSec > 0 &&
    peakDurationSec < FLEETING_PEAK_THRESHOLD_SEC &&
    rawPeak >= safeThreshold;
  const isPeakSustained = peakDurationSec >= SUSTAINED_STREAK_THRESHOLD_SEC;
  const hasSustainedStreak = longestFocusStreakSec >= SUSTAINED_STREAK_THRESHOLD_SEC;

  return {
    longestFocusStreakSec,
    peakValue,
    peakDurationSec,
    peakBandLower,
    timelineSpanSec,
    hasTimelineData: true,
    isPeakFleeting,
    isPeakSustained,
    hasSustainedStreak,
  };
}

/**
 * Convenience wrapper computing diagnostics directly from a saved or freshly completed `SessionRecord`.
 * Never fabricates metrics from synthetic fallback curves when `record.timeline` is absent.
 */
export function computeSessionRecordDiagnostics(
  record: SessionRecord,
  overrides?: Partial<SessionDiagnosticOptions>
): SessionDiagnostics {
  const hasOverrideRule =
    overrides?.threshold !== undefined ||
    overrides?.corridorEnabled !== undefined ||
    overrides?.upperThreshold !== undefined ||
    overrides?.invertReaction !== undefined;
  const hasCorridor =
    overrides?.corridorEnabled !== undefined || record.corridorEnabled !== undefined;
  const hasInvert =
    overrides?.invertReaction !== undefined || record.invertReaction !== undefined;

  return computeSessionDiagnostics(record.timeline, {
    threshold: overrides?.threshold ?? record.threshold,
    mode: overrides?.mode ?? record.mode,
    ...(hasCorridor
      ? {
          corridorEnabled: overrides?.corridorEnabled ?? record.corridorEnabled,
          upperThreshold: overrides?.upperThreshold ?? record.upperThreshold,
        }
      : {}),
    ...(hasInvert
      ? { invertReaction: overrides?.invertReaction ?? record.invertReaction }
      : {}),
    respectRecordedDip: overrides?.respectRecordedDip ?? !hasOverrideRule,
  });
}

/**
 * Detects whether a session record used a two-sided corridor (either explicitly stored
 * on the in-memory record or inferred from saved `isDip` points above `record.threshold`).
 */
export function isCorridorSessionRecord(record: SessionRecord): boolean {
  if (record.corridorEnabled !== undefined) {
    return record.corridorEnabled;
  }
  if (!record.timeline || record.timeline.length === 0) {
    return false;
  }
  const threshold = Number.isFinite(record.threshold) ? record.threshold : 60;
  // Upper-bound corridor dip: focus strictly above threshold yet marked as dip, while
  // at least one point near threshold is in-target (distinguishing from simple inversion).
  let hasHighDip = false;
  let hasInTargetAboveThreshold = false;
  for (const p of record.timeline) {
    if (!Number.isFinite(p.focus)) continue;
    if (p.isDip && p.focus > threshold + 5) {
      hasHighDip = true;
    } else if (!p.isDip && p.focus >= threshold) {
      hasInTargetAboveThreshold = true;
    }
  }
  return hasHighDip && hasInTargetAboveThreshold;
}

/**
 * Formats a diagnostic duration cleanly in Russian:
 * - `0` / invalid -> `0 с`
 * - `45` -> `45 с`
 * - `78` -> `1 мин 18 с`
 * - `300` -> `5 мин`
 * - `754` -> `12 мин 34 с`
 * - `3665` -> `1 ч 1 мин 5 с`
 */
export function formatDiagnosticDurationRu(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0 с';
  }

  const rounded = Math.round(seconds);
  if (rounded <= 0) {
    return '0 с';
  }
  if (rounded < 60) {
    return `${rounded} с`;
  }

  const hours = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;

  if (hours > 0) {
    if (mins > 0 && secs > 0) return `${hours} ч ${mins} мин ${secs} с`;
    if (mins > 0) return `${hours} ч ${mins} мин`;
    if (secs > 0) return `${hours} ч ${secs} с`;
    return `${hours} ч`;
  }

  return secs > 0 ? `${mins} мин ${secs} с` : `${mins} мин`;
}

/**
 * Formats peak diagnostic metric concisely in Russian (e.g. `96% · 1 мин 18 с`, `99% · 6 с`).
 */
export function formatPeakMetricRu(peakValue: number, peakDurationSec: number): string {
  const safePeak = Number.isFinite(peakValue) ? Math.round(clamp(peakValue, 0, 100)) : 0;
  return `${safePeak}% · ${formatDiagnosticDurationRu(peakDurationSec)}`;
}

/**
 * Returns Russian UI labels adapted to the session training mode and corridor state.
 */
export function getDiagnosticLabelsRu(
  mode: 'concentration' | 'relaxation',
  corridorEnabled: boolean = false
): DiagnosticLabelsRu {
  if (mode === 'relaxation') {
    return {
      streakLabel: corridorEnabled ? 'Макс. серия в норме' : 'Макс. серия спокойствия',
      peakLabel: 'Пик спокойствия',
      metricName: 'спокойствие',
      inTargetLabel: 'Время в спокойствии',
      averageLabel: 'Среднее спокойствие',
      chartTitle: 'Спокойствие в течение сессии',
      legendMetricLabel: 'спокойствие',
    };
  }
  return {
    streakLabel: corridorEnabled ? 'Макс. серия в норме' : 'Макс. серия в фокусе',
    peakLabel: 'Пиковый фокус',
    metricName: 'фокус',
    inTargetLabel: 'Время в фокусе',
    averageLabel: 'Средний фокус',
    chartTitle: 'Фокус в течение сессии',
    legendMetricLabel: 'фокус',
  };
}
