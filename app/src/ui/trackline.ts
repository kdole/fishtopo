import type { ExpressionSpecification, LineLayerSpecification } from "maplibre-gl";

/** Features with `gap: true`: the guess across a hole in a track (ADR-100). */
export const IS_GAP: ExpressionSpecification = ["==", ["get", "gap"], true];
export const gapPaint = (color: string | ExpressionSpecification): LineLayerSpecification["paint"] => ({ "line-color": color, "line-width": 2, "line-dasharray": [3, 2] });

/** How wide tracks are drawn, px. Wider: the one being recorded and today's (ADR-099). */
export const WIDTH = { casing: 5.5, line: 3 };
export const TODAY_WIDTH = { casing: 7, line: 4.5 };
