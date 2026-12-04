/**
 * Shared plumbing for the CI/CD pack.
 *
 * A workflow rule needs three things from the view: the file's whole text (structure lives outside
 * the hunk), the set of lines the change actually added (only those may be reported in a review), and
 * the parsed model. Asking three times would be three reads, so this asks once per rule — the view
 * caches, and a pull request touches a handful of workflows at most.
 *
 * When a host cannot read the whole file, a workflow the change created is still fully known: every
 * line is an addition. A workflow that was only modified is skipped rather than half-parsed, because a
 * rule that cannot see the file cannot honestly say the job has no timeout.
 */

import { parseWorkflow, type RuleContext, type Workflow } from "@repo-doctor/core";
import { filesToScan, wholeFileFromAdditions } from "../files.js";

export interface WorkflowFile {
  path: string;
  /** 1-based line numbers the change added; the only lines a review may point at. */
  added: Set<number>;
  workflow: Workflow;
}

export const WORKFLOW_PATH = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/;

export async function workflowsToScan(ctx: RuleContext): Promise<WorkflowFile[]> {
  const files: WorkflowFile[] = [];

  for (const file of await filesToScan(ctx, (path) => WORKFLOW_PATH.test(path))) {
    const added = new Set(file.lines.map((line) => line.line));
    const text = (await ctx.view.read(file.path)) ?? wholeFileFromAdditions(file.lines);
    if (text === null) continue;

    const workflow = parseWorkflow(text);
    if (workflow === null) {
      ctx.note(`${file.path} is not valid YAML and its workflow rules were skipped.`);
      continue;
    }
    files.push({ path: file.path, added, workflow });
  }

  return files;
}

export function isAdded(file: WorkflowFile, line: number): boolean {
  return file.added.has(line);
}

/** The raw line at a 1-based number, or an empty string past the end. */
export function lineAt(workflow: Workflow, line: number): string {
  return workflow.lines[line - 1] ?? "";
}

export function indentationOf(workflow: Workflow, line: number): string {
  const match = /^(\s*)/.exec(lineAt(workflow, line));
  return match?.[1] ?? "";
}
