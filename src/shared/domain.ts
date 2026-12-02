export const JOB_STATUSES = [
  "QUEUED",
  "CLAIMED",
  "PRINTING",
  "UNCERTAIN",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "EXPIRED",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

const transitions: Record<JobStatus, readonly JobStatus[]> = {
  QUEUED: ["CLAIMED", "CANCELLED", "EXPIRED"],
  CLAIMED: ["PRINTING", "QUEUED", "FAILED", "EXPIRED"],
  PRINTING: ["COMPLETED", "FAILED", "UNCERTAIN", "EXPIRED"],
  UNCERTAIN: ["COMPLETED", "FAILED", "EXPIRED"],
  COMPLETED: [],
  FAILED: ["EXPIRED"],
  CANCELLED: [],
  EXPIRED: [],
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return transitions[from].includes(to);
}

export function allowedTransitions(from: JobStatus): readonly JobStatus[] {
  return transitions[from];
}

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === "string" && JOB_STATUSES.includes(value as JobStatus);
}

export function isTerminalStatus(status: JobStatus): boolean {
  return status === "COMPLETED" || status === "CANCELLED" || status === "EXPIRED";
}
