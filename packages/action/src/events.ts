/**
 * Which pass a workflow run is.
 *
 * `pass: auto` is the default because the alternative — every workflow author choosing a pass per
 * trigger — gets the push wrong: a push has no pull request number, so a `pull_request` pass would
 * either fail or review the wrong thing. The mapping is the product's contract, so it lives in a
 * pure function with the payload shapes spelled out.
 */

import { z } from "zod";

export type PassInput = "auto" | "commit" | "pr" | "scheduled" | "manual";
export const PASS_INPUTS: readonly PassInput[] = ["auto", "commit", "pr", "scheduled", "manual"];

const pushSchema = z
  .object({
    ref: z.string().min(1),
    before: z.string(),
    after: z.string(),
    created: z.boolean().optional(),
    forced: z.boolean().optional(),
    deleted: z.boolean().optional(),
    repository: z.object({ default_branch: z.string().optional() }).passthrough().optional(),
    commits: z.array(z.object({ id: z.string().min(1) }).passthrough()).default([]),
  })
  .passthrough();

const pullRequestSchema = z
  .object({ pull_request: z.object({ number: z.number() }).passthrough() })
  .passthrough();

export type EventDecision =
  | { kind: "pr"; number: number }
  | {
      kind: "commit";
      before: string | null;
      after: string;
      ref: string;
      branch: string;
      created: boolean;
      forced: boolean;
      defaultBranch: string | null;
      /** Oldest first, as the payload reports them. Capped by GitHub at 20. */
      commits: string[];
    }
  | { kind: "scan"; pass: "scheduled" | "manual" }
  | { kind: "skip"; reason: string };

const ZERO = /^0+$/;
const SHA = /^[0-9a-f]{40}$/i;

/**
 * The payload's shas are used to build API paths, so they are checked rather than trusted: a
 * malformed one would become a request to somewhere else entirely.
 */
export function commitShaOrNull(value: string): string | null {
  return SHA.test(value) ? value : null;
}

function pushDecision(payload: unknown): EventDecision {
  const parsed = pushSchema.safeParse(payload);
  if (!parsed.success) return { kind: "skip", reason: "the push payload could not be read" };
  const push = parsed.data;

  if (push.deleted === true || ZERO.test(push.after)) {
    return { kind: "skip", reason: `the push deleted ${push.ref}; there is nothing to review` };
  }
  if (!push.ref.startsWith("refs/heads/")) {
    return { kind: "skip", reason: `${push.ref} is not a branch; pushing a tag does not change code` };
  }

  const after = commitShaOrNull(push.after);
  if (after === null) return { kind: "skip", reason: "the push did not report a commit to review" };

  const created = push.created === true || ZERO.test(push.before);
  const before = created ? null : commitShaOrNull(push.before);
  return {
    kind: "commit",
    before,
    after,
    ref: push.ref,
    branch: push.ref.slice("refs/heads/".length),
    created,
    forced: push.forced === true,
    defaultBranch: push.repository?.default_branch ?? null,
    commits: push.commits.map((commit) => commit.id),
  };
}

/** The pass a run should execute. `auto` maps the event; an explicit input overrides it. */
export function decideEvent(eventName: string, payload: unknown, requested: PassInput): EventDecision {
  if (requested === "scheduled" || requested === "manual") return { kind: "scan", pass: requested };
  if (requested === "pr") {
    const parsed = pullRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return { kind: "skip", reason: "pass: pr needs a pull_request event with a pull request number" };
    }
    return { kind: "pr", number: parsed.data.pull_request.number };
  }
  if (requested === "commit") {
    if (eventName !== "push") return { kind: "skip", reason: `pass: commit needs a push event, not ${eventName}` };
    return pushDecision(payload);
  }

  if (eventName === "push") return pushDecision(payload);
  if (eventName === "pull_request") {
    const parsed = pullRequestSchema.safeParse(payload);
    return parsed.success
      ? { kind: "pr", number: parsed.data.pull_request.number }
      : { kind: "skip", reason: "the pull request payload could not be read" };
  }
  if (eventName === "schedule") return { kind: "scan", pass: "scheduled" };
  if (eventName === "workflow_dispatch") return { kind: "scan", pass: "manual" };
  return { kind: "skip", reason: `no pass is mapped to the \`${eventName}\` event` };
}
