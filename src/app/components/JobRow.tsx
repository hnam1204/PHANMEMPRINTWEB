import { Countdown } from "./Countdown";
import { StatusBadge } from "./StatusBadge";
import type { ReactNode } from "react";
import { formatBytes, formatPrintSummary, formatTime, type Job } from "../types";

export function JobRow({ job, actions }: { job: Job; actions?: ReactNode }) {
  return (
    <article className={`job-row job-row--${job.status.toLowerCase()}`}>
      <div className="job-main">
        <strong className="job-name">{job.fileName}</strong>
        <span className="job-meta">{job.hostName} · {formatTime(job.createdAt)} · {formatBytes(job.sizeBytes)}</span>
      </div>
      <div className="job-details">{formatPrintSummary(job)}</div>
      <div className="job-state">
        <StatusBadge status={job.status} />
        {job.status !== "COMPLETED" && job.status !== "CANCELLED" && job.status !== "EXPIRED" && <Countdown expiresAt={job.expiresAt} />}
      </div>
      {actions && <div className="job-actions">{actions}</div>}
    </article>
  );
}
