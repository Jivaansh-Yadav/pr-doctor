/**
 * The review pipeline. One function assembles findings, one publishes them. Every step degrades:
 * an OSV outage adds a note, a failed review comment still leaves a check run, a storage failure is
 * logged but never fails the review.
 */

import {
  failOnFor,
  fixReplacement,
  loadConfig,
  parseBaselineOrNull,
  renderErrorSummary,
  renderReviewBody,
  renderSummary,
  runPass,
  toAnnotations,
  toReviewComments,
  type Config,
  type DiffFile,
  type Finding,
  type LlmClient,
  type OsvClient,
  type RegistryClient,
  type ReviewStats,
} from "@repo-doctor/core";
import { RULES } from "@repo-doctor/rules";
import {
  completeCheck,
  createDiffView,
  getFileAtRef,
  getPullRequest,
  publishCheck,
  publishReview,
  startCheck,
  type GhClient,
  type PullSummary,
} from "@repo-doctor/github";
import type { ReviewJob } from "./jobs.js";
import type { Conclusion, Store, StoredFinding } from "./store.js";
import { errorMessage, log } from "./log.js";
import { recordReview, type AnalyticsSink } from "./metrics.js";

export interface ReviewDeps {
  client: GhClient;
  store: Store;
  llm?: LlmClient;
  osv?: OsvClient;
  registry?: RegistryClient;
  analytics?: AnalyticsSink;
  now?: () => number;
}

export interface Collection {
  pull: PullSummary;
  config: Config;
  files: DiffFile[];
  findings: Finding[];
  /** Score and conclusion as the engine computed them: one place decides a pass. */
  score: number;
  conclusion: Conclusion;
  notes: string[];
  stats: ReviewStats;
}

/** Analyze the current head. Shared by the review and by `/repodoctor explain`. */
export async function collectFindings(
  deps: ReviewDeps,
  job: ReviewJob,
  options: { pull?: PullSummary } = {},
): Promise<Collection> {
  const ref = { owner: job.owner, repo: job.repo, pullNumber: job.pullNumber };
  const pull = options.pull ?? (await getPullRequest(deps.client, ref));
  if (pull === null) {
    throw new Error(`pull request ${job.owner}/${job.repo}#${job.pullNumber} could not be read`);
  }

  // One view answers every rule. Whole-file reads are enabled so a rule that needs surrounding
  // context can ask for it, and the view caches what it fetched.
  const diffView = await createDiffView(deps.client, {
    owner: job.owner,
    repo: job.repo,
    ref: pull.headSha,
    pullNumber: job.pullNumber,
    readFiles: true,
  });
  const files = diffView.files;
  const fileNotes = diffView.notes;

  // Configuration always comes from the base ref, never from the pull request's own branch.
  const parsed = await loadConfig((path) =>
    getFileAtRef(deps.client, { owner: job.owner, repo: job.repo, path, ref: pull.baseRef }),
  );

  const suppressed = await deps.store.listIgnores(job.repositoryId).catch(() => [] as string[]);

  // The baseline lives in the base ref too: a pull request cannot excuse its own findings by
  // editing the baseline in the same change (invariant 6, the same reason the config is read there).
  const baselineNotes: string[] = [];
  let baseline = null;
  try {
    const text = await getFileAtRef(deps.client, {
      owner: job.owner,
      repo: job.repo,
      path: parsed.config.baseline,
      ref: pull.baseRef,
    });
    baseline = parseBaselineOrNull(text);
  } catch (error) {
    baselineNotes.push(`\`${parsed.config.baseline}\` could not be read: ${errorMessage(error)}`);
  }

  const run = await runPass({
    pass: "pr",
    view: diffView.view,
    config: parsed.config,
    rules: RULES,
    suppressed: new Set(suppressed),
    baseline,
    clients: {
      ...(deps.llm ? { llm: deps.llm } : {}),
      ...(deps.osv ? { osv: deps.osv } : {}),
      ...(deps.registry ? { registry: deps.registry } : {}),
    },
  });

  const notes = [...parsed.warnings, ...fileNotes, ...baselineNotes, ...run.notes];
  const stats: ReviewStats = { filesReviewed: files.length, filesTotal: files.length, notes };

  return {
    pull,
    config: parsed.config,
    files,
    // A pull request reports what is new. A baselined finding still exists, and the note says how
    // many there are, but it is not this change's problem.
    findings: run.fresh,
    score: run.score,
    conclusion: run.conclusion,
    notes,
    stats,
  };
}

export interface ReviewOutcome {
  ok: boolean;
  score: number;
  conclusion: Conclusion;
  findings: number;
  checkRunId: number | null;
  notes: string[];
}

function checkTitle(verdict: Conclusion, count: number): string {
  if (count === 0) return "repo-doctor passed";
  const plural = count === 1 ? "issue" : "issues";
  return verdict === "failure"
    ? `repo-doctor blocked this pull request: ${count} ${plural}`
    : `repo-doctor found ${count} ${plural}`;
}

function metadata(findings: readonly Finding[]): StoredFinding[] {
  // Metadata only: never the line text, never a diff.
  return findings.map((finding) => ({
    id: finding.id,
    rule: finding.ruleId,
    severity: finding.severity,
    path: finding.file,
    line: finding.line,
    title: finding.title,
  }));
}

export async function reviewPullRequest(deps: ReviewDeps, job: ReviewJob): Promise<ReviewOutcome> {
  const started = Date.now();
  const ref = { owner: job.owner, repo: job.repo, pullNumber: job.pullNumber };
  let checkRunId: number | null = null;
  let pull: PullSummary;

  try {
    const fetched = await getPullRequest(deps.client, ref);
    if (fetched === null)
      throw new Error("the pull request could not be read (deleted or no access)");
    pull = fetched;

    // Show that the review started before doing the expensive work.
    checkRunId = await startCheck(deps.client, { ...ref, headSha: pull.headSha }).catch(() => null);
  } catch (error) {
    const message = errorMessage(error);
    recordReview(deps.analytics, {
      owner: job.owner,
      repo: job.repo,
      pullNumber: job.pullNumber,
      outcome: "aborted",
      conclusion: "neutral",
      score: 0,
      findings: 0,
      durationMs: Date.now() - started,
    });
    log("error", "review aborted before start", {
      repo: `${job.owner}/${job.repo}`,
      pr: job.pullNumber,
      error: message,
    });
    return {
      ok: false,
      score: 0,
      conclusion: "neutral",
      findings: 0,
      checkRunId: null,
      notes: [message],
    };
  }

  try {
    const collection = await collectFindings(deps, job, { pull });
    const value = collection.score;
    const gate = failOnFor(collection.config, "pr");
    const verdict = collection.conclusion;

    const summary = renderSummary({
      score: value,
      findings: collection.findings,
      notes: collection.notes,
      failOn: gate,
      conclusion: verdict,
      stats: collection.stats,
    });

    await publishCheck(deps.client, {
      ...ref,
      headSha: pull.headSha,
      conclusion: verdict,
      title: checkTitle(verdict, collection.findings.length),
      summary,
      annotations: toAnnotations(collection.findings),
    });

    try {
      const review = await publishReview(deps.client, {
        ...ref,
        commitId: pull.headSha,
        body: renderReviewBody({
          score: value,
          conclusion: verdict,
          findings: collection.findings,
          notes: collection.notes,
        }),
        comments: toReviewComments(collection.findings),
        files: collection.files,
      });
      collection.notes.push(...review.notes);
    } catch (error) {
      // The check run already carries the result; a comment failure must not undo the review.
      collection.notes.push(`Review comments could not be posted: ${errorMessage(error)}`);
      log("warn", "review comments failed", {
        repo: `${job.owner}/${job.repo}`,
        pr: job.pullNumber,
      });
    }

    try {
      await deps.store.upsertRepository({
        id: job.repositoryId,
        owner: job.owner,
        name: job.repo,
        fullName: `${job.owner}/${job.repo}`,
        installationId: job.installationId,
        isPrivate: false,
        isPublic: false,
      });
      await deps.store.saveReview({
        repositoryId: job.repositoryId,
        installationId: job.installationId,
        owner: job.owner,
        repo: job.repo,
        pullNumber: job.pullNumber,
        headSha: pull.headSha,
        pass: "pr",
        ref: `refs/pull/${job.pullNumber}/head`,
        commitSha: pull.headSha,
        agentAuthored: false,
        score: value,
        conclusion: verdict,
        counts: countOf(collection.findings),
        findings: metadata(collection.findings),
        createdAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
      });
    } catch (error) {
      log("warn", "review metadata was not stored", { error: errorMessage(error) });
    }

    recordReview(deps.analytics, {
      owner: job.owner,
      repo: job.repo,
      pullNumber: job.pullNumber,
      outcome: "completed",
      conclusion: verdict,
      score: value,
      findings: collection.findings.length,
      durationMs: Date.now() - started,
    });

    log("info", "review completed", {
      repo: `${job.owner}/${job.repo}`,
      pr: job.pullNumber,
      score: value,
      conclusion: verdict,
      findings: collection.findings.length,
      durationMs: Date.now() - started,
    });

    return {
      ok: true,
      score: value,
      conclusion: verdict,
      findings: collection.findings.length,
      checkRunId,
      notes: collection.notes,
    };
  } catch (error) {
    const message = errorMessage(error);
    recordReview(deps.analytics, {
      owner: job.owner,
      repo: job.repo,
      pullNumber: job.pullNumber,
      outcome: "failed",
      conclusion: "neutral",
      score: 0,
      findings: 0,
      durationMs: Date.now() - started,
    });
    log("error", "review failed", {
      repo: `${job.owner}/${job.repo}`,
      pr: job.pullNumber,
      error: message,
    });

    try {
      if (checkRunId !== null) {
        await completeCheck(deps.client, {
          ...ref,
          checkRunId,
          conclusion: "neutral",
          title: "repo-doctor could not finish",
          summary: renderErrorSummary(message),
        });
      } else {
        await publishCheck(deps.client, {
          ...ref,
          headSha: pull.headSha,
          conclusion: "neutral",
          title: "repo-doctor could not finish",
          summary: renderErrorSummary(message),
          annotations: [],
        });
      }
    } catch (publishError) {
      log("error", "could not report the failure", { error: errorMessage(publishError) });
    }

    return {
      ok: false,
      score: 0,
      conclusion: "neutral",
      findings: 0,
      checkRunId,
      notes: [message],
    };
  }
}

function countOf(findings: readonly Finding[]): Record<Finding["severity"], number> {
  const counts: Record<Finding["severity"], number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/** `/repodoctor explain <id>`: re-derive the finding from the current head so it is never stale. */
export async function explainFinding(
  deps: ReviewDeps,
  job: ReviewJob,
  findingId: string,
): Promise<string> {
  const collection = await collectFindings(deps, job);
  const finding = collection.findings.find((candidate) => candidate.id === findingId);

  if (finding === undefined) {
    return [
      `No finding with id \`${findingId}\` on the current head of this pull request.`,
      "",
      "It may already be fixed, suppressed with `/repo-doctor ignore`, or dropped by `ignore.rules` in `.repo-doctor.yml`.",
    ].join("\n");
  }

  const parts = [
    `**${finding.severity.toUpperCase()}** · \`${finding.ruleId}\` at \`${finding.file}:${finding.line}\``,
    "",
    `### ${finding.title}`,
    "",
    finding.why,
  ];

  const replacement = fixReplacement(finding);
  if (replacement !== undefined) {
    parts.push(
      "",
      "Suggested replacement for that line:",
      "",
      "```suggestion",
      replacement.replace(/\n/g, " "),
      "```",
    );
  }

  parts.push("", `<sub>Finding \`${finding.id}\` · ignored ids are not reported again</sub>`);
  return parts.join("\n");
}
