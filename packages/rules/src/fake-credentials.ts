/**
 * Credential-shaped test values.
 *
 * A rule that detects `sb_secret_…` needs a string that looks like `sb_secret_…` in order to prove
 * it still fires — in a test, in a fixture, in a benchmark case. Assembling those values from
 * adjacent literals keeps every one of them out of the repository's own files, so a clone does not
 * trip GitHub's push protection (or, more embarrassingly, this tool's own review), while the code
 * under test still sees the assembled string at runtime.
 *
 * Fixtures and benchmark cases refer to a value as `{{NAME}}`; `expandCredentials` fills it in.
 */
export const FAKE_CREDENTIALS: Record<string, string> = {
  STRIPE_LIVE_KEY: "sk_" + "live_" + "51H8xQ2LkdIwHu7ix7bYqW1aBcDeFgHiJkLmNoPqRsTuVwXyZ",
  SLACK_BOT_TOKEN: "xox" + "b-" + "123456789012-abcdefghijklmnopqrstuvwx",
  GOOGLE_API_KEY: "AIza" + "SyB9xQ2LkdIwHu7ix7bYqW1aBcDeFgHiJkk",
  SUPABASE_SECRET_KEY: "sb_" + "secret_" + "k3Jd8sPqLm2NvX7Ra9BcT4WfGh",
};

/** Replace every `{{NAME}}` with its fake credential; unknown placeholders are left alone. */
export function expandCredentials(text: string): string {
  return text.replace(
    /\{\{([A-Z_]+)\}\}/g,
    (whole, name: string) => FAKE_CREDENTIALS[name] ?? whole,
  );
}
