/**
 * A reader for `.github/workflows/*.yml`.
 *
 * It models the parts a rule needs — triggers, permissions, jobs, steps — and nothing else, because
 * a workflow is a program and the rules are looking for a handful of shapes in it. Every value keeps
 * its line number: the whole product is a comment on a line, so a value without one is not usable.
 *
 * Parsing a workflow that does not parse is `null`, not a guess.
 */

import { isMap } from "yaml";
import { parseYaml, type YamlDocument, type YamlEntry, type YamlValue } from "./yaml.js";

export interface WorkflowStep {
  /** Line of the step's first key, used when the risky thing is the step itself. */
  line: number;
  name?: YamlValue;
  uses?: YamlValue;
  run?: YamlValue;
  /** Key/value pairs of the step's `with:` block, with the line of each key. */
  with: YamlEntry[];
}

export interface WorkflowPermissions {
  line: number;
  /** `read-all` or `write-all` when permissions are written as a single level. */
  all?: YamlValue;
  scopes: YamlEntry[];
}

export interface WorkflowJob {
  id: string;
  /** Line of the job's key (`build:`), which is where a missing job setting is reported. */
  line: number;
  /** A reusable workflow call (`uses: owner/repo/.github/workflows/x.yml@v1`). */
  uses?: YamlValue;
  secrets?: YamlValue;
  runsOn?: YamlValue;
  timeout?: YamlEntry;
  permissions?: WorkflowPermissions;
  steps: WorkflowStep[];
}

export interface WorkflowTrigger {
  name: string;
  line: number;
}

export interface Workflow {
  text: string;
  /** Raw lines, so a rule can find the exact line an expression sits on inside a block scalar. */
  lines: string[];
  name?: YamlValue;
  triggers: WorkflowTrigger[];
  permissions?: WorkflowPermissions;
  /** Line of the `jobs:` key itself. A mapping's range starts at its first child, not at its key. */
  jobsLine?: number;
  jobs: WorkflowJob[];
}

export function parseWorkflow(text: string): Workflow | null {
  const doc = parseYaml(text);
  if (doc === null) return null;

  const workflow: Workflow = {
    text,
    lines: text.split("\n"),
    triggers: triggersOf(doc),
    jobs: jobsOf(doc),
  };
  const name = doc.get(["name"]);
  if (name !== null) workflow.name = doc.value(name);
  const permissions = permissionsOf(doc, ["permissions"]);
  if (permissions !== undefined) workflow.permissions = permissions;
  const jobs = doc.entriesAt([]).find((entry) => entry.key === "jobs");
  if (jobs !== undefined) workflow.jobsLine = jobs.line;
  return workflow;
}

/**
 * `on:` is a scalar (`push`), a list (`[push, pull_request]`) or a map whose keys are the events.
 * Only the names and their lines matter: a rule asks "can someone who is not a maintainer start
 * this workflow".
 */
function triggersOf(doc: YamlDocument): WorkflowTrigger[] {
  const node = doc.get(["on"]);
  if (node === null) return [];

  const single = doc.string(node);
  if (single !== null) return [{ name: single, line: doc.value(node).line }];

  if (isMap(node)) {
    return doc.entries(node).map((entry) => ({ name: entry.key, line: entry.line }));
  }

  return doc
    .items(node)
    .map((item) => ({ name: doc.string(item), line: doc.value(item).line }))
    .filter((trigger): trigger is WorkflowTrigger => trigger.name !== null);
}

function permissionsOf(doc: YamlDocument, path: string[]): WorkflowPermissions | undefined {
  const node = doc.get(path);
  if (node === null) return undefined;

  const permissions: WorkflowPermissions = { line: doc.value(node).line, scopes: [] };
  const level = doc.string(node);
  if (level !== null) {
    permissions.all = doc.value(node);
    return permissions;
  }
  permissions.scopes = doc.entries(node);
  return permissions;
}

function stepsOf(doc: YamlDocument, path: string[]): WorkflowStep[] {
  const node = doc.get(path);
  if (node === null) return [];

  return doc.items(node).map((item, index): WorkflowStep => {
    const step: WorkflowStep = { line: doc.value(item).line, with: [] };
    for (const entry of doc.entries(item)) {
      if (entry.key === "name" || entry.key === "uses" || entry.key === "run") {
        step[entry.key] = entry.value;
      }
      if (entry.key === "with") step.with = doc.entriesAt([...path, index, "with"]);
    }
    return step;
  });
}

function jobsOf(doc: YamlDocument): WorkflowJob[] {
  const jobs: WorkflowJob[] = [];
  const node = doc.get(["jobs"]);
  if (node === null) return jobs;

  for (const job of doc.entries(node)) {
    const base = ["jobs", job.key];
    const model: WorkflowJob = { id: job.key, line: job.line, steps: [] };

    const uses = doc.get([...base, "uses"]);
    if (uses !== null) model.uses = doc.value(uses);
    const secrets = doc.get([...base, "secrets"]);
    if (secrets !== null) model.secrets = doc.value(secrets);
    const runsOn = doc.get([...base, "runs-on"]);
    if (runsOn !== null) model.runsOn = doc.value(runsOn);
    const timeout = doc.entriesAt(base).find((entry) => entry.key === "timeout-minutes");
    if (timeout !== undefined) model.timeout = timeout;
    const permissions = permissionsOf(doc, [...base, "permissions"]);
    if (permissions !== undefined) model.permissions = permissions;

    model.steps = stepsOf(doc, [...base, "steps"]);
    jobs.push(model);
  }
  return jobs;
}
