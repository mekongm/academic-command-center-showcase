import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPlanningSettings, planDay, validatePlanningSettings } from '../src/planning-service.ts';

const CHICAGO = 'America/Chicago';

function action(id, {
  score = 100,
  minutes = 45,
  target = '2026-09-10T23:59:00-05:00',
  targetLocal = '2026-09-10 23:59',
  confidence = 'Verified',
  state = 'ready',
  actionType = 'complete',
  why = 'Synthetic planning action',
} = {}) {
  return {
    id, course: 'TEST 101', title: `Action ${id}`, target, targetLocal,
    priority: 'high', state, actionType, why, confidence, score,
    suggestedMinutes: minutes,
  };
}

function brief(actions, dayPlans = []) {
  return {
    schemaVersion: '1', generatedAt: '2026-09-02T15:00:00.000Z', snapshotDate: '2026-09-02',
    timeZone: CHICAGO, engineVersion: 'test-v1', focus: actions[0], actions,
    // This projection intentionally contains a row absent from `actions`; it
    // must not become a schedulable task.
    deadlines: [action('context-only', { minutes: 45 })], exams: [], courses: [], week: [],
    risks: { conflicts: 0, provisional: 0, missing: 0, reviewQueue: 0, verificationActions: 0 },
    anki: { draftNotes: 0, readyNotes: 0, importedNotes: 0, reviewsDue: 0, trueRetention: null, coverage: { mapped: 0, total: 0, percent: 0 } },
    sourceCount: 1, dayPlans, graph: { semantics: 'test', nodes: [], edges: [] },
  };
}

function settings(date, overrides = {}) {
  return validatePlanningSettings({
    date, availableStart: '08:00', availableEnd: '17:00', studyBudgetMinutes: 240, energy: 'medium', ...overrides,
  });
}

function isoMinutes(value) {
  return Math.floor(Date.parse(value) / 60_000);
}

function overlap(left, right) {
  return Date.parse(left.start) < Date.parse(right.end) && Date.parse(right.start) < Date.parse(left.end);
}

test('defaults are Chicago-dated, proposed, and do not assume availability; canonical settings round trip', () => {
  const now = Date.parse('2026-11-01T05:30:00.000Z');
  const defaults = defaultPlanningSettings(now);
  assert.equal(defaults.date, '2026-11-01');
  assert.equal(defaults.timeZone, CHICAGO);
  assert.equal(defaults.availableStart, null);
  assert.equal(defaults.availableEnd, null);
  assert.equal(defaults.studyBudgetMinutes, 0);
  assert.equal(defaults.availabilityState, 'unset');
  assert.equal(defaults.defaultsProposed, true);
  assert.equal(defaults.focusMinutes, 45);
  assert.equal(defaults.breakMinutes, 10);
  assert.equal(defaults.bufferFraction, 0.2);
  assert.deepEqual(validatePlanningSettings(defaults, now), defaults);

  const result = planDay(brief([action('a')]), [], defaults, now);
  assert.equal(result.date, '2026-11-01');
  assert.equal(result.availability.scheduleKnown, false);
  assert.equal(result.blocks.length, 0);
  assert.deepEqual(result.unscheduled.map(item => [item.actionId, item.reasonCode]), [['a', 'availability_not_set']]);
  assert.ok(result.warnings.some(item => item.code === 'availability_not_set'));
});

test('bounds user estimates and energy settings while preserving the 20 percent reserve', () => {
  const normalized = validatePlanningSettings({
    date: '2026-09-03', availableStart: '8:07', availableEnd: '24:00', studyBudgetMinutes: 9_999,
    energy: 'low', focusMinutes: 200, breakMinutes: 100, bufferFraction: 0.01,
    estimateOverrides: { a: 999 },
  });
  assert.equal(normalized.studyBudgetMinutes, 1_440);
  assert.equal(normalized.availableStart, '08:07');
  assert.equal(normalized.availableEnd, '24:00');
  assert.equal(normalized.focusMinutes, 90);
  assert.equal(normalized.breakMinutes, 30);
  assert.equal(normalized.bufferFraction, 0.2);
  assert.equal(normalized.estimateOverrides.a, 240);
  assert.throws(() => validatePlanningSettings({ availableStart: '08:00' }), /provided together/);
  assert.throws(() => validatePlanningSettings({ availableStart: '18:00', availableEnd: '08:00' }), /after/);
  assert.throws(() => validatePlanningSettings({ energy: 'unknown' }), /energy/);
});

test('uses the Chicago calendar date and never places a block before now across DST', () => {
  const springNow = Date.parse('2026-03-08T07:30:00.000Z'); // 01:30 CST on the spring transition date.
  const springSettings = validatePlanningSettings({ availableStart: '01:00', availableEnd: '04:00', studyBudgetMinutes: 120, energy: 'medium' }, springNow);
  const spring = planDay(brief([action('spring', { minutes: 45, target: '2026-03-08T23:59:00-05:00', targetLocal: '2026-03-08 23:59' })]), [], springSettings, springNow);
  assert.equal(spring.date, '2026-03-08');
  assert.equal(spring.capacity.windowMinutes, 90); // The selected day starts at 01:30 after the skipped hour begins at 02:00.
  assert.ok(spring.blocks.every(block => Date.parse(block.start) >= springNow));
  assert.ok(spring.blocks.every(block => block.startLocal.startsWith('2026-03-08 ')));

  const fallNow = Date.parse('2026-10-31T23:00:00.000Z');
  const fall = planDay(brief([action('fall', { minutes: 45, target: '2026-11-01T23:59:00-06:00', targetLocal: '2026-11-01 23:59' })]), [], validatePlanningSettings({
    date: '2026-11-01', availableStart: '00:00', availableEnd: '04:00', studyBudgetMinutes: 240, energy: 'medium',
  }), fallNow);
  assert.equal(fall.date, '2026-11-01');
  assert.equal(fall.capacity.windowMinutes, 300); // The repeated fall-back hour is retained.
  assert.ok(fall.blocks.every(block => block.startLocal.startsWith('2026-11-01 ')));
});

test('honors weekly fixed meetings and leaveBy travel buffers without overlap', () => {
  const dayPlans = [{
    day: 'Wed', origin: 'coarse origin', travelMode: 'commute', bufferMinutes: 60, leaveBy: '10:00',
    firstStart: '11:00', lastEnd: '12:00', overnightAfter: true,
    meetings: [{ id: 'class-1', course: 'TEST 101', start: '11:00', end: '12:00', location: 'Room', type: 'lecture', attendance: 'scheduled' }],
  }];
  const result = planDay(brief([action('long', { minutes: 180 })], dayPlans), [], settings('2026-09-02'), Date.parse('2026-09-02T13:00:00.000Z'));
  assert.deepEqual(result.commitments.map(item => item.kind), ['meeting', 'travel']);
  assert.equal(result.capacity.meetingMinutes, 60);
  assert.equal(result.capacity.travelMinutes, 60);
  assert.equal(result.capacity.fixedMinutes, 120);
  assert.ok(result.blocks.every(block => result.commitments.every(commitment => !overlap(block, commitment))));
  assert.ok(result.blocks.every(block => block.startLocal.slice(0, 10) === '2026-09-02'));
  assert.equal(result.commitments.find(item => item.kind === 'travel').startLocal, '2026-09-02 10:00');
});

test('keeps source deadlines unchanged, aims 24 hours early, and blocks unresolved conflict dates', () => {
  const early = action('early', { minutes: 45, target: '2026-09-05T17:00:00-05:00', targetLocal: '2026-09-05 17:00', confidence: 'Verified' });
  const conflict = action('conflict', { minutes: 20, target: '2026-09-05T17:00:00-05:00', targetLocal: '2026-09-05 17:00', confidence: 'Conflict', why: 'Two source dates disagree.' });
  const verify = action('verify', { minutes: 10, target: '2026-09-03T12:00:00-05:00', targetLocal: '2026-09-03 12:00', confidence: 'Conflict', actionType: 'verify' });
  const result = planDay(brief([early, conflict, verify]), [], settings('2026-09-03', { availableStart: '08:00', availableEnd: '16:00', studyBudgetMinutes: 240 }), Date.parse('2026-09-03T13:00:00.000Z'));
  const earlyBlock = result.blocks.find(item => item.actionId === 'early');
  assert.ok(earlyBlock);
  assert.ok(Date.parse(earlyBlock.end) <= Date.parse('2026-09-04T22:00:00.000Z')); // Sep 4 17:00 CDT, the 24-hour planning target.
  assert.equal(earlyBlock.target, early.target);
  assert.equal(earlyBlock.confidence, 'Verified');
  assert.equal(result.unscheduled.find(item => item.actionId === 'conflict').reasonCode, 'conflicting_deadline');
  assert.ok(result.blocks.some(item => item.actionId === 'verify'));
  assert.ok(result.warnings.some(item => item.code === 'conflicting_deadline'));
});

test('counts unique focus_end sessions for the Chicago day and debits elapsed capacity including breaks', () => {
  const now = Date.parse('2026-09-03T15:00:00.000Z');
  const journal = [
    { eventId: 'focus-1-first', actionId: 'old', type: 'focus_end', sessionId: 'session-1', durationSeconds: 1_800, createdAt: '2026-09-03T09:00:00-05:00' },
    { eventId: 'focus-1-replay', actionId: 'old', type: 'focus_end', sessionId: 'session-1', durationSeconds: 2_700, createdAt: '2026-09-03T09:45:00-05:00' },
    { eventId: 'focus-2', actionId: 'old', type: 'focus_end', sessionId: 'session-2', durationSeconds: 600, createdAt: '2026-09-03T09:55:00-05:00' },
    { eventId: 'focus-future', actionId: 'old', type: 'focus_end', sessionId: 'session-future', durationSeconds: 600, createdAt: '2026-09-03T10:40:00-05:00' },
    { eventId: 'focus-yesterday', actionId: 'old', type: 'focus_end', sessionId: 'session-old', durationSeconds: 3_600, createdAt: '2026-09-02T23:30:00-05:00' },
  ];
  const result = planDay(brief([action('a', { minutes: 90 }), action('b', { minutes: 45 })]), journal, settings('2026-09-03', {
    availableStart: '09:00', availableEnd: '17:00', studyBudgetMinutes: 120, energy: 'medium',
  }), now);
  assert.equal(result.actuals.focusMinutes, 55);
  assert.deepEqual(result.actuals.countedEventIds, ['focus-1-replay', 'focus-2']);
  assert.ok(result.actuals.ignoredEventIds.includes('focus-1-first'));
  assert.ok(result.actuals.ignoredEventIds.includes('focus-future'));
  assert.ok(!result.actuals.countedEventIds.includes('focus-yesterday'));
  assert.ok(result.capacity.actualFocusMinutes === 55);
  assert.ok(result.capacity.plannedElapsedMinutes <= result.capacity.plannedCapacityMinutes);
  assert.ok(result.capacity.remainingCapacityMinutes >= 0);
  assert.ok(result.blocks.every(block => block.minutes <= 45));
  assert.ok(result.warnings.some(item => item.code === 'actual_focus'));
});

test('deadline tier protects today work before a later higher-score action', () => {
  const today = action('today', {
    score: 1, minutes: 45, target: '2026-09-03T12:00:00-05:00', targetLocal: '2026-09-03 12:00',
  });
  const nextWeek = action('next-week', {
    score: 999, minutes: 45, target: '2026-09-10T12:00:00-05:00', targetLocal: '2026-09-10 12:00',
  });
  const result = planDay(brief([nextWeek, today]), [], settings('2026-09-03', {
    availableStart: '09:00', availableEnd: '11:00', studyBudgetMinutes: 60,
  }), Date.parse('2026-09-03T09:00:00-05:00'));
  assert.deepEqual(result.rankedActionIds, ['today', 'next-week']);
  assert.ok(result.blocks.some(item => item.actionId === 'today'));
  assert.ok(['capacity_exhausted', 'window_exhausted'].includes(result.unscheduled.find(item => item.actionId === 'next-week').reasonCode));
});

test('completion and preparation work with missing, invalid, or date-only deadlines stay visible for verification', () => {
  const missing = action('missing-date', { target: '', targetLocal: '', confidence: 'Missing date', actionType: 'complete' });
  const invalid = action('invalid-date', { target: '2026-02-30T12:00:00-06:00', targetLocal: '2026-02-30 12:00', actionType: 'complete' });
  const dateOnly = action('date-only', { target: '2026-09-03T23:59:00-05:00', targetLocal: '2026-09-03', actionType: 'prepare' });
  const verify = action('verify-date', { target: '', targetLocal: '', actionType: 'verify', confidence: 'Missing date' });
  const result = planDay(brief([missing, invalid, dateOnly, verify]), [], settings('2026-09-03', {
    availableStart: '08:00', availableEnd: '17:00', studyBudgetMinutes: 240,
  }), Date.parse('2026-09-03T13:00:00.000Z'));
  for (const id of ['missing-date', 'invalid-date', 'date-only']) {
    const row = result.unscheduled.find(item => item.actionId === id);
    assert.ok(row, id);
    assert.equal(row.reasonCode, 'deadline_needs_verification');
    assert.equal(row.verificationNeeded, id === 'missing-date');
  }
  assert.ok(result.blocks.some(item => item.actionId === 'verify-date'));
  assert.ok(result.warnings.some(item => item.code === 'deadline_needs_verification'));
});

test('cross-day focus is not charged to today and inconsistent session actions are flagged', () => {
  const now = Date.parse('2026-09-03T15:00:00.000Z');
  const journal = [
    { eventId: 'start-cross', actionId: 'old', type: 'start', sessionId: 'cross', createdAt: '2026-09-02T23:55:00-05:00' },
    { eventId: 'end-cross', actionId: 'old', type: 'focus_end', sessionId: 'cross', durationSeconds: 1_800, createdAt: '2026-09-03T00:20:00-05:00' },
    { eventId: 'start-mismatch', actionId: 'old', type: 'start', sessionId: 'mismatch', createdAt: '2026-09-03T08:00:00-05:00' },
    { eventId: 'end-mismatch', actionId: 'other', type: 'focus_end', sessionId: 'mismatch', durationSeconds: 600, createdAt: '2026-09-03T08:10:00-05:00' },
  ];
  const result = planDay(brief([action('a')]), journal, settings('2026-09-03'), now);
  assert.equal(result.actuals.focusMinutes, 0);
  assert.ok(result.actuals.ignoredEventIds.includes('end-cross'));
  assert.ok(result.actuals.ignoredEventIds.includes('end-mismatch'));
  assert.ok(result.warnings.some(item => item.code === 'actual_focus_boundary'));
  assert.ok(result.warnings.some(item => item.code === 'actual_focus_inconsistent'));
});

test('a conflict-only long task does not create focus overload minutes', () => {
  const conflict = action('conflict-only', {
    minutes: 240, confidence: 'Conflict', target: '2026-09-03T17:00:00-05:00', targetLocal: '2026-09-03 17:00',
  });
  const result = planDay(brief([conflict]), [], settings('2026-09-03', {
    availableStart: '08:00', availableEnd: '17:00', studyBudgetMinutes: 240,
  }), Date.parse('2026-09-03T13:00:00.000Z'));
  assert.equal(result.blocks.length, 0);
  assert.equal(result.capacity.overloadMinutes, 0);
});

test('matching weekday with absent meetings is unknown while explicit empty meetings is known', () => {
  const now = Date.parse('2026-09-03T13:00:00.000Z');
  const absent = planDay(brief([action('absent')], [{ day: 'Thu' }]), [], settings('2026-09-03'), now);
  assert.equal(absent.availability.scheduleKnown, false);
  assert.ok(absent.warnings.some(item => item.code === 'unknown_fixed_schedule'));
  const empty = planDay(brief([action('empty')], [{ day: 'Thu', meetings: [] }]), [], settings('2026-09-03'), now);
  assert.equal(empty.availability.scheduleKnown, true);
  assert.equal(empty.warnings.some(item => item.code === 'unknown_fixed_schedule'), false);
});

test('malformed null actions remain visible instead of throwing', () => {
  const result = planDay(brief([null]), [], settings('2026-09-03'), Date.parse('2026-09-03T13:00:00.000Z'));
  assert.equal(result.blocks.length, 0);
  assert.equal(result.unscheduled[0].reasonCode, 'invalid_action');
});

test('rejects nonexistent Chicago DST local clocks instead of shifting them', () => {
  const now = Date.parse('2026-03-08T07:30:00.000Z');
  assert.throws(() => planDay(brief([action('dst')]), [], validatePlanningSettings({
    date: '2026-03-08', availableStart: '02:30', availableEnd: '04:00', studyBudgetMinutes: 60,
  }, now), now), /does not exist/);
});

test('preserves overload rows and deterministic source-score ordering without resurrecting deadlines projection rows', () => {
  const actions = [
    action('z', { score: 100, minutes: 90 }),
    action('a', { score: 100, minutes: 45 }),
  ];
  const now = Date.parse('2026-09-03T13:00:00.000Z');
  const result = planDay(brief(actions), [], settings('2026-09-03', {
    availableStart: '08:00', availableEnd: '10:00', studyBudgetMinutes: 60, energy: 'medium',
  }), now);
  assert.deepEqual(result.rankedActionIds, ['a', 'z']);
  assert.equal(result.sourceActionCount, 2);
  assert.ok(!result.blocks.some(item => item.actionId === 'context-only'));
  assert.ok(!result.unscheduled.some(item => item.actionId === 'context-only'));
  assert.ok(result.unscheduled.some(item => item.actionId === 'z'));
  assert.ok(result.capacity.overloadMinutes > 0);
  assert.equal(result.capacity.overloadRisk, 'high');
  const sourceIds = new Set([...result.blocks, ...result.unscheduled].map(item => item.actionId));
  assert.deepEqual([...sourceIds].sort(), ['a', 'z']);
});

test('unknown fixed schedule is fail-closed and leaves every action visible', () => {
  const result = planDay(brief([action('a')], [{
    day: 'Thu', travelMode: 'commute', bufferMinutes: 60, leaveBy: 'not-a-clock',
    meetings: [{ id: 'bad', course: 'TEST 101', start: '08:00', end: 'unknown', type: 'lecture' }],
  }]), [], settings('2026-09-03'), Date.parse('2026-09-03T12:00:00.000Z'));
  assert.equal(result.availability.scheduleKnown, false);
  assert.equal(result.capacity.overloadRisk, 'unknown');
  assert.equal(result.blocks.length, 0);
  assert.equal(result.unscheduled[0].reasonCode, 'unknown_fixed_schedule');
  assert.ok(result.warnings.some(item => item.code === 'unknown_fixed_schedule'));
});

test('a window that has already elapsed remains known but cannot produce a future block', () => {
  const now = Date.parse('2026-09-03T18:00:00.000Z'); // 13:00 Chicago, after the selected 08:00–12:00 window.
  const result = planDay(brief([action('a', { minutes: 20 })]), [], settings('2026-09-03', {
    availableStart: '08:00', availableEnd: '12:00', studyBudgetMinutes: 120,
  }), now);
  assert.equal(result.availability.scheduleKnown, true);
  assert.equal(result.capacity.windowMinutes, 0);
  assert.equal(result.capacity.overloadRisk, 'high');
  assert.equal(result.blocks.length, 0);
  assert.ok(['capacity_exhausted', 'deadline_passed'].includes(result.unscheduled[0].reasonCode));
});
