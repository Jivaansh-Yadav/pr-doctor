import type { Prescription } from "../model.js";
import { PRIORITY_LABEL } from "../model.js";
import { relativeTime } from "../format.js";
import { Pill } from "./ui.js";

const PRIORITY_TONE: Readonly<Record<Prescription["priority"], "bad" | "warn" | "accent" | "neutral">> = {
  now: "bad",
  week: "warn",
  sprint: "accent",
  backlog: "neutral",
};

export function PrescriptionList({ items, showRepo = false }: { items: Prescription[]; showRepo?: boolean }) {
  if (items.length === 0) {
    return (
      <div className="rx-empty">
        <p className="state-title">Nothing to prescribe</p>
        <p className="muted">Every rule family is within range on the last full scan.</p>
      </div>
    );
  }

  return (
    <ol className="rx-list">
      {items.map((item, index) => (
        <li key={item.rule} className="rx">
          <div className="rx-index" aria-hidden="true">
            {String(index + 1).padStart(2, "0")}
          </div>
          <div className="rx-main">
            <div className="rx-head">
              <Pill tone={PRIORITY_TONE[item.priority]}>{PRIORITY_LABEL[item.priority]}</Pill>
              <code className="rule-id">{item.rule}</code>
              <h3 className="rx-title">{item.ruleTitle}</h3>
            </div>

            <p className="rx-fix">{item.fix}</p>

            <div className="rx-meta">
              <span>
                <strong>{item.count}</strong> {item.count === 1 ? "finding" : "findings"}
              </span>
              {showRepo && item.files[0] ? <span className="mono">{item.files[0].path}</span> : null}
              {!showRepo && item.files[0] ? (
                <span className="mono">
                  {item.files[0].path}:{item.files[0].line}
                  {item.count > 1 ? ` +${item.count - 1}` : ""}
                </span>
              ) : null}
              <span title={new Date(item.firstSeen).toISOString()}>first seen {relativeTime(item.firstSeen)}</span>
            </div>

            <div className="rx-links">
              {item.firstUrl ? (
                <a href={item.firstUrl} target="_blank" rel="noreferrer">
                  Open the line on GitHub <span aria-hidden="true">↗</span>
                </a>
              ) : null}
              <a href={item.docsUrl} target="_blank" rel="noreferrer">
                What this rule checks <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}
