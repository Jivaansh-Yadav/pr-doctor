import { useEffect, useMemo, useState } from "react";
import type { RepositoryListItem, RepositoryReport } from "../api.js";
import { assessmentOf, buildPortfolio, buildReport, portfolioActions, riskOf, type Report } from "../model.js";
import { relativeTime, shortSha } from "../format.js";
import { Card, EmptyState, MicroLabel, Pill } from "../components/ui.js";
import { DistributionBars, ScoreBar, SeverityBar } from "../components/charts.js";

export function PortfolioView({
  repos,
  loadReport,
  onOpen,
  onAdd,
}: {
  repos: RepositoryListItem[];
  loadReport: (fullName: string) => Promise<RepositoryReport>;
  onOpen: (fullName: string) => void;
  onAdd: () => void;
}) {
  const portfolio = useMemo(() => buildPortfolio(repos), [repos]);
  const [reports, setReports] = useState<Map<string, Report>>(new Map());

  const targets = useMemo(
    () =>
      portfolio.watchlist
        .filter((item) => assessmentOf(item) !== null)
        .slice(0, 4)
        .map((item) => item.fullName),
    [portfolio.watchlist],
  );
  const targetKey = targets.join(",");

  useEffect(() => {
    let cancelled = false;
    for (const fullName of targetKey === "" ? [] : targetKey.split(",")) {
      if (reports.has(fullName)) continue;
      void loadReport(fullName)
        .then((raw) => {
          if (cancelled) return;
          setReports((current) => {
            if (current.has(fullName)) return current;
            const next = new Map(current);
            next.set(fullName, buildReport(raw));
            return next;
          });
        })
        .catch(() => {
          // The register already shows the repository; a missing report is not a page-level error.
        });
    }
    return () => {
      cancelled = true;
    };
    // `reports` is deliberately out of the dependency list: it is the cache being filled.
  }, [targetKey, loadReport]);

  const actions = useMemo(() => portfolioActions([...reports.values()]), [reports]);

  if (repos.length === 0) {
    return (
      <EmptyState
        title="No repositories yet"
        hint="Install the GitHub App, add a repository by name, or import the ones your token can see."
        action={
          <button type="button" className="button" onClick={onAdd}>
            Add repository
          </button>
        }
      />
    );
  }

  return (
    <div className="portfolio">
      <header className="page-head">
        <div>
          <MicroLabel>Estate overview</MicroLabel>
          <h1>Portfolio</h1>
          <p className="lede">{portfolio.headline}</p>
        </div>
        <div className="page-actions">
          <span className="muted small">
            {portfolio.staleAfter === null
              ? "No scans yet"
              : portfolio.staleAfter === 0
                ? "All scans from today"
                : `Oldest scan ${portfolio.staleAfter} days ago`}
          </span>
          <button type="button" className="button button--ghost" onClick={onAdd}>
            Add repository
          </button>
        </div>
      </header>

      <div className="kpis">
        <div className="kpi">
          <MicroLabel>Repositories</MicroLabel>
          <strong>{portfolio.total}</strong>
          <span className="kpi-foot">
            {portfolio.scanned} scanned
            {portfolio.unscanned > 0 ? ` · ${portfolio.unscanned} waiting` : ""}
          </span>
        </div>
        <div className="kpi">
          <MicroLabel>Average score</MicroLabel>
          <strong className={`tone-text-${portfolio.averageScore >= 90 ? "good" : portfolio.averageScore >= 75 ? "warn" : "bad"}`}>
            {portfolio.averageScore}
          </strong>
          <span className="kpi-foot">median {portfolio.medianScore}</span>
        </div>
        <div className="kpi">
          <MicroLabel>Open critical</MicroLabel>
          <strong className={portfolio.counts.critical > 0 ? "tone-text-bad" : undefined}>{portfolio.counts.critical}</strong>
          <span className="kpi-foot">across {portfolio.atRisk} {portfolio.atRisk === 1 ? "repository" : "repositories"}</span>
        </div>
        <div className="kpi">
          <MicroLabel>Open high</MicroLabel>
          <strong className={portfolio.counts.high > 0 ? "tone-text-warn" : undefined}>{portfolio.counts.high}</strong>
          <span className="kpi-foot">{portfolio.counts.medium} medium behind them</span>
        </div>
      </div>

      <div className="portfolio-grid">
        <div className="stack">
          <Card
            title="Risk register"
            subtitle="Sorted by what would hurt first: criticals, then high findings, then the score."
            action={<span className="muted small">{portfolio.total} watched</span>}
            padded={false}
          >
            <div className="table-scroll">
              <table className="table register">
                <thead>
                  <tr>
                    <th scope="col">Repository</th>
                    <th scope="col">Score</th>
                    <th scope="col">Critical</th>
                    <th scope="col">High</th>
                    <th scope="col">Last scan</th>
                  </tr>
                </thead>
                <tbody>
                  {portfolio.watchlist.map((item) => {
                    const latest = assessmentOf(item);
                    return (
                      <tr
                        key={item.fullName}
                        className={latest === null ? "is-unscanned register-row" : "register-row"}
                        onClick={() => onOpen(item.fullName)}
                      >
                        <td>
                          <button type="button" className="repo-link" onClick={() => onOpen(item.fullName)}>
                            <span className="repo-owner">{item.owner}/</span>
                            {item.name}
                          </button>
                          {item.isPrivate ? <span className="lock" title="Private repository">private</span> : null}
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
                          {latest && latest.counts.critical > 0 ? (
                            <Pill tone="bad">{latest.counts.critical}</Pill>
                          ) : (
                            <span className="muted">0</span>
                          )}
                        </td>
                        <td>
                          {latest && latest.counts.high > 0 ? (
                            <span className="tone-text-warn">{latest.counts.high}</span>
                          ) : (
                            <span className="muted">0</span>
                          )}
                        </td>
                        <td className="nowrap">
                          {latest ? (
                            <span title={`${shortSha(latest.commitSha)} · ${new Date(latest.createdAt).toISOString()}`}>
                              {relativeTime(latest.createdAt)}
                            </span>
                          ) : (
                            <span className="muted">not scanned</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Exposure" subtitle="All open findings, by severity">
            <SeverityBar counts={portfolio.counts} />
            <p className="muted small card-note">
              {portfolio.watchlist.filter((item) => riskOf(item) > 0).length} of {portfolio.scanned} scanned repositories carry something open.
            </p>
          </Card>
        </div>

        <div className="stack">
          <Card title="Assessment mix" subtitle="Repositories per health band">
            <DistributionBars bands={portfolio.distribution} />
          </Card>

          <Card title="Latest activity">
            <ul className="activity">
              {portfolio.recent.map((item) => (
                <li key={item.fullName}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => onOpen(item.fullName)}
                    title={item.fullName}
                  >
                    {item.fullName}
                  </button>
                  <span className="muted small activity-meta">
                    {item.score} ·{" "}
                    {item.findings === 0 ? "clean" : `${item.findings} ${item.findings === 1 ? "finding" : "findings"}`} ·{" "}
                    {relativeTime(item.at)}
                  </span>
                </li>
              ))}
              {portfolio.recent.length === 0 ? <li className="muted small">Nothing scanned yet.</li> : null}
            </ul>
          </Card>
        </div>
      </div>

      <Card
        title="What to fix first"
        subtitle="The same rule across several repositories is one piece of work, not five."
        action={<span className="muted small">from the four riskiest reports</span>}
      >
        {actions.length === 0 ? (
          <p className="muted">
            {reports.size === 0 ? "Reading the riskiest reports…" : "Nothing critical or high is open in the riskiest repositories."}
          </p>
        ) : (
          <ol className="actions-list">
            {actions.map((action, index) => (
              <li key={action.rule} className="action">
                <span className="action-index" aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <div className="rx-head">
                    <code className="rule-id">{action.rule}</code>
                    <h3 className="rx-title">{action.ruleTitle}</h3>
                    <Pill tone={action.severity === "critical" ? "bad" : "warn"}>{action.count} open</Pill>
                  </div>
                  <p className="action-fix">{action.fix}</p>
                  <div className="rx-meta">
                    {action.repositories.slice(0, 4).map((repo) => (
                      <button key={repo} type="button" className="tag" onClick={() => onOpen(repo)}>
                        {repo}
                      </button>
                    ))}
                    {action.repositories.length > 4 ? (
                      <span className="muted small">+{action.repositories.length - 4} more</span>
                    ) : null}
                    <a href={action.docsUrl} target="_blank" rel="noreferrer" className="action-docs">
                      Rule docs <span aria-hidden="true">↗</span>
                    </a>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
