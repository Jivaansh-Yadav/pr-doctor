import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  fetchRepositories,
  fetchReport,
  parseFullName,
  type RepositoryListItem,
  type RepositoryReport,
} from "./api.js";
import { MOCK_REPOSITORIES, mockListItem, mockReport } from "./mock.js";
import { assessmentOf } from "./model.js";
import { AddRepositoryForm } from "./components/AddRepository.js";
import { ErrorState, Skeleton, Spinner } from "./components/ui.js";
import { ReportView } from "./views/Report.js";
import { PortfolioView } from "./views/Portfolio.js";
import { DirectoryView } from "./views/Directory.js";

type Route = { name: "portfolio" } | { name: "directory" } | { name: "report"; fullName: string };

const ADDED_KEY = "repo-doctor.added";

function parseRoute(hash: string): Route {
  const clean = hash.replace(/^#\/?/, "").replace(/\/$/, "");
  if (clean === "" || clean === "portfolio") return { name: "portfolio" };
  if (clean === "repositories" || clean === "directory") return { name: "directory" };
  const match = /^r\/([^/]+)\/([^/]+)$/.exec(clean);
  if (match?.[1] && match[2]) return { name: "report", fullName: `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}` };
  return { name: "portfolio" };
}

function routeHash(route: Route): string {
  if (route.name === "directory") return "#/repositories";
  if (route.name === "report") return `#/r/${route.fullName}`;
  return "#/";
}

function loadAdded(): string[] {
  try {
    const raw = localStorage.getItem(ADDED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string" && parseFullName(entry) !== null);
  } catch {
    return [];
  }
}

function saveAdded(list: string[]): void {
  try {
    localStorage.setItem(ADDED_KEY, JSON.stringify(list));
  } catch {
    // Private mode: the list stays in memory for this visit.
  }
}

export default function App() {
  const [tracked, setTracked] = useState<RepositoryListItem[] | null>(null);
  const [demo, setDemo] = useState(false);
  const [added, setAdded] = useState<string[]>(() => loadAdded());
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [dialogOpen, setDialogOpen] = useState(false);
  const cache = useRef(new Map<string, RepositoryReport>());

  const boot = useCallback(async () => {
    setTracked(null);
    try {
      const list = await fetchRepositories();
      setTracked(list);
      setDemo(false);
    } catch {
      setTracked(MOCK_REPOSITORIES);
      setDemo(true);
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    if (window.location.hash === "") window.history.replaceState(null, "", "#/");
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialogOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const repos = useMemo(() => {
    const list = tracked ?? [];
    const seen = new Set(list.map((item) => item.fullName.toLowerCase()));
    const extra = added
      .filter((fullName) => !seen.has(fullName.toLowerCase()))
      .map((fullName) => {
        if (demo) return mockListItem(fullName);
        const [owner = "", name = ""] = fullName.split("/");
        return { owner, name, fullName, isPrivate: false, latest: null, latestScan: null };
      });
    return [...list, ...extra];
  }, [tracked, added, demo]);

  const loadReport = useCallback(
    async (fullName: string): Promise<RepositoryReport> => {
      const key = fullName.toLowerCase();
      const cached = cache.current.get(key);
      if (cached) return cached;
      const [owner = "", name = ""] = fullName.split("/");
      const raw = demo ? mockReport(fullName) : await fetchReport(owner, name);
      cache.current.set(key, raw);
      return raw;
    },
    [demo],
  );

  const navigate = useCallback((next: Route) => {
    window.location.hash = routeHash(next);
    setRoute(next);
    setDialogOpen(false);
  }, []);

  const open = useCallback((fullName: string) => navigate({ name: "report", fullName }), [navigate]);

  const addRepository = useCallback(
    async (fullName: string): Promise<string | null> => {
      const dup = repos.some((item) => item.fullName.toLowerCase() === fullName.toLowerCase());
      if (dup) return "That repository is already watched.";
      if (!demo) {
        const [owner = "", name = ""] = fullName.split("/");
        try {
          const raw = await fetchReport(owner, name);
          cache.current.set(fullName.toLowerCase(), raw);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            return "No public reviews are stored for that repository. Install the App, make it public, or check the spelling.";
          }
          return "The API did not answer. Try again in a moment.";
        }
      }
      const next = [...added, fullName];
      setAdded(next);
      saveAdded(next);
      open(fullName);
      return null;
    },
    [added, demo, open, repos],
  );

  const removeRepository = useCallback(
    (fullName: string) => {
      const next = added.filter((entry) => entry.toLowerCase() !== fullName.toLowerCase());
      setAdded(next);
      saveAdded(next);
      cache.current.delete(fullName.toLowerCase());
    },
    [added],
  );

  useEffect(() => {
    document.title =
      route.name === "report"
        ? `${route.fullName} · repo-doctor`
        : route.name === "directory"
          ? "Repositories · repo-doctor"
          : "Portfolio · repo-doctor";
  }, [route]);

  return (
    <div className="app">
      <aside className="rail">
        <a className="brand" href="#/" aria-label="repo-doctor portfolio">
          <svg viewBox="0 0 24 24" aria-hidden="true" className="brand-mark">
            <rect x="2" y="2" width="20" height="20" rx="6" />
            <path d="M12 7v10M7 12h10" />
          </svg>
          <span>
            repo-doctor
            <em>analytics</em>
          </span>
        </a>

        <nav className="rail-nav" aria-label="Sections">
          <a href="#/" className={route.name === "portfolio" ? "is-active" : undefined}>
            Portfolio
          </a>
          <a href="#/repositories" className={route.name === "directory" ? "is-active" : undefined}>
            Repositories
          </a>
        </nav>

        <div className="rail-section">
          <div className="rail-head">
            <span>Watched</span>
            <span className="rail-count">{repos.length}</span>
          </div>
          {tracked === null ? (
            <Skeleton rows={5} />
          ) : repos.length === 0 ? (
            <p className="muted small rail-empty">Nothing yet.</p>
          ) : (
            <ul className="rail-repos">
              {[...repos]
                .sort((a, b) => a.fullName.localeCompare(b.fullName))
                .map((item) => {
                  const latest = assessmentOf(item);
                  const tone = latest === null ? "none" : latest.score >= 90 ? "good" : latest.score >= 75 ? "warn" : "bad";
                  const active = route.name === "report" && route.fullName.toLowerCase() === item.fullName.toLowerCase();
                  return (
                    <li key={item.fullName}>
                      <button
                        type="button"
                        className={`rail-repo${active ? " is-active" : ""}`}
                        onClick={() => open(item.fullName)}
                      >
                        <span className={`rail-score tone-text-${tone === "none" ? "neutral" : tone}`}>
                          {latest ? latest.score : "—"}
                        </span>
                        <span className="rail-name">
                          <span className="rail-owner">{item.owner}/</span>
                          {item.name}
                        </span>
                        {latest && latest.counts.critical > 0 ? (
                          <span className="rail-critical" title={`${latest.counts.critical} critical open`} />
                        ) : null}
                      </button>
                    </li>
                  );
                })}
            </ul>
          )}
          <button type="button" className="rail-add" onClick={() => setDialogOpen(true)}>
            <span aria-hidden="true">+</span> Add repository
          </button>
        </div>

        <div className="rail-foot">
          <span className={`badge ${tracked === null ? "badge--idle" : demo ? "badge--warn" : "badge--good"}`}>
            {tracked === null ? "Reading" : demo ? "Sample data" : "Live"}
          </span>
          <span className="muted small">v0.3.0</span>
        </div>
      </aside>

      <main className="main">
        {demo ? (
          <p className="banner">
            <strong>Sample data</strong> — synthetic six-month history. Run <code>pnpm dev:worker</code> for live
            reviews.
          </p>
        ) : null}

        {tracked === null ? (
          <div className="report-loading">
            <Spinner label="Reading the estate" />
            <Skeleton rows={6} />
          </div>
        ) : route.name === "portfolio" ? (
          <PortfolioView
            repos={repos}
            loadReport={loadReport}
            onOpen={open}
            onAdd={() => setDialogOpen(true)}
          />
        ) : route.name === "directory" ? (
          <DirectoryView
            repos={repos}
            added={added}
            demo={demo}
            onAdd={addRepository}
            onRemove={removeRepository}
            onOpen={open}
          />
        ) : (
          <ReportRoute
            fullName={route.fullName}
            loadReport={loadReport}
            demo={demo}
            onBack={() => navigate({ name: "portfolio" })}
          />
        )}
      </main>

      {dialogOpen ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setDialogOpen(false)}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="add-title">Add a repository</h2>
            <p className="muted">
              {demo
                ? "Sample mode: type any owner/name and a sample report is generated for it."
                : "Only repositories the App can see have reports. Private ones are hidden from the public API."}
            </p>
            <AddRepositoryForm onAdd={addRepository} label="Add and open" hint="owner/name or GitHub URL" />
            <button type="button" className="link modal-close" onClick={() => setDialogOpen(false)}>
              Close
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ReportRoute({
  fullName,
  loadReport,
  demo,
  onBack,
}: {
  fullName: string;
  loadReport: (fullName: string) => Promise<RepositoryReport>;
  demo: boolean;
  onBack: () => void;
}) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "ready"; raw: RepositoryReport } | { status: "error"; message: string }
  >({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    loadReport(fullName)
      .then((raw) => {
        if (alive) setState({ status: "ready", raw });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        const message =
          error instanceof ApiError && error.status === 404
            ? "No public reviews are stored for this repository. It may be private, or the App is not installed on it."
            : "The report could not be loaded.";
        setState({ status: "error", message });
      });
    return () => {
      alive = false;
    };
  }, [fullName, loadReport]);

  if (state.status === "loading") {
    return (
      <div className="report-loading">
        <Spinner label={`Reading ${fullName}`} />
        <Skeleton rows={4} />
      </div>
    );
  }

  if (state.status === "error") {
    return <ErrorState message={state.message} onRetry={() => window.location.reload()} />;
  }

  if (state.raw.reviews.length === 0) {
    return (
      <div className="report">
        <nav className="crumbs" aria-label="Breadcrumb">
          <button type="button" className="link" onClick={onBack}>
            Portfolio
          </button>
          <span aria-hidden="true">/</span>
          <span className="mono">{fullName}</span>
        </nav>
        <h1>{fullName}</h1>
        <div className="state">
          <p className="state-title">No scans yet</p>
          <p className="muted">
            This repository is watched, but no review has been stored. Open a pull request or wait for the scheduled
            scan.
          </p>
        </div>
      </div>
    );
  }

  return <ReportView raw={state.raw} demo={demo} onBack={onBack} />;
}
