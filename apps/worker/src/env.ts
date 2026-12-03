import type { QueueJob } from "./jobs.js";
import type { AnalyticsSink } from "./metrics.js";

export interface Env {
  /** Secrets and vars from wrangler.toml plus `wrangler secret put`. */
  GITHUB_APP_ID: string;
  GITHUB_PRIVATE_KEY: string;
  GITHUB_WEBHOOK_SECRET: string;
  DEDUPE: KVNamespace;
  REVIEW_QUEUE: Queue<QueueJob>;
  ENVIRONMENT?: string;
  DASHBOARD_ORIGIN?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  OSV_ENDPOINT?: string;
  NPM_ENDPOINT?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_KEY?: string;
  /** Optional Analytics Engine dataset; see wrangler.toml. */
  ANALYTICS?: AnalyticsSink;
}

export interface AppSetupConfig {
  appId: string;
  privateKey: string;
  webhookSecret: string;
}

/** Fail fast on a missing binding instead of throwing an opaque 500 mid-review. */
export function readAppSetup(env: Env): AppSetupConfig {
  const missing = (
    ["GITHUB_APP_ID", "GITHUB_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET"] as const
  ).filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`missing required configuration: ${missing.join(", ")}`);
  }
  return {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_PRIVATE_KEY,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
  };
}
