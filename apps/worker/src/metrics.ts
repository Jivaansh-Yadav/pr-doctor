/**
 * Optional Analytics Engine sink. A review must never fail because telemetry did, so every call is
 * guarded; when the binding is absent (local dev, tests, self-hosted) nothing happens.
 */

export interface AnalyticsSink {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

export interface ReviewEvent {
  owner: string;
  repo: string;
  pullNumber: number;
  outcome: "completed" | "failed" | "aborted";
  conclusion: string;
  score: number;
  findings: number;
  durationMs: number;
}

export function recordReview(sink: AnalyticsSink | undefined, event: ReviewEvent): void {
  if (!sink) return;
  try {
    sink.writeDataPoint({
      indexes: [event.repo],
      blobs: [event.owner, event.repo, event.outcome, event.conclusion],
      doubles: [event.pullNumber, event.score, event.findings, event.durationMs],
    });
  } catch {
    // Telemetry is best effort.
  }
}
