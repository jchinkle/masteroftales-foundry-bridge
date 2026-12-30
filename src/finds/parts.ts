import type { Line, PartPlan, Placed } from "../commands/sceneWalls.js";
import { foundAreas, MAX_AREAS, MAX_PARTS, owned, planEach, planLine, planPart, record } from "../commands/sceneWalls.js";
import type { SceneLike } from "../commands/scenes.js";
import { finiteNumber, moduleFlags, safeId } from "../commands/sceneShared.js";

/**
 * The rooms, passages and ways in of a scene's hidden areas, as `writeWalls` left them
 * in the scene's flags.
 *
 * Every client can read those flags, so they say where a part is and nothing else:
 * no name, no number, no kind.
 */

export interface Point {
  x: number;
  y: number;
}

export interface ScenePart {
  patchId: string;
  area: string;
  /** Where to look for it, on the canvas. */
  spots: Point[];
  /** The same in the picture's own pixels, as the doors' lines are. */
  drawn: PartPlan["spots"];
}

export interface SceneParts {
  mapId: string;
  parts: ScenePart[];
}

type Flagged = { flags?: Record<string, unknown> | null } | null | undefined;

/** Null for a scene with none, which is every scene but ours and most of those. */
export function readParts(scene: Flagged): SceneParts | null {
  const stored = record(moduleFlags(scene)?.parts);
  const mapId = safeId(stored?.mapId);
  if (!stored || mapId === null) return null;

  const shift = record(stored.shift);
  const dx = finiteNumber(shift?.x) ?? 0;
  const dy = finiteNumber(shift?.y) ?? 0;

  const parts = planEach(stored.areas, planStoredArea, MAX_AREAS).flatMap(({ area, plans }) =>
    plans.map(({ patchId, spots }) => ({
      patchId,
      area,
      spots: spots.map(([x, y]) => ({ x: x + dx, y: y + dy })),
      drawn: spots,
    })),
  );
  return parts.length === 0 ? null : { mapId, parts };
}

function planStoredArea(value: unknown): { area: string; plans: PartPlan[] } | null {
  const source = record(value);
  const area = safeId(source?.id);
  return source && area !== null ? { area, plans: planEach(source.parts, planPart, MAX_PARTS) } : null;
}

/**
 * The parts there is any use asking about: those of an area the GM has opened, by its
 * door or by unhiding its tile by hand.
 *
 * A way in counts once its own door has been opened. An area can have a second secret
 * door nobody has touched, and its middle is as near to a character's sight as the wall
 * it looks like.
 */
export function openParts(scene: SceneLike, { mapId, parts }: SceneParts): ScenePart[] {
  const open = foundAreas(scene, mapId);
  for (const tile of owned(scene, "Tile", mapId)) if (tile.hidden === false) open.add(moduleFlags(tile)?.area);

  const inOpen = parts.filter(({ area }) => open.has(area));
  if (inOpen.length === 0) return [];

  const shut = owned(scene, "Wall", mapId).filter(isUnfound).map(drawnLine);
  return inOpen.filter(({ drawn }) => !shut.some((line) => line !== null && isDoorwayOf(line, drawn)));
}

function isUnfound(wall: Placed): boolean {
  const flags = moduleFlags(wall);
  return flags?.kind === "secret" && flags.found !== true;
}

/** A door's line as Master of Tales sent it. */
export function drawnLine(wall: Flagged): Line | null {
  return planLine(moduleFlags(wall)?.line);
}

/**
 * A way in has one spot, in the middle of its doorway give or take a rounding. The
 * nearest floor is half a doorway off, so half that tells them apart.
 */
function isDoorwayOf([x1, y1, x2, y2]: Line, drawn: PartPlan["spots"]): boolean {
  const [spot] = drawn;
  if (!spot || drawn.length !== 1) return false;
  return Math.hypot(spot[0] - (x1 + x2) / 2, spot[1] - (y1 + y2) / 2) <= Math.hypot(x2 - x1, y2 - y1) / 4;
}
