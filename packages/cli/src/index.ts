/**
 * The dispatcher: one command name, one function, one exit code.
 *
 * Unknown input never reaches a command. The three failure shapes are distinct on purpose — a
 * usage mistake (`2`), a pass that found something (`1`), and a run that fell over (`3`) — because a
 * pre-commit hook and an agent both branch on the code, and "it broke" must not look like "it
 * found a secret".
 */

import { UsageError } from "./args.js";
import { baselineCommand } from "./commands/baseline.js";
import { checkCommand } from "./commands/check.js";
import { explainCommand } from "./commands/explain.js";
import { fixCommand } from "./commands/fix.js";
import { initCommand } from "./commands/init.js";
import { rulesCommand } from "./commands/rules.js";
import { scanCommand } from "./commands/scan.js";
import { EXIT, processIo, type Io, type RunContext } from "./io.js";
import { VERSION } from "./version.js";

interface Command {
  summary: string;
  run(ctx: RunContext, argv: readonly string[]): Promise<number>;
}

const COMMANDS: Readonly<Record<string, Command>> = {
  check: { summary: "Review a change (staged, a diff, named files, or the working tree).", run: checkCommand },
  scan: { summary: "Scan every tracked file in the repository.", run: scanCommand },
  fix: { summary: "Apply the fixes rules marked safe.", run: fixCommand },
  baseline: { summary: "Show or rewrite the baseline.", run: baselineCommand },
  explain: { summary: "Explain a rule or a finding.", run: explainCommand },
  rules: { summary: "List the rules this build ships.", run: rulesCommand },
  init: { summary: "Write the config, workflow, hook and AGENTS.md block.", run: initCommand },
};

function helpText(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  const rows = Object.entries(COMMANDS).map(([name, command]) => `  ${name.padEnd(width)}  ${command.summary}`);
  return [
    `repo-doctor ${VERSION} — safety net for AI-assisted repositories`,
    "",
    "Usage:",
    "  repo-doctor <command> [options]",
    "",
    "Commands:",
    ...rows,
    "",
    "Exit codes: 0 clean, 1 findings at or above the gate, 2 usage or config error, 3 degraded run.",
    "",
    "Examples:",
    "  repo-doctor check --staged --format agent      # what a pre-commit hook runs",
    "  repo-doctor check --diff main --pass pr        # review a branch like a pull request",
    "  repo-doctor scan --fail-on high                # full repository, fail on high or worse",
    "  repo-doctor init --preset strict --baseline    # set a repository up",
  ].join("\n");
}

export async function run(argv: readonly string[], io: Io, cwd: string): Promise<number> {
  const [first, ...rest] = argv;

  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    const target = first === "help" ? rest[0] : undefined;
    if (target !== undefined) {
      const command = COMMANDS[target];
      if (command === undefined) {
        io.err(`repo-doctor: no command \`${target}\`. Try \`repo-doctor --help\`.`);
        return EXIT.usage;
      }
      return command.run({ cwd, io }, ["--help"]);
    }
    io.out(helpText());
    return EXIT.ok;
  }

  if (first === "--version" || first === "-v" || first === "version") {
    io.out(VERSION);
    return EXIT.ok;
  }

  const command = COMMANDS[first];
  if (command === undefined) {
    io.err(`repo-doctor: unknown command \`${first}\`. Try \`repo-doctor --help\`.`);
    return EXIT.usage;
  }

  try {
    return await command.run({ cwd, io }, rest);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`repo-doctor: ${error.message}`);
      return EXIT.usage;
    }
    io.err(`repo-doctor: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT.degraded;
  }
}

/** The entry point the bin shim calls. Sets the exit code; never throws past here. */
export async function main(argv: readonly string[], cwd: string = process.cwd()): Promise<void> {
  const code = await run(argv, processIo(), cwd);
  process.exitCode = code;
}
