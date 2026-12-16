/**
 * Events recorded by the desktop client are self reports.  They are deliberately
 * separate from Canvas state and never amend an academic source claim.
 */
export type LocalEventType = 'start' | 'done' | 'blocked' | 'defer' | 'restore' | 'focus_end';

export type LocalEventInput = {
  eventId: string;
  actionId: string;
  type: LocalEventType;
  sessionId?: string;
  durationSeconds?: number;
};

export type LocalEvent = LocalEventInput & {
  createdAt: string;
};
