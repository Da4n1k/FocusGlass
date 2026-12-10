import type { FocusTimelinePoint, SessionRecord } from './eegTypes';
import {
  computeSessionRecordDiagnostics,
  formatDiagnosticDurationRu,
  type SessionDiagnostics,
} from './sessionAnalytics';

export interface FocusDeltaSummary {
  text: string;
  tone: 'positive' | 'negative' | 'neutral';
  deltaPct: number | null;
}

/**
 * Computes percentage of session duration spent in target focus/calm state [0, 100].
 */
export function computeInFocusPct(timeInFocusSeconds: number, durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 0;
  }
  const rawPct = Math.round((Math.max(0, timeInFocusSeconds) / durationSeconds) * 100);
  return Math.max(0, Math.min(100, rawPct));
}

/**
 * Formats comparison sublabel under "Время в фокусе" against the most recent previous session.
 */
export function getFocusDeltaSummary(
  currentInFocusPct: number,
  currentRecordId: string,
  sessionHistory: SessionRecord[],
  hasCompletedSession: boolean
): FocusDeltaSummary {
  let previousSession: SessionRecord | undefined;
  if (hasCompletedSession) {
    const currentIndex = sessionHistory.findIndex((s) => s.id === currentRecordId);
    const searchPool = currentIndex >= 0 ? sessionHistory.slice(currentIndex + 1) : sessionHistory;
    previousSession = searchPool.find((s) => s.id !== currentRecordId && s.durationSeconds > 0);
  } else {
    previousSession =
      sessionHistory.slice(1).find((s) => s.durationSeconds > 0) ??
      sessionHistory.find((s) => s.durationSeconds > 0);
  }

  if (!previousSession) {
    return {
      text: 'первая сессия',
      tone: 'neutral',
      deltaPct: null,
    };
  }

  const prevInFocusPct = computeInFocusPct(
    previousSession.timeInFocusSeconds,
    previousSession.durationSeconds
  );
  const delta = currentInFocusPct - prevInFocusPct;

  if (delta > 0) {
    return {
      text: `+${delta}% к прошлой`,
      tone: 'positive',
      deltaPct: delta,
    };
  }
  if (delta < 0) {
    return {
      text: `${delta}% к прошлой`,
      tone: 'negative',
      deltaPct: delta,
    };
  }
  return {
    text: '0% к прошлой',
    tone: 'neutral',
    deltaPct: 0,
  };
}

/**
 * Formats average distraction frequency sublabel under "Отвлечения".
 */
export function getDistractionIntervalLabel(
  distractionEventsCount: number,
  durationSeconds: number
): string {
  const count = Math.max(0, Math.round(distractionEventsCount));
  if (count === 0) {
    return 'без отвлечений';
  }

  const safeDurationSec = Math.max(1, durationSeconds);
  const avgIntervalSec = Math.round(safeDurationSec / count);

  if (avgIntervalSec < 60) {
    return `в среднем раз в ${Math.max(1, avgIntervalSec)} сек`;
  }

  const avgMinutes = Math.round(avgIntervalSec / 60);
  if (avgMinutes < 60) {
    return `в среднем раз в ${avgMinutes} мин`;
  }

  const avgHours = Math.round(avgMinutes / 60);
  return `в среднем раз в ${avgHours} ч`;
}

function buildDiagnosticNoteRu(diagnostics: SessionDiagnostics): string | null {
  if (!diagnostics.hasTimelineData || diagnostics.timelineSpanSec < 20) {
    return null;
  }

  const peakDur = formatDiagnosticDurationRu(diagnostics.peakDurationSec);
  const streakDur = formatDiagnosticDurationRu(diagnostics.longestFocusStreakSec);

  if (diagnostics.isPeakFleeting) {
    if (diagnostics.hasSustainedStreak) {
      return `Пик ${diagnostics.peakValue}% был кратковременным (${peakDur}), но лучшая непрерывная серия составила ${streakDur}.`;
    }
    return `Пик ${diagnostics.peakValue}% оказался кратковременным (${peakDur}) — ориентируйтесь на устойчивое удержание, а не на разовый всплеск.`;
  }

  if (diagnostics.hasSustainedStreak) {
    if (diagnostics.isPeakSustained) {
      return `Устойчивый пик ${diagnostics.peakValue}% удерживался ${peakDur}, а лучшая непрерывная серия составила ${streakDur}.`;
    }
    return `Лучшая непрерывная серия в целевой зоне составила ${streakDur}.`;
  }

  return null;
}

/**
 * Generates a data-driven Russian insight from session metrics, timeline, and diagnostics.
 */
export function buildSessionInsightRu(
  record: SessionRecord,
  points: FocusTimelinePoint[],
  diagnosticsOverride?: SessionDiagnostics
): string {
  const isCalmMode = record.mode === 'relaxation';
  const metricNoun = isCalmMode ? 'спокойствие' : 'фокус';
  const inFocusPct = computeInFocusPct(record.timeInFocusSeconds, record.durationSeconds);

  if (record.durationSeconds < 30) {
    return `Короткая сессия (${Math.max(1, Math.round(record.durationSeconds))} сек) со средним показателем ${Math.round(record.averageFocusScore)}%. Для более точной динамики попробуйте поработать от 10 минут.`;
  }

  const diagnostics =
    diagnosticsOverride ??
    computeSessionRecordDiagnostics({
      ...record,
      timeline: points,
    });

  let baseInsight: string;

  if (points.length >= 6) {
    const mid = Math.floor(points.length / 2);
    const firstHalfAvg =
      points.slice(0, mid).reduce((acc, p) => acc + p.focus, 0) / Math.max(1, mid);
    const secondHalfAvg =
      points.slice(mid).reduce((acc, p) => acc + p.focus, 0) / Math.max(1, points.length - mid);
    const halfDiff = firstHalfAvg - secondHalfAvg;

    if (halfDiff >= 8) {
      baseInsight = `лучше всего вы держали ${metricNoun} в первой половине сессии (${Math.round(firstHalfAvg)}% против ${Math.round(secondHalfAvg)}%). Короткий перерыв каждые 25–30 минут поможет избежать спада.`;
    } else if (halfDiff <= -8) {
      const grewVerb = isCalmMode ? 'выросло' : 'вырос';
      baseInsight = `во второй половине сессии ${metricNoun} ${grewVerb} с ${Math.round(firstHalfAvg)}% до ${Math.round(secondHalfAvg)}% — вы уверенно вошли в рабочий ритм.`;
    } else {
      baseInsight = buildThresholdInsightRu(record, inFocusPct);
    }
  } else {
    baseInsight = buildThresholdInsightRu(record, inFocusPct);
  }

  const diagnosticNote = buildDiagnosticNoteRu(diagnostics);
  return diagnosticNote ? `${baseInsight} ${diagnosticNote}` : baseInsight;
}

function buildThresholdInsightRu(record: SessionRecord, inFocusPct: number): string {
  const hasCorridor = Boolean(record.corridorEnabled && record.upperThreshold !== undefined);
  const isInverted = Boolean(record.invertReaction);
  const zoneDesc = isInverted
    ? hasCorridor
      ? `вне коридора ${record.threshold}–${record.upperThreshold}%`
      : `не выше порога ${record.threshold}%`
    : hasCorridor
      ? `в коридоре ${record.threshold}–${record.upperThreshold}%`
      : `выше порога ${record.threshold}%`;

  if (inFocusPct >= 80 && record.distractionEventsCount <= 2) {
    return `ровная и устойчивая сессия: ${inFocusPct}% времени ${zoneDesc} при минимуме отвлечений (${record.distractionEventsCount}).`;
  }

  if (record.distractionEventsCount >= 5) {
    const dipDesc = isInverted
      ? hasCorridor
        ? `попаданий в коридор ${record.threshold}–${record.upperThreshold}%`
        : `превышений порога ${record.threshold}%`
      : hasCorridor
        ? `выходов за коридор ${record.threshold}–${record.upperThreshold}%`
        : `просадок ниже порога ${record.threshold}%`;
    const thresholdTip = isInverted ? 'скорректировать порог' : 'снизить порог';
    return `зафиксировано ${record.distractionEventsCount} ${dipDesc}. Попробуйте ${thresholdTip} на 5–10% или увеличить сглаживание в настройках.`;
  }

  return `стабильный темп: ${inFocusPct}% времени в целевой зоне (средний балл ${Math.round(record.averageFocusScore)}%).`;
}
