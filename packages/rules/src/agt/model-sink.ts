/**
 * AGT-022 — model output on its way into something that executes.
 *
 * A language model is an untrusted string generator that happens to be inside your process. The
 * moment its answer is passed to `eval`, a shell, a SQL string or a file path, the model — and
 * anyone who can shape its prompt — chooses what runs. The fix is always the same: validate the
 * answer against a known set, and pass the identifier rather than the text.
 *
 * This is a text rule, so it reads the argument of the call, not the whole line, and it blanks the
 * string literals before looking for a model-ish name. `db.query("select * from models")` is a
 * query about models; `db.query(\`select * from ${answer}\`)` is a query built out of one.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { filesToScan, isCode, isData, isFixture, isTest } from "../files.js";

/** Calls that run their argument, reach the shell, build SQL, or open a file. */
const SINKS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /\beval\s*\(/, label: "eval" },
  { pattern: /\bnew\s+Function\s*\(/, label: "new Function" },
  {
    pattern: /\b(exec|execSync|spawn|spawnSync|execFile|execFileSync)\s*\(/,
    label: "a shell command",
  },
  { pattern: /\.(query|raw|execute)\s*\(/, label: "SQL" },
  {
    pattern:
      /\b(readFile|readFileSync|writeFile|writeFileSync|createReadStream|createWriteStream|unlink|unlinkSync|rm|rmSync|open)\s*\(/,
    label: "a file path",
  },
];

/** Names that say "this came from a model". */
const MODEL_STRONG =
  /\b(completions?|llm\w*|model_?output|model_?response|gpt\w*|openai\w*|anthropic\w*|assistant\w*|choices?|generated|generation|hallucinat\w*)\b/i;
const MODEL_WEAK = /\b(response|responses|output|answer|reply|content|message|text)\w*\b/i;
// "agent" is deliberately absent: `AGENTS_PATH`, `agentSensitive` and `agentPass` are ordinary
// names in an agent-aware codebase, and matching them turned a filename into a model output.
const MODEL_CONTEXT = /\b(llm|model|prompt|openai|anthropic|gpt|completion)\w*\b/i;

const STRING_LITERAL = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

/** The text between the call's opening paren and the end of the line, with literals blanked out. */
export function sinkArgument(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const open = text.indexOf("(", match.index);
  if (open === -1) return null;
  return text.slice(open + 1).replace(STRING_LITERAL, '""');
}

export const AGT_022: Rule = {
  id: "AGT-022",
  slug: "agent/model-output-to-sink",
  title: "Model output reaches an executable sink",
  category: "agent-safety",
  severity: "critical",
  confidence: "medium",
  passes: ["commit", "pr", "manual", "scheduled", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A model response passed to eval, a shell command, a SQL string or a file path",
    fix: "Validate the answer against a fixed set of values and pass the matched value, never the model's text.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await filesToScan(
      ctx,
      (path) => isCode(path) && !isData(path) && !isFixture(path) && !isTest(path),
    )) {
      for (const addition of file.lines) {
        const text = addition.text;
        const sink = SINKS.find((entry) => entry.pattern.test(text));
        if (!sink) continue;

        const argument = sinkArgument(text, sink.pattern);
        if (argument === null) continue;

        const strong = MODEL_STRONG.test(argument);
        const weak = MODEL_WEAK.test(argument) && MODEL_CONTEXT.test(argument);
        if (!strong && !weak) continue;

        findings.push({
          ruleId: "AGT-022",
          legacyId: "agent/model-output-to-sink",
          category: "agent-safety",
          severity: "critical",
          confidence: strong ? "medium" : "low",
          file: file.path,
          line: addition.line,
          title: `Model output flows into ${sink.label}`,
          why:
            `The value handed to ${sink.label} is text that came out of a model. A model is an untrusted string ` +
            "generator: whatever it returns runs, and whoever can shape the prompt chooses what that is. This is the " +
            "line where a helpful assistant becomes remote code execution.",
          fixHint:
            "Do not pass model text to a sink. Parse the answer into a fixed set of allowed values — an enum of tool " +
            "names, a validated identifier, a path checked against a known directory — and pass the value you matched.",
          lineText: text.trim(),
        });
      }
    }

    return findings;
  },
};
