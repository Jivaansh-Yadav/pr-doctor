import { useMemo, useState } from "react";
import type { RepositoryReport } from "../api.js";
import { buildReport } from "../model.js";
import { PASS_LABEL } from "../model.js";
import { fullDate, relativeTime, shortSha, signed } from "../format.js";
import { Card, MicroLabel, Pill, SeverityDot } from "../components/ui.js";
import { HeatGrid, ScoreBar, ScoreRing, ScoreTrend, SeverityBar, WeeklyBars } from "../components/charts.js";
import { PanelGrid } from "../components/PanelGrid.js";
import { PrescriptionList } from "../components/Prescription.js";
import { Ledger } from "../components/Ledger.js";

export function ReportView({ raw, demo, onBack }: { raw: RepositoryReport; demo: boolean; onBack: () => void }) {
  const report = useMemo(() => buildReport(raw), [raw]);
  const repoUrl = `https://github.com/${report.fullName}`;
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  async function exportPdf() {
    setExporting(true);
    setExportError(null);
    try {
      // pdf-lib is a third of a megabyte; only the click pays for it.
      const { downloadReportPdf } = await import("../pdf/report.js");
      await downloadReportPdf(report, { sample: demo });
    } catch {
      setExportError("The PDF could not be built.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="report">
      <nav className="crumbs" aria-label="Breadcrumb">
        <button type="button" className="link" onClick={onBack}>
          Portfolio
        </button>
        <span aria-hidden="true">/</span>
        <span>{report.repository.owner}</span>
        <span aria-hidden="true">/</span>
        <span className="mono">{report.repository.name}</span>
        <span className="crumbs-end">
          {exportError === null ? null : (
            <span className="crumbs-note" role="status">
              {exportError}
            </span>
          )}
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={exportPdf}
            disabled={exporting}
          >
            {exporting ? "Building PDF" : "Export PDF"}
          </button>
        </span>
      </nav>

      <header className="report-head">
        <div className="report-identity">
          <div className="report-tags">
            <Pill tone="accent">{report.repository.isPrivate ? "Private" : "Public"}</Pill>
            <Pill tone={report.verdict === "critical" ? "bad" : report.verdict === "watch" ? "warn" : "good"}>
              {report.verdict === "critical"
                ? "Action needed"
                : report.verdict === "at-risk"
                  ? "At risk"
                  : report.verdict === "watch"
                    ? "Watch"
                    : "Healthy"}
            </Pill>
            {report.latest ? <span className="muted small">last review {relativeTime(report.latest.createdAt)}</span> : null}
          </div>
          <h1>{report.fullName}</h1>
          <p className="report-meta">
            {report.scan ? (
              <>
                <span>
                  Full scan {relativeTime(report.scan.createdAt)} ·{" "}
                  <span className="mono">{shortSha(report.scan.commitSha)}</span>
                </span>
                <a href={report.scan ? `https://github.com/${report.fullName}/commit/${report.scan.commitSha}` : repoUrl} target="_blank" rel="noreferrer">
                  Open commit <span aria-hidden="true">↗</span>
                </a>
              </>
            ) : (
              <span>No full scan stored yet.</span>
            )}
            <a href={repoUrl} target="_blank" rel="noreferrer">
              Repository <span aria-hidden="true">↗</span>
            </a>
          </p>
        </div>

        <div className="report-score">
          <ScoreRing score={report.score} grade={report.grade} />
          <div className={`delta delta--${report.delta > 0 ? "good" : report.delta < 0 ? "bad" : "flat"}`}>
            {report.delta === 0 ? "unchanged" : `${signed(report.delta)} pts`}
            <span className="delta-ref">vs previous scan</span>
          </div>
        </div>
      </header>

      <div className="kpis">
        <div className="kpi">
          <MicroLabel>Open findings</MicroLabel>
          <strong>{report.openFindings}</strong>
          <span className="kpi-foot">
            across {report.prescriptions.length} {report.prescriptions.length === 1 ? "rule" : "rules"}
          </span>
        </div>
        <div className="kpi">
          <MicroLabel>Critical / high</MicroLabel>
          <strong>
            <span className={report.counts.critical > 0 ? "tone-text-bad" : undefined}>{report.counts.critical}</span>
            <span className="kpi-divider">/</span>
            <span className={report.counts.high > 0 ? "tone-text-warn" : undefined}>{report.counts.high}</span>
          </strong>
          <span className="kpi-foot">severity of what is open</span>
        </div>
        <div className="kpi">
          <MicroLabel>Risk exposure</MicroLabel>
          <strong>{report.exposure}</strong>
          <span className="kpi-foot">weighted points, lower is better</span>
        </div>
        <div className="kpi">
          <MicroLabel>Reviews</MicroLabel>
          <strong>{report.stats.reviews}</strong>
          <span className="kpi-foot">
            {report.stats.cleanReviews} clean · {report.stats.findingsClosed} closed
          </span>
        </div>
      </div>

      <Card className="assessment">
        <div className="assessment-head">
          <MicroLabel>Assessment</MicroLabel>
          <p className="assessment-headline">{report.headline}</p>
        </div>
        <ul className="diagnosis">
          {report.diagnosis.map((line) => (
            <li key={line.text} className={`diagnosis-item tone-${line.tone}`}>
              <span className={`diagnosis-mark tone-bg-${line.tone}`} aria-hidden="true" />
              <span>{line.text}</span>
            </li>
          ))}
        </ul>
        {report.nextAction ? (
          <div className="rx-note">
            <MicroLabel>Start here</MicroLabel>
            <p>{report.nextAction}</p>
          </div>
        ) : null}
      </Card>

      <Card
        title="Test panels"
        subtitle="Each rule family is one panel, folded to a line that keeps its status and score in view. Open a panel to see what it found."
      >
        <PanelGrid panels={report.panels} scope={report.fullName} />
      </Card>

      <Card
        title="Score and intake"
        subtitle="The line is every full scan. Faint dots are pull requests and commit passes, which score a diff rather than the branch."
      >
        <div className="chart-legend">
          <span>
            <span className="legend-line" aria-hidden="true" /> Full scan
          </span>
          <span>
            <span className="legend-dot" aria-hidden="true" /> Diff pass
          </span>
          <span className="muted">
            {report.series.scoreThen !== null ? `${report.series.scoreThen} → ${report.score} over twelve weeks` : ""}
          </span>
        </div>
        <ScoreTrend points={report.series.points} />
        <div className="intake">
          <div className="intake-head">
            <MicroLabel>Findings introduced per week</MicroLabel>
            <SeverityBar counts={report.series.weeks.reduce(
              (sum, week) => ({
                critical: sum.critical + week.findings.critical,
                high: sum.high + week.findings.high,
                medium: sum.medium + week.findings.medium,
                low: sum.low + week.findings.low,
                info: 0,
              }),
              { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
            )} compact />
          </div>
          <WeeklyBars weeks={report.series.weeks} />
        </div>
      </Card>

      <div className="split">
        <div className="stack">
          <Card
            title={
              <>
                <span className="rx-mark">Rx</span> Prescription
              </>
            }
            subtitle="Ranked by severity. Every line links to the commit and the line that needs the change."
          >
            <PrescriptionList items={report.prescriptions} />
          </Card>

          {report.files.length > 0 ? (
            <Card title="Worst files">
              <ul className="file-list">
                {report.files.slice(0, 5).map((file) => (
                  <li key={file.path}>
                    <span className="file-path mono">{file.path}</span>
                    <span className="file-counts">
                      {file.counts.critical > 0 ? <SeverityDot severity="critical" /> : null}
                      {file.counts.high > 0 ? <SeverityDot severity="high" /> : null}
                      {file.counts.medium > 0 ? <SeverityDot severity="medium" /> : null}
                      <strong>{file.findings}</strong>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card title="Exposure">
            <SeverityBar counts={report.counts} />
            <p className="muted small card-note">
              {report.openFindings} open findings weigh {report.exposure} points against the score.
            </p>
          </Card>

          <Card title="When findings arrive" subtitle="Last twelve weeks">
            <HeatGrid days={report.series.days} />
          </Card>
        </div>
      </div>

      <Card
        title="Findings ledger"
        subtitle={`Everything open on the last full scan${report.scan ? ` (${fullDate(report.scan.createdAt)})` : ""}.`}
      >
        <Ledger findings={report.ledger} />
      </Card>

      <Card title="Scored commits" subtitle="Every pass stored for this repository, newest first.">
        <div className="table-scroll">
          <table className="table commits-table">
            <thead>
              <tr>
                <th scope="col">Commit</th>
                <th scope="col">Pass</th>
                <th scope="col">Score</th>
                <th scope="col">Findings</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {report.commits.slice(0, 12).map((commit) => (
                <tr key={`${commit.sha}-${commit.at}`}>
                  <td>
                    <a className="mono sha" href={commit.url} target="_blank" rel="noreferrer">
                      {shortSha(commit.sha)}
                    </a>
                  </td>
                  <td className="nowrap">
                    {commit.pullUrl === null ? null : (
                      <a className="link" href={commit.pullUrl} target="_blank" rel="noreferrer">
                        {PASS_LABEL[commit.pass]} (#{commit.pullNumber})
                      </a>
                    )}
                    {commit.pullUrl === null && commit.pass === "commit" ? (
                      <a className="link" href={commit.url} target="_blank" rel="noreferrer">
                        {PASS_LABEL[commit.pass]}
                      </a>
                    ) : null}
                    {commit.pullUrl === null && commit.pass !== "commit" ? PASS_LABEL[commit.pass] : null}
                  </td>
                  <td>
                    <ScoreBar score={commit.score} />
                    <span className="score-number">{commit.score}</span>
                  </td>
                  <td>
                    {commit.findings === 0 ? (
                      <span className="muted">clean</span>
                    ) : (
                      <span className="tone-text-warn">{commit.findings}</span>
                    )}
                  </td>
                  <td className="nowrap" title={fullDate(commit.at)}>
                    {relativeTime(commit.at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
