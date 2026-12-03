/**
 * VER — run what the repository says it runs, and report what fails.
 *
 * Five rules, one pipeline. Splitting them per step keeps the id honest (`VER-004` is the build) and
 * lets a project switch one step off without switching the rest off; running the pipeline once per
 * pass is what keeps the cost sane, and it is memoised on the view, which lives for exactly one pass.
 *
 * Nothing here runs without a checkout. `needs: ["exec"]` is what says so: the Worker has no shell,
 * a `DiffView` has no shell, and a rule that needs one is skipped with a note rather than reporting a
 * pass it never checked.
 *
 * The environment is minimal on purpose. A verification command is the repository's own code running
 * inside the reviewer's process; handing it `GITHUB_TOKEN` would turn "review this pull request" into
 * "run this pull request's code with your credentials".
 */

import type {
  ExecClient,
  ExecResult,
  RuleContext,
  RepoView,
  VerifySettings,
} from "@repo-doctor/core";

export type VerifyStep = "install" | "lint" | "typecheck" | "build" | "test";

export interface StepResult {
  step: VerifyStep;
  command: string;
  result: ExecResult;
}

export interface VerifyReport {
  /** The steps that ran, in order, up to and including the first failure. */
  steps: StepResult[];
  /** The first failing step, or `null` when everything passed. */
  failed: StepResult | null;
  /** Set when verification could not start at all (no shell, no package manager). */
  skipped: string | null;
}

/** The order a developer would fix them in, which is also the order of the run. */
export const VERIFY_ORDER: readonly VerifyStep[] = [
  "install",
  "lint",
  "typecheck",
  "test",
  "build",
];

/** Lockfiles, most specific first: the first one present decides the package manager. */
const MANAGERS: ReadonlyArray<{
  lockfile: string;
  install: string;
  run: (script: string) => string;
}> = [
  {
    lockfile: "pnpm-lock.yaml",
    install: "pnpm install --frozen-lockfile",
    run: (script) => `pnpm ${script}`,
  },
  {
    lockfile: "yarn.lock",
    install: "yarn install --frozen-lockfile",
    run: (script) => `yarn ${script}`,
  },
  {
    lockfile: "bun.lockb",
    install: "bun install --frozen-lockfile",
    run: (script) => `bun run ${script}`,
  },
  {
    lockfile: "package-lock.json",
    install: "npm ci",
    run: (script) => (script === "test" ? "npm test" : `npm run ${script}`),
  },
];

/** One pipeline per view: the view is created per pass, so this cannot leak between passes. */
const REPORTS = new WeakMap<RepoView, Promise<VerifyReport>>();

async function manifestScripts(ctx: RuleContext): Promise<Record<string, string>> {
  const manifest = await ctx.view.read("package.json");
  if (manifest === null) return {};
  try {
    const parsed = JSON.parse(manifest) as { scripts?: Record<string, string> };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

async function detectManager(ctx: RuleContext): Promise<(typeof MANAGERS)[number] | null> {
  for (const manager of MANAGERS) {
    if ((await ctx.view.read(manager.lockfile)) !== null) return manager;
  }
  return null;
}

function commandsFor(
  manager: (typeof MANAGERS)[number] | null,
  scripts: Record<string, string>,
  settings: VerifySettings,
): Array<{ step: VerifyStep; command: string }> {
  const commands: Array<{ step: VerifyStep; command: string }> = [];

  for (const step of VERIFY_ORDER) {
    if (step === "install") {
      if (manager !== null) commands.push({ step, command: manager.install });
      continue;
    }

    const override = settings.commands?.[step];
    if (override !== undefined) {
      // An empty override is how a step is switched off without editing the rule list.
      if (override.trim() !== "") commands.push({ step, command: override });
      continue;
    }

    // A script the repository does not have is a step it does not have: running `npm run lint` on a
    // package with no lint script tests the reviewer, not the change.
    if (!(step in scripts)) continue;
    commands.push({ step, command: manager === null ? `npm run ${step}` : manager.run(step) });
  }

  return commands;
}

async function verify(ctx: RuleContext): Promise<VerifyReport> {
  const exec = ctx.clients.exec;
  if (exec === undefined)
    return { steps: [], failed: null, skipped: "no shell is available in this pass" };

  const manager = await detectManager(ctx);
  const scripts = await manifestScripts(ctx);
  const settings = ctx.config.verify;
  const commands = commandsFor(manager, scripts, settings);

  if (commands.length === 0) {
    return {
      steps: [],
      failed: null,
      skipped: "the repository declares no package manager and no commands",
    };
  }

  const timeoutSec = settings.timeoutSec ?? 600;
  const steps: StepResult[] = [];

  for (const { step, command } of commands) {
    const result = await exec.run(command, { timeoutSec });
    steps.push({ step, command, result });
    // The first failure ends the run: everything after it would report the same cause twice.
    if (result.code !== 0) return { steps, failed: { step, command, result }, skipped: null };
  }

  return { steps, failed: null, skipped: null };
}

/** The pipeline for this pass, run at most once however many VER rules ask for it. */
export function verifyReport(ctx: RuleContext): Promise<VerifyReport> {
  const cached = REPORTS.get(ctx.view);
  if (cached !== undefined) return cached;
  const started = verify(ctx);
  REPORTS.set(ctx.view, started);
  return started;
}

/** Redact anything that looks like a credential before it reaches a report. */
export function redact(text: string): string {
  return text
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{16,})/g, "[redacted]")
    .replace(/\b(sk-[A-Za-z0-9-_]{16,})/g, "[redacted]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{10,}/g, "$1[redacted]")
    .replace(/\b([A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD)[A-Z0-9_]*=)\S+/g, "$1[redacted]");
}

/** The line a developer should look at first: the first error the command printed. */
export function firstError(result: ExecResult): string {
  const lines = [...result.stderr.split("\n"), ...result.stdout.split("\n")]
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const match =
    lines.find(
      (line) => /\b(error|Error|ERROR|FAIL|failed)\b/.test(line) && !line.startsWith("at "),
    ) ??
    lines[0] ??
    "";
  return redact(match).slice(0, 300);
}

export type { ExecClient };
