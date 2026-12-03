/**
 * The review pipeline. One function assembles findings, one publishes them. Every step degrades:
 * an OSV outage adds a note, a failed review comment still leaves a check run, a storage failure is
 * logged but never fails the review.
 */

import {
  CONFIG_PATH,
  aiAnalyzer,
  conclusion as decideConclusion,
  defaultConfig,
  dependenciesAnalyzer,
  parseConfig,
  renderErrorSummary,
  renderReviewBody,
  renderSummary,
  runAnalyzers,
  score as scoreFindings,
  secretsAnalyzer,
  supabaseAnalyzer,
  toAnnotations,
  toReviewComments,
  type Analyzer,
  type AnalyzerContext,
  type Config,
  type DiffFile,
  type Finding,
  type LlmClient,
  type OsvClient,
  type ReviewStats,
} from "@prdoctor/core";
import {
  completeCheck,
  getFileAtRef,
  getPullRequest,
  listPullFiles,
  publishCheck,
  publishReview,
  startCheck,
  type GhClient,
  type PullSummary,
} from "@prdoctor/github";
import type { ReviewJob } from "./jobs.js";
import type { Conclusion, Store, StoredFinding } from "./store.js";
import { errorMessage, log } from "./log.js";
import { recordReview, type AnalyticsSink } from "./metrics.js";

export interface ReviewDeps {
  client: GhClient;
  store: Store;
  llm?: LlmClient;
  osv?: OsvClient;
  analytics?: AnalyticsSink;
  now?: () => number;
}

export interface Collection {
  pull: PullSummary;
  config: Config;
  files: DiffFile[];
  findings: Finding[];
  notes: string[];
  stats: ReviewStats;
}

const ANALYZERS: Analyzer[] = [secretsAnalyzer, supabaseAnalyzer, dependenciesAnalyzer, aiAnalyzer];

/** Analyze the current head. Shared by the review and by `/prdoctor explain`. */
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

  const { files, notes: fileNotes } = await listPullFiles(deps.client, ref);

  // Configuration always comes from the base ref, never from the pull request's own branch.
  const configText = await getFileAtRef(deps.client, {
    owner: job.owner,
    repo: job.repo,
    path: CONFIG_PATH,
    ref: pull.baseRef,
  });
  const parsed = configText === null ? { config: defaultConfig(), warnings: [] } : parseConfig(configText);

  const ignores = await deps.store.listIgnores(job.repositoryId).catch(() => [] as string[]);

  const context: AnalyzerContext = {
    files,
    config: parsed.config,
    ignores: new Set(ignores),
    ...(deps.llm ? { llm: deps.llm } : {}),
    ...(deps.osv ? { osv: deps.osv } : {}),
  };

  const { findings, notes: runNotes } = await runAnalyzers(context, ANALYZERS);
  const notes = [...parsed.warnings, ...fileNotes, ...runNotes];
  const stats: ReviewStats = { filesReviewed: files.length, filesTotal: files.length, notes };

  return { pull, config: parsed.config, files, findings, notes, stats };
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
  if (count === 0) return "PR Doctor passed";
  const plural = count === 1 ? "issue" : "issues";
  return verdict === "failure" ? `PR Doctor blocked this pull request: ${count} ${plural}` : `PR Doctor found ${count} ${plural}`;
}

function metadata(findings: readonly Finding[]): StoredFinding[] {
  // Metadata only: never the line text, never a diff.
  return findings.map((finding) => ({
    id: finding.id,
    rule: finding.rule,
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
    if (fetched === null) throw new Error("the pull request could not be read (deleted or no access)");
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
    log("error", "review aborted before start", { repo: `${job.owner}/${job.repo}`, pr: job.pullNumber, error: message });
    return { ok: false, score: 0, conclusion: "neutral", findings: 0, checkRunId: null, notes: [message] };
  }

  try {
    const collection = await collectFindings(deps, job, { pull });
    const value = scoreFindings(collection.findings);
    const verdict = decideConclusion(collection.findings, collection.config.failOn);

    const summary = renderSummary({
      score: value,
      findings: collection.findings,
      notes: collection.notes,
      failOn: collection.config.failOn,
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
      log("warn", "review comments failed", { repo: `${job.owner}/${job.repo}`, pr: job.pullNumber });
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
    log("error", "review failed", { repo: `${job.owner}/${job.repo}`, pr: job.pullNumber, error: message });

    try {
      if (checkRunId !== null) {
        await completeCheck(deps.client, {
          ...ref,
          checkRunId,
          conclusion: "neutral",
          title: "PR Doctor could not finish",
          summary: renderErrorSummary(message),
        });
      } else {
        await publishCheck(deps.client, {
          ...ref,
          headSha: pull.headSha,
          conclusion: "neutral",
          title: "PR Doctor could not finish",
          summary: renderErrorSummary(message),
          annotations: [],
        });
      }
    } catch (publishError) {
      log("error", "could not report the failure", { error: errorMessage(publishError) });
    }

    return { ok: false, score: 0, conclusion: "neutral", findings: 0, checkRunId, notes: [message] };
  }
}

function countOf(findings: readonly Finding[]): Record<Finding["severity"], number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/** `/prdoctor explain <id>`: re-derive the finding from the current head so it is never stale. */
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
      "It may already be fixed, suppressed with `/prdoctor ignore`, or dropped by `ignoreRules` in `.prdoctor.yml`.",
    ].join("\n");
  }

  const parts = [
    `**${finding.severity.toUpperCase()}** · \`${finding.rule}\` at \`${finding.file}:${finding.line}\``,
    "",
    `### ${finding.title}`,
    "",
    finding.explanation,
  ];

  if (finding.fix) {
    parts.push("", "Suggested replacement for that line:", "", "```suggestion", finding.fix.replacement.replace(/\n/g, " "), "```");
  }

  parts.push("", `<sub>Finding \`${finding.id}\` · ignored ids are not reported again</sub>`);
  return parts.join("\n");
}
