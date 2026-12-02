import { defaultConfig } from "../src/config.js";
import type { Config } from "../src/types.js";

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
