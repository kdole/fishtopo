/** Hazards and aids to navigation from NOAA ENCs (ADR-046): icons drawn at runtime (our own, in the
 * spirit of chart symbols; S-52's are IHO's), and the tap text. The pipeline already decoded S-57 into
 * plain text (`desc`, `light`, `name`); this only formats it. */
import { formatDepth } from "./depth";

export interface NavaidProps {
  kind: "rock" | "obstruction" | "wreck" | "kelp" | "buoy" | "beacon" | "light";
  sym: string;
  desc: string;
  name?: string;
  elev_m?: number; // positive up from MLLW; S-57 VALSOU, where charted
  light?: string; // e.g. "Fl G 4s 6M"
  fog?: boolean;
  year?: string; // source date of the charted object
  color?: string;
}

/** One line for the tap readout. */
export function describe(p: NavaidProps): string {
  // "Farallon Light", not "Farallon Light (light)": the description only where the name doesn't say it
  const named = p.name && !p.name.toLowerCase().includes(p.desc.toLowerCase()) ? `${p.name} (${lower(p.desc)})` : p.name;
  const parts: string[] = [named || p.desc];
  if (typeof p.elev_m === "number") parts.push(formatDepth(p.elev_m));
  if (p.light) parts.push(p.light);
  if (p.fog) parts.push("fog signal");
  if (p.year && ["rock", "obstruction", "wreck", "kelp"].includes(p.kind)) parts.push(`source ${p.year}`);
  return parts.join(" · ");
}

function lower(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const INK = "#14213d"; // chart-like dark blue-black
const HALO = "rgba(255,255,255,0.9)";
const KELP = "#2e7d32";
const LIGHT = "#c2185b"; // chart magenta

type Draw = (c: CanvasRenderingContext2D, s: number, colors: string[]) => void;

function stroked(c: CanvasRenderingContext2D, path: () => void, color: string, width: number) {
  c.lineCap = "round";
  c.lineJoin = "round";
  c.strokeStyle = HALO;
  c.lineWidth = width + 3;
  path();
  c.stroke();
  c.strokeStyle = color;
  c.lineWidth = width;
  path();
  c.stroke();
}

function plus(c: CanvasRenderingContext2D, s: number, r: number) {
  c.beginPath();
  c.moveTo(s / 2 - r, s / 2);
  c.lineTo(s / 2 + r, s / 2);
  c.moveTo(s / 2, s / 2 - r);
  c.lineTo(s / 2, s / 2 + r);
}

function dots(c: CanvasRenderingContext2D, s: number, r: number, color: string) {
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    c.beginPath();
    c.arc(s / 2 + dx * r, s / 2 + dy * r, s * 0.06, 0, 2 * Math.PI);
    c.fillStyle = color;
    c.fill();
  }
}

/** Fills a shape split top / bottom between two colours (one colour: whole), outlined in ink. */
function twoTone(c: CanvasRenderingContext2D, s: number, colors: string[], shape: () => void) {
  const [a, b] = [colors[0] ?? "#9e9e9e", colors[1] ?? colors[0] ?? "#9e9e9e"];
  c.save();
  shape();
  c.clip();
  c.fillStyle = a;
  c.fillRect(0, 0, s, s / 2);
  c.fillStyle = b;
  c.fillRect(0, s / 2, s, s / 2);
  c.restore();
  shape();
  c.strokeStyle = INK;
  c.lineWidth = s * 0.06;
  c.stroke();
}

/** Icons by `sym`, drawn on a square canvas of side s (device pixels); buoys and beacons in their colours. */
export const ICONS: Record<string, { draw: Draw }> = {
  rock: { draw: (c, s) => stroked(c, () => plus(c, s, s * 0.32), INK, s * 0.09) },
  "rock-awash": {
    draw: (c, s) => {
      stroked(c, () => plus(c, s, s * 0.32), INK, s * 0.09);
      dots(c, s, s * 0.2, INK);
    },
  },
  "rock-uncovers": {
    // asterisk: the chart's rock that covers and uncovers
    draw: (c, s) =>
      stroked(
        c,
        () => {
          c.beginPath();
          for (let k = 0; k < 3; k++) {
            const a = (k * Math.PI) / 3 + Math.PI / 2;
            const r = s * 0.32;
            c.moveTo(s / 2 - r * Math.cos(a), s / 2 - r * Math.sin(a));
            c.lineTo(s / 2 + r * Math.cos(a), s / 2 + r * Math.sin(a));
          }
        },
        INK,
        s * 0.09,
      ),
  },
  obstruction: {
    draw: (c, s) => {
      c.setLineDash([s * 0.08, s * 0.08]);
      stroked(c, () => { c.beginPath(); c.arc(s / 2, s / 2, s * 0.3, 0, 2 * Math.PI); }, INK, s * 0.07);
      c.setLineDash([]);
    },
  },
  wreck: {
    // hull line with masts
    draw: (c, s) =>
      stroked(
        c,
        () => {
          c.beginPath();
          c.moveTo(s * 0.15, s / 2);
          c.lineTo(s * 0.85, s / 2);
          for (const x of [0.35, 0.5, 0.65]) {
            c.moveTo(s * x, s * 0.36);
            c.lineTo(s * x, s * 0.64);
          }
        },
        INK,
        s * 0.08,
      ),
  },
  "wreck-dangerous": {
    draw: (c, s) => {
      ICONS.wreck!.draw(c, s, []);
      c.setLineDash([s * 0.07, s * 0.07]);
      stroked(c, () => { c.beginPath(); c.ellipse(s / 2, s / 2, s * 0.44, s * 0.3, 0, 0, 2 * Math.PI); }, INK, s * 0.05);
      c.setLineDash([]);
    },
  },
  kelp: {
    draw: (c, s) =>
      stroked(
        c,
        () => {
          c.beginPath();
          c.moveTo(s * 0.2, s * 0.55);
          c.bezierCurveTo(s * 0.35, s * 0.3, s * 0.5, s * 0.8, s * 0.65, s * 0.45);
          c.quadraticCurveTo(s * 0.75, s * 0.3, s * 0.82, s * 0.4);
        },
        KELP,
        s * 0.08,
      ),
  },
  buoy: {
    draw: (c, s, colors) =>
      twoTone(c, s, colors, () => {
        c.beginPath();
        c.arc(s / 2, s / 2, s * 0.26, 0, 2 * Math.PI);
      }),
  },
  beacon: {
    draw: (c, s, colors) =>
      twoTone(c, s, colors, () => {
        c.beginPath();
        c.rect(s * 0.27, s * 0.27, s * 0.46, s * 0.46);
      }),
  },
  light: {
    // star: a light without a buoy or beacon (lighthouses)
    draw: (c, s) => {
      c.beginPath();
      for (let k = 0; k < 10; k++) {
        const r = k % 2 ? s * 0.16 : s * 0.4;
        const a = (k * Math.PI) / 5 - Math.PI / 2;
        c.lineTo(s / 2 + r * Math.cos(a), s / 2 + r * Math.sin(a));
      }
      c.closePath();
      c.fillStyle = LIGHT;
      c.strokeStyle = HALO;
      c.lineWidth = s * 0.06;
      c.stroke();
      c.fill();
    },
  },
};

export const COLORS = { ink: INK, kelp: KELP, light: LIGHT };

/** The map's image id for a feature: `sym`, plus its colours for buoys and beacons ("buoy|#d32f2f|"). */
export const ICON_ID_EXPRESSION = [
  "case",
  ["in", ["get", "sym"], ["literal", ["buoy", "beacon"]]],
  ["concat", ["get", "sym"], "|", ["coalesce", ["get", "color"], ""], "|", ["coalesce", ["get", "color2"], ""]],
  ["get", "sym"],
];

/** Icon pixels for an image id from ICON_ID_EXPRESSION (drawn at `ratio` × 24 px), or null if unknown. */
export function iconImage(id: string, ratio: number): ImageData | null {
  const [sym, ...colors] = id.split("|");
  const icon = ICONS[sym!];
  if (!icon) return null;
  const s = Math.round(24 * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = s;
  const c = canvas.getContext("2d")!;
  icon.draw(c, s, colors.filter(Boolean));
  return c.getImageData(0, 0, s, s);
}
