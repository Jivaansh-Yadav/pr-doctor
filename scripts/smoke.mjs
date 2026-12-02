/**
 * Post-deploy smoke test. Three requests that would have caught every outage we have had: the worker
 * is up, the public API answers, and the dashboard is being served.
 *
 *   SMOKE_URL=https://api.example.com SMOKE_DASHBOARD_URL=https://app.example.com node scripts/smoke.mjs
 */

const apiBase = (process.env.SMOKE_URL ?? "").replace(/\/$/, "");
const dashboardBase = (process.env.SMOKE_DASHBOARD_URL ?? "").replace(/\/$/, "");

if (!apiBase) {
  console.error("SMOKE_URL is not set; nothing to check.");
  process.exit(1);
}

const failures = [];

async function check(name, url, accept) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const body = await response.text();
    const problem = accept(response, body);
    if (problem) {
      failures.push(`${name}: ${problem} (${response.status} ${url})`);
      console.log(`FAIL ${name} — ${problem}`);
    } else {
      console.log(`ok   ${name} — ${response.status}`);
    }
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    console.log(`FAIL ${name} — unreachable`);
  } finally {
    clearTimeout(timer);
  }
}

await check("healthz", `${apiBase}/healthz`, (response, body) => {
  if (response.status !== 200) return "expected 200";
  try {
    const payload = JSON.parse(body);
    if (payload.ok !== true) return "expected { ok: true }";
  } catch {
    return "response is not JSON";
  }
  return null;
});

// A public repository that probably does not exist: any 2xx/4xx proves routing and the store work.
await check("public api", `${apiBase}/api/public/repositories/octocat/hello-world`, (response) =>
  response.status >= 500 ? `unexpected ${response.status}` : null,
);

if (dashboardBase) {
  await check("dashboard", dashboardBase, (response, body) => {
    if (response.status !== 200) return "expected 200";
    return body.includes("<div id=\"root\"") ? null : "missing the app root";
  });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}

console.log("\nAll smoke checks passed.");
