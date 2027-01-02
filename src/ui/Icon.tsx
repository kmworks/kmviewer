import { Canvas, type CanvasRenderingContext2D } from "nsh";
import { type IconName, type LucideElement, lucidePaths, sizes } from "./tokens";

function drawElement(cx: CanvasRenderingContext2D, el: LucideElement, filled: boolean) {
  cx.beginPath();
  switch (el.tag) {
    case "path":
      drawPathData(cx, el.d);
      break;
    case "circle":
      cx.arc(Number(el.cx), Number(el.cy), Number(el.r), 0, Math.PI * 2);
      break;
    case "rect":
      cx.rect(Number(el.x ?? 0), Number(el.y ?? 0), Number(el.width), Number(el.height));
      break;
    case "line":
      cx.moveTo(Number(el.x1), Number(el.y1));
      cx.lineTo(Number(el.x2), Number(el.y2));
      break;
    case "polyline": {
      const pts = el.points.split(" ").map((pair) => pair.split(",").map(Number));
      pts.forEach(([x, y], i) => (i === 0 ? cx.moveTo(x, y) : cx.lineTo(x, y)));
      break;
    }
  }
  if (filled) cx.fill();
  cx.stroke();
}

// Minimal SVG path reader for Lucide's M/L/H/V/C/A/Z commands.
function drawPathData(cx: CanvasRenderingContext2D, d: string) {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  let i = 0;
  let cmd = "";
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    switch (cmd.toUpperCase()) {
      case "M":
        x = (rel ? x : 0) + num();
        y = (rel ? y : 0) + num();
        sx = x;
        sy = y;
        cx.moveTo(x, y);
        cmd = rel ? "l" : "L";
        break;
      case "L":
        x = (rel ? x : 0) + num();
        y = (rel ? y : 0) + num();
        cx.lineTo(x, y);
        break;
      case "H":
        x = (rel ? x : 0) + num();
        cx.lineTo(x, y);
        break;
      case "V":
        y = (rel ? y : 0) + num();
        cx.lineTo(x, y);
        break;
      case "C": {
        const x1 = (rel ? x : 0) + num();
        const y1 = (rel ? y : 0) + num();
        const x2 = (rel ? x : 0) + num();
        const y2 = (rel ? y : 0) + num();
        x = (rel ? x : 0) + num();
        y = (rel ? y : 0) + num();
        cx.bezierCurveTo(x1, y1, x2, y2, x, y);
        break;
      }
      case "Q": {
        const x1 = (rel ? x : 0) + num();
        const y1 = (rel ? y : 0) + num();
        x = (rel ? x : 0) + num();
        y = (rel ? y : 0) + num();
        cx.quadraticCurveTo(x1, y1, x, y);
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        num(); // rotation
        const large = num();
        const sweep = num();
        const ex = (rel ? x : 0) + num();
        const ey = (rel ? y : 0) + num();
        arcTo(cx, x, y, rx, ry, large, sweep, ex, ey);
        x = ex;
        y = ey;
        break;
      }
      case "Z":
        cx.closePath();
        x = sx;
        y = sy;
        break;
      default:
        i++;
    }
  }
}

// Endpoint-to-center arc conversion (SVG 1.1 F.6.5), approximated with a cubic.
function arcTo(
  cx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  large: number,
  sweep: number,
  x2: number,
  y2: number,
) {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) {
    cx.lineTo(x2, y2);
    return;
  }
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const r = Math.max(Math.abs(rx), Math.abs(ry), Math.hypot(dx, dy));
  const sign = large !== sweep ? 1 : -1;
  const x1p = dx;
  const y1p = dy;
  const sq = Math.max(0, (r * r * r * r - r * r * y1p * y1p - r * r * x1p * x1p) / (r * r * y1p * y1p + r * r * x1p * x1p));
  const coef = sign * Math.sqrt(sq);
  const cxp = (coef * y1p) / r;
  const cyp = (-coef * x1p) / r;
  const cx0 = cxp + (x1 + x2) / 2;
  const cy0 = cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.min(1, Math.max(-1, dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const theta1 = angle(1, 0, (x1p - cxp) / r, (y1p - cyp) / r);
  let dtheta = angle((x1p - cxp) / r, (y1p - cyp) / r, (-x1p - cxp) / r, (-y1p - cyp) / r);
  if (!sweep && dtheta > 0) dtheta -= Math.PI * 2;
  if (sweep && dtheta < 0) dtheta += Math.PI * 2;
  const steps = Math.max(1, Math.ceil(Math.abs(dtheta) / (Math.PI / 2)));
  const delta = dtheta / steps;
  const t = ((4 / 3) * Math.tan(delta / 4));
  let a = theta1;
  for (let s = 0; s < steps; s++) {
    const b = a + delta;
    const cosA = Math.cos(a);
    const sinA = Math.sin(a);
    const cosB = Math.cos(b);
    const sinB = Math.sin(b);
    cx.bezierCurveTo(
      cx0 + r * (cosA - t * sinA),
      cy0 + r * (sinA + t * cosA),
      cx0 + r * (cosB + t * sinB),
      cy0 + r * (sinB - t * cosB),
      cx0 + r * cosB,
      cy0 + r * sinB,
    );
    a = b;
  }
}

/** A Lucide vector icon tinted with a theme token color (`token("foreground")`).
 * `filled` also fills each shape with `tint` (e.g. an active bookmark). */
export function Icon(props: { name: IconName; size?: number; tint: string; filled?: boolean }) {
  const size = () => props.size ?? sizes.iconMd;
  return (
    <Canvas
      style={{ pointerEvents: "none", width: size(), height: size() }}
      draw={(cx, { width }) => {
        const scale = width / 24;
        cx.scale(scale, scale);
        cx.strokeStyle = props.tint;
        cx.fillStyle = props.tint;
        cx.lineWidth = 2;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        for (const el of lucidePaths[props.name] as readonly LucideElement[]) {
          drawElement(cx, el, props.filled ?? false);
        }
      }}
    />
  );
}
