import type { TrendPoint } from "../api.js";

const WIDTH = 640;
const HEIGHT = 120;
const PAD_X = 8;
const PAD_TOP = 14;
const PAD_BOTTOM = 16;

/**
 * The vertical axis is fitted to the data, otherwise a repository that lives between 78 and 95 draws
 * a flat line in the top eighth of the box. The floor is the highest band that still leaves the
 * lowest score clear of the axis, and the 80/60 reference lines are only drawn when in range.
 */
function domainFloor(scores: readonly number[]): number {
  const lowest = Math.min(...scores);
  // Keep the lowest point clear of the axis, otherwise the trend reads as a flat line.
  if (lowest - 60 >= 8) return 60;
  if (lowest - 40 >= 8) return 40;
  return 0;
}

/** A sparkline with the two reference lines that matter: 80 (healthy) and 60 (needs work). */
export function TrendChart({ points }: { points: TrendPoint[] }) {
  if (points.length === 0) return <p className="muted">No reviews yet.</p>;

  const floor = domainFloor(points.map((point) => point.score));
  const innerHeight = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const stepX = points.length > 1 ? (WIDTH - PAD_X * 2) / (points.length - 1) : 0;
  const yOf = (score: number) => {
    const clamped = Math.max(floor, Math.min(100, score));
    return PAD_TOP + innerHeight - ((clamped - floor) / (100 - floor)) * innerHeight;
  };

  const coords = points.map((point, index) => ({
    x: PAD_X + index * stepX,
    y: yOf(point.score),
    point,
  }));
  const first = coords[0];
  const last = coords[coords.length - 1];
  if (!first || !last) return <p className="muted">No reviews yet.</p>;

  const line = coords.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const baseline = HEIGHT - PAD_BOTTOM;
  const area = `M ${first.x.toFixed(1)} ${baseline} L ${coords
    .map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(" L ")} L ${last.x.toFixed(1)} ${baseline} Z`;
  const references = [80, 60].filter((value) => value >= floor);

  return (
    <svg
      className="trend"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`Score trend across ${points.length} review${points.length === 1 ? "" : "s"}`}
    >
      {references.map((value) => (
        <g key={value}>
          <line className="trend-ref" x1={PAD_X} x2={WIDTH - PAD_X} y1={yOf(value)} y2={yOf(value)} />
          <text className="trend-label" x={WIDTH - PAD_X} y={yOf(value) - 4} textAnchor="end">
            {value}
          </text>
        </g>
      ))}
      <path className="trend-area" d={area} />
      <polyline className="trend-line" points={line} />
      {coords.map(({ x, y, point }) => (
        <circle key={`${point.pullNumber ?? "commit"}-${point.createdAt}`} className="trend-dot" cx={x} cy={y} r={2.2} />
      ))}
    </svg>
  );
}
