import type { SeenAnswer } from "./protocol.js";
import { planQuestion } from "./protocol.js";
import type { Point, ScenePart } from "./parts.js";
import { readParts } from "./parts.js";

/**
 * The player's side of finding a hidden room: whether a part is in this player's sight.
 *
 * It has to be this client. Foundry works out sight on the screen that needs it, from
 * every token the player sees through, with walls, light and darkvision counted in. The
 * GM's client never works out anybody else's.
 *
 * Nothing runs until a GM's client asks, which it does only about areas that have been
 * opened, and nothing after the last of those has been seen.
 */

/** Four looks a second at most, however often sight is drawn: a moving token does it every frame. */
export const LOOK_EVERY_MS = 250;
export const SPOTS_A_LOOK = 300;
/** Says "ask me" again if the first went unheard. */
export const ASK_ME_AGAIN_MS = 10_000;

export interface LookDeps {
  /** The scene on the canvas once it is drawn, and null for a GM, who is never asked. */
  scene(): { id?: string | null; flags?: Record<string, unknown> | null } | null;
  /** Whether the scene hides anything from anyone. Without it everybody sees everything. */
  tokenVision(): boolean;
  sees(point: Point): boolean;
  askMe(sceneId: string): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export class Look {
  private sceneId: string | null = null;
  /** Taken from the front and put back at the end, so that every one gets its turn. */
  private unseen: ScenePart[] = [];
  private seen = new Set<string>();
  /** How many of them are still to be looked at since sight last changed. */
  private owed = 0;
  private timer: unknown = null;
  private lastLook = -Infinity;
  /** When "ask me" was last said without an answer. */
  private saidAt: number | null = null;

  constructor(private readonly deps: LookDeps) {}

  /** The query handler. */
  answer(question: unknown): SeenAnswer | null {
    const asked = planQuestion(question);
    const scene = this.deps.scene();
    if (!asked || !scene || scene.id !== asked.scene) return null;

    if (this.sceneId !== asked.scene) this.forget();
    this.sceneId = asked.scene;
    this.saidAt = null;

    const wanted = new Set(asked.parts);
    const parts = (readParts(scene)?.parts ?? []).filter(({ patchId }) => wanted.has(patchId));
    this.unseen = parts.filter(({ patchId }) => !this.seen.has(patchId));
    this.owed = this.unseen.length;
    this.look();

    return { seen: parts.map(({ patchId }) => patchId).filter((id) => this.seen.has(id)) };
  }

  /** `sightRefresh`. */
  sightChanged(): void {
    if (this.unseen.length === 0) return;
    this.owed = this.unseen.length;
    this.lookSoon();
  }

  /** `canvasReady`: a client that has just come to a scene has not been asked about it. */
  arrived(): void {
    this.forget();
    const scene = this.deps.scene();
    if (scene?.id && readParts(scene)) this.deps.askMe(scene.id);
  }

  private forget(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    this.sceneId = null;
    this.unseen = [];
    this.seen = new Set();
    this.owed = 0;
    this.saidAt = null;
  }

  private lookSoon(): void {
    if (this.timer !== null) return;
    this.timer = this.deps.setTimer(
      () => {
        this.timer = null;
        if (this.look()) this.say();
      },
      Math.max(0, this.lastLook + LOOK_EVERY_MS - this.deps.now()),
    );
  }

  /** One look, at as many parts as there is room for. Whether any was new. */
  private look(): boolean {
    if (this.deps.scene()?.id !== this.sceneId) return false;
    this.lastLook = this.deps.now();

    const before = this.seen.size;
    const everything = !this.deps.tokenVision();
    let room = SPOTS_A_LOOK;
    for (; this.owed > 0; this.owed -= 1) {
      const part = this.unseen[0] as ScenePart;
      if (!everything && part.spots.length > room) break;
      room -= part.spots.length;
      this.unseen.shift();
      if (everything || part.spots.some((spot) => this.deps.sees(spot))) this.seen.add(part.patchId);
      else this.unseen.push(part);
    }

    if (this.owed > 0) this.lookSoon();
    return this.seen.size > before;
  }

  private say(): void {
    const now = this.deps.now();
    if (this.sceneId === null || (this.saidAt !== null && now - this.saidAt < ASK_ME_AGAIN_MS)) return;
    this.saidAt = now;
    this.deps.askMe(this.sceneId);
  }
}
