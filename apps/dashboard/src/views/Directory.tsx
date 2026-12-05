import { assessmentOf, riskOf } from "../model.js";
import type { RepositoryListItem } from "../api.js";
import { relativeTime, shortSha } from "../format.js";
import { Card, EmptyState, MicroLabel, Pill } from "../components/ui.js";
import { ScoreBar } from "../components/charts.js";
import { AddRepositoryForm, GitHubImport } from "../components/AddRepository.js";

export function DirectoryView({
  repos,
  added,
  demo,
  onAdd,
  onRemove,
  onOpen,
}: {
  repos: RepositoryListItem[];
  added: string[];
  demo: boolean;
  onAdd: (fullName: string) => Promise<string | null>;
  onRemove: (fullName: string) => void;
  onOpen: (fullName: string) => void;
}) {
  const watched = new Set(repos.map((item) => item.fullName.toLowerCase()));
  const addedSet = new Set(added.map((name) => name.toLowerCase()));

  return (
    <div className="directory">
      <header className="page-head">
        <div>
          <MicroLabel>Coverage</MicroLabel>
          <h1>Repositories</h1>
          <p className="lede">
            Every repository this dashboard watches: the ones the App is installed on, plus anything added here by
            hand.
          </p>
        </div>
        <div className="page-actions">
          <Pill tone={demo ? "warn" : "good"}>{demo ? "Sample mode" : "Live"}</Pill>
          <span className="muted small">{repos.length} watched</span>
        </div>
      </header>

      {repos.length === 0 ? (
        <EmptyState
          title="No repositories yet"
          hint="Add one by name below, or import the repositories your GitHub token can see."
        />
      ) : (
        <Card title="Watched" subtitle="Every repository this dashboard can open, in alphabetical order." padded={false}>
          <div className="table-scroll">
            <table className="table directory-table">
              <thead>
                <tr>
                  <th scope="col">Repository</th>
                  <th scope="col">Score</th>
                  <th scope="col">Open</th>
                  <th scope="col">Last scan</th>
                  <th scope="col" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {[...repos]
                  .sort((a, b) => a.fullName.localeCompare(b.fullName))
                  .map((item) => {
                    const latest = assessmentOf(item);
                    return (
                      <tr key={item.fullName}>
                        <td>
                          <button type="button" className="repo-link" onClick={() => onOpen(item.fullName)}>
                            <span className="repo-owner">{item.owner}/</span>
                            {item.name}
                          </button>
                          {addedSet.has(item.fullName.toLowerCase()) ? <span className="lock">added</span> : null}
                          {item.isPrivate ? <span className="lock">private</span> : null}
                        </td>
                        <td>
                          {latest ? (
                            <>
                              <ScoreBar score={latest.score} />
                              <span className="score-number">{latest.score}</span>
                            </>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          {latest ? (
                            latest.findings === 0 ? (
                              <span className="muted">clean</span>
                            ) : (
                              <span className="tone-text-warn">{latest.findings}</span>
                            )
                          ) : (
                            <span className="muted">not scanned</span>
                          )}
                        </td>
                        <td className="nowrap">
                          {latest ? (
                            <span title={new Date(latest.createdAt).toISOString()}>
                              {relativeTime(latest.createdAt)} · <span className="mono">{shortSha(latest.commitSha)}</span>
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="num nowrap">
                          <button type="button" className="row-go" onClick={() => onOpen(item.fullName)} aria-label={`Open ${item.fullName}`}>
                            →
                          </button>
                          {addedSet.has(item.fullName.toLowerCase()) ? (
                            <button
                              type="button"
                              className="link link--danger"
                              onClick={() => onRemove(item.fullName)}
                              aria-label={`Remove ${item.fullName}`}
                            >
                              remove
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <div className="split split--even">
        <Card
          title="Add by name"
          subtitle={
            demo
              ? "Sample mode: any owner/name produces a sample six-month history you can explore."
              : "The repository has to be installed with the App before a report exists."
          }
        >
          <AddRepositoryForm onAdd={onAdd} />
          <p className="muted small card-note">
            Repositories added here belong to this browser. Nothing is sent anywhere until you open the report.
          </p>
        </Card>

        <Card title="Coverage" subtitle="Why a repository might be missing">
          <ul className="notes">
            <li>
              <strong>Only what the App can see.</strong> The public API lists repositories the GitHub App is installed
              on and that the owner has made public.
            </li>
            <li>
              <strong>Private repositories stay private.</strong> They are hidden from the public API even when added
              by name.
            </li>
            <li>
              <strong>Risk is read from the last full scan.</strong> A pull request scores a diff; it cannot tell you
              the branch is clean.
            </li>
            <li>
              <strong>{repos.filter((item) => riskOf(item) === 0).length}</strong> repositories currently carry no
              measurable risk.
            </li>
          </ul>
        </Card>
      </div>

      <GitHubImport watched={watched} onAdd={onAdd} />
    </div>
  );
}
