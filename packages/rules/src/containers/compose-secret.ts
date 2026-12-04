/**
 * DOC-008 — a secret written into a compose file.
 *
 * `environment: { STRIPE_SECRET_KEY: sk_live_… }` commits the key to the repository and puts it in the
 * container's environment, where every process inside the service can read it and `docker inspect`
 * shows it. Compose reads `${VAR}` from the shell or `.env` for exactly this reason; a literal is a key
 * that has been published to everyone who can read the repository.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { composeFilesToScan } from "./container-files.js";

const SECRET_NAME =
  /(SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|CREDENTIAL|CLIENT[_-]?SECRET)/i;
const PLACEHOLDER =
  /^(changeme|change_me|change-me|your[-_]|example|placeholder|dummy|test|xxx+|<.*>|\$\{.*\}|\$[A-Za-z_])/i;

export const composeSecret: Rule = {
  id: "DOC-008",
  slug: "containers/compose-secret",
  title: "Secret written into the compose file",
  category: "containers",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches: "A compose `environment` entry with a secret-shaped name and a literal value",
    fix: "Reference the value (`${STRIPE_SECRET_KEY}`) and keep it in a local `.env` that is not committed, or use a compose secret.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await composeFilesToScan(ctx)) {
      for (const service of file.services) {
        for (const entry of service.environment) {
          if (!SECRET_NAME.test(entry.key)) continue;
          const value = entry.value.trim().replace(/^["']|["']$/g, "");
          if (value === "" || PLACEHOLDER.test(value)) continue;
          if (/\$\{?[A-Za-z_]/.test(value)) continue; // a reference to the shell or `.env`
          if (!file.added.has(entry.line)) continue;

          findings.push({
            ruleId: "DOC-008",
            legacyId: "containers/compose-secret",
            category: "containers",
            severity: "high",
            confidence: "high",
            file: file.path,
            line: entry.line,
            title: "Secret written into the compose file",
            why:
              `\`${entry.key}\` is committed as a literal. Everyone who can read the repository has the ` +
              "credential, and inside the running service every process can read it from the environment; " +
              "`docker inspect` prints it back.",
            fixHint:
              "Reference it instead (`${" +
              entry.key +
              "}`) and keep the value in a local `.env` listed in `.gitignore`, or mount it as a compose secret.",
            // Only the name goes into the report; the value is never echoed.
            lineText: `${service.name}:${entry.key}`,
          });
        }
      }
    }

    return findings;
  },
};
