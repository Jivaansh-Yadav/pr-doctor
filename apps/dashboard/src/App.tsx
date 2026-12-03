import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, fetchRepositories, fetchSummary, type RepositoryRef, type RepositorySummary } from "./api.js";
import { MOCK_REPOSITORIES, MOCK_SUMMARY } from "./mock.js";
import { Card, EmptyState, ErrorState, LoadingState } from "./components/States.js";
import { ScoreGauge } from "./components/ScoreGauge.js";
import { RecentList, TopRules, relativeTime } from "./components/Metrics.js";
import { TrendChart } from "./components/TrendChart.js";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "empty" }
  | { status: "ready"; summary: RepositorySummary };

const VERDICT_LABEL: Record<"success" | "failure" | "neutral", string> = {
  success: "Passed",
  failure: "Blocked",
  neutral: "Needs attention",
};

export default function App() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [repositories, setRepositories] = useState<RepositoryRef[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const requestId = useRef(0);

  const loadSummary = useCallback(async (repository: RepositoryRef) => {
    const id = ++requestId.current;
    setState({ status: "loading" });
    try {
      const summary = await fetchSummary(repository.owner, repository.name);
      if (id === requestId.current) setState({ status: "ready", summary });
    } catch (error) {
      if (id !== requestId.current) return;
      const message = error instanceof ApiError ? error.message : "The API did not respond.";
      setState({ status: "error", message });
    }
  }, []);

  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const list = await fetchRepositories();
      if (list.length === 0) {
        setState({ status: "empty" });
        return;
      }
      setRepositories(list);
      const fromHash = window.location.hash.replace(/^#\/?/, "");
      const initial = list.find((repository) => repository.fullName === fromHash) ?? list[0];
      if (!initial) {
        setState({ status: "empty" });
        return;
      }
      setSelected(initial.fullName);
      await loadSummary(initial);
    } catch {
      // No Worker in dev or preview: show the sample dashboard, clearly labelled.
      setDemo(true);
      setRepositories(MOCK_REPOSITORIES);
      setSelected(MOCK_SUMMARY.repository.fullName);
      setState({ status: "ready", summary: MOCK_SUMMARY });
    }
  }, [loadSummary]);

  useEffect(() => {
    void load();
  }, [load]);

  const onSelect = (fullName: string) => {
    const repository = repositories.find((entry) => entry.fullName === fullName);
    if (!repository) return;
    setSelected(fullName);
    window.history.replaceState(null, "", `#/${fullName}`);
    if (demo) {
      setState({
        status: "ready",
        summary: {
          ...MOCK_SUMMARY,
          repository: { owner: repository.owner, name: repository.name, fullName: repository.fullName },
        },
      });
      return;
    }
    void loadSummary(repository);
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <svg viewBox="0 0 24 24" aria-hidden="true" className="brand-mark">
            <rect x="2" y="2" width="20" height="20" rx="6" />
            <path d="M12 7v10M7 12h10" />
          </svg>
          <span>repo-doctor</span>
        </div>

        {repositories.length > 0 ? (
          <label className="picker">
            <span className="sr-only">Repository</span>
            <select value={selected ?? ""} onChange={(event) => onSelect(event.target.value)}>
              {repositories.map((repository) => (
                <option key={repository.fullName} value={repository.fullName}>
                  {repository.fullName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </header>

      {demo ? <p className="banner">Sample data — connect the Worker to see live reviews.</p> : null}

      <main className="main">
        {state.status === "loading" ? <LoadingState /> : null}

        {state.status === "empty" ? (
          <EmptyState
            title="No repositories yet"
            hint="Install the GitHub App on a repository and open a pull request. The first review shows up here within a few seconds."
          />
        ) : null}

        {state.status === "error" ? (
          <ErrorState message={state.message} onRetry={() => void load()} />
        ) : null}

        {state.status === "ready" ? <Dashboard summary={state.summary} /> : null}
      </main>

      <footer className="footer">
        repo-doctor stores finding metadata only — never your source code. Reviews cover added lines.
      </footer>
    </div>
  );
}

function Dashboard({ summary }: { summary: RepositorySummary }) {
  const latest = summary.latest;

  if (latest === null) {
    return (
      <EmptyState
        title={`No reviews yet for ${summary.repository.fullName}`}
        hint="Open or update a pull request and repo-doctor will review it automatically."
      />
    );
  }

  return (
    <div className="grid">
      <Card>
        <div className="hero">
          <ScoreGauge score={latest.score} />
          <div className="hero-meta">
            <p className="eyebrow">Latest review</p>
            <h1 className="repo-name">{summary.repository.fullName}</h1>
            <p className="verdict">
              <span className={`dot dot--${latest.conclusion}`} />
              {VERDICT_LABEL[latest.conclusion]} · {latest.pullNumber === null ? "commit pass" : `PR #${latest.pullNumber}`} ·{" "}
              {relativeTime(latest.createdAt)}
            </p>
            <ul className="counts">
              <li>
                <span className="count-label">Critical</span>
                <span className="count-value tone-bad">{latest.counts.critical}</span>
              </li>
              <li>
                <span className="count-label">High</span>
                <span className="count-value tone-warn">{latest.counts.high}</span>
              </li>
              <li>
                <span className="count-label">Medium</span>
                <span className="count-value">{latest.counts.medium}</span>
              </li>
              <li>
                <span className="count-label">Low</span>
                <span className="count-value muted">{latest.counts.low}</span>
              </li>
            </ul>
          </div>
        </div>
      </Card>

      <Card title="Score trend">
        <TrendChart points={summary.trend} />
        <p className="muted small">
          {summary.totals.reviews} review{summary.totals.reviews === 1 ? "" : "s"} · {summary.totals.findings} finding
          {summary.totals.findings === 1 ? "" : "s"} recorded
        </p>
      </Card>

      <Card title="Top rules">
        <TopRules rules={summary.topRules} />
      </Card>

      <Card title="Recent pull requests" wide>
        <RecentList items={summary.recent} />
      </Card>
    </div>
  );
}
