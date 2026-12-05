import type { Panel, PanelStatus } from "../model.js";
import { PANEL_STATUS_LABEL } from "../model.js";
import { Sparkline } from "./charts.js";

const STATUS_TONE: Readonly<Record<PanelStatus, "good" | "warn" | "bad">> = {
  normal: "good",
  watch: "warn",
  attention: "warn",
  critical: "bad",
};

export function PanelGrid({ panels }: { panels: Panel[] }) {
  if (panels.length === 0) {
    return <p className="muted">No rule families have run on this repository yet.</p>;
  }

  return (
    <div className="panels">
      {panels.map((panel) => (
        <article key={panel.category} className={`panel panel--${panel.status}`}>
          <header className="panel-head">
            <h3 className="panel-title">{panel.label}</h3>
            <span className={`status status--${STATUS_TONE[panel.status]}`}>{PANEL_STATUS_LABEL[panel.status]}</span>
          </header>

          <div className="panel-body">
            <div className="panel-figure">
              <strong className="panel-count">{panel.findings}</strong>
              <span className="panel-unit">open</span>
            </div>
            <div className="panel-side" title={`Panel score ${panel.score} of 100`}>
              <span className="panel-score">{panel.score}</span>
              <span className="panel-score-unit">/100</span>
            </div>
          </div>

          <div className="panel-spark" title={`Findings introduced per week: ${panel.spark.join(", ")}`}>
            <Sparkline values={panel.spark} tone={panel.status} height={28} />
          </div>

          <p className="panel-blurb">{panel.blurb}</p>

          <footer className="panel-foot">
            {panel.rules.length > 0 ? (
              panel.rules.slice(0, 3).map((rule) => (
                <code key={rule} className="rule-id">
                  {rule}
                </code>
              ))
            ) : (
              <span className="muted small">nothing open</span>
            )}
            {panel.counts.critical > 0 ? (
              <span className="panel-critical">{panel.counts.critical} critical</span>
            ) : panel.counts.high > 0 ? (
              <span className="panel-high">{panel.counts.high} high</span>
            ) : null}
          </footer>
        </article>
      ))}
    </div>
  );
}
