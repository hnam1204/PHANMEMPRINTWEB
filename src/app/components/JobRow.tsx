import { Countdown } from "./Countdown";
import { StatusBadge } from "./StatusBadge";
import type { ReactNode } from "react";
import type { Job } from "../types";
import { formatBytes, formatTime } from "../types";

export function JobRow({ job, actions }: { job: Job; actions?: ReactNode }) {
  return (
    <article className="job-row">
      <div className="job-main">
        <strong className="job-name">{job.fileName}</strong>
        <span className="job-meta">{job.hostName} · {formatTime(job.createdAt)} · {formatBytes(job.sizeBytes)}</span>
      </div>
      <div className="job-details">{job.copies} bản · {job.paperSize} · {job.orientation === "PORTRAIT" ? "Dọc" : "Ngang"} · {job.colorMode === "MONO" ? "Đen trắng" : "Màu"}</div>
      <div className="job-state">
        <StatusBadge status={job.status} />
        {job.status !== "COMPLETED" && job.status !== "CANCELLED" && job.status !== "EXPIRED" && <Countdown expiresAt={job.expiresAt} />}
      </div>
      {actions && <div className="job-actions">{actions}</div>}
    </article>
  );
}
