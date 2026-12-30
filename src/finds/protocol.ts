import { record } from "../commands/sceneWalls.js";
import { safeId } from "../commands/sceneShared.js";
import { MODULE_ID } from "../protocol/version.js";

/**
 * What the GM's client and the players' say to each other about hidden rooms.
 *
 * The question goes by Foundry's `User#query`, so the answer is known to come from the
 * player who was asked. It names parts and not places: a client only ever looks at spots
 * its own scene has, so nobody can use it to ask what another player sees elsewhere.
 */
export const SEEN_QUERY = `${MODULE_ID}.seen`;

export interface SeenQuestion {
  scene: string;
  parts: string[];
}

export interface SeenAnswer {
  seen: string[];
}

export function planQuestion(value: unknown): SeenQuestion | null {
  const source = record(value);
  const scene = safeId(source?.scene);
  return source && scene !== null ? { scene, parts: ids(source.parts) } : null;
}

/** Null from a client that is not looking at the scene, or is still drawing it. */
export function planAnswer(value: unknown): SeenAnswer | null {
  const source = record(value);
  return Array.isArray(source?.seen) ? { seen: ids(source.seen) } : null;
}

/** "Ask me": over the module socket, to whichever GM is the active one. */
export const ASK_ME_EVENT = "finds.askMe";

export interface AskMeEvent {
  type: typeof ASK_ME_EVENT;
  user: string;
  scene: string;
}

export function planAskMe(value: unknown): AskMeEvent | null {
  const source = record(value);
  if (source?.type !== ASK_ME_EVENT) return null;
  const user = safeId(source.user);
  const scene = safeId(source.scene);
  return user === null || scene === null ? null : { type: ASK_ME_EVENT, user, scene };
}

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.map(safeId).filter((id): id is string => id !== null) : [];
}
