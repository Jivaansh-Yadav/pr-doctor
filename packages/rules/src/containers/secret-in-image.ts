/**
 * DOC-001 — a credential written into the image.
 *
 * `ENV DATABASE_URL=postgres://user:password@host/db` and `ARG NPM_TOKEN=npm_…` both bake the value
 * into the image's history: the layer is in the registry, on every machine that pulls it, and in the
 * output of `docker history` even after a later layer deletes the line. A value that is a `${…}`
 * reference or a documented placeholder is not a secret and is left alone.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { dockerfilesToScan } from "./container-files.js";

const SECRET_NAME =
  /(SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|CREDENTIAL|CLIENT[_-]?SECRET)/i;
const PLACEHOLDER =
  /^(changeme|change_me|change-me|your[-_]|example|placeholder|dummy|test|xxx+|<.*>|\$\{.*\})/i;

interface Pair {
  key: string;
  value: string;
}

/** `ENV A=1 B=2` and the legacy `ENV A 1`; quoted values keep their spaces. */
function pairsOf(key: string, args: string): Pair[] {
  const tokens = tokenize(args);
  if (tokens.length === 0) return [];
  if (!tokens[0]?.includes("=")) {
    const [name, ...rest] = tokens;
    if (name === undefined) return [];
    return [{ key: name, value: rest.join(" ") }];
  }
  return tokens
    .filter((token) => token.includes("="))
    .map((token) => {
      const equals = token.indexOf("=");
      return { key: token.slice(0, equals), value: token.slice(equals + 1) };
    })
    .filter((pair) => pair.key !== "");
}

function tokenize(args: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const character of args) {
    if (quote !== null) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current !== "") tokens.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

function isSecret(pair: Pair): boolean {
  if (!SECRET_NAME.test(pair.key)) return false;
  if (pair.value.trim() === "") return false;
  if (PLACEHOLDER.test(pair.value.trim())) return false;
  if (/\$\{?[A-Za-z_]/.test(pair.value)) return false; // a build arg reference, not a value
  return true;
}

export const secretInImage: Rule = {
  id: "DOC-001",
  slug: "containers/secret-in-image",
  title: "Credential baked into the image",
  category: "containers",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches: "An `ENV` or `ARG` with a secret-shaped name and a literal value",
    fix: "Pass the value at run time (`docker run -e`, a secret manager, or a build secret) and keep it out of the image.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await dockerfilesToScan(ctx)) {
      for (const instruction of file.instructions) {
        if (instruction.key !== "ENV" && instruction.key !== "ARG") continue;
        if (!file.added.has(instruction.line)) continue;

        for (const pair of pairsOf(instruction.key, instruction.args)) {
          if (!isSecret(pair)) continue;
          findings.push({
            ruleId: "DOC-001",
            legacyId: "containers/secret-in-image",
            category: "containers",
            severity: "high",
            confidence: "high",
            file: file.path,
            line: instruction.line,
            title: "Credential baked into the image",
            why:
              `\`${pair.key}\` is written into the image as a literal. Every layer is stored in the ` +
              "registry and pulled to every machine that runs the image, and `docker history` still shows " +
              "the value after a later layer removes it.",
            fixHint:
              instruction.key === "ARG"
                ? "Use a build secret (`RUN --mount=type=secret`) instead of `ARG`, or pass the value at run time."
                : "Read the value from the environment at run time; do not write it into a layer.",
            // The value never reaches the report: the key is enough to find the line.
            lineText: `${instruction.key}:${pair.key}`,
            fingerprintExtra: pair.key,
          });
        }
      }
    }

    return findings;
  },
};
