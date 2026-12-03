/**
 * Where a command writes and what it can see. Injected so a test can call a command and read its
 * output without spawning a process, and so `--format json` never gets a stray log line mixed in.
 */

export interface Io {
  out(text: string): void;
  err(text: string): void;
  env: NodeJS.ProcessEnv;
  /** Colour is decided once, by the caller: a pipe is never a terminal. */
  colour: boolean;
  now(): Date;
}

export interface RunContext {
  cwd: string;
  io: Io;
}

/** Exit codes are part of the interface: a script and an agent both branch on them. */
export const EXIT = {
  ok: 0,
  findings: 1,
  usage: 2,
  degraded: 3,
} as const;

export function processIo(): Io {
  const env = process.env;
  const colour =
    Boolean(process.stdout.isTTY) &&
    env.NO_COLOR === undefined &&
    env.TERM !== "dumb" &&
    env.FORCE_COLOR !== "0";
  return {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    env,
    colour,
    now: () => new Date(),
  };
}

/** For tests and for `init --baseline`, where the clock must not decide the output. */
export function memoryIo(options: { colour?: boolean; env?: NodeJS.ProcessEnv; now?: Date } = {}): Io & {
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const fixed = options.now ?? new Date("2026-01-01T00:00:00.000Z");
  return {
    stdout,
    stderr,
    out: (text) => {
      stdout.push(text);
    },
    err: (text) => {
      stderr.push(text);
    },
    env: options.env ?? {},
    colour: options.colour ?? false,
    now: () => fixed,
  };
}
