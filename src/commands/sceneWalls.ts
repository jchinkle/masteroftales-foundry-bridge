import { ORIGIN_MOT } from "../capture/loopGuard.js";
import { MODULE_ID } from "../protocol/version.js";
import type { CommandLog } from "./index.js";
import type { GridPlan, SceneLike } from "./scenes.js";
import type { Shift } from "./sceneShared.js";
import { finiteNumber, moduleFlags, ownedEmbeddedIds, pictureShift, safeId, values, wholeNumber } from "./sceneShared.js";

/**
 * The walls, doors, windows, lights and hidden rooms of a map that has them.
 *
 * Unlike notes and drawings these are **written once per drawing of the map**. A
 * session opens doors and a GM edits walls, and sending the map again to refresh a
 * pin must not shut or undo any of it. The scene carries the `stamp` its walls came
 * with, and only a different one writes them again.
 *
 * A hidden room is not in the map's picture. It is a Tile (or two) that starts
 * hidden, and `createDoorHandler` shows it when its secret door is opened.
 */

// ------------------------------------------------------------------ the wire

export type Line = [number, number, number, number];

export interface DoorPlan {
  line: Line;
  /** MoT's word for it. See `doorSenses` for what Foundry makes of each. */
  kind: string;
  /** The hidden area this door is a way into. */
  opens: string | null;
  /** The hidden area it is entered from, when it joins two. */
  behind: string | null;
  /** The hidden area it stands inside, when it is an ordinary door of one. */
  hidden: string | null;
}

export interface LightPlan {
  x: number;
  y: number;
  /** Its reach, in the picture's pixels. */
  radius: number;
  kind: string;
  hidden: string | null;
}

export interface TilePlan {
  patchId: string;
  part: string;
  level: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One room, passage or way in of a hidden area. Seeing any of its spots is seeing it. */
export interface PartPlan {
  patchId: string;
  /** In the picture's own pixels. */
  spots: [number, number][];
}

export interface AreaPlan {
  id: string;
  tiles: TilePlan[];
  parts: PartPlan[];
}

export interface WallsPlan {
  stamp: string;
  segments: Line[];
  doors: DoorPlan[];
  windows: Line[];
  lights: LightPlan[];
  hidden: AreaPlan[];
}

/** Well past the biggest map there is, about 2,000. */
export const MAX_WALLS = 5_000;
export const MAX_LIGHTS = 500;
export const MAX_AREAS = 200;
export const MAX_PARTS = 200;
export const MAX_SPOTS = 12;

/** Null for a map without walls, and for anything that does not say which walls they are. */
export function planWalls(value: unknown): WallsPlan | null {
  const source = record(value);
  const stamp = safeId(source?.stamp);
  if (!source || stamp === null) return null;

  return {
    stamp,
    segments: planEach(source.segments, planLine, MAX_WALLS),
    doors: planEach(source.doors, planDoor, MAX_WALLS),
    windows: planEach(source.windows, planLine, MAX_WALLS),
    lights: planEach(source.lights, planLight, MAX_LIGHTS),
    hidden: planEach(source.hidden, planArea, MAX_AREAS),
  };
}

/** Four whole numbers that are not a point: Foundry refuses a whole lot for one bad wall. */
export function planLine(value: unknown): Line | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [x1, y1, x2, y2] = value.map(wholeNumber);
  if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
  return x1 === x2 && y1 === y2 ? null : [x1, y1, x2, y2];
}

function planDoor(value: unknown): DoorPlan | null {
  const source = record(value);
  const line = planLine(source?.line);
  if (!source || !line) return null;
  return {
    line,
    kind: typeof source.kind === "string" ? source.kind : "door",
    opens: safeId(source.opens),
    behind: safeId(source.behind),
    hidden: safeId(source.hidden),
  };
}

function planLight(value: unknown): LightPlan | null {
  const source = record(value);
  const x = wholeNumber(source?.x);
  const y = wholeNumber(source?.y);
  const radius = finiteNumber(source?.radius);
  if (!source || x === null || y === null || radius === null || radius <= 0) return null;
  return { x, y, radius, kind: typeof source.kind === "string" ? source.kind : "", hidden: safeId(source.hidden) };
}

function planArea(value: unknown): AreaPlan | null {
  const source = record(value);
  const id = safeId(source?.id);
  if (!source || id === null) return null;
  return { id, tiles: planEach(source.tiles, planTile, 10), parts: planEach(source.parts, planPart, MAX_PARTS) };
}

export function planPart(value: unknown): PartPlan | null {
  const source = record(value);
  const patchId = safeId(source?.patchId);
  const spots = planEach(source?.spots, planSpot, MAX_SPOTS);
  return patchId === null || spots.length === 0 ? null : { patchId, spots };
}

function planSpot(value: unknown): [number, number] | null {
  if (!Array.isArray(value)) return null;
  const [x, y] = [wholeNumber(value[0]), wholeNumber(value[1])];
  return x === null || y === null ? null : [x, y];
}

function planTile(value: unknown): TilePlan | null {
  const source = record(value);
  if (!source) return null;
  const patchId = safeId(source.patchId);
  const part = safeId(source.part);
  const [x, y, width, height] = [source.x, source.y, source.width, source.height].map(wholeNumber);
  if (patchId === null || part === null || x == null || y == null || width == null || height == null) return null;
  if (width <= 0 || height <= 0) return null;
  return { patchId, part, level: wholeNumber(source.level) ?? 0, x, y, width, height };
}

export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function planEach<T>(value: unknown, plan: (entry: unknown) => T | null, max: number): T[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, max)
    .map((entry) => plan(entry))
    .filter((one): one is T => one !== null);
}

// ------------------------------------------------------------- the data plans

/** The members this module writes of `CONST.WALL_SENSE_TYPES`, `WALL_DOOR_TYPES` and `WALL_DOOR_STATES`. */
export const SENSE = { NONE: 0, NORMAL: 20, PROXIMITY: 30 };
export const DOOR = { NONE: 0, DOOR: 1, SECRET: 2 };
export const DOOR_STATE = { CLOSED: 0, OPEN: 1, LOCKED: 2 };

const SOLID = { move: SENSE.NORMAL, sight: SENSE.NORMAL, light: SENSE.NORMAL, sound: SENSE.NORMAL, door: DOOR.NONE };

/** What Foundry makes of each kind of door. One it has never heard of is an ordinary door. */
export function doorSenses(kind: string): Record<string, unknown> {
  switch (kind) {
    case "locked":
    case "barred":
      return { ...SOLID, door: DOOR.DOOR, ds: DOOR_STATE.LOCKED };
    case "portcullis":
      return {
        move: SENSE.NORMAL,
        sight: SENSE.NONE,
        light: SENSE.NONE,
        sound: SENSE.NONE,
        door: DOOR.DOOR,
        ds: DOOR_STATE.LOCKED,
      };
    case "collapsed":
      return SOLID;
    case "secret":
      return { ...SOLID, door: DOOR.SECRET, ds: DOOR_STATE.CLOSED };
    default:
      return { ...SOLID, door: DOOR.DOOR, ds: DOOR_STATE.CLOSED };
  }
}

/**
 * Foundry's own "window" tool: no way through, and sight and light through it only
 * within two squares.
 */
export function windowSenses(distance: number): Record<string, unknown> {
  return {
    ...SOLID,
    sight: SENSE.PROXIMITY,
    light: SENSE.PROXIMITY,
    threshold: { sight: 2 * distance, light: 2 * distance, attenuation: true },
  };
}

/** What one square is, in pixels and in the scene's own units. */
export interface Square {
  size: number;
  distance: number;
}

/** MoT's square, or on a scene with no grid whatever Foundry gave it. */
export function squareOf(scene: SceneLike, grid: GridPlan | null): Square {
  if (grid) return { size: grid.size, distance: grid.distance };
  const own = scene.grid as Record<string, unknown> | null | undefined;
  const size = finiteNumber(own?.size);
  const distance = finiteNumber(own?.distance);
  return { size: size !== null && size > 0 ? size : 100, distance: distance !== null && distance > 0 ? distance : 5 };
}

/** The stamp on each of these, and the shift it stands at (see `followPicture`). */
function flagsFor(mapId: string, shift: Shift, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const own = Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== null));
  return { [MODULE_ID]: { origin: ORIGIN_MOT, mapId, shift, ...own } };
}

export function wallData(plan: WallsPlan, mapId: string, shift: Shift, square: Square): Record<string, unknown>[] {
  const at = ([x1, y1, x2, y2]: Line) => ({ c: [x1 + shift.x, y1 + shift.y, x2 + shift.x, y2 + shift.y] });

  return [
    ...plan.segments.map((line) => ({ ...at(line), ...SOLID, flags: flagsFor(mapId, shift) })),
    ...plan.windows.map((line) => ({
      ...at(line),
      ...windowSenses(square.distance),
      flags: flagsFor(mapId, shift, { kind: "window" }),
    })),
    ...plan.doors.map(({ line, kind, opens, behind, hidden }) => ({
      ...at(line),
      // Foundry draws a control on every ordinary door, and a player without token
      // vision would see one on blank rock. Plain wall until its area is opened,
      // when `show` reads `kind` and `area` back. A secret door has no control.
      ...(hidden !== null && kind !== "secret" ? SOLID : doorSenses(kind)),
      flags: flagsFor(mapId, shift, {
        kind,
        opens,
        behind,
        area: hidden,
        // As it was sent, which is how Master of Tales knows the door again.
        line: kind === "secret" ? line : null,
      }),
    })),
  ];
}

export function lightData(plan: WallsPlan, mapId: string, shift: Shift, square: Square): Record<string, unknown>[] {
  return plan.lights.map((light) => ({
    x: light.x + shift.x,
    y: light.y + shift.y,
    hidden: light.hidden !== null,
    config: {
      dim: units(light.radius, square),
      bright: units(light.radius / 2, square),
      ...(light.kind === "hearth"
        ? { color: "#ff9a3c", alpha: 0.35, animation: { type: "torch", speed: 2, intensity: 2 } }
        : {}),
    },
    flags: flagsFor(mapId, shift, { area: light.hidden }),
  }));
}

function units(pixels: number, square: Square): number {
  return Math.round((pixels / square.size) * square.distance * 100) / 100;
}

/** A tile with the hidden area it belongs to, in the order they are laid down. */
export interface LaidTile extends TilePlan {
  area: string;
  sort: number;
}

/**
 * Every lower level under every higher one, whichever area it belongs to: a room's
 * `rock` would otherwise cover its neighbour's `floor`. Counted up to -1, so that
 * furniture the GM lays down at Foundry's default of 0 stays on top.
 */
export function tilesInOrder(hidden: AreaPlan[]): LaidTile[] {
  const all = hidden.flatMap(({ id, tiles }) => tiles.map((tile) => ({ ...tile, area: id })));
  return all.sort((one, other) => one.level - other.level).map((tile, index) => ({ ...tile, sort: index - all.length }));
}

/**
 * `x` and `y` are a tile's top left corner on v13. On v14 they are where its
 * texture's anchor sits, which is the middle unless it says otherwise. They are
 * whole numbers on both, so the anchor moves rather than the tile. Left out on
 * v13, where the anchor would shift the picture inside its tile.
 */
export function tileData(
  tile: LaidTile,
  path: string,
  mapId: string,
  shift: Shift,
  options: { stamp: string; hidden: boolean; anchored: boolean },
): Record<string, unknown> {
  return {
    texture: options.anchored ? { src: path, anchorX: 0, anchorY: 0 } : { src: path },
    x: tile.x + shift.x,
    y: tile.y + shift.y,
    width: tile.width,
    height: tile.height,
    sort: tile.sort,
    hidden: options.hidden,
    flags: flagsFor(mapId, shift, {
      area: tile.area,
      patchId: tile.patchId,
      part: tile.part,
      stamp: options.stamp,
    }),
  };
}

// ----------------------------------------------------------------- the write

/** A Wall, an AmbientLight or a Tile, as this file reads one. */
export interface Placed {
  id?: string | null;
  flags?: Record<string, unknown> | null;
  c?: unknown;
  door?: unknown;
  ds?: unknown;
  x?: unknown;
  y?: unknown;
  hidden?: unknown;
}

const COLLECTIONS = { Wall: "walls", AmbientLight: "lights", Tile: "tiles" } as const;

type Kind = keyof typeof COLLECTIONS;

const KINDS = Object.keys(COLLECTIONS) as Kind[];

/** Foundry takes this many in one go without a stutter. */
export const LOT = 500;

export interface WallsDeps {
  scene: SceneLike;
  mapId: string;
  grid: GridPlan | null;
  /** v14+: see `tileData`. */
  anchoredTiles: boolean;
  /** Copies one tile's picture into this world and answers its path, or null. */
  picture(patchId: string, part: string): Promise<string | null>;
  log?: CommandLog;
}

export interface WallsReport {
  /**
   * - `none`: the map has none, and the scene has none of ours.
   * - `kept`: left exactly as they were.
   * - `added` or `replaced`: written, over none or over ours.
   * - `skipped`: the GM drew their own here.
   * - `failed`: Foundry refused them.
   */
  walls: "none" | "kept" | "added" | "replaced" | "skipped" | "failed";
  /** Whether there are tiles of hidden rooms on the scene. */
  tiles: boolean;
  /** What the GM has to be told went wrong, each a sentence of its own. */
  problems: string[];
}

export async function writeWalls(plan: WallsPlan | null, deps: WallsDeps): Promise<WallsReport> {
  const report: WallsReport = { walls: "none", tiles: false, problems: [] };

  if (plan) {
    report.walls = await writeWallsAndLights(plan, deps, report);
    // After the walls: a tile that comes late, on a second try, asks its door
    // whether the room has been found already.
    await writeTiles(plan, deps, report);
  } else if (owned(deps.scene, "Wall", deps.mapId).length > 0) {
    report.walls = "kept";
  }

  await followPicture(deps, report);
  await writeParts(plan, deps);
  report.tiles = owned(deps.scene, "Tile", deps.mapId).length > 0;
  return report;
}

async function writeWallsAndLights(
  plan: WallsPlan,
  deps: WallsDeps,
  report: WallsReport,
): Promise<WallsReport["walls"]> {
  const { scene, mapId, log } = deps;
  if (moduleFlags(scene)?.wallStamp === plan.stamp) return "kept";

  // `wallsOwed` stands while ours are being replaced. If that goes wrong the scene is
  // left with only the walls the GM added beside them, and would read as one they
  // walled themselves.
  const replacing = owned(scene, "Wall", mapId).length > 0 || moduleFlags(scene)?.wallsOwed === true;
  if (!replacing && values(scene.walls).length > 0) return "skipped";

  const shift = pictureShift(deps.grid);
  const square = squareOf(scene, deps.grid);
  try {
    if (replacing) await scene.update({ [`flags.${MODULE_ID}.wallsOwed`]: true });
    await clear(scene, "Wall", mapId);
    await clear(scene, "AmbientLight", mapId);
    await inLots(wallData(plan, mapId, shift, square), (lot) => scene.createEmbeddedDocuments("Wall", lot));
    await inLots(lightData(plan, mapId, shift, square), (lot) => scene.createEmbeddedDocuments("AmbientLight", lot));
    await scene.update({
      [`flags.${MODULE_ID}.wallStamp`]: plan.stamp,
      [`flags.${MODULE_ID}.wallsOwed`]: false,
    });
  } catch (error) {
    log?.warn?.("[masteroftales-bridge] Foundry refused this map's walls", error);
    // Half the walls of a map are worse than none, and with the stamp not written
    // the next send starts over.
    try {
      await clear(scene, "Wall", mapId);
      await clear(scene, "AmbientLight", mapId);
    } catch (again) {
      log?.warn?.("[masteroftales-bridge] could not clear a half-written set of walls", again);
    }
    report.problems.push("Foundry refused its walls and doors. Send the map again to try once more.");
    return "failed";
  }

  return replacing ? "replaced" : "added";
}

/**
 * The hidden areas. They have a stamp of their own, written once every picture has
 * landed, so a picture that failed is fetched again by the next send without
 * touching a door.
 *
 * Written even on a scene the GM walled: the map's picture does not have these
 * rooms, and without the tiles the GM would not know they exist.
 */
async function writeTiles(plan: WallsPlan, deps: WallsDeps, report: WallsReport): Promise<void> {
  const { scene, mapId, log } = deps;
  if (moduleFlags(scene)?.tileStamp === plan.stamp) return;

  const ofThisStamp = (tile: Placed): boolean => moduleFlags(tile)?.stamp === plan.stamp;
  const landed = new Set(owned(scene, "Tile", mapId).filter(ofThisStamp).map(tileKey));
  const found = foundAreas(scene, mapId);
  const shift = pictureShift(deps.grid);

  const wanted = tilesInOrder(plan.hidden).filter((tile) => !landed.has(`${tile.patchId} ${tile.part}`));
  const documents: Record<string, unknown>[] = [];
  const failed = new Set<string>();

  let reachable = true;
  for (const tile of wanted) {
    let path: string | null = null;
    try {
      if (reachable) path = await deps.picture(tile.patchId, tile.part);
    } catch (error) {
      // No answer at all. Asking for the rest would keep the next send waiting a
      // minute for each.
      reachable = false;
      log?.warn?.("[masteroftales-bridge] could not fetch the picture of a hidden room", error);
    }
    if (path === null) {
      failed.add(tile.area);
      continue;
    }
    documents.push(
      tileData(tile, path, mapId, shift, {
        stamp: plan.stamp,
        hidden: !found.has(tile.area),
        anchored: deps.anchoredTiles,
      }),
    );
  }

  try {
    await clear(scene, "Tile", mapId, (tile) => !ofThisStamp(tile));
    await inLots(documents, (lot) => scene.createEmbeddedDocuments("Tile", lot));
    if (failed.size === 0) await scene.update({ [`flags.${MODULE_ID}.tileStamp`]: plan.stamp });
  } catch (error) {
    log?.warn?.("[masteroftales-bridge] Foundry refused the tiles of this map's hidden rooms", error);
    for (const tile of wanted) failed.add(tile.area);
  }

  if (failed.size > 0) {
    report.problems.push(
      `the picture of ${rooms(failed.size)} could not be copied into this world, so opening the secret door will not show it. Send the map again to try once more.`,
    );
  }
  const lost = plan.hidden.filter((area) => area.tiles.length === 0).length;
  if (lost > 0) {
    report.problems.push(
      `Master of Tales has no picture of ${rooms(lost)}, so opening the secret door will not show it. Build the map again there and send the new one, which arrives as a scene of its own.`,
    );
  }
}

/**
 * What the players' characters are asked about (see finds/parts.ts), written with
 * every send whatever became of the walls. No news for the GM when it goes wrong: the
 * scene plays the same without it.
 */
async function writeParts(plan: WallsPlan | null, { scene, mapId, grid, log }: WallsDeps): Promise<void> {
  const areas = (plan?.hidden ?? []).filter(({ parts }) => parts.length > 0).map(({ id, parts }) => ({ id, parts }));
  const now = { mapId, shift: pictureShift(grid), areas };
  const before = record(moduleFlags(scene)?.parts);
  if (before ? JSON.stringify(before) === JSON.stringify(now) : areas.length === 0) return;

  try {
    await scene.update({ [`flags.${MODULE_ID}.parts`]: now });
  } catch (error) {
    log?.warn?.("[masteroftales-bridge] could not note the parts of this map's hidden rooms", error);
  }
}

const rooms = (count: number): string => (count === 1 ? "one hidden room" : `${count} hidden rooms`);

/** The areas a GM has opened a door of, whether it stands open now or not. */
export function foundAreas(scene: SceneLike, mapId: string): Set<unknown> {
  const doors = owned(scene, "Wall", mapId).map(moduleFlags);
  return new Set(doors.filter((flags) => flags?.found === true).flatMap((flags) => [flags?.opens, flags?.behind]));
}

function tileKey(tile: Placed): string {
  const flags = moduleFlags(tile);
  return `${String(flags?.patchId)} ${String(flags?.part)}`;
}

/**
 * Moves what we wrote along with the picture, when a keeper has set the map's grid
 * straight since. Doors keep their state. Each thing remembers the shift it stands
 * at, rather than the scene once for all of them, so a move cut short halfway is
 * finished by the next send instead of being made twice.
 */
async function followPicture(deps: WallsDeps, report: WallsReport): Promise<void> {
  const { scene, mapId, log } = deps;
  const shift = pictureShift(deps.grid);

  for (const kind of KINDS) {
    const updates = owned(scene, kind, mapId)
      .map((doc) => moved(doc, shift))
      .filter((update): update is Record<string, unknown> => update !== null);
    try {
      await inLots(updates, (lot) => scene.updateEmbeddedDocuments(kind, lot));
    } catch (error) {
      log?.warn?.(`[masteroftales-bridge] could not move this map's ${kind}s with its picture`, error);
      report.problems.push("its walls could not be moved to follow the picture. Send the map again to try once more.");
      return;
    }
  }
}

function moved(doc: Placed, shift: Shift): Record<string, unknown> | null {
  const at = record(moduleFlags(doc)?.shift);
  const dx = shift.x - (finiteNumber(at?.x) ?? 0);
  const dy = shift.y - (finiteNumber(at?.y) ?? 0);
  if (dx === 0 && dy === 0) return null;

  const update = { _id: doc.id, [`flags.${MODULE_ID}.shift`]: shift };
  if (Array.isArray(doc.c)) {
    const line = planLine(doc.c);
    return line && { ...update, c: [line[0] + dx, line[1] + dy, line[2] + dx, line[3] + dy] };
  }
  const x = finiteNumber(doc.x);
  const y = finiteNumber(doc.y);
  return x === null || y === null ? null : { ...update, x: x + dx, y: y + dy };
}

export function owned(scene: SceneLike, kind: Kind, mapId: string): Placed[] {
  const collection = scene[COLLECTIONS[kind]];
  const ids = new Set(ownedEmbeddedIds(collection, mapId));
  return values<Placed>(collection).filter((doc) => typeof doc.id === "string" && ids.has(doc.id));
}

async function clear(
  scene: SceneLike,
  kind: Kind,
  mapId: string,
  which: (doc: Placed) => boolean = () => true,
): Promise<void> {
  const ids = owned(scene, kind, mapId)
    .filter(which)
    .map((doc) => doc.id as string);
  await inLots(ids, (lot) => scene.deleteEmbeddedDocuments(kind, lot));
}

async function inLots<T>(all: T[], write: (lot: T[]) => unknown): Promise<void> {
  for (let start = 0; start < all.length; start += LOT) await write(all.slice(start, start + LOT));
}

/** What the GM hears about the walls, after the line that says the scene is there. */
export function wallsSentence(report: WallsReport, outcome: "created" | "updated"): string | null {
  switch (report.walls) {
    case "added":
      return outcome === "created" ? null : "Walls and doors were added, and tokens stop at them.";
    case "replaced":
      return (
        "The map's walls have changed since the last send, so its walls, doors, lights and hidden rooms were replaced: every door is shut again. " +
        "Anything you added yourself is still there. If you see the old picture, reload Foundry."
      );
    case "skipped":
      return [
        "You drew walls on this scene yourself, so the map's own walls, doors and lights were left out.",
        report.tiles && "Its hidden rooms are there as hidden tiles. Unhide them by hand when they're found.",
      ]
        .filter(Boolean)
        .join(" ");
    default:
      return null;
  }
}

// ----------------------------------------------------------------- the doors

export interface DoorDeps {
  /** The active GM's client and no other, or every GM would write the same thing. */
  isActive(): boolean;
  /** Whether the user who changed the wall is a GM. */
  isGM(userId: string): boolean;
  notify(level: "info" | "warn" | "error", message: string): void;
  log?: CommandLog;
}

/**
 * The `updateWall` hook. A door of ours that opens shows the hidden area it opens,
 * and the one it is entered from: a door between two hidden rooms can be reached
 * from either side. Shutting one hides nothing, because the party has seen it.
 *
 * Only when a GM opened it. A player who may work doors may set any wall's `ds`; it
 * is only Foundry's interface that offers them none on a secret door. A line in the
 * browser console would otherwise have the GM's own client show them the room.
 */
export function createDoorHandler(
  deps: DoorDeps,
): (wall: unknown, change: unknown, options: unknown, userId: unknown) => void {
  return (wall, change, _options, userId) => {
    if (record(change)?.ds !== DOOR_STATE.OPEN || !deps.isActive()) return;
    if (typeof userId !== "string" || !deps.isGM(userId)) return;

    const door = wall as (Placed & { parent?: SceneLike | null }) | null;
    const flags = moduleFlags(door);
    const scene = door?.parent;
    const mapId = flags?.mapId;
    if (!scene || flags?.origin !== ORIGIN_MOT || typeof mapId !== "string") return;

    const areas = [flags.opens, flags.behind].filter((area) => typeof area === "string");
    if (areas.length === 0) return;

    void show(scene, mapId, areas, door).catch((error: unknown) => {
      deps.log?.warn?.("[masteroftales-bridge] could not show a hidden room", error);
      deps.notify("warn", "The hidden room behind that door could not be shown. Select its tile and unhide it by hand.");
    });
  };
}

async function show(scene: SceneLike, mapId: string, areas: unknown[], door: Placed): Promise<void> {
  // For a tile whose picture has not landed yet.
  await scene.updateEmbeddedDocuments("Wall", [{ _id: door.id, [`flags.${MODULE_ID}.found`]: true }]);

  const inThem = (doc: Placed): boolean => areas.includes(moduleFlags(doc)?.area);

  for (const kind of ["Tile", "AmbientLight"] as const) {
    const hidden = owned(scene, kind, mapId).filter((doc) => doc.hidden === true && inThem(doc));
    await inLots(
      hidden.map((doc) => ({ _id: doc.id, hidden: false })),
      (lot) => scene.updateEmbeddedDocuments(kind, lot),
    );
  }

  // Its doors, still plain wall. One that is a door already was made so by an
  // earlier opening, or by the GM, and may well be standing open.
  const doors = owned(scene, "Wall", mapId).filter((wall) => wall.door === DOOR.NONE && inThem(wall));
  await inLots(
    doors.map((wall) => ({ _id: wall.id, ...doorSenses(String(moduleFlags(wall)?.kind)) })),
    (lot) => scene.updateEmbeddedDocuments("Wall", lot),
  );
}
