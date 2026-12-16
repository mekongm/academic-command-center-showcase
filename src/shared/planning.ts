export const PLANNING_TIME_ZONE = 'America/Chicago' as const;
export const DEFAULT_FOCUS_MINUTES = 45;
export const DEFAULT_BREAK_MINUTES = 10;
export const DEFAULT_BUFFER_FRACTION = 0.2;
export const DEFAULT_COMPLETION_BUFFER_HOURS = 24;
export const MIN_ESTIMATE_MINUTES = 5;
export const MAX_ESTIMATE_MINUTES = 240;
export const MIN_FOCUS_MINUTES = 15;
export const MAX_FOCUS_MINUTES = 90;
export const MAX_BREAK_MINUTES = 30;
export const MAX_STUDY_BUDGET_MINUTES = 24 * 60;

export type EnergyLevel = 'low' | 'medium' | 'high';
export type PlanningAvailabilityState = 'unset' | 'user_selected';

/** Values accepted at the local-settings boundary. */
export type PlanningSettingsInput = {
  date?: unknown;
  availableStart?: unknown;
  availableEnd?: unknown;
  studyBudgetMinutes?: unknown;
  energy?: unknown;
  focusMinutes?: unknown;
  breakMinutes?: unknown;
  bufferFraction?: unknown;
  completionBufferHours?: unknown;
  estimateOverrides?: unknown;
  timeZone?: unknown;
  availabilityState?: unknown;
  defaultsProposed?: unknown;
};

/**
 * Settings persisted by the desktop.  A missing local availability window is
 * deliberate: the default plan has zero schedulable capacity until the user
 * chooses a window and budget.
 */
export type PlanningSettings = {
  date: string;
  timeZone: typeof PLANNING_TIME_ZONE;
  availableStart: string | null;
  availableEnd: string | null;
  studyBudgetMinutes: number;
  energy: EnergyLevel;
  focusMinutes: number;
  breakMinutes: number;
  bufferFraction: number;
  completionBufferHours: number;
  estimateOverrides: Readonly<Record<string, number>>;
  availabilityState: PlanningAvailabilityState;
  defaultsProposed: boolean;
};

export type PlanningReasonCode =
  | 'availability_not_set'
  | 'unknown_fixed_schedule'
  | 'invalid_action'
  | 'completed'
  | 'blocked'
  | 'deferred'
  | 'deadline_passed'
  | 'conflicting_deadline'
  | 'deadline_needs_verification'
  | 'window_exhausted'
  | 'capacity_exhausted'
  | 'undated_lower_priority'
  | 'no_safe_slot';

export type PlanningCommitmentKind = 'meeting' | 'travel';

export type PlanningCommitment = {
  id: string;
  kind: PlanningCommitmentKind;
  label: string;
  course?: string;
  start: string;
  end: string;
  startLocal: string;
  endLocal: string;
  source: 'weeklyRhythm';
};

export type PlanningTaskSummary = {
  actionId: string;
  course: string;
  title: string;
  requestedMinutes: number;
  score: number;
  confidence: string;
  state: string;
  actionType: string;
  target: string;
  targetLocal: string;
  planningTarget: string | null;
  planningTargetLocal: string | null;
  verificationNeeded: boolean;
  sourceIndex: number;
};

export type ScheduledStudyBlock = PlanningTaskSummary & {
  blockId: string;
  minutes: number;
  focusMinutes: number;
  breakBeforeMinutes: number;
  breakAfterMinutes: number;
  start: string;
  end: string;
  startLocal: string;
  endLocal: string;
  partial: boolean;
  remainingMinutes: number;
  rank: number;
  energy: EnergyLevel;
};

export type UnscheduledPlanningTask = PlanningTaskSummary & {
  reasonCode: PlanningReasonCode;
  reason: string;
  remainingMinutes: number;
};

export type PlanningCapacity = {
  windowMinutes: number;
  fixedMinutes: number;
  meetingMinutes: number;
  travelMinutes: number;
  freeMinutes: number;
  requestedStudyMinutes: number;
  bufferMinutes: number;
  plannedCapacityMinutes: number;
  plannedFocusMinutes: number;
  plannedElapsedMinutes: number;
  actualFocusMinutes: number;
  remainingCapacityMinutes: number;
  totalEligibleMinutes: number;
  overloadMinutes: number;
  overloadRisk: 'low' | 'high' | 'unknown';
};

export type PlanningAvailability = {
  state: PlanningAvailabilityState;
  startLocal: string | null;
  endLocal: string | null;
  currentTimeLocal: string;
  windowMinutes: number;
  scheduleKnown: boolean;
};

export type PlanningActuals = {
  focusMinutes: number;
  focusSeconds: number;
  countedEventIds: string[];
  ignoredEventIds: string[];
  note: 'focus_end_events_only';
};

export type PlanningEnergyPolicy = {
  level: EnergyLevel;
  configuredFocusMinutes: number;
  effectiveFocusMinutes: number;
  breakMinutes: number;
  explanation: string;
};

export type PlanningWarning = {
  code: string;
  message: string;
};

export type DayPlanResult = {
  schemaVersion: 'capacity-plan-v1';
  engineVersion: 'capacity-plan-v1';
  date: string;
  timeZone: typeof PLANNING_TIME_ZONE;
  generatedAt: string;
  settings: PlanningSettings;
  availability: PlanningAvailability;
  capacity: PlanningCapacity;
  energyPolicy: PlanningEnergyPolicy;
  commitments: PlanningCommitment[];
  blocks: ScheduledStudyBlock[];
  unscheduled: UnscheduledPlanningTask[];
  rankedActionIds: string[];
  actuals: PlanningActuals;
  warnings: PlanningWarning[];
  sourceActionCount: number;
};

export type PlanningNow = Date | string | number;
