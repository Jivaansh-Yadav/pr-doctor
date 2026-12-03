/**
 * The commit pass: one push, one score.
 *
 * A push is analyzed as a single diff (`before...after`), so the score describes the change the push
 * made rather than the sum of its commits. The per-commit diffs are fetched only to answer "which
 * commit introduced this line?" — attribution — and are capped, because twenty commits in one push
 * is already unusual and a hundred would be a hundred requests.
 *
 * Four things can make the result wrong, and each is handled before publishing:
 *
 * - a newer push replaced the ref while this one ran  → nothing is published,
 * - the same sha was already scored by a previous delivery → the stored row is returned instead,
 * - config was read from a ref the push could edit → config comes from `before` and nowhere else,
 * - a finding is real but was already known → the baseline keeps it out of the conclusion.
 */

import {
  agentSummary,
  attributeFindings,
  conclusion as conclusionFor,
  countBySeverity,
  detectAgent,
  failOnFor,
  loadConfig,
  parseBaselineOrNull,
  renderCommitComment,
  renderCriticalIssue,
  renderErrorSummary,
  renderSummary,
  runPass,
  score as scoreOf,
  toAnnotations,
  type Baseline,
  type CommitDiff,
  type Config,
  type DiffFile,
  type Finding,
  type ParsedConfig,
} from "@repo-doctor/core";
import { RULES } from "@repo-doctor/rules";
import {
  CHECK_NAMES,
  completeCheck,
  createCommitComment,
  createDiffView,
  createIssue,
  getCommitDetail,
  getCompare,
  getFileAtRef,
  getRefSha,
  listIssuesByLabel,
  publishCheck,
  startCheck,
  updateIssue,
  type CommitSummary,
} from "@repo-doctor/github";
import type { PushJob } from "./jobs.js";
import { errorMessage, log } from "./log.js";
import { recordReview } from "./metrics.js";
import type { ReviewDeps } from "./review.js";
import type { Conclusion } from "./store.js";

const ISSUE_LABEL = "repo-doctor";
/** A push that touches more critical findings than this gets one issue, not one comment each. */
const MAX_COMMIT_COMMENTS = 10;

export interface CommitOutcome {
  ok: boolean;
  /** Set when the pass deliberately did nothing: a duplicate delivery, or a superseded head. */
  skipped: "duplicate" | "superseded" | null;
  score: number;
  conclusion: Conclusion;
  findings: number;
  checkRunId: number | null;
  notes: string[];
}

interface Collected {
  config: ParsedConfig;
  files: DiffFile[];
  commitDiffs: CommitDiff[];
  commits: CommitSummary[];
  findings: Finding[];
  score: number;
  conclusion: Conclusion;
  agentAuthored: boolean;
  notes: string[];
}

function emptyOutcome(skipped: CommitOutcome["skipped"], notes: string[]): CommitOutcome {
  return { ok: true, skipped, score: 0, conclusion: "success", findings: 0, checkRunId: null, notes };
}

/** Which ref the *previous* state of the branch can be read from. Never the pushed ref. */
async function readConfigFor(
  deps: ReviewDeps,
  job: PushJob,
): Promise<{ parsed: ParsedConfig; ref: string | null; notes: string[] }> {
  const read = async (ref: string, path: string) =>
    getFileAtRef(deps.client, { owner: job.owner, repo: job.repo, path, ref });

  if (job.before !== null) {
    const parsed = await loadConfig((path) => read(job.before as string, path));
    return { parsed, ref: job.before, notes: [] };
  }

  // A new branch has no previous commit. The default branch is the next best thing: it is a ref this
  // push could not have edited, so a branch cannot be born with its own rules.
  if (job.defaultBranch !== null) {
    const parsed = await loadConfig((path) => read(job.defaultBranch as string, path));
    return {
      parsed,
      ref: job.defaultBranch,
      notes: [`New branch: \`.repo-doctor.yml\` was read from \`${job.defaultBranch}\`, not from the branch itself.`],
    };
  }

  return {
    parsed: await loadConfig(async () => null),
    ref: null,
    notes: ["New branch and no default branch was reported: the default configuration was used."],
  };
}

/** Union of per-commit diffs, newest entry per path. Used when there is no `before` to compare to. */
function mergeCommitFiles(diffs: readonly CommitDiff[]): DiffFile[] {
  const byPath = new Map<string, DiffFile>();

  for (const diff of diffs) {
    for (const file of diff.files) {
      const previous = byPath.get(file.path);
      if (previous === undefined) {
        byPath.set(file.path, { ...file, additions: [...file.additions] });
        continue;
      }
      // Later commits win: their patch is the current shape of the file, and their additions are
      // the lines a rule should see on top of what came before.
      const additions = new Map(previous.additions.map((line) => [line.line, line]));
      for (const line of file.additions) additions.set(line.line, line);
      byPath.set(file.path, {
        path: file.path,
        status: previous.status === "added" ? "added" : file.status,
        additions: [...additions.values()].sort((a, b) => a.line - b.line),
        ...(file.patch === undefined ? {} : { patch: file.patch }),
      });
    }
  }

  return [...byPath.values()];
}

async function collect(deps: ReviewDeps, job: PushJob): Promise<Collected> {
  const notes: string[] = [];
  const { parsed, ref: configRef, notes: configNotes } = await readConfigFor(deps, job);
  notes.push(...configNotes, ...parsed.warnings);

  if (job.forced) {
    notes.push(
      "This push rewrote history (`forced`). Findings are attributed to the commits that exist after the rewrite.",
    );
  }
  if (job.omittedCommits > 0) {
    notes.push(
      `Only the last ${job.commits.length} of ${job.commits.length + job.omittedCommits} commits were analyzed ` +
        "individually; the earlier ones are covered by the aggregate diff.",
    );
  }

  // Per-commit diffs: attribution now, and the whole diff for a branch that has no previous commit.
  const commitDiffs: CommitDiff[] = [];
  const commits: CommitSummary[] = [];
  for (const commit of job.commits) {
    try {
      const detail = await getCommitDetail(deps.client, {
        owner: job.owner,
        repo: job.repo,
        sha: commit.id,
      });
      commitDiffs.push({ sha: commit.id, files: detail.files });
      commits.push(detail.commit);
      notes.push(...detail.notes);
    } catch (error) {
      notes.push(`Commit \`${commit.id.slice(0, 7)}\` could not be read: ${errorMessage(error)}`);
    }
  }

  // A new branch has no `before`, but its oldest analyzed commit usually has a parent: that parent is
  // the commit the branch started from, and comparing against it gives the branch's real diff —
  // including the files it removed again before the first push went out. Only a branch that starts
  // at a root commit has nothing to compare against, and then the commits themselves are the diff.
  const parentOfOldest = job.before === null ? commits[0]?.parents[0] : undefined;
  const compareBase = job.before ?? parentOfOldest ?? null;

  let files: DiffFile[];
  if (compareBase === null) {
    files = mergeCommitFiles(commitDiffs);
    if (files.length === 0) notes.push("The new branch had no readable file changes.");
    else notes.push("The branch starts at a root commit: the diff is built from the pushed commits themselves.");
  } else {
    const compared = await getCompare(deps.client, {
      owner: job.owner,
      repo: job.repo,
      before: compareBase,
      after: job.after,
    });
    files = compared.files;
    notes.push(...compared.notes);
    if (job.before === null) {
      notes.push(
        `New branch: the diff is the branch against \`${compareBase.slice(0, 7)}\`, the commit it started from.`,
      );
    }
    if (files.length === 0 && commitDiffs.length > 0) {
      // The compare can come back empty after a rewrite, or when GitHub refuses the range. The
      // commits are still readable, so the pass scores those rather than reporting a clean push.
      files = mergeCommitFiles(commitDiffs);
      notes.push("The compared range could not be read; the analyzed commits were used as the diff.");
    }
  }

  const diffView = await createDiffView(deps.client, {
    owner: job.owner,
    repo: job.repo,
    ref: job.after,
    files,
    readFiles: true,
  });
  notes.push(...diffView.notes);

  const head = job.commits[job.commits.length - 1];
  const agent = detectAgent(
    {
      branch: job.branch,
      author: head?.author ?? null,
      committer: head?.committer ?? null,
      message: job.commits.map((commit) => commit.message).join("\n\n"),
    },
    parsed.config.agents.detect,
  );
  if (agent.agentAuthored) {
    const summary = agentSummary(agent);
    notes.push(`Agent-authored: ${summary === null ? "yes" : summary.replace(/^agent-authored commit \(/, "").replace(/\)$/, "")}.`);
    for (const reason of agent.reasons.slice(1)) notes.push(`Also detected: ${reason}.`);
  }

  let baseline: Baseline | null = null;
  if (configRef !== null) {
    try {
      const text = await getFileAtRef(deps.client, {
        owner: job.owner,
        repo: job.repo,
        path: parsed.config.baseline,
        ref: configRef,
      });
      baseline = parseBaselineOrNull(text);
    } catch (error) {
      notes.push(`\`${parsed.config.baseline}\` could not be read: ${errorMessage(error)}`);
    }
  }

  const suppressed = await deps.store.listIgnores(job.repositoryId).catch(() => [] as string[]);

  const run = await runPass({
    pass: "commit",
    view: diffView.view,
    config: parsed.config,
    rules: RULES,
    agentAuthored: agent.agentAuthored,
    baseline,
    suppressed: new Set(suppressed),
    ...(deps.llm ? { clients: { llm: deps.llm } } : {}),
    ...(deps.osv ? { clients: { osv: deps.osv } } : {}),
  });
  notes.push(...run.notes);

  const findings = attributeFindings(run.fresh, commitDiffs);

  return {
    config: parsed,
    files,
    commitDiffs,
    commits,
    findings,
    // The engine decided the score and the gate over the findings it collected, including the
    // low-confidence ones it keeps for the agent profile but leaves out of the conclusion.
    // Re-scoring here would quietly turn those into blockers, so its numbers are the ones published.
    score: run.score,
    conclusion: run.conclusion,
    agentAuthored: agent.agentAuthored,
    notes,
  };
}

function checkTitle(verdict: Conclusion, count: number, branch: string): string {
  if (count === 0) return `repo-doctor passed on ${branch}`;
  const plural = count === 1 ? "issue" : "issues";
  return verdict === "failure"
    ? `repo-doctor blocked this push to ${branch}: ${count} ${plural}`
    : `repo-doctor found ${count} ${plural} on ${branch}`;
}

/** A commit's own check: blocking when one of its findings reaches the configured gate. */
function commitConclusion(findings: readonly Finding[], config: Config): Conclusion {
  return conclusionFor(findings, failOnFor(config, "commit"));
}

/**
 * Critical findings on the default branch get a commit comment on the commit that introduced them,
 * and one repository issue listing all of them. Both are deduped, the issue by fingerprint.
 */
async function reportCriticals(
  deps: ReviewDeps,
  job: PushJob,
  collected: Collected,
): Promise<string[]> {
  const notes: string[] = [];
  if (job.defaultBranch === null || job.branch !== job.defaultBranch) return notes;

  const criticals = collected.findings.filter((finding) => finding.severity === "critical");
  if (criticals.length === 0) return notes;

  if (collected.config.config.passes.commit.criticalCommitComment) {
    for (const finding of criticals.slice(0, MAX_COMMIT_COMMENTS)) {
      const sha = finding.introducedIn ?? job.after;
      try {
        await createCommitComment(deps.client, {
          owner: job.owner,
          repo: job.repo,
          commitSha: sha,
          body: renderCommitComment({
            finding,
            branch: job.branch,
            score: collected.score,
            introducedIn: sha,
          }),
        });
      } catch (error) {
        notes.push(`A comment on commit \`${sha.slice(0, 7)}\` could not be posted: ${errorMessage(error)}`);
      }
    }
    if (criticals.length > MAX_COMMIT_COMMENTS) {
      notes.push(`Only the first ${MAX_COMMIT_COMMENTS} critical findings got a commit comment.`);
    }
  }

  if (!collected.config.config.passes.commit.criticalIssue) return notes;

  const title = `Critical finding on ${job.branch}`;
  try {
    const open = await listIssuesByLabel(deps.client, { owner: job.owner, repo: job.repo, label: ISSUE_LABEL });
    const existing = open.find((issue) => issue.title === title);
    const known = existing === undefined ? [] : criticals.filter((finding) => existing.body.includes(finding.id));
    const fresh = criticals.filter((finding) => !known.includes(finding));

    if (existing === undefined) {
      const body = renderCriticalIssue({ branch: job.branch, ref: job.after, findings: criticals });
      await createIssue(deps.client, { owner: job.owner, repo: job.repo, title, body, labels: [ISSUE_LABEL] });
    } else if (fresh.length > 0) {
      // Re-render from the findings already listed in the body plus the new ones, so the issue stays
      // a single list rather than growing duplicate sections.
      const body = renderCriticalIssue({
        branch: job.branch,
        ref: job.after,
        findings: [...criticals.filter((finding) => existing.body.includes(finding.id)), ...fresh],
      });
      await updateIssue(deps.client, { owner: job.owner, repo: job.repo, issueNumber: existing.number, body });
    }
  } catch (error) {
    notes.push(`The critical-findings issue could not be updated: ${errorMessage(error)}`);
  }

  return notes;
}

async function publishPerCommitChecks(
  deps: ReviewDeps,
  job: PushJob,
  collected: Collected,
): Promise<string[]> {
  const notes: string[] = [];
  for (const commit of job.commits) {
    const own = collected.findings.filter((finding) => finding.introducedIn === commit.id);
    try {
      await publishCheck(deps.client, {
        owner: job.owner,
        repo: job.repo,
        headSha: commit.id,
        name: CHECK_NAMES.commit,
        conclusion: commitConclusion(own, collected.config.config),
        title: own.length === 0 ? "repo-doctor passed on this commit" : `repo-doctor found ${own.length} on this commit`,
        summary: renderSummary({
          score: scoreOf(own),
          findings: own,
          notes: [],
          failOn: failOnFor(collected.config.config, "commit"),
          conclusion: conclusionFor(own, failOnFor(collected.config.config, "commit")),
          showCommits: true,
          commands: false,
        }),
        annotations: toAnnotations(own),
      });
    } catch (error) {
      notes.push(`The check run for \`${commit.id.slice(0, 7)}\` could not be published: ${errorMessage(error)}`);
    }
  }
  return notes;
}

export async function reviewPush(deps: ReviewDeps, job: PushJob): Promise<CommitOutcome> {
  const started = Date.now();
  const repo = { owner: job.owner, repo: job.repo };
  const ref = `${job.owner}/${job.repo}`;

  // Dedupe before doing any work: GitHub redelivers, and a slow pass can overlap its own retry.
  const already = await deps.store
    .findReview(job.repositoryId, "commit", job.after)
    .catch(() => null);
  if (already !== null) {
    log("info", "commit pass skipped a duplicate delivery", { repo: ref, sha: job.after.slice(0, 7) });
    return emptyOutcome("duplicate", ["This commit was already scored; the stored result stands."]);
  }

  let checkRunId: number | null = null;
  try {
    checkRunId = await startCheck(deps.client, {
      ...repo,
      headSha: job.after,
      name: CHECK_NAMES.commit,
      output: {
        title: `Reviewing the push to ${job.branch}`,
        summary: "repo-doctor is analyzing the lines this push added. This usually takes a few seconds.",
      },
    });
  } catch (error) {
    log("warn", "commit check could not be started", { repo: ref, error: errorMessage(error) });
  }

  try {
    const collected = await collect(deps, job);

    // Between reading the push and publishing the result, another push may have moved the ref. The
    // old result must not overwrite the newer one's check.
    // `git/ref` wants `heads/main`, not the full `refs/heads/main` the payload carries.
    const current = await getRefSha(deps.client, {
      ...repo,
      ref: job.ref.replace(/^refs\//, ""),
    }).catch(() => job.after);
    if (current !== null && current !== job.after) {
      log("info", "commit pass skipped a superseded head", { repo: ref, sha: job.after.slice(0, 7) });
      return emptyOutcome("superseded", [
        `A newer push to \`${job.branch}\` arrived while this one was being analyzed; nothing was published.`,
      ]);
    }

    const gate = failOnFor(collected.config.config, "commit");
    const summary = renderSummary({
      score: collected.score,
      findings: collected.findings,
      notes: collected.notes,
      failOn: gate,
      conclusion: collected.conclusion,
      stats: {
        filesReviewed: collected.files.length,
        filesTotal: collected.files.length,
        notes: [],
      },
      showCommits: true,
      commands: false,
    });

    await publishCheck(deps.client, {
      ...repo,
      headSha: job.after,
      name: CHECK_NAMES.commit,
      conclusion: collected.conclusion,
      title: checkTitle(collected.conclusion, collected.findings.length, job.branch),
      summary,
      annotations: toAnnotations(collected.findings),
    });

    if (collected.config.config.passes.commit.perCommitChecks) {
      collected.notes.push(...(await publishPerCommitChecks(deps, job, collected)));
    }
    collected.notes.push(...(await reportCriticals(deps, job, collected)));

    try {
      await deps.store.upsertRepository({
        id: job.repositoryId,
        owner: job.owner,
        name: job.repo,
        fullName: ref,
        installationId: job.installationId,
        isPrivate: false,
        isPublic: false,
      });
      await deps.store.saveReview({
        repositoryId: job.repositoryId,
        installationId: job.installationId,
        owner: job.owner,
        repo: job.repo,
        pullNumber: null,
        headSha: job.after,
        pass: "commit",
        ref: job.ref,
        commitSha: job.after,
        agentAuthored: collected.agentAuthored,
        score: collected.score,
        conclusion: collected.conclusion,
        counts: countBySeverity(collected.findings),
        findings: collected.findings.map((finding) => ({
          id: finding.id,
          rule: finding.ruleId,
          severity: finding.severity,
          path: finding.file,
          line: finding.line,
          title: finding.title,
        })),
        createdAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
      });
    } catch (error) {
      log("warn", "commit metadata was not stored", { repo: ref, error: errorMessage(error) });
    }

    recordReview(deps.analytics, {
      owner: job.owner,
      repo: job.repo,
      pullNumber: null,
      pass: "commit",
      outcome: "completed",
      conclusion: collected.conclusion,
      score: collected.score,
      findings: collected.findings.length,
      durationMs: Date.now() - started,
    });

    log("info", "commit pass completed", {
      repo: ref,
      branch: job.branch,
      sha: job.after.slice(0, 7),
      score: collected.score,
      conclusion: collected.conclusion,
      findings: collected.findings.length,
      agentAuthored: collected.agentAuthored,
      durationMs: Date.now() - started,
    });

    return {
      ok: true,
      skipped: null,
      score: collected.score,
      conclusion: collected.conclusion,
      findings: collected.findings.length,
      checkRunId,
      notes: collected.notes,
    };
  } catch (error) {
    const message = errorMessage(error);
    recordReview(deps.analytics, {
      owner: job.owner,
      repo: job.repo,
      pullNumber: null,
      pass: "commit",
      outcome: "failed",
      conclusion: "neutral",
      score: 0,
      findings: 0,
      durationMs: Date.now() - started,
    });
    log("error", "commit pass failed", { repo: ref, sha: job.after.slice(0, 7), error: message });

    try {
      if (checkRunId !== null) {
        await completeCheck(deps.client, {
          ...repo,
          checkRunId,
          conclusion: "neutral",
          title: "repo-doctor could not finish",
          summary: renderErrorSummary(message),
        });
      } else {
        await publishCheck(deps.client, {
          ...repo,
          headSha: job.after,
          name: CHECK_NAMES.commit,
          conclusion: "neutral",
          title: "repo-doctor could not finish",
          summary: renderErrorSummary(message),
          annotations: [],
        });
      }
    } catch (publishError) {
      log("error", "could not report the commit failure", { error: errorMessage(publishError) });
    }

    return { ok: false, skipped: null, score: 0, conclusion: "neutral", findings: 0, checkRunId, notes: [message] };
  }
}
