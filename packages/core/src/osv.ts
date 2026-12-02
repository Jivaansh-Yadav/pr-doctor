/**
 * OSV client. The network lives here and nowhere else: analyzers only ever see the `OsvClient`
 * interface, which is why the benchmark and the tests can run offline.
 */

import { z } from "zod";
import type { OsvClient, OsvQuery, OsvVuln, Severity } from "./types.js";
import { cvssBaseScore } from "./cvss.js";

const OSV_ENDPOINT = "https://api.osv.dev/v1/query";

const osvVulnSchema = z
  .object({
    id: z.string(),
    summary: z.string().optional(),
    severity: z.array(z.object({ type: z.string(), score: z.string() }).passthrough()).optional(),
    database_specific: z.object({ severity: z.string().optional() }).passthrough().optional(),
    affected: z
      .array(
        z
          .object({
            ranges: z
              .array(
                z
                  .object({
                    type: z.string().optional(),
                    events: z.array(z.object({ fixed: z.string().optional() }).passthrough()).optional(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

const osvSchema = z.object({ vulns: z.array(osvVulnSchema).optional() }).passthrough();

export type OsvApiVuln = z.infer<typeof osvVulnSchema>;

export function severityFromScore(score: number): Severity {
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  return "low";
}

function severityOf(vuln: OsvApiVuln): Severity {
  const labelled = vuln.database_specific?.severity?.toUpperCase();
  if (labelled === "CRITICAL") return "critical";
  if (labelled === "HIGH") return "high";
  if (labelled === "MODERATE" || labelled === "MEDIUM") return "medium";
  if (labelled === "LOW") return "low";

  for (const entry of vuln.severity ?? []) {
    if (!entry.type.startsWith("CVSS")) continue;
    const score = cvssBaseScore(entry.score);
    if (score !== null) return severityFromScore(score);
  }
  return "medium";
}

function fixedVersionOf(vuln: OsvApiVuln): string | undefined {
  for (const affected of vuln.affected ?? []) {
    for (const range of affected.ranges ?? []) {
      for (const event of range.events ?? []) {
        if (event.fixed) return event.fixed;
      }
    }
  }
  return undefined;
}

export function mapOsvVuln(vuln: OsvApiVuln): OsvVuln {
  const mapped: OsvVuln = { id: vuln.id, severity: severityOf(vuln) };
  if (vuln.summary) mapped.summary = vuln.summary;
  const fixedIn = fixedVersionOf(vuln);
  if (fixedIn) mapped.fixedIn = fixedIn;
  return mapped;
}

export interface OsvClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
}

/** OSV query client with an in-memory cache for the duration of one invocation. */
export function createOsvClient(options: OsvClientOptions = {}): OsvClient {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const endpoint = options.endpoint ?? OSV_ENDPOINT;
  const cache = new Map<string, OsvVuln[]>();

  return {
    async query(pkg: OsvQuery): Promise<OsvVuln[]> {
      const key = `${pkg.name}@${pkg.version}`;
      const cached = cache.get(key);
      if (cached) return cached;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await doFetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            package: { name: pkg.name, ecosystem: pkg.ecosystem },
            version: pkg.version,
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`OSV responded ${response.status} for ${pkg.name}@${pkg.version}`);
        }
        const parsed = osvSchema.safeParse(await response.json());
        if (!parsed.success) {
          throw new Error(`OSV returned an unexpected payload for ${pkg.name}@${pkg.version}`);
        }
        const vulns = (parsed.data.vulns ?? []).map(mapOsvVuln);
        cache.set(key, vulns);
        return vulns;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new Error(`OSV request timed out after ${timeoutMs}ms`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
