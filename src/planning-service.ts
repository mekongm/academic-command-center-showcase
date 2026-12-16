import type { AcademicAction, AcademicBrief, DayPlan, Meeting } from './shared/contracts.ts';
import type { LocalEvent } from './shared/local-events.ts';
import {
  DEFAULT_BREAK_MINUTES,
  DEFAULT_BUFFER_FRACTION,
  DEFAULT_COMPLETION_BUFFER_HOURS,
  DEFAULT_FOCUS_MINUTES,
  MAX_BREAK_MINUTES,
  MAX_ESTIMATE_MINUTES,
  MAX_FOCUS_MINUTES,
  MAX_STUDY_BUDGET_MINUTES,
  MIN_ESTIMATE_MINUTES,
  MIN_FOCUS_MINUTES,
  PLANNING_TIME_ZONE,
  type DayPlanResult,
  type EnergyLevel,
  type PlanningActuals,
  type PlanningAvailability,
  type PlanningCommitment,
  type PlanningEnergyPolicy,
  type PlanningNow,
  type PlanningSettings,
  type PlanningSettingsInput,
  type PlanningTaskSummary,
  type PlanningWarning,
  type ScheduledStudyBlock,
  type UnscheduledPlanningTask,
} from './shared/planning.ts';

const MINUTES_PER_DAY = 24 * 60;
const MILLIS_PER_MINUTE = 60_000;
const MILLIS_PER_SECOND = 1_000;
const DEFER_MILLIS = 60 * 60 * MILLIS_PER_SECOND;
const MIN_SCHEDULABLE_TAIL_MINUTES = 5;
const WEEKDAY_ALIASES: Record<string, string> = {
  sun: 'Sun', sunday: 'Sun',
  mon: 'Mon', monday: 'Mon',
  tue: 'Tue', tues: 'Tue', tuesday: 'Tue',
  wed: 'Wed', wednesday: 'Wed',
  thu: 'Thu', thur: 'Thu', thurs: 'Thu', thursday: 'Thu',
  fri: 'Fri', friday: 'Fri',
  sat: 'Sat', saturday: 'Sat',
};
const ENERGY_LEVELS: readonly EnergyLevel[] = ['low', 'medium', 'high'];

type DateParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };
type MinuteRange = { startMs: number; endMs: number };
type WorkingRange = MinuteRange;
type ParsedDeadline = { atMs: number; date: string; hasExplicitTime: boolean };
type InternalAction = {
  action: ActionLike;
  sourceIndex: number;
  actionKey: string;
  score: number;
  estimateMinutes: number;
  target: ParsedDeadline | null;
  planningTarget: ParsedDeadline | null;
  dueTier: number;
  verificationNeeded: boolean;
  state: string;
  actionType: string;
  localStatus: 'eligible' | 'completed' | 'blocked' | 'deferred';
  localStatusReason?: string;
  isMastery: boolean;
  isDeliverable: boolean;
  conflictNeedsReview: boolean;
  deadlineNeedsVerification: boolean;
};

type ActionLike = Partial<AcademicAction> & Record<string, unknown>;

const chicagoDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: PLANNING_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
});

const chicagoDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: PLANNING_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

const chicagoWeekdayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: PLANNING_TIME_ZONE,
  weekday: 'short',
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeNow(now: PlanningNow = Date.now()): number {
  const value = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(value)) throw new Error('now must be a valid Date, timestamp, or timestamp string');
  return value;
}

function parseCalendarDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return value.trim();
}

function formatParts(parts: Intl.DateTimeFormatPart[]): DateParts {
  const values = new Map(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  return {
    year: values.get('year') ?? NaN,
    month: values.get('month') ?? NaN,
    day: values.get('day') ?? NaN,
    hour: values.get('hour') ?? 0,
    minute: values.get('minute') ?? 0,
    second: values.get('second') ?? 0,
  };
}

function chicagoParts(atMs: number): DateParts {
  return formatParts(chicagoDateTimeFormatter.formatToParts(new Date(atMs)));
}

function chicagoDate(atMs: number): string {
  const parts = formatParts(chicagoDateFormatter.formatToParts(new Date(atMs)));
  return [parts.year, parts.month, parts.day].map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
}

function chicagoWeekday(date: string): string {
  const atMs = localDateTimeToMs(date, '12:00');
  return chicagoWeekdayFormatter.format(new Date(atMs));
}

function formatLocalDateTime(atMs: number): string {
  const parts = chicagoParts(atMs);
  const hour = parts.hour === 24 ? 0 : parts.hour;
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

function parseClock(value: unknown, allow24 = false): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute < 0 || minute > 59) return null;
  if (allow24 && hour === 24 && minute === 0) return MINUTES_PER_DAY;
  if (hour < 0 || hour > 23) return null;
  return hour * 60 + minute;
}

function localDateTimeToMs(date: string, clock: string): number {
  const parsedDate = parseCalendarDate(date);
  const clockMinutes = parseClock(clock, true);
  if (!parsedDate || clockMinutes === null) throw new Error(`Invalid Chicago local date/time: ${date} ${clock}`);
  const [year, month, day] = parsedDate.split('-').map(Number);
  const baseDate = clockMinutes === MINUTES_PER_DAY
    ? new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
    : parsedDate;
  const [baseYear, baseMonth, baseDay] = baseDate.split('-').map(Number);
  const hour = clockMinutes === MINUTES_PER_DAY ? 0 : Math.floor(clockMinutes / 60);
  const minute = clockMinutes === MINUTES_PER_DAY ? 0 : clockMinutes % 60;
  // Interpret the requested wall clock as UTC, then iteratively correct by
  // the actual Chicago offset. This handles both DST transitions without a
  // dependency or a machine-local time-zone assumption.
  let guess = Date.UTC(baseYear, baseMonth - 1, baseDay, hour, minute, 0, 0);
  const desiredAsUtc = guess;
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const observed = chicagoParts(guess);
    const observedAsUtc = Date.UTC(observed.year, observed.month - 1, observed.day, observed.hour === 24 ? 0 : observed.hour, observed.minute, observed.second);
    const correction = desiredAsUtc - observedAsUtc;
    if (correction === 0) break;
    guess += correction;
  }
  const resolved = chicagoParts(guess);
  const resolvedHour = resolved.hour === 24 ? 0 : resolved.hour;
  if (
    resolved.year !== baseYear
    || resolved.month !== baseMonth
    || resolved.day !== baseDay
    || resolvedHour !== hour
    || resolved.minute !== minute
    || resolved.second !== 0
  ) {
    throw new Error(`The Chicago local time does not exist: ${date} ${clock}`);
  }
  return guess;
}

function localDateStartMs(date: string): number {
  return localDateTimeToMs(date, '00:00');
}

function localDateEndMs(date: string): number {
  const nextDate = new Date(`${date}T12:00:00Z`);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  const next = nextDate.toISOString().slice(0, 10);
  return localDateTimeToMs(next, '00:00') - 1;
}

function parseLocalDateTime(value: unknown): ParsedDeadline | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const dateOnly = parseCalendarDate(trimmed);
  // A date-only source value carries a calendar day, but no exact clock. Keep
  // noon as a ranking representative and never turn it into an implicit
  // 23:59 scheduling deadline.
  if (dateOnly) return { atMs: localDateTimeToMs(dateOnly, '12:00'), date: dateOnly, hasExplicitTime: false };
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(trimmed);
  if (!match || !parseCalendarDate(match[1]) || parseClock(match[2], false) === null) return null;
  const seconds = match[3] === undefined ? 0 : Number(match[3]);
  if (seconds > 59) return null;
  const milliseconds = match[4] === undefined ? 0 : Number(match[4].padEnd(3, '0'));
  return { atMs: localDateTimeToMs(match[1], match[2]) + seconds * 1_000 + milliseconds, date: match[1], hasExplicitTime: true };
}

function looksLikeCalendarTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(value);
}

function parseDeadlineValue(value: string): ParsedDeadline | null {
  let local: ParsedDeadline | null;
  try {
    local = parseLocalDateTime(value);
  } catch {
    // A source-local deadline on a nonexistent DST clock is malformed input;
    // keep the action visible for verification instead of shifting it.
    return null;
  }
  if (local) return local;
  // Do not fall through to Date.parse for a source-local wall clock. That
  // would reinterpret a nonexistent Chicago DST time using the host zone.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value)) return null;
  const datePrefix = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(value);
  // Validate the calendar component before Date.parse; JavaScript normalizes
  // values such as February 30 instead of rejecting them.
  if (datePrefix && !parseCalendarDate(datePrefix[1])) return null;
  if (!datePrefix) return null;
  const atMs = Date.parse(value);
  if (!Number.isFinite(atMs)) return null;
  return {
    atMs,
    date: chicagoDate(atMs),
    hasExplicitTime: /[T ]\d{1,2}:\d{2}/.test(value),
  };
}

function parseDeadline(action: ActionLike): ParsedDeadline | null {
  if (!isRecord(action)) return null;
  const rawTarget = typeof action.target === 'string' ? action.target.trim() : '';
  const targetLocal = typeof action.targetLocal === 'string' ? action.targetLocal.trim() : '';
  // Date-only and offset-less values are source-local wall clocks. Date.parse
  // would interpret date-only values as UTC, which shifts a Chicago deadline.
  // The generator may materialize a date-only `targetLocal` as a synthetic
  // 23:59 `target`; preserve the source-local precision before considering it.
  if (targetLocal) {
    const localTarget = parseDeadlineValue(targetLocal);
    if (localTarget && !localTarget.hasExplicitTime) return localTarget;
    if (!localTarget && looksLikeCalendarTimestamp(targetLocal)) return null;
  }
  for (const candidate of [rawTarget, targetLocal]) {
    if (!candidate) continue;
    const parsed = parseDeadlineValue(candidate);
    if (parsed) return parsed;
    // An invalid date-shaped value takes precedence over a secondary display
    // field so a malformed source deadline cannot be silently repaired.
    if (looksLikeCalendarTimestamp(candidate)) return null;
  }
  return null;
}

function deadlineTier(atMs: number | null, nowMs: number): number {
  if (atMs === null) return 6;
  const hours = (atMs - nowMs) / (60 * MILLIS_PER_MINUTE);
  if (hours < 0) return 0;
  if (hours <= 24) return 1;
  if (hours <= 72) return 2;
  if (hours <= 7 * 24) return 3;
  if (hours <= 14 * 24) return 4;
  return 5;
}

function planningDeadline(target: ParsedDeadline | null, action: ActionLike, nowMs: number, completionBufferHours: number): ParsedDeadline | null {
  if (!target || !target.hasExplicitTime) return null;
  const confidence = typeof action.confidence === 'string' ? action.confidence.toLowerCase() : '';
  if (confidence.includes('conflict') || confidence.includes('missing')) return null;
  const earlyMs = target.atMs - completionBufferHours * 60 * MILLIS_PER_MINUTE;
  if (earlyMs <= nowMs) return null;
  return {
    atMs: earlyMs,
    date: chicagoDate(earlyMs),
    hasExplicitTime: true,
  };
}

function canonicalWeekday(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return WEEKDAY_ALIASES[value.trim().toLowerCase()] ?? null;
}

function normalizeClockSetting(value: unknown, field: string, allow24 = false): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || parseClock(value, allow24) === null) throw new Error(`${field} must be a local HH:MM clock`);
  const minutes = parseClock(value, allow24)!;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function normalizeBoundedInteger(value: unknown, fallback: number, minimum: number, maximum: number, field: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const number = asFiniteNumber(value);
  if (number === null) throw new Error(`${field} must be a finite number`);
  return clamp(Math.round(number), minimum, maximum);
}

function normalizeBoundedNumber(value: unknown, fallback: number, minimum: number, maximum: number, field: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const number = asFiniteNumber(value);
  if (number === null) throw new Error(`${field} must be a finite number`);
  return clamp(number, minimum, maximum);
}

function normalizeEstimateOverrides(value: unknown): Readonly<Record<string, number>> {
  if (value === undefined || value === null || value === '') return {};
  if (!isRecord(value)) throw new Error('estimateOverrides must be an object keyed by action ID');
  const result: Record<string, number> = {};
  for (const [key, rawEstimate] of Object.entries(value)) {
    if (!key || key.length > 160) throw new Error('estimateOverrides contains an invalid action ID');
    const estimate = asFiniteNumber(rawEstimate);
    if (estimate === null) throw new Error(`estimateOverrides.${key} must be a finite number`);
    result[key] = clamp(Math.round(estimate), MIN_ESTIMATE_MINUTES, MAX_ESTIMATE_MINUTES);
  }
  return Object.freeze(result);
}

export function defaultPlanningSettings(now: PlanningNow = Date.now()): PlanningSettings {
  const nowMs = normalizeNow(now);
  return {
    date: chicagoDate(nowMs),
    timeZone: PLANNING_TIME_ZONE,
    availableStart: null,
    availableEnd: null,
    studyBudgetMinutes: 0,
    energy: 'medium',
    focusMinutes: DEFAULT_FOCUS_MINUTES,
    breakMinutes: DEFAULT_BREAK_MINUTES,
    bufferFraction: DEFAULT_BUFFER_FRACTION,
    completionBufferHours: DEFAULT_COMPLETION_BUFFER_HOURS,
    estimateOverrides: Object.freeze({}),
    availabilityState: 'unset',
    defaultsProposed: true,
  };
}

export function validatePlanningSettings(raw: PlanningSettings | PlanningSettingsInput = {}, now: PlanningNow = Date.now()): PlanningSettings {
  const nowMs = normalizeNow(now);
  if (!isRecord(raw)) throw new Error('planning settings must be an object');
  const fallback = defaultPlanningSettings(nowMs);
  if (raw.timeZone !== undefined && raw.timeZone !== PLANNING_TIME_ZONE) throw new Error('planning settings must use America/Chicago');
  const dateValue = raw.date === undefined || raw.date === null || raw.date === '' ? fallback.date : parseCalendarDate(raw.date);
  if (!dateValue) throw new Error('planning date must be YYYY-MM-DD');
  const availableStart = normalizeClockSetting(raw.availableStart, 'availableStart');
  const availableEnd = normalizeClockSetting(raw.availableEnd, 'availableEnd', true);
  if ((availableStart === null) !== (availableEnd === null)) throw new Error('availableStart and availableEnd must be provided together');
  if (availableStart !== null && availableEnd !== null && parseClock(availableEnd, true)! <= parseClock(availableStart, false)!) {
    throw new Error('availableEnd must be after availableStart');
  }
  const studyBudgetMinutes = normalizeBoundedInteger(raw.studyBudgetMinutes, fallback.studyBudgetMinutes, 0, MAX_STUDY_BUDGET_MINUTES, 'studyBudgetMinutes');
  const rawEnergy = raw.energy === undefined || raw.energy === null || raw.energy === '' ? fallback.energy : raw.energy;
  if (typeof rawEnergy !== 'string' || !ENERGY_LEVELS.includes(rawEnergy.toLowerCase() as EnergyLevel)) throw new Error('energy must be low, medium, or high');
  const energy = rawEnergy.toLowerCase() as EnergyLevel;
  const focusMinutes = normalizeBoundedInteger(raw.focusMinutes, fallback.focusMinutes, MIN_FOCUS_MINUTES, MAX_FOCUS_MINUTES, 'focusMinutes');
  const breakMinutes = normalizeBoundedInteger(raw.breakMinutes, fallback.breakMinutes, 0, MAX_BREAK_MINUTES, 'breakMinutes');
  // The twenty percent reserve is a product invariant. A user may make it
  // larger, but cannot accidentally turn it off with a bad local preference.
  const bufferFraction = normalizeBoundedNumber(raw.bufferFraction, fallback.bufferFraction, DEFAULT_BUFFER_FRACTION, 0.5, 'bufferFraction');
  const completionBufferHours = normalizeBoundedNumber(raw.completionBufferHours, fallback.completionBufferHours, 0, 72, 'completionBufferHours');
  const estimates = normalizeEstimateOverrides(raw.estimateOverrides);
  const availabilityState = availableStart === null ? 'unset' : 'user_selected';
  if (raw.availabilityState !== undefined && raw.availabilityState !== availabilityState) throw new Error('availabilityState does not match the selected window');
  const defaultsProposed = raw.defaultsProposed === undefined ? availabilityState === 'unset' : Boolean(raw.defaultsProposed);
  return {
    date: dateValue,
    timeZone: PLANNING_TIME_ZONE,
    availableStart,
    availableEnd,
    studyBudgetMinutes,
    energy,
    focusMinutes,
    breakMinutes,
    bufferFraction,
    completionBufferHours,
    estimateOverrides: estimates,
    availabilityState,
    defaultsProposed,
  };
}

function actionText(action: ActionLike, field: keyof AcademicAction): string {
  const value = isRecord(action) ? action[field] : undefined;
  return typeof value === 'string' ? value : '';
}

function actionScore(action: ActionLike): number {
  const score = asFiniteNumber(isRecord(action) ? action.score : undefined);
  return score === null ? 0 : score;
}

function actionEstimate(action: ActionLike, settings: PlanningSettings): number {
  const override = settings.estimateOverrides[actionText(action, 'id')];
  const source = override ?? asFiniteNumber(action.suggestedMinutes) ?? DEFAULT_FOCUS_MINUTES;
  return clamp(Math.round(source), MIN_ESTIMATE_MINUTES, MAX_ESTIMATE_MINUTES);
}

function isVerificationNeeded(action: ActionLike): boolean {
  const confidence = actionText(action, 'confidence').toLowerCase();
  const state = actionText(action, 'state').toLowerCase();
  const actionType = actionText(action, 'actionType').toLowerCase();
  for (const field of ['verificationNeeded', 'verificationNeeds', 'verificationRequired'] as const) {
    if (isRecord(action) && typeof action[field] === 'boolean') return action[field] as boolean;
  }
  // Existing uncertainty fields are copied into the plan; this is only a
  // derived display hint and never changes the source confidence badge.
  return Boolean(isRecord(action) && (action.verificationNeeded || action.verificationNeeds || action.verificationRequired))
    || actionType === 'verify'
    || state === 'verify'
    || confidence.includes('provisional')
    || confidence.includes('conflict')
    || confidence.includes('missing');
}

function needsDeadlineVerification(action: ActionLike, target: ParsedDeadline | null): boolean {
  const actionType = actionText(action, 'actionType').toLowerCase();
  if (!['complete', 'completion', 'prepare', 'submit'].includes(actionType)) return false;
  // Completion and preparation work needs a reviewable date. A missing,
  // malformed, or date-only source value is not safe to turn into a guessed
  // deadline. Explicit verify actions remain schedulable for this review.
  if (actionType === 'verify') return false;
  return target === null || !target.hasExplicitTime;
}

function isMasteryAction(action: ActionLike): boolean {
  const actionType = actionText(action, 'actionType').toLowerCase();
  const title = actionText(action, 'title').toLowerCase();
  return ['prepare', 'review', 'study', 'practice', 'learn'].includes(actionType)
    || /(review|study|practice|exam|retrieval|read|concept|runway)/.test(title);
}

function isDeliverableAction(action: ActionLike): boolean {
  const actionType = actionText(action, 'actionType').toLowerCase();
  return ['complete', 'submit', 'verify'].includes(actionType) || !isMasteryAction(action);
}

function localStatusForAction(actionId: string, events: LocalEvent[], nowMs: number): { status: InternalAction['localStatus']; reason?: string } {
  let status: InternalAction['localStatus'] = 'eligible';
  let reason: string | undefined;
  const ordered = (Array.isArray(events) ? events : [])
    .filter(event => event && event.actionId === actionId)
    .slice()
    .sort((left, right) => {
      const leftMs = Date.parse(left.createdAt);
      const rightMs = Date.parse(right.createdAt);
      return (Number.isFinite(leftMs) ? leftMs : 0) - (Number.isFinite(rightMs) ? rightMs : 0);
    });
  for (const event of ordered) {
    switch (event.type) {
      case 'done': status = 'completed'; reason = 'A local Done event marks this task complete.'; break;
      case 'blocked': status = 'blocked'; reason = 'A local Blocked event marks this task blocked.'; break;
      case 'defer': {
        const createdMs = Date.parse(event.createdAt);
        if (Number.isFinite(createdMs) && createdMs + DEFER_MILLIS > nowMs) {
          status = 'deferred'; reason = 'This task is deferred locally until the one-hour deferral expires.';
        } else {
          status = 'eligible'; reason = undefined;
        }
        break;
      }
      case 'restore': status = 'eligible'; reason = undefined; break;
      case 'start': status = 'eligible'; break;
      case 'focus_end': break;
      default: break;
    }
  }
  return { status, reason };
}

function sourceActions(brief: AcademicBrief): Array<{ action: ActionLike; sourceIndex: number }> {
  const result: Array<{ action: ActionLike; sourceIndex: number }> = [];
  const seenIds = new Set<string>();
  // `actions` is the authoritative live planning queue. `deadlines` is a
  // display/context projection and must not resurrect an action removed by a
  // local Done/Blocked/Deferred state or by the truth service's journal.
  const candidates: unknown[] = Array.isArray(brief?.actions) ? brief.actions : [];
  candidates.forEach((value, sourceIndex) => {
    if (!isRecord(value)) {
      result.push({ action: value as ActionLike, sourceIndex });
      return;
    }
    const id = typeof value.id === 'string' ? value.id : '';
    if (id && seenIds.has(id)) return;
    if (id) seenIds.add(id);
    result.push({ action: value as ActionLike, sourceIndex });
  });
  return result;
}

function fixedCommitments(brief: AcademicBrief, date: string, warnings: PlanningWarning[]): PlanningCommitment[] {
  const rhythm = Array.isArray(brief?.dayPlans) ? brief.dayPlans as Array<DayPlan & Record<string, unknown>> : [];
  if (!Array.isArray(brief?.dayPlans)) {
    warnings.push({ code: 'unknown_fixed_schedule', message: 'The weekly fixed schedule is unavailable, so no safe study slot is assumed.' });
    return [];
  }
  const weekday = chicagoWeekday(date);
  const dayPlans = rhythm.filter(plan => isRecord(plan) && canonicalWeekday(plan.day) === weekday);
  if (dayPlans.length === 0) return [];
  const commitments: PlanningCommitment[] = [];
  let malformed = false;
  for (const plan of dayPlans) {
    // A matching rhythm row with an absent/non-array meetings field is an
    // unknown schedule. An explicit [] remains a known, empty day.
    if (!Array.isArray(plan.meetings)) {
      malformed = true;
      continue;
    }
    const meetings = plan.meetings as Array<Meeting & Record<string, unknown>>;
    const parsedMeetings: Array<{ meeting: Meeting & Record<string, unknown>; start: number; end: number }> = [];
    for (const meeting of meetings) {
      const start = parseClock(meeting?.start, true);
      const end = parseClock(meeting?.end, true);
      if (start === null || end === null || end <= start) {
        malformed = true;
        continue;
      }
      parsedMeetings.push({ meeting, start, end });
    }
    if (meetings.length > 0 && parsedMeetings.length !== meetings.length) malformed = true;
    parsedMeetings.sort((left, right) => left.start - right.start || left.end - right.end || String(left.meeting.id ?? '').localeCompare(String(right.meeting.id ?? '')));
    for (const { meeting, start, end } of parsedMeetings) {
      let startMs: number;
      let endMs: number;
      try {
        startMs = localDateTimeToMs(date, formatClockMinutes(start));
        endMs = localDateTimeToMs(date, formatClockMinutes(end));
      } catch {
        malformed = true;
        continue;
      }
      const id = typeof meeting.id === 'string' && meeting.id ? meeting.id : `meeting-${commitments.length}`;
      commitments.push({
        id,
        kind: 'meeting',
        label: typeof meeting.type === 'string' && meeting.type ? meeting.type : 'Fixed meeting',
        ...(typeof meeting.course === 'string' && meeting.course ? { course: meeting.course } : {}),
        start: new Date(startMs).toISOString(),
        end: new Date(endMs).toISOString(),
        startLocal: formatLocalDateTime(startMs),
        endLocal: formatLocalDateTime(endMs),
        source: 'weeklyRhythm',
      });
    }
    if (parsedMeetings.length > 0) {
      const first = parsedMeetings[0];
      const firstStart = first.start;
      let leaveBy = parseClock(plan.leaveBy, false);
      const buffer = asFiniteNumber(plan.bufferMinutes);
      if (leaveBy === null && buffer !== null && buffer >= 0) leaveBy = Math.max(0, firstStart - Math.round(buffer));
      if (leaveBy !== null && leaveBy < firstStart) {
        let startMs: number;
        let endMs: number;
        try {
          startMs = localDateTimeToMs(date, formatClockMinutes(leaveBy));
          endMs = localDateTimeToMs(date, formatClockMinutes(firstStart));
        } catch {
          malformed = true;
          continue;
        }
        commitments.push({
          id: `travel-${date}-${String(plan.travelMode ?? 'fixed').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          kind: 'travel',
          label: `Travel buffer${typeof plan.travelMode === 'string' && plan.travelMode ? ` (${plan.travelMode})` : ''}`,
          start: new Date(startMs).toISOString(),
          end: new Date(endMs).toISOString(),
          startLocal: formatLocalDateTime(startMs),
          endLocal: formatLocalDateTime(endMs),
          source: 'weeklyRhythm',
        });
      } else if (plan.travelMode && (leaveBy === null || leaveBy > firstStart)) {
        malformed = true;
      }
    }
  }
  if (malformed) warnings.push({ code: 'unknown_fixed_schedule', message: 'A weekly class or travel time is incomplete, so no study block is placed on the affected day.' });
  return commitments;
}

function formatClockMinutes(minutes: number): string {
  if (minutes >= MINUTES_PER_DAY) return '24:00';
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function mergeRanges(ranges: MinuteRange[]): MinuteRange[] {
  const sorted = ranges
    .filter(range => Number.isFinite(range.startMs) && Number.isFinite(range.endMs) && range.endMs > range.startMs)
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  const merged: MinuteRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (!previous || range.startMs > previous.endMs) merged.push({ ...range });
    else previous.endMs = Math.max(previous.endMs, range.endMs);
  }
  return merged;
}

function fixedMinutesWithin(commitments: PlanningCommitment[], windowStartMs: number, windowEndMs: number): { fixed: MinuteRange[]; meetingMinutes: number; travelMinutes: number } {
  const meetingRanges: MinuteRange[] = [];
  const travelRanges: MinuteRange[] = [];
  for (const commitment of commitments) {
    const startMs = Math.max(windowStartMs, Date.parse(commitment.start));
    const endMs = Math.min(windowEndMs, Date.parse(commitment.end));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    (commitment.kind === 'travel' ? travelRanges : meetingRanges).push({ startMs, endMs });
  }
  return {
    fixed: mergeRanges([...meetingRanges, ...travelRanges]),
    meetingMinutes: Math.ceil(mergeRanges(meetingRanges).reduce((sum, range) => sum + (range.endMs - range.startMs), 0) / MILLIS_PER_MINUTE),
    travelMinutes: Math.ceil(mergeRanges(travelRanges).reduce((sum, range) => sum + (range.endMs - range.startMs), 0) / MILLIS_PER_MINUTE),
  };
}

function workingRanges(windowStartMs: number, windowEndMs: number, fixed: MinuteRange[]): WorkingRange[] {
  const ranges: WorkingRange[] = [];
  let cursor = windowStartMs;
  const merged = mergeRanges(fixed);
  for (const busy of merged) {
    if (busy.endMs <= cursor) continue;
    if (busy.startMs > cursor) ranges.push({ startMs: cursor, endMs: Math.min(busy.startMs, windowEndMs) });
    cursor = Math.max(cursor, busy.endMs);
    if (cursor >= windowEndMs) break;
  }
  if (cursor < windowEndMs) ranges.push({ startMs: cursor, endMs: windowEndMs });
  return ranges.filter(range => range.endMs - range.startMs >= MIN_SCHEDULABLE_TAIL_MINUTES * MILLIS_PER_MINUTE);
}

function energyPolicy(settings: PlanningSettings): PlanningEnergyPolicy {
  const effectiveFocusMinutes = settings.energy === 'low' ? Math.min(settings.focusMinutes, 25) : settings.focusMinutes;
  const explanation = settings.energy === 'low'
    ? `Low energy uses ${effectiveFocusMinutes}-minute focus blocks; source task labels and estimates remain unchanged.`
    : settings.energy === 'high'
      ? `High energy uses the configured ${effectiveFocusMinutes}-minute focus blocks; source task labels and estimates remain unchanged.`
      : `Medium energy uses the configured ${effectiveFocusMinutes}-minute focus blocks; source task labels and estimates remain unchanged.`;
  return { level: settings.energy, configuredFocusMinutes: settings.focusMinutes, effectiveFocusMinutes, breakMinutes: settings.breakMinutes, explanation };
}

function taskSummary(internal: InternalAction): PlanningTaskSummary {
  const action = internal.action;
  const target = internal.target;
  const early = internal.planningTarget;
  return {
    actionId: actionText(action, 'id') || internal.actionKey,
    course: actionText(action, 'course'),
    title: actionText(action, 'title'),
    requestedMinutes: internal.estimateMinutes,
    score: internal.score,
    confidence: actionText(action, 'confidence'),
    state: internal.state,
    actionType: internal.actionType,
    target: actionText(action, 'target'),
    targetLocal: actionText(action, 'targetLocal'),
    planningTarget: early ? new Date(early.atMs).toISOString() : null,
    planningTargetLocal: early ? formatLocalDateTime(early.atMs) : null,
    verificationNeeded: internal.verificationNeeded,
    sourceIndex: internal.sourceIndex,
  };
}

function compareActions(left: InternalAction, right: InternalAction): number {
  // Deadline urgency is a safety tier. A stale high source score cannot push
  // a near deadline out of today's bounded capacity.
  if (left.dueTier !== right.dueTier) return left.dueTier - right.dueTier;
  // Within a deadline tier, preserve the source score and documented stable
  // tie-breakers without inventing an impact model.
  if (right.score !== left.score) return right.score - left.score;
  const leftTarget = left.target?.atMs ?? Number.POSITIVE_INFINITY;
  const rightTarget = right.target?.atMs ?? Number.POSITIVE_INFINITY;
  if (leftTarget !== rightTarget) return leftTarget - rightTarget;
  const leftPriority = priorityRank(left.action);
  const rightPriority = priorityRank(right.action);
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;
  const leftLastStarted = actionDateMs(isRecord(left.action) ? left.action.lastStartedAt : undefined);
  const rightLastStarted = actionDateMs(isRecord(right.action) ? right.action.lastStartedAt : undefined);
  if (leftLastStarted !== rightLastStarted) return leftLastStarted - rightLastStarted;
  const leftId = actionText(left.action, 'id') || left.actionKey;
  const rightId = actionText(right.action, 'id') || right.actionKey;
  if (leftId !== rightId) return leftId.localeCompare(rightId);
  return left.sourceIndex - right.sourceIndex;
}

function actionDateMs(value: unknown): number {
  if (typeof value !== 'string') return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function priorityRank(action: ActionLike): number {
  const value = actionText(action, 'priority').toLowerCase();
  return value === 'critical' ? 0 : value === 'high' ? 1 : value === 'medium' ? 2 : value === 'low' ? 3 : 4;
}

type ActualFocusAnalysis = {
  actuals: PlanningActuals;
  boundaryEventIds: string[];
  inconsistentEventIds: string[];
};

function actualFocusEvents(events: LocalEvent[], date: string, nowMs: number): ActualFocusAnalysis {
  const countedEventIds: string[] = [];
  const ignoredEventIds: string[] = [];
  const seenEventIds = new Set<string>();
  const startsBySession = new Map<string, { actionId: string; createdMs: number }>();
  const inconsistentSessions = new Set<string>();
  const boundaryEventIds: string[] = [];
  const inconsistentEventIds: string[] = [];
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || event.type !== 'start' || typeof event.sessionId !== 'string' || !event.sessionId) continue;
    const createdMs = Date.parse(event.createdAt);
    if (!Number.isFinite(createdMs)) continue;
    const prior = startsBySession.get(event.sessionId);
    if (prior && prior.actionId !== event.actionId) inconsistentSessions.add(event.sessionId);
    if (!prior || createdMs < prior.createdMs) startsBySession.set(event.sessionId, { actionId: event.actionId, createdMs });
  }
  const bySession = new Map<string, { eventId: string; actionId: string; durationSeconds: number; createdMs: number }>();
  const withoutSession = new Map<string, { eventId: string; actionId: string; durationSeconds: number; createdMs: number }>();
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || event.type !== 'focus_end') continue;
    if (seenEventIds.has(event.eventId)) {
      if (event.eventId) ignoredEventIds.push(event.eventId);
      continue;
    }
    if (event.eventId) seenEventIds.add(event.eventId);
    const createdMs = Date.parse(event.createdAt);
    const duration = asFiniteNumber(event.durationSeconds);
    if (!event.eventId || !Number.isFinite(createdMs) || createdMs > nowMs || chicagoDate(createdMs) !== date || duration === null || duration < 0) {
      if (event.eventId) ignoredEventIds.push(event.eventId);
      continue;
    }
    const sessionId = typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : '';
    const start = sessionId ? startsBySession.get(sessionId) : undefined;
    if (sessionId && inconsistentSessions.has(sessionId)) {
      inconsistentEventIds.push(event.eventId);
      ignoredEventIds.push(event.eventId);
      continue;
    }
    if (start && start.actionId !== event.actionId) {
      inconsistentEventIds.push(event.eventId);
      ignoredEventIds.push(event.eventId);
      continue;
    }
    if (start && chicagoDate(start.createdMs) !== date) {
      // The journal has no pause allocation across a Chicago midnight. Do
      // not charge the entire cross-day duration to today's actuals.
      boundaryEventIds.push(event.eventId);
      ignoredEventIds.push(event.eventId);
      continue;
    }
    const value = { eventId: event.eventId, actionId: event.actionId, durationSeconds: Math.floor(duration), createdMs };
    const key = sessionId || `event:${event.eventId}`;
    const target = sessionId ? bySession : withoutSession;
    const prior = target.get(key);
    // Session IDs are identities, so a replayed/restarted focus_end counts
    // once. Keep the largest duration as the most complete local report.
    if (!prior) target.set(key, value);
    else if (sessionId && prior.actionId !== value.actionId) {
      // A session identity cannot be assigned to multiple source actions.
      // Remove a previously staged candidate as well, so neither action is
      // charged if malformed input bypassed the truth-service invariant.
      inconsistentSessions.add(sessionId);
      inconsistentEventIds.push(prior.eventId, value.eventId);
      ignoredEventIds.push(prior.eventId, value.eventId);
      target.delete(key);
    }
    else if (value.durationSeconds > prior.durationSeconds) {
      ignoredEventIds.push(prior.eventId);
      target.set(key, value);
    } else ignoredEventIds.push(event.eventId);
  }
  const selected = [...bySession.values(), ...withoutSession.values()].sort((left, right) => left.createdMs - right.createdMs || left.eventId.localeCompare(right.eventId));
  let focusSeconds = 0;
  for (const event of selected) {
    focusSeconds += event.durationSeconds;
    countedEventIds.push(event.eventId);
  }
  return {
    actuals: {
      focusMinutes: Math.floor(focusSeconds / 60),
      focusSeconds,
      countedEventIds,
      ignoredEventIds,
      note: 'focus_end_events_only',
    },
    boundaryEventIds,
    inconsistentEventIds,
  };
}

function buildInternalActions(brief: AcademicBrief, settings: PlanningSettings, events: LocalEvent[], nowMs: number): InternalAction[] {
  return sourceActions(brief).map(({ action, sourceIndex }, index) => {
    const id = actionText(action, 'id');
    const actionKey = id || `source-${sourceIndex}-${index}`;
    const target = parseDeadline(action);
    const local = localStatusForAction(id, events, nowMs);
    const state = actionText(action, 'state').toLowerCase();
    const actionType = actionText(action, 'actionType').toLowerCase();
    const confidence = actionText(action, 'confidence').toLowerCase();
    const terminalSource = ['completed', 'done', 'excluded', 'superseded', 'not_applicable', 'not-applicable'].includes(state);
    const localStatus = terminalSource ? 'completed' : local.status;
    return {
      action,
      sourceIndex,
      actionKey,
      score: actionScore(action),
      estimateMinutes: id ? actionEstimate(action, settings) : 0,
      target,
      planningTarget: planningDeadline(target, action, nowMs, settings.completionBufferHours),
      dueTier: deadlineTier(target?.atMs ?? null, nowMs),
      verificationNeeded: isVerificationNeeded(action),
      state: actionText(action, 'state'),
      actionType: actionText(action, 'actionType'),
      localStatus,
      localStatusReason: terminalSource ? 'The source state is terminal and is not schedulable.' : local.reason,
      isMastery: isMasteryAction(action),
      isDeliverable: isDeliverableAction(action),
      conflictNeedsReview: confidence.includes('conflict') && actionType !== 'verify',
      deadlineNeedsVerification: needsDeadlineVerification(action, target),
    };
  });
}

function makeUnscheduled(internal: InternalAction, code: UnscheduledPlanningTask['reasonCode'], reason: string, remainingMinutes: number): UnscheduledPlanningTask {
  return { ...taskSummary(internal), reasonCode: code, reason, remainingMinutes: Math.max(0, Math.round(remainingMinutes)) };
}

/**
 * Build a deterministic read-only TODAY plan from the source brief and local
 * self-reported journal. No calendar, AI, or source-truth writes occur here.
 */
export function planDay(
  brief: AcademicBrief,
  localJournal: LocalEvent[] = [],
  settings: PlanningSettings | PlanningSettingsInput | undefined = undefined,
  now: PlanningNow = Date.now(),
): DayPlanResult {
  const nowMs = normalizeNow(now);
  const normalizedSettings = validatePlanningSettings(settings ?? defaultPlanningSettings(nowMs), nowMs);
  const date = normalizedSettings.date;
  const warnings: PlanningWarning[] = [];
  const actualFocus = actualFocusEvents(localJournal, date, nowMs);
  const actuals = actualFocus.actuals;
  if (actualFocus.boundaryEventIds.length > 0) {
    warnings.push({
      code: 'actual_focus_boundary',
      message: `${actualFocus.boundaryEventIds.length} recorded focus session${actualFocus.boundaryEventIds.length === 1 ? '' : 's'} cross${actualFocus.boundaryEventIds.length === 1 ? 'es' : ''} the Chicago day boundary and was not charged to ${date}.`,
    });
  }
  if (actualFocus.inconsistentEventIds.length > 0) {
    warnings.push({
      code: 'actual_focus_inconsistent',
      message: `${actualFocus.inconsistentEventIds.length} recorded focus session${actualFocus.inconsistentEventIds.length === 1 ? '' : 's'} reference different actions and was not counted.`,
    });
  }
  const commitments = fixedCommitments(brief, date, warnings);
  const currentDate = chicagoDate(nowMs);
  const currentDateStartMs = localDateStartMs(currentDate);
  const dateStartMs = localDateStartMs(date);
  const dateEndMs = localDateEndMs(date) + 1;
  const sameChicagoDay = currentDate === date;
  let windowStartMs = normalizedSettings.availableStart === null ? dateStartMs : localDateTimeToMs(date, normalizedSettings.availableStart);
  const configuredWindowEndMs = normalizedSettings.availableEnd === null ? dateEndMs : localDateTimeToMs(date, normalizedSettings.availableEnd);
  let windowEndMs = configuredWindowEndMs;
  let scheduleKnown = !warnings.some(warning => warning.code === 'unknown_fixed_schedule');
  if (normalizedSettings.availableStart === null || normalizedSettings.availableEnd === null) {
    scheduleKnown = false;
    warnings.push({ code: 'availability_not_set', message: 'Choose a local start, end, and study budget before the planner places study blocks.' });
  }
  if (sameChicagoDay) windowStartMs = Math.max(windowStartMs, nowMs);
  if (dateStartMs < currentDateStartMs && dateEndMs < nowMs) windowEndMs = dateStartMs;

  const commitmentRanges = fixedMinutesWithin(commitments, windowStartMs, Math.max(windowStartMs, windowEndMs));
  const fixed = commitmentRanges.fixed;
  const free = scheduleKnown ? workingRanges(windowStartMs, windowEndMs, fixed) : [];
  const windowMinutes = scheduleKnown ? Math.max(0, Math.floor((windowEndMs - windowStartMs) / MILLIS_PER_MINUTE)) : 0;
  const fixedMinutes = Math.min(windowMinutes, Math.max(0, Math.ceil(fixed.reduce((sum, range) => sum + range.endMs - range.startMs, 0) / MILLIS_PER_MINUTE)));
  const freeMinutes = Math.max(0, windowMinutes - fixedMinutes);
  const requestedStudyMinutes = normalizedSettings.studyBudgetMinutes;
  const budgetBeforeBuffer = Math.min(requestedStudyMinutes, freeMinutes);
  const bufferMinutes = Math.floor(budgetBeforeBuffer * normalizedSettings.bufferFraction);
  // The capacity budget is elapsed local study time. Breaks therefore consume
  // it along with focus minutes; `plannedFocusMinutes` remains available as a
  // separate measure for the UI and later calibration.
  const plannedCapacityMinutes = Math.max(0, budgetBeforeBuffer - bufferMinutes);
  const dailyCapacityAfterBuffer = Math.max(0, requestedStudyMinutes - Math.floor(requestedStudyMinutes * normalizedSettings.bufferFraction));
  // Actual focus is debited once from the daily budget. The future free-slot
  // cap is independent; combining them here avoids subtracting actuals again
  // when the summary reports what remains after planned elapsed time.
  const initialRemainingCapacity = Math.min(
    plannedCapacityMinutes,
    Math.max(0, dailyCapacityAfterBuffer - actuals.focusMinutes),
  );
  const policy = energyPolicy(normalizedSettings);
  const ranked = buildInternalActions(brief, normalizedSettings, localJournal, nowMs);
  ranked.sort(compareActions);
  const rankedActionIds = ranked.map((item) => actionText(item.action, 'id') || item.actionKey);

  const eligible = ranked.filter(item => item.actionKey && item.estimateMinutes > 0 && item.localStatus === 'eligible' && !item.conflictNeedsReview && !item.deadlineNeedsVerification);
  const totalEligibleMinutes = eligible.reduce((sum, item) => sum + item.estimateMinutes, 0);
  const unscheduled: UnscheduledPlanningTask[] = [];
  const blocks: ScheduledStudyBlock[] = [];
  const scheduledMinutesByKey = new Map<string, number>();
  const remainingByKey = new Map<string, number>();

  const ineligible = ranked.filter(item => !eligible.includes(item));
  for (const item of ineligible) {
    if (!actionText(item.action, 'id')) {
      unscheduled.push(makeUnscheduled(item, 'invalid_action', 'The source action has no stable ID; it remains visible but is not schedulable.', 0));
    } else if (item.localStatus === 'completed') {
      unscheduled.push(makeUnscheduled(item, 'completed', item.localStatusReason ?? 'Completed locally or marked terminal by source state.', 0));
    } else if (item.localStatus === 'blocked') {
      unscheduled.push(makeUnscheduled(item, 'blocked', item.localStatusReason ?? 'Blocked locally; resolve the blocker before scheduling.', item.estimateMinutes));
    } else if (item.localStatus === 'deferred') {
      unscheduled.push(makeUnscheduled(item, 'deferred', item.localStatusReason ?? 'Deferred locally for one hour.', item.estimateMinutes));
    } else if (item.conflictNeedsReview) {
      unscheduled.push(makeUnscheduled(item, 'conflicting_deadline', 'The source date is conflicting; verify which date applies before scheduling completion or preparation work.', item.estimateMinutes));
      warnings.push({ code: 'conflicting_deadline', message: `${actionText(item.action, 'title') || item.actionKey} remains unscheduled until its conflicting date is verified.` });
    } else if (item.deadlineNeedsVerification) {
      unscheduled.push(makeUnscheduled(item, 'deadline_needs_verification', 'Completion or preparation work needs an explicit, verified deadline before it can be scheduled.', item.estimateMinutes));
      warnings.push({ code: 'deadline_needs_verification', message: `${actionText(item.action, 'title') || item.actionKey} remains unscheduled until its deadline is verified.` });
    } else {
      unscheduled.push(makeUnscheduled(item, 'invalid_action', 'The source action has no bounded estimate and remains visible for review.', item.estimateMinutes));
    }
  }

  if (!scheduleKnown) {
    for (const item of eligible) {
      unscheduled.push(makeUnscheduled(item, normalizedSettings.availabilityState === 'unset' ? 'availability_not_set' : 'unknown_fixed_schedule', normalizedSettings.availabilityState === 'unset' ? 'No local availability window has been selected yet.' : 'The fixed schedule is incomplete, so no safe study slot is assumed.', item.estimateMinutes));
    }
  } else {
    const cursors = free.map(range => range.startMs);
    const hasFocus = free.map(() => false);
    const focusBlock = policy.effectiveFocusMinutes;
    let remainingCapacity = initialRemainingCapacity;
    // Protect one near-term deliverable and one mastery block when there is
    // enough capacity for two focus blocks. This is a deterministic selection
    // rule; source scores still order each lane and all actions remain visible.
    const orderedEligible = selectBalancedOrder(eligible, initialRemainingCapacity, focusBlock, normalizedSettings.breakMinutes);
    for (const item of orderedEligible) {
      let remaining = item.estimateMinutes;
      const taskDeadline = item.target?.hasExplicitTime ? (item.planningTarget?.atMs ?? item.target.atMs) : null;
      let placedAny = false;
      for (let interval = 0; interval < free.length && remaining > 0 && remainingCapacity > 0; interval += 1) {
        const range = free[interval];
        const rangeEnd = taskDeadline === null ? range.endMs : Math.min(range.endMs, taskDeadline);
        if (rangeEnd <= cursors[interval]) continue;
        while (remaining > 0 && remainingCapacity > 0) {
          let startMs = cursors[interval];
          const breakBefore = hasFocus[interval] ? normalizedSettings.breakMinutes : 0;
          startMs += breakBefore * MILLIS_PER_MINUTE;
          if (startMs >= rangeEnd) break;
          const availableMinutes = Math.floor((rangeEnd - startMs) / MILLIS_PER_MINUTE);
          const capacityForFocus = Math.max(0, remainingCapacity - breakBefore);
          const requestedBlockMinutes = Math.min(remaining, focusBlock, capacityForFocus);
          const blockMinutes = Math.min(requestedBlockMinutes, availableMinutes);
          if (blockMinutes < MIN_SCHEDULABLE_TAIL_MINUTES && availableMinutes < requestedBlockMinutes) break;
          if (blockMinutes <= 0) break;
          const endMs = startMs + blockMinutes * MILLIS_PER_MINUTE;
          const rankValue = ranked.indexOf(item) + 1;
          const scheduledBefore = scheduledMinutesByKey.get(item.actionKey) ?? 0;
          const remainingAfter = Math.max(0, item.estimateMinutes - scheduledBefore - blockMinutes);
          const blockId = `${date}:${item.actionKey}:${blocks.length}`;
          const summary = taskSummary(item);
          blocks.push({
            ...summary,
            blockId,
            minutes: blockMinutes,
            focusMinutes: blockMinutes,
            breakBeforeMinutes: breakBefore,
            breakAfterMinutes: 0,
            start: new Date(startMs).toISOString(),
            end: new Date(endMs).toISOString(),
            startLocal: formatLocalDateTime(startMs),
            endLocal: formatLocalDateTime(endMs),
            partial: remainingAfter > 0,
            remainingMinutes: remainingAfter,
            rank: rankValue,
            energy: normalizedSettings.energy,
          });
          scheduledMinutesByKey.set(item.actionKey, scheduledBefore + blockMinutes);
          remainingByKey.set(item.actionKey, remainingAfter);
          remainingCapacity -= blockMinutes + breakBefore;
          remaining -= blockMinutes;
          cursors[interval] = endMs;
          hasFocus[interval] = true;
          placedAny = true;
          // A partial task may continue after a ten-minute break or in a later
          // free interval; the break is reserved by the next loop iteration.
          if (availableMinutes <= blockMinutes || remainingCapacity <= 0) break;
        }
      }
      if (!placedAny || remaining > 0) {
        const reasonCode = !item.target
          ? 'undated_lower_priority'
          : item.target.hasExplicitTime && item.target.atMs <= nowMs
            ? 'deadline_passed'
            : remainingCapacity <= 0
              ? 'capacity_exhausted'
              : 'window_exhausted';
        const reason = reasonCode === 'undated_lower_priority'
          ? 'This source action has no date; dated work was placed first and the undated work remains visible.'
          : reasonCode === 'deadline_passed'
          ? 'The source deadline has passed; no future block is fabricated.'
          : reasonCode === 'capacity_exhausted'
            ? 'The reserved daily capacity is already used; remaining work stays visible.'
            : 'No free interval can fit this work before its planning target or source deadline.';
        unscheduled.push(makeUnscheduled(item, reasonCode, reason, remaining));
      }
    }
  }

  // If a task was fully placed, no unscheduled row is needed. For a partial
  // task the row above carries only its remaining work. Remove accidental
  // zero-minute rows while keeping every source identity in tasks via blocks
  // or a terminal row.
  const scheduledKeys = new Set(blocks.map(block => block.actionId));
  for (const item of eligible) {
    const key = item.actionKey;
    const actionId = actionText(item.action, 'id') || key;
    const remaining = remainingByKey.get(key);
    if ((remaining === undefined || remaining <= 0) && scheduledKeys.has(actionId)) {
      // Fully scheduled; represented by one or more blocks.
      continue;
    }
    if (!unscheduled.some(row => row.actionId === actionId && (row.remainingMinutes > 0 || !scheduledKeys.has(actionId)))) {
      const missing = Math.max(0, item.estimateMinutes - (scheduledMinutesByKey.get(key) ?? 0));
      if (missing > 0) unscheduled.push(makeUnscheduled(item, 'no_safe_slot', 'No safe slot was found in the selected window; remaining work stays visible.', missing));
    }
  }

  blocks.sort((left, right) => Date.parse(left.start) - Date.parse(right.start) || left.blockId.localeCompare(right.blockId));

  // Annotate ten-minute breaks only when a subsequent block is in the same
  // free interval. The actual gap is already reserved by placement.
  for (let index = 0; index + 1 < blocks.length; index += 1) {
    const current = blocks[index];
    const next = blocks[index + 1];
    if (current.actionId !== next.actionId || Date.parse(next.start) - Date.parse(current.end) === normalizedSettings.breakMinutes * MILLIS_PER_MINUTE) {
      const gapMinutes = Math.floor((Date.parse(next.start) - Date.parse(current.end)) / MILLIS_PER_MINUTE);
      if (gapMinutes === normalizedSettings.breakMinutes) current.breakAfterMinutes = gapMinutes;
    }
  }

  const plannedFocusMinutes = blocks.reduce((sum, block) => sum + block.focusMinutes, 0);
  const plannedElapsedMinutes = blocks.reduce((sum, block) => sum + block.focusMinutes + block.breakBeforeMinutes, 0);
  const unscheduledEligibleFocusMinutes = unscheduled
    .filter(item => item.reasonCode !== 'completed' && item.reasonCode !== 'blocked' && item.reasonCode !== 'deferred' && item.reasonCode !== 'conflicting_deadline' && item.reasonCode !== 'deadline_needs_verification' && item.reasonCode !== 'invalid_action')
    .reduce((sum, item) => sum + item.remainingMinutes, 0);
  const overloadMinutes = scheduleKnown ? unscheduledEligibleFocusMinutes : 0;
  const capacity: DayPlanResult['capacity'] = {
    windowMinutes,
    fixedMinutes,
    meetingMinutes: commitmentRanges.meetingMinutes,
    travelMinutes: commitmentRanges.travelMinutes,
    freeMinutes,
    requestedStudyMinutes,
    bufferMinutes,
    plannedCapacityMinutes,
    plannedFocusMinutes,
    plannedElapsedMinutes,
    actualFocusMinutes: actuals.focusMinutes,
    remainingCapacityMinutes: Math.max(0, initialRemainingCapacity - plannedElapsedMinutes),
    totalEligibleMinutes,
    overloadMinutes,
    overloadRisk: !scheduleKnown ? 'unknown' : overloadMinutes > 0 ? 'high' : 'low',
  };
  if (scheduleKnown && overloadMinutes > 0) warnings.push({ code: 'overload', message: `${overloadMinutes} minutes of eligible work remain beyond today's reserved capacity.` });
  if (actuals.focusMinutes > 0) warnings.push({ code: 'actual_focus', message: `${actuals.focusMinutes} minutes of recorded focus on ${date} are counted from local sessions; this is time-on-task, not verified mastery.` });
  return {
    schemaVersion: 'capacity-plan-v1',
    engineVersion: 'capacity-plan-v1',
    date,
    timeZone: PLANNING_TIME_ZONE,
    generatedAt: new Date(nowMs).toISOString(),
    settings: normalizedSettings,
    availability: {
      state: normalizedSettings.availabilityState,
      startLocal: normalizedSettings.availableStart,
      endLocal: normalizedSettings.availableEnd,
      currentTimeLocal: formatLocalDateTime(nowMs),
      windowMinutes,
      scheduleKnown,
    } satisfies PlanningAvailability,
    capacity,
    energyPolicy: policy,
    commitments,
    blocks,
    unscheduled,
    rankedActionIds,
    actuals,
    warnings,
    sourceActionCount: sourceActions(brief).length,
  };
}

function selectBalancedOrder(eligible: InternalAction[], capacityMinutes: number, focusBlockMinutes: number, breakMinutes: number): InternalAction[] {
  if (capacityMinutes < focusBlockMinutes * 2 + breakMinutes) return eligible;
  const firstDeliverable = eligible.find(item => item.isDeliverable && item.dueTier <= 3) ?? eligible.find(item => item.isDeliverable);
  const firstMastery = firstDeliverable
    ? eligible.find(item => item.isMastery && item !== firstDeliverable && item.dueTier === firstDeliverable.dueTier)
    : undefined;
  if (!firstDeliverable || !firstMastery) return eligible;
  const result = [firstDeliverable, firstMastery];
  for (const item of eligible) if (!result.includes(item)) result.push(item);
  return result;
}

export type { DayPlanResult, PlanningSettings, PlanningSettingsInput } from './shared/planning.ts';
