/**
 * Running a command in a checkout — what `verify` rules and the CLI's `--history` walk need.
 *
 * Two limits shape this file. A command the caller did not write (a repository's own
 * `verify.commands`) must not hang a pass, so every run has a timeout and the process group is
 * killed, not just the shell. And output is unbounded in principle, so it is capped before it
 * reaches memory: a test suite that prints a gigabyte is a note, not an out-of-memory crash.
 */

import { spawn } from "node:child_process";
import type { ExecResult } from "@repo-doctor/core";

/** Output beyond this is dropped; the exit code still stands. */
export const MAX_OUTPUT_BYTES = 256 * 1024;

export interface RunCommandOptions {
  cwd: string;
  timeoutSec: number;
  /** Extra environment; merged over the base environment. */
  env?: Record<string, string>;
  /**
   * Start from an empty environment instead of `process.env`. Verification commands run the
   * repository's own code, and that code must not inherit `GITHUB_TOKEN`, `NPM_TOKEN` or the rest of
   * whatever the reviewer happened to be holding. `PATH` and the platform's basics are kept, because
   * without them nothing runs at all.
   */
  minimalEnv?: boolean;
}

/** The variables a command needs to start, and nothing that carries a credential. */
const BASICS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "SHELL",
  "SystemRoot",
  "SYSTEMROOT",
  "PATHEXT",
  "COMSPEC",
  "USERPROFILE",
];

export function baseEnv(minimal: boolean): Record<string, string> {
  if (!minimal) return { ...process.env } as Record<string, string>;
  const kept: Record<string, string> = { CI: "true" };
  for (const name of BASICS) {
    const value = process.env[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

function truncate(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= MAX_OUTPUT_BYTES) return text;
  return `${text.slice(0, MAX_OUTPUT_BYTES)}\n[output truncated]`;
}

/**
 * Runs through a shell on purpose: `verify.commands` are written the way a human types them
 * (`pnpm lint && pnpm test`). The command comes from the repository's own config, which is code
 * execution the repository already has; the caller decides whether to trust it.
 */
export function runCommand(cmd: string, options: RunCommandOptions): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, {
      cwd: options.cwd,
      shell: true,
      env: { ...baseEnv(options.minimalEnv === true), ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so a timeout kills the children a shell started too.
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: ExecResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout: truncate(result.stdout), stderr: truncate(result.stderr) });
    };

    const kill = (): void => {
      try {
        if (process.platform !== "win32" && child.pid !== undefined)
          process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // The process may have exited between the timeout firing and the kill.
      }
    };

    const timer = setTimeout(
      () => {
        kill();
        finish({
          code: 124,
          stdout,
          stderr: `${stderr}\ncommand timed out after ${options.timeoutSec}s: ${cmd}`.trim(),
        });
      },
      Math.max(1, options.timeoutSec) * 1000,
    );

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString("utf8");
    });

    child.on("error", (error: Error) => {
      finish({ code: 127, stdout, stderr: `${error.message}\n${stderr}`.trim() });
    });
    child.on("close", (code: number | null) => {
      finish({ code: code ?? 1, stdout, stderr });
    });
  });
}
