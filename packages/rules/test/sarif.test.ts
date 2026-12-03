/**
 * SARIF is the one output that leaves our process and lands in GitHub code scanning, so it is the
 * one place where "masked" has to be true of the whole document, not just the review comment.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toSarif } from "@repo-doctor/core";
import { contextWith, fileWithLines, runSelected } from "./utils.js";

describe("SARIF output", () => {
  it("never carries the unmasked secret", async () => {
    // Assembled so this file does not itself look like a leaked key to the rule under test.
    const secret = ["AKIA", "3J7QK2M5XWZ8YV4T"].join("");
    const ctx = contextWith([fileWithLines("src/config.ts", [`const awsKey = "${secret}";`])]);
    const { findings } = await runSelected(["SEC-001"], ctx);
    expect(findings).toHaveLength(1);

    const log = toSarif(findings);
    expect(JSON.stringify(log)).not.toContain(secret);
    expect(log.runs[0]!.results[0]!.message.text).toContain("Masked match");
    expect(log.runs[0]!.results[0]!.ruleId).toBe("SEC-001");
    expect(log.runs[0]!.results[0]!.properties.legacyId).toBe("secrets/aws-access-key");
    expect(log.runs[0]!.results[0]!.properties.category).toBe("secrets");
    expect(log.runs[0]!.results[0]!.properties.confidence).toBe("high");
  });
});

describe("SARIF schema", () => {
  it("produces a 2.1.0 document code scanning accepts", async () => {
    const ctx = contextWith([fileWithLines("src/app.ts", ["eval(userInput)"])]);
    const { findings } = await runSelected(["SEC-011"], ctx);
    if (findings.length === 0) return;

    const document = z
      .object({
        $schema: z.string().url(),
        version: z.literal("2.1.0"),
        runs: z
          .array(
            z.object({
              tool: z.object({
                driver: z.object({
                  name: z.string(),
                  informationUri: z.string().url(),
                  rules: z.array(z.object({ id: z.string(), name: z.string().optional() })),
                }),
              }),
              results: z.array(
                z.object({
                  ruleId: z.string(),
                  level: z.enum(["error", "warning", "note", "none"]),
                  message: z.object({ text: z.string().min(1) }),
                  locations: z.array(
                    z.object({
                      physicalLocation: z.object({
                        artifactLocation: z.object({ uri: z.string().min(1) }),
                        region: z.object({ startLine: z.number().int().positive() }),
                      }),
                    }),
                  ),
                }),
              ),
            }),
          )
          .min(1),
      })
      .parse(toSarif(findings));

    expect(document.runs[0]?.results.length).toBe(findings.length);
  });
});
