import { useCallback, useEffect, useState } from "react";
import type { Panel, PanelStatus } from "../model.js";
import { PANEL_STATUS_LABEL } from "../model.js";
import { Sparkline } from "./charts.js";

const STATUS_TONE: Readonly<Record<PanelStatus, "good" | "warn" | "bad">> = {
  normal: "good",
  watch: "warn",
  attention: "warn",
  critical: "bad",
};

/**
 * Folded panels are a reading preference, so they outlive the visit — but a
 * preference about one repository says nothing about another, which has its own
 * rule families and its own reasons to look. Hence one key per repository.
 */
const STORAGE_PREFIX = "repo-doctor.folded-panels";

function storageKey(scope: string): string {
  return `${STORAGE_PREFIX}:${scope}`;
}

/**
 * Every panel starts folded: the report opens as an index of rule families,
 * each row carrying its own status and score, and a panel unfolds only when a
 * row asks a question. A stored empty list is a reader who expanded everything,
 * which is different from a reader who has never been here.
 */
function readFolded(scope: string, categories: readonly string[]): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(storageKey(scope));
    if (raw === null) return new Set(categories);
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set(categories);
  }
}

function Chevron() {
  return (
    <svg className="panel-chevron" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path
        d="M4.4 2.6 7.8 6l-3.4 3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PanelGrid({ panels, scope }: { panels: Panel[]; scope: string }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() =>
    readFolded(
      scope,
      panels.map((panel) => panel.category),
    ),
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey(scope), JSON.stringify([...folded]));
    } catch {
      // A private window can refuse the write; folding still works for this visit.
    }
  }, [folded, scope]);

  const toggle = useCallback((category: string) => {
    setFolded((previous) => {
      const next = new Set(previous);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }, []);

  if (panels.length === 0) {
    return <p className="muted">No rule families have run on this repository yet.</p>;
  }

  const allFolded = panels.every((panel) => folded.has(panel.category));
  const setAll = () => {
    setFolded(allFolded ? new Set() : new Set(panels.map((panel) => panel.category)));
  };

  return (
    <div className="panels-block">
      <div className="panels-toolbar">
        <span className="panels-count">{panels.length} panels</span>
        <button type="button" className="chip" onClick={setAll}>
          {allFolded ? "Expand all" : "Collapse all"}
        </button>
      </div>

      <div className="panels">
        {panels.map((panel) => {
          const isFolded = folded.has(panel.category);
          const bodyId = `panel-body-${panel.category}`;
          return (
            <article key={panel.category} className={`panel panel--${panel.status}${isFolded ? " is-folded" : ""}`}>
              <header className="panel-head">
                <h3 className="panel-title">
                  <button
                    type="button"
                    className="panel-toggle"
                    aria-expanded={!isFolded}
                    aria-controls={bodyId}
                    onClick={() => toggle(panel.category)}
                  >
                    {panel.label}
                  </button>
                </h3>
                <span className={`status status--${STATUS_TONE[panel.status]}`}>{PANEL_STATUS_LABEL[panel.status]}</span>
                {isFolded ? (
                  <span className="panel-summary">
                    <span>{panel.findings === 0 ? "nothing open" : `${panel.findings} open`}</span>
                    <span className="panel-summary-dot" aria-hidden="true">
                      ·
                    </span>
                    <span className="panel-summary-score">
                      <strong>{panel.score}</strong>/100
                    </span>
                  </span>
                ) : null}
                <Chevron />
              </header>

              <div className="panel-rest" id={bodyId} hidden={isFolded}>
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
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
