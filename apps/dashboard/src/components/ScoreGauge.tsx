const RADIUS = 54;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function toneOf(score: number): "good" | "warn" | "bad" {
  if (score >= 90) return "good";
  if (score >= 70) return "warn";
  return "bad";
}

/** A ring, not a bar: one number is the whole point, and it should be readable at a glance on a phone. */
export function ScoreGauge({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, score));
  const filled = (CIRCUMFERENCE * clamped) / 100;

  return (
    <div className={`gauge tone-${toneOf(clamped)}`}>
      <svg viewBox="0 0 128 128" role="img" aria-label={`Health score ${clamped} out of 100`}>
        <circle className="gauge-track" cx="64" cy="64" r={RADIUS} />
        <circle
          className="gauge-fill"
          cx="64"
          cy="64"
          r={RADIUS}
          strokeDasharray={`${filled} ${CIRCUMFERENCE}`}
        />
      </svg>
      <div className="gauge-value">
        <strong>{clamped}</strong>
        <span>/100</span>
      </div>
    </div>
  );
}
