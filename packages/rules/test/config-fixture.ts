import { defaultConfig, type Config } from "@repo-doctor/core";

/** Default config with per-test overrides without repeating the whole shape. */
export function dbConfig(patch: Partial<Config> = {}): Config {
  const config = defaultConfig();
  return {
    ...config,
    ...patch,
    rules: {
      ...config.rules,
      ...(patch.rules ?? {}),
    },
  };
}
