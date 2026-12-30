import { ORIGIN_MOT } from "../capture/loopGuard.js";
import { MODULE_ID } from "../protocol/version.js";

/** What commands/scenes.ts and commands/sceneWalls.ts both stand on. */

/** MoT ids are short handles. Anything longer is a payload bug. */
export const MAX_ID_LENGTH = 200;

/**
 * An id off the wire, or null.
 *
 * The map id goes into a URL path and into a filename, so the refusals are about
 * both: no control characters, no whitespace, no separators, and never `.` or
 * `..`. `handoutNodeId`'s rule, and here it is load-bearing twice over,
 * `../../worlds/…` must not be able to name a file.
 */
export function safeId(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_ID_LENGTH) return null;
  if (/[\u0000-\u0020\u007f/\\]/.test(trimmed)) return null;
  if (trimmed === "." || trimmed === "..") return null;

  return trimmed;
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function wholeNumber(value: unknown): number | null {
  const number = finiteNumber(value);
  return number === null ? null : Math.round(number);
}

/**
 * How far to shift the picture so the drawn grid lands under the painted one.
 *
 * Foundry's grid is anchored to the scene rectangle's top-left corner and cannot
 * be moved; the background can. So a map whose first intersection sits at image
 * pixel `origin` is shifted back by `origin mod size`: the smallest shift that
 * aligns the two, and never more than one square.
 *
 * A negative origin (which MoT refuses, but a wire is a wire) shifts the other
 * way rather than producing a positive remainder, which is what `%` on a
 * negative number would give.
 */
export function gridOffset(origin: number, size: number): number {
  if (!Number.isFinite(origin) || !Number.isFinite(size) || size <= 0) return 0;

  const shift = Math.round(origin) % Math.round(size);
  // Spelled as a branch rather than a negation so that an aligned map gets a
  // plain `0` rather than JavaScript's `-0`, which is the same number and a
  // different thing to read in a document a customer may open.
  return shift === 0 ? 0 : -shift;
}

/**
 * Foundry's collections are Map subclasses, so spreading one yields `[id, doc]`
 * pairs; `.contents` is the documented array accessor. The same walk
 * commands/handouts.ts makes, and kept local for its reason.
 */
export function values<T>(collection: unknown): T[] {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection as T[];

  const contents = (collection as { contents?: unknown }).contents;
  if (Array.isArray(contents)) return contents as T[];

  const iterate = (collection as { values?: () => Iterable<unknown> }).values;
  if (typeof iterate === "function") {
    try {
      return [...iterate.call(collection)] as T[];
    } catch {
      return [];
    }
  }

  if (typeof (collection as Iterable<unknown>)[Symbol.iterator] === "function") {
    try {
      return [...(collection as Iterable<unknown>)] as T[];
    } catch {
      return [];
    }
  }

  return [];
}

/** This module's flag block on a document, if it wrote one. */
export function moduleFlags(
  doc: { flags?: Record<string, unknown> | null } | null | undefined,
): Record<string, unknown> | null {
  const scoped = doc?.flags?.[MODULE_ID];
  return scoped && typeof scoped === "object" ? (scoped as Record<string, unknown>) : null;
}

/**
 * The ids of the embedded documents **this module owns** on a scene.
 *
 * The whole of rule 3 lives in this one function: what is stamped is replaced,
 * and what is not stamped is a wall the GM drew, a light they placed or a note
 * they pinned by hand, and is never touched.
 */
export function ownedEmbeddedIds(collection: unknown, mapId: string): string[] {
  return values<{ id?: string | null; flags?: Record<string, unknown> | null }>(collection)
    .filter((doc) => {
      const flags = moduleFlags(doc);
      return flags?.origin === ORIGIN_MOT && flags?.mapId === mapId;
    })
    .map((doc) => doc.id)
    .filter((id): id is string => typeof id === "string" && id !== "");
}

/** How far right and down of its own pixels something stands on the canvas. */
export interface Shift {
  x: number;
  y: number;
}

/**
 * Where the picture stands. Everything placed on it takes the same shift: notes,
 * lettering, lines, walls, lights and tiles all arrive in the picture's own pixels.
 */
export function pictureShift(grid: { size: number; originX: number; originY: number } | null): Shift {
  return grid ? { x: gridOffset(grid.originX, grid.size), y: gridOffset(grid.originY, grid.size) } : { x: 0, y: 0 };
}

/**
 * That shift in Foundry's own offset fields, and **the only place its sign is
 * decided**. v14 adds a level's `textures.offsetX` to where the picture is drawn.
 * v13 *subtracts* `background.offsetX` (`sceneX = dimensions.x - offsetX`), so there
 * the same place takes the opposite number.
 */
export function pictureOffset(shift: Shift, field: "level" | "background"): Shift {
  if (field === "level") return shift;
  // Branches for `gridOffset`'s reason: no `-0` in a document.
  return { x: shift.x === 0 ? 0 : -shift.x, y: shift.y === 0 ? 0 : -shift.y };
}

/** Where a scene's picture stands now, read back out of the same field. */
export function shiftFromOffset(offset: unknown, field: "level" | "background"): Shift {
  const source = offset as { offsetX?: unknown; offsetY?: unknown } | null | undefined;
  const stands = { x: finiteNumber(source?.offsetX) ?? 0, y: finiteNumber(source?.offsetY) ?? 0 };
  // The way there and the way back are the same turn.
  return pictureOffset(stands, field);
}
