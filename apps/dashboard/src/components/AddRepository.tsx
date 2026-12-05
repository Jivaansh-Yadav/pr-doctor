import { useState } from "react";
import { ApiError, fetchGitHubRepositories, parseFullName, type GitHubRepository } from "../api.js";
import { relativeTime } from "../format.js";
import { Card, MicroLabel, Pill } from "../components/ui.js";

export function AddRepositoryForm({
  onAdd,
  label = "Add repository",
  hint = "owner/name, or paste the GitHub URL.",
}: {
  onAdd: (fullName: string) => Promise<string | null>;
  label?: string;
  hint?: string;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const parsed = parseFullName(value);
    if (parsed === null) {
      setError("That is not a repository. Use owner/name.");
      return;
    }
    setBusy(true);
    setError(null);
    const problem = await onAdd(parsed);
    setBusy(false);
    if (problem) {
      setError(problem);
      return;
    }
    setValue("");
    setDone(parsed);
  }

  return (
    <form className="add-form" onSubmit={submit}>
      <label className="field">
        <span className="field-label">{hint}</span>
        <div className="field-row">
          <input
            type="text"
            value={value}
            placeholder="acme/api"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
              setDone(null);
            }}
          />
          <button type="submit" className="button" disabled={busy || value.trim() === ""}>
            {busy ? "Checking…" : label}
          </button>
        </div>
      </label>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {done ? <p className="form-ok">{done} added.</p> : null}
    </form>
  );
}

function tokenKey(): string {
  return "repo-doctor.github-token";
}

export function GitHubImport({
  watched,
  onAdd,
}: {
  watched: Set<string>;
  onAdd: (fullName: string) => Promise<string | null>;
}) {
  const [token, setToken] = useState(() => sessionStorage.getItem(tokenKey()) ?? "");
  const [rows, setRows] = useState<GitHubRepository[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  async function load(event: React.FormEvent) {
    event.preventDefault();
    if (token.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      const list = await fetchGitHubRepositories(token.trim());
      sessionStorage.setItem(tokenKey(), token.trim());
      setRows(list);
    } catch (problem) {
      setRows(null);
      setError(problem instanceof ApiError ? problem.message : "GitHub could not be reached from this browser.");
    } finally {
      setBusy(false);
    }
  }

  function forget() {
    sessionStorage.removeItem(tokenKey());
    setToken("");
    setRows(null);
    setError(null);
  }

  const visible = (rows ?? []).filter((row) => row.fullName.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <Card
      title="Import from GitHub"
      subtitle="Reads the repositories your token can see: owned, collaborator, and organisation member."
      action={
        rows ? (
          <button type="button" className="link" onClick={forget}>
            Forget token
          </button>
        ) : null
      }
    >
      <form className="add-form" onSubmit={load}>
        <label className="field">
          <span className="field-label">Fine-grained token with read access to repository metadata</span>
          <div className="field-row">
            <input
              type="password"
              value={token}
              placeholder="github_pat_…"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setToken(event.target.value);
                setError(null);
              }}
            />
            <button type="submit" className="button" disabled={busy || token.trim() === ""}>
              {busy ? "Reading…" : "List repositories"}
            </button>
          </div>
        </label>
        <p className="field-note">
          The token stays in this tab: it is sent to <code>api.github.com</code> from the browser and never to this
          dashboard's server.
        </p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>

      {rows ? (
        <div className="import-list">
          <div className="import-head">
            <MicroLabel>{rows.length} repositories</MicroLabel>
            <label className="search search--small">
              <span className="sr-only">Filter repositories</span>
              <input
                type="search"
                value={filter}
                placeholder="Filter"
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
          </div>
          <ul>
            {visible.slice(0, 40).map((row) => {
              const [owner = "", name = ""] = row.fullName.split("/");
              const already = watched.has(row.fullName.toLowerCase());
              return (
                <li key={row.fullName}>
                  <div className="import-name">
                    <span className="repo-owner">{owner}/</span>
                    {name}
                    {row.private ? <Pill tone="neutral">private</Pill> : null}
                  </div>
                  <div className="import-meta">
                    {row.language ? <span>{row.language}</span> : null}
                    {row.pushedAt ? <span>pushed {relativeTime(row.pushedAt)}</span> : null}
                  </div>
                  {already ? (
                    <span className="muted small">watched</span>
                  ) : (
                    <button
                      type="button"
                      className="button button--small"
                      onClick={async () => {
                        const problem = await onAdd(row.fullName);
                        if (problem) setError(problem);
                      }}
                    >
                      Add
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {visible.length === 0 ? <p className="muted small">Nothing matches that filter.</p> : null}
        </div>
      ) : null}
    </Card>
  );
}
