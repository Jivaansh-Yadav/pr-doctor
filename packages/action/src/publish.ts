/**
 * Reporting: one check run per pass, the same markdown the App writes, and a SARIF file when asked.
 *
 * The Action's whole output is this. It has no conversation to reply in and no database to record
 * into, so the check run has to carry everything a reader needs — including the notes about what
 * could not be read.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as core from "@actions/core";
import {
  renderSummary,
  toAnnotations,
  toSarif,
  type FailOn,
  type Pass,
  type PassResult,
} from "@repo-doctor/core";
import { CHECK_NAMES, publishCheck, type GhClient } from "@repo-doctor/github";
import { resolveSarifPath } from "./inputs.js";

export interface ReportInput {
  client: GhClient;
  owner: string;
  repo: string;
  pass: Pass;
  headSha: string;
  result: PassResult;
  gate: FailOn;
  notes: readonly string[];
  title?: string;
}

function checkName(pass: Pass): string {
  if (pass === "commit") return CHECK_NAMES.commit;
  if (pass === "pr") return CHECK_NAMES.pr;
  return CHECK_NAMES.scan;
}

/**
 * Publishes the check, writes SARIF and sets the outputs. Returns whether the pass blocked, so the
 * caller decides when to fail the job (after any other output has been written).
 */
export async function publishReport(input: ReportInput): Promise<boolean> {
  const { result, pass, gate } = input;
  const findings = result.fresh;

  const summary = renderSummary({
    score: result.score,
    findings,
    notes: [...input.notes, ...result.notes],
    failOn: gate,
    conclusion: result.conclusion,
    stats: result.stats,
    commands: false,
    showCommits: pass === "commit",
    scope: pass === "scheduled" || pass === "manual" ? "repo" : "diff",
  });

  await publishCheck(input.client, {
    owner: input.owner,
    repo: input.repo,
    headSha: input.headSha,
    conclusion: result.conclusion,
    name: checkName(pass),
    title:
      input.title ??
      (findings.length === 0
        ? "repo-doctor passed"
        : `repo-doctor found ${findings.length} issue${findings.length === 1 ? "" : "s"}`),
    summary,
    annotations: toAnnotations(findings),
  });

  const sarifPath = resolveSarifPath(core.getInput("sarif-file") || "repo-doctor.sarif");
  if (sarifPath !== undefined) {
    // Written before the job can fail, so a failing run still leaves the file for the next step.
    mkdirSync(dirname(sarifPath), { recursive: true });
    writeFileSync(sarifPath, `${JSON.stringify(toSarif(findings), null, 2)}\n`, "utf8");
    core.info(`repo-doctor wrote SARIF to ${sarifPath}`);
    core.setOutput("sarif", sarifPath);
  }

  core.setOutput("score", String(result.score));
  core.setOutput("conclusion", result.conclusion);
  core.setOutput("findings", String(findings.length));
  core.setOutput("pass", pass);
  core.info(`repo-doctor: ${pass} pass · ${result.score}/100 (${result.conclusion}) · ${findings.length} finding(s)`);

  if (result.conclusion === "failure") {
    core.setFailed(`repo-doctor blocked this run: ${findings.length} finding(s) at or above ${gate}`);
    return true;
  }
  return false;
}

/** A pass that could not run still has to say so, in the place a reader looks. */
export async function publishSkip(reason: string): Promise<void> {
  core.info(`repo-doctor: nothing to do — ${reason}`);
  core.setOutput("conclusion", "neutral");
  core.setOutput("findings", "0");
}
