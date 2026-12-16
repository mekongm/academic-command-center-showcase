export type EvidenceConfidence = 'Verified' | 'Provisional' | 'Conflict' | 'Missing' | string;

export type AcademicAction = {
  id: string;
  course: string;
  title: string;
  target: string;
  targetLocal: string;
  priority: string;
  state: string;
  actionType: string;
  why: string;
  confidence: EvidenceConfidence;
  score: number;
  suggestedMinutes: number;
  evidenceUrl?: string;
};

export type Exam = {
  id: string;
  course: string;
  title: string;
  target: string;
  status: string;
  tone: string;
};

export type Course = {
  code: string;
  name: string;
  tone: string;
  meetingPattern: string;
  location: string;
  actionCount: number;
  assessmentCount: number;
};

export type WeekCell = {
  date: string;
  day: string;
  dayNumber: string;
  load: number;
  actionCount: number;
};

export type Meeting = {
  id: string;
  course: string;
  start: string;
  end: string;
  location: string;
  type: string;
  attendance: string;
};

export type DayPlan = {
  day: string;
  origin: string;
  travelMode: string;
  bufferMinutes: number;
  leaveBy: string;
  firstStart: string;
  lastEnd: string;
  overnightAfter: boolean;
  meetings: Meeting[];
};

export type BrainNode = {
  id: string;
  label: string;
  kind: string;
  course: string | null;
  tone: string;
  status: string;
  detail: string;
  metric: number;
  degree: number;
};

export type BrainEdge = { id: string; source: string; target: string; relation: string };

export type AcademicBrief = {
  schemaVersion: string;
  generatedAt: string;
  snapshotDate: string;
  timeZone: string;
  engineVersion: string;
  focus: AcademicAction;
  actions: AcademicAction[];
  deadlines: AcademicAction[];
  exams: Exam[];
  courses: Course[];
  week: WeekCell[];
  risks: {
    conflicts: number;
    provisional: number;
    missing: number;
    reviewQueue: number;
    verificationActions: number;
  };
  anki: {
    draftNotes: number;
    readyNotes: number;
    importedNotes: number;
    reviewsDue: number;
    trueRetention: number | null;
    coverage: { mapped: number; total: number; percent: number };
  };
  sourceCount: number;
  dayPlans: DayPlan[];
  graph: { semantics: string; nodes: BrainNode[]; edges: BrainEdge[] };
};

