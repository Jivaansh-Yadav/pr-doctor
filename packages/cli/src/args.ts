/**
 * Argument parsing, with a spec per command.
 *
 * The parser exists so that a typo is an error with a list of valid options, not a silently ignored
 * word. A CLI an agent calls is worse than useless when `--formt agent` prints human text: the agent
 * cannot tell it was misunderstood.
 */

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface CommandSpec {
  name: string;
  /** One line, shown in `repo-doctor help` and `repo-doctor <command> --help`. */
  summary: string;
  usage: string;
  /** Flags that take exactly one value. */
  values?: readonly string[];
  /** Flags that take one or more values (`--paths a b`). */
  lists?: readonly string[];
  /** Boolean flags. */
  flags?: readonly string[];
  /** Positional arguments: 0 (default), 1 or 2. */
  positionals?: 0 | 1 | 2;
  /** What the positional argument is called, for the error message. */
  positionalName?: string;
}

export interface ParsedArgs {
  flags: Map<string, string | true>;
  positionals: string[];
}

function takeValue(argv: readonly string[], index: number, spec: CommandSpec, flag: string): [string, number] {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new UsageError(`--${flag} needs a value. Run \`repo-doctor ${spec.name} --help\`.`);
  }
  return [next, index + 1];
}

export function parseArgs(argv: readonly string[], spec: CommandSpec): ParsedArgs {
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  const values = new Set(spec.values ?? []);
  const lists = new Set(spec.lists ?? []);
  const booleans = new Set(spec.flags ?? []);
  const known = new Set([...values, ...lists, ...booleans]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;

    if (token === "--") {
      for (const rest of argv.slice(index + 1)) positionals.push(rest);
      break;
    }

    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    const [rawName, inline] = token.startsWith("--")
      ? (token.slice(2).split("=", 2) as [string, string | undefined])
      : ([token.slice(1), undefined] as [string, string | undefined]);
    const name = rawName === "h" ? "help" : rawName === "v" ? "version" : rawName;

    if (name === "help" || name === "version") {
      flags.set(name, true);
      continue;
    }
    if (!known.has(name)) {
      const valid = [...known].sort().map((option) => `--${option}`).join(", ");
      throw new UsageError(`unknown option \`${token}\`.\nValid options for ${spec.name}: ${valid}`);
    }

    if (values.has(name)) {
      if (inline !== undefined && inline !== "") {
        flags.set(name, inline);
        continue;
      }
      const [value, next] = takeValue(argv, index, spec, name);
      flags.set(name, value);
      index = next;
      continue;
    }

    if (lists.has(name)) {
      const collected: string[] = inline !== undefined && inline !== "" ? [inline] : [];
      while (argv[index + 1] !== undefined && !argv[index + 1]?.startsWith("-")) {
        index += 1;
        collected.push(argv[index] as string);
      }
      if (collected.length === 0) {
        throw new UsageError(`--${name} needs at least one value. Run \`repo-doctor ${spec.name} --help\`.`);
      }
      flags.set(name, collected.join(","));
      continue;
    }

    if (inline !== undefined && inline !== "") {
      throw new UsageError(`--${name} does not take a value.`);
    }
    flags.set(name, true);
  }

  const limit = spec.positionals ?? 0;
  if (positionals.length > limit) {
    const name = spec.positionalName ?? "argument";
    throw new UsageError(
      limit === 1
        ? `${spec.name} takes one ${name}, got ${positionals.length}.`
        : `${spec.name} takes ${limit} ${name}s, got ${positionals.length}.`,
    );
  }

  return { flags, positionals };
}

export function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.flags.get(name) === true;
}

export function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

export function listFlag(args: ParsedArgs, name: string): string[] {
  const value = args.flags.get(name);
  if (typeof value !== "string") return [];
  return value.split(",").filter((item) => item !== "");
}

/** A flag with a fixed set of values: the message names the ones that would have worked. */
export function enumFlag<T extends string>(
  args: ParsedArgs,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = stringFlag(args, name);
  if (value === undefined) return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`--${name} must be one of ${allowed.join(", ")} (got \`${value.slice(0, 40)}\`).`);
}

/** A fixed-set flag that was not given: `undefined`, so the caller keeps its own default. */
export function optionalEnum<T extends string>(
  args: ParsedArgs,
  name: string,
  allowed: readonly T[],
): T | undefined {
  if (args.flags.get(name) === undefined) return undefined;
  return enumFlag(args, name, allowed, allowed[0] as T);
}

export function numberFlag(args: ParsedArgs, name: string, fallback: number): number {
  const value = stringFlag(args, name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new UsageError(`--${name} must be a positive whole number (got \`${value.slice(0, 40)}\`).`);
  }
  return parsed;
}
