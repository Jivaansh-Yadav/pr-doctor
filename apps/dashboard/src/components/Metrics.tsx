import type { RecentReview } from "../api.js";

export function TopRules({ rules }: { rules: Array<{ rule: string; count: number }> }) {
  if (rules.length === 0) return <p className="muted">No findings recorded yet.</p>;
  const max = Math.max(...rules.map((rule) => rule.count), 1);

  return (
    <ul className="rules">
      {rules.map((rule) => (
        <li key={rule.rule}>
          <span className="rule-name" title={rule.rule}>
            {rule.rule}
          </span>
          <span className="rule-track">
            <span className="rule-fill" style={{ width: `${Math.max(4, (rule.count / max) * 100)}%` }} />
          </span>
          <span className="rule-count">{rule.count}</span>
        </li>
      ))}
    </ul>
  );
}

const VERDICT: Record<RecentReview["conclusion"], string> = {
  success: "passed",
  failure: "blocked",
  neutral: "needs attention",
};

export function RecentList({ items }: { items: RecentReview[] }) {
  if (items.length === 0) return <p className="muted">No reviews yet.</p>;

  return (
    <ul className="recent">
      {items.map((item) => (
        <li key={`${item.pullNumber ?? "commit"}-${item.createdAt}`}>
          <span className="recent-pr">{item.pullNumber === null ? "commit" : `#${item.pullNumber}`}</span>
          <span className={`chip chip--${item.conclusion}`}>{VERDICT[item.conclusion]}</span>
          <span className="recent-findings">
            {item.findings === 0 ? "clean" : `${item.findings} finding${item.findings === 1 ? "" : "s"}`}
          </span>
          <span className={`recent-score tone-${item.score >= 90 ? "good" : item.score >= 70 ? "warn" : "bad"}`}>
            {item.score}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
