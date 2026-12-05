import { useMemo, useState } from "react";
import type { Severity } from "../api.js";
import type { LedgerFinding } from "../model.js";
import { SEVERITIES, SEVERITY_LABEL } from "../model.js";
import { relativeTime, shortSha } from "../format.js";
import { SeverityDot } from "./ui.js";

type Filter = Severity | "all";

export function Ledger({ findings }: { findings: LedgerFinding[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  const counts = useMemo(() => {
    const map = new Map<Filter, number>([["all", findings.length]]);
    for (const severity of SEVERITIES) {
      map.set(severity, findings.filter((finding) => finding.severity === severity).length);
    }
    return map;
  }, [findings]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return findings.filter((finding) => {
      if (filter !== "all" && finding.severity !== filter) return false;
      if (needle === "") return true;
      return (
        finding.rule.toLowerCase().includes(needle) ||
        finding.title.toLowerCase().includes(needle) ||
        finding.path.toLowerCase().includes(needle)
      );
    });
  }, [findings, filter, query]);

  if (findings.length === 0) {
    return (
      <div className="rx-empty">
        <p className="state-title">Nothing open</p>
        <p className="muted">The last full scan found nothing to fix. This is what a clean report looks like.</p>
      </div>
    );
  }

  return (
    <div className="ledger">
      <div className="ledger-tools">
        <div className="chips" role="group" aria-label="Filter by severity">
          {(["all", ...SEVERITIES] as Filter[]).map((option) => {
            const count = counts.get(option) ?? 0;
            if (option !== "all" && count === 0) return null;
            return (
              <button
                key={option}
                type="button"
                className={`chip${filter === option ? " is-active" : ""}`}
                onClick={() => setFilter(option)}
                aria-pressed={filter === option}
              >
                {option === "all" ? "All" : SEVERITY_LABEL[option]}
                <span className="chip-count">{count}</span>
              </button>
            );
          })}
        </div>
        <label className="search">
          <span className="sr-only">Search findings</span>
          <input
            type="search"
            value={query}
            placeholder="Rule, title or path"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>

      <div className="table-scroll">
        <table className="table ledger-table">
          <thead>
            <tr>
              <th scope="col">Severity</th>
              <th scope="col">Rule</th>
              <th scope="col">Location</th>
              <th scope="col">Finding</th>
              <th scope="col">Age</th>
              <th scope="col">Commit</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((finding) => (
              <tr key={`${finding.id}-${finding.path}-${finding.line}`}>
                <td>
                  <span className="sev-cell">
                    <SeverityDot severity={finding.severity} />
                    {SEVERITY_LABEL[finding.severity]}
                  </span>
                </td>
                <td>
                  <code className="rule-id">{finding.rule}</code>
                </td>
                <td className="loc">
                  <a href={finding.fileUrl} target="_blank" rel="noreferrer" title={`${finding.path}:${finding.line}`}>
                    {finding.path}
                    <span className="loc-line">:{finding.line}</span>
                  </a>
                </td>
                <td className="finding-cell">{finding.title}</td>
                <td className="nowrap" title={new Date(finding.firstSeen).toISOString()}>
                  {relativeTime(finding.firstSeen)}
                </td>
                <td>
                  <a className="mono sha" href={finding.commitUrl} target="_blank" rel="noreferrer">
                    {shortSha(finding.commitSha)}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {visible.length === 0 ? <p className="muted ledger-empty">No finding matches that filter.</p> : null}
    </div>
  );
}
