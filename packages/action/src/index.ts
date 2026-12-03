/**
 * The GitHub Action: same analyzers, same renderers, different host. No queue, no database — the
 * check run and the review are the whole output, and `fail-on` becomes the job's exit code.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import * as core from "@actions/core";
import {
  createLlmClient,
  createOsvClient,
  describeConfig,
  failOnFor,
  loadConfig,
  renderReviewBody,
  renderSummary,
  parseBaselineOrNull,
  runPass,
  toAnnotations,
  toReviewComments,
  toSarif,
  viewFromDiffFiles,
  type Config,
} from "@repo-doctor/core";
import { RULES } from "@repo-doctor/rules";
import {
  createOctokitClient,
  createOctokitClientFrom,
  getFileAtRef,
  getPullRequest,
  listPullFiles,
  publishCheck,
  publishReview,
} from "@repo-doctor/github";
import { z } from "zod";

const eventSchema = z
  .object({
    pull_request: z.object({ number: z.number() }).passthrough().optional(),
    number: z.number().optional(),
  })
  .passthrough();

function readPullNumber(): number {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path) throw new Error("GITHUB_EVENT_PATH is not set; this action must run on a pull_request event");
  const parsed = eventSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error("the workflow event payload is not a pull request event");
  const number = parsed.data.pull_request?.number ?? parsed.data.number;
  if (number === undefined) throw new Error("no pull request number in the workflow event");
  return number;
}

/**
 * Action inputs win over `.repo-doctor.yml`, but a typo must not silently do nothing: an unknown
 * `fail-on` or a boolean nobody can read becomes a note in the check summary.
 */
function applyInputs(config: Config, warnings: string[]): Config {
  const failOn = (core.getInput("fail-on") || "").trim().toLowerCase();
  if (failOn === "critical" || failOn === "high" || failOn === "never") {
    config.passes.pr.failOn = failOn;
  } else if (failOn !== "") {
    warnings.push(
      `fail-on: \`${failOn.slice(0, 40)}\` is not one of critical, high, never — using ${config.passes.pr.failOn}.`,
    );
  }

  const readFlag = (name: string): boolean => {
    const raw = (core.getInput(name) || "").trim().toLowerCase();
    if (raw === "" || raw === "true") return true;
    if (raw === "false") return false;
    warnings.push(`${name}: \`${raw.slice(0, 20)}\` is not true or false — using true.`);
    return true;
  };

  if (!readFlag("ai-review")) config.rules["AIR-001"] = "off";
  if (!readFlag("osv")) config.rules["DEP-*"] = "off";
  return config;
}

/**
 * Where the SARIF file goes: an explicit path wins, a path relative to the repository is resolved
 * against `GITHUB_WORKSPACE`, and an empty input turns the file off — a workflow that only wants the
 * check run should not get a file it did not ask for.
 */
function resolveSarifPath(input: string): string | undefined {
  const value = input.trim();
  if (value === "" || value.toLowerCase() === "false") return undefined;
  const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
  return isAbsolute(value) ? value : resolve(join(workspace, value));
}

async function main(): Promise<void> {
  const token = core.getInput("github-token", { required: true });
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) throw new Error("GITHUB_REPOSITORY is not set");

  const pullNumber = readPullNumber();
  const client = createOctokitClient(createOctokitClientFrom(token));
  const ref = { owner, repo, pullNumber };

  const pull = await getPullRequest(client, ref);
  if (pull === null) throw new Error(`pull request ${repository}#${pullNumber} could not be read`);

  const { files, notes: fileNotes } = await listPullFiles(client, ref);
  // Config comes from the base ref, so the pull request cannot loosen the rules it is checked by.
  const parsed = await loadConfig((path) =>
    getFileAtRef(client, { owner, repo, path, ref: pull.baseRef }),
  );
  const inputWarnings: string[] = [];
  const config = applyInputs(parsed.config, inputWarnings);
  const configWarnings = [...parsed.warnings, ...inputWarnings];
  for (const warning of configWarnings) core.warning(warning);
  core.info(describeConfig(config));

  const apiKey = core.getInput("llm-api-key");
  const llm = apiKey
    ? createLlmClient({
        apiKey,
        model: core.getInput("llm-model") || "gpt-4o-mini",
        baseUrl: core.getInput("llm-base-url") || undefined,
      })
    : undefined;

  // OSV is created only when the dependency rule can actually run, so a scan the creator switched
  // off costs nothing — and a rule without its client is skipped with a note, never failed.
  const ruleIds = new Set(RULES.map((rule) => rule.id));
  const clients = {
    ...(llm ? { llm } : {}),
    ...(ruleIds.has("DEP-001") ? { osv: createOsvClient({ timeoutMs: 8_000 }) } : {}),
  };

  // The baseline is read from the base ref like the config, so a pull request cannot excuse its own
  // findings by editing the baseline in the same change.
  let baseline = null;
  const baselineNotes: string[] = [];
  try {
    baseline = parseBaselineOrNull(
      await getFileAtRef(client, { owner, repo, path: config.baseline, ref: pull.baseRef }),
    );
  } catch (error) {
    baselineNotes.push(
      `\`${config.baseline}\` could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const pass = await runPass({
    pass: "pr",
    view: viewFromDiffFiles(files),
    config,
    rules: RULES,
    clients,
    baseline,
  });

  // The pull request pass reports what is new; the note in `pass.notes` carries the known count.
  const findings = pass.fresh;
  const runNotes = [...baselineNotes, ...pass.notes];
  const value = pass.score;
  const gate = failOnFor(config, "pr");
  const verdict = pass.conclusion;

  // The review goes first so anything it could not do — an unanchorable comment, a review that
  // would not update — shows up in the check summary instead of only in the job log.
  const reviewNotes: string[] = [];
  try {
    const review = await publishReview(client, {
      ...ref,
      commitId: pull.headSha,
      body: renderReviewBody({
        score: value,
        conclusion: verdict,
        findings,
        notes: [...configWarnings, ...fileNotes, ...runNotes],
        commands: false,
      }),
      comments: toReviewComments(findings, undefined, { commands: false }),
      files,
    });
    reviewNotes.push(...review.notes);
  } catch (error) {
    reviewNotes.push(
      `Review comments could not be posted: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  for (const note of reviewNotes) core.info(`repo-doctor note: ${note}`);

  const notes = [...configWarnings, ...fileNotes, ...runNotes, ...reviewNotes];
  const summary = renderSummary({
    score: value,
    findings,
    notes,
    failOn: gate,
    conclusion: verdict,
    stats: { filesReviewed: files.length, filesTotal: files.length, notes },
    commands: false,
  });

  await publishCheck(client, {
    ...ref,
    headSha: pull.headSha,
    conclusion: verdict,
    title:
      findings.length === 0
        ? "repo-doctor passed"
        : `repo-doctor found ${findings.length} issue${findings.length === 1 ? "" : "s"}`,
    summary,
    annotations: toAnnotations(findings),
  });

  const sarifPath = resolveSarifPath(core.getInput("sarif-file") || "repo-doctor.sarif");
  if (sarifPath !== undefined) {
    // Written before the outputs so a failing workflow still leaves the file for the next step.
    mkdirSync(dirname(sarifPath), { recursive: true });
    writeFileSync(sarifPath, `${JSON.stringify(toSarif(findings), null, 2)}\n`, "utf8");
    core.info(`repo-doctor wrote SARIF to ${sarifPath}`);
    core.setOutput("sarif", sarifPath);
  }

  core.setOutput("score", String(value));
  core.setOutput("conclusion", verdict);
  core.setOutput("findings", String(findings.length));
  core.info(`repo-doctor: ${value}/100 (${verdict}), ${findings.length} finding(s)`);

  if (verdict === "failure") {
    core.setFailed(`repo-doctor blocked this pull request: ${findings.length} finding(s) at or above ${gate}`);
  }
}

main().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
