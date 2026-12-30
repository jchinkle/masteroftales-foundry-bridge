import { ORIGIN_MOT } from "../capture/loopGuard.js";
import type { CommandLog } from "../commands/index.js";
import type { SceneLike } from "../commands/scenes.js";
import { moduleFlags } from "../commands/sceneShared.js";
import { record } from "../commands/sceneWalls.js";
import { MODULE_ID } from "../protocol/version.js";
import { openParts, readParts } from "./parts.js";
import type { SeenQuestion } from "./protocol.js";
import { planAnswer, planAskMe } from "./protocol.js";

/**
 * The GM's side of finding a hidden room: who to ask, about what, and when.
 *
 * On the active GM's client alone. It asks when an area is opened, when a player says
 * "ask me", and once about everybody when it takes over. Only about opened areas, and
 * only about parts that player has not been counted for.
 */

/** Lets the writes behind one opened door land, and players answer together. */
export const ASK_AFTER_MS = 300;
/** Once a second for any one player, however often their client says "ask me". */
export const ASK_PLAYER_EVERY_MS = 1_000;
export const ANSWER_WITHIN_MS = 5_000;
/** After no answer: their client may have been busy, or on its way out. */
export const TRY_AGAIN_MS = 10_000;
export const TRIES = 3;

export interface Player {
  id: string;
  /** The scene on their screen, when Foundry says. */
  viewing: string | null;
}

/** Where what was seen goes. See finds/sightings.ts. */
export interface Tally {
  /** Whether there is any use asking about this map now. */
  wants(mapId: string): boolean;
  has(mapId: string, userId: string, patchId: string): boolean;
  add(mapId: string, everyone: boolean, seen: Map<string, string[]>): void;
}

export interface AskDeps {
  isActive(): boolean;
  /** Everybody connected who is no GM. */
  players(): Player[];
  /** The scene the table is on, for a player of whom Foundry does not say. */
  activeScene(): string | null;
  scene(id: string): (SceneLike & { tokenVision?: unknown }) | null;
  query(userId: string, question: SeenQuestion): Promise<unknown>;
  tally: Tally;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  log?: CommandLog;
}

interface Turn {
  askedAt: number;
  busy: boolean;
  unanswered: number;
}

export class Asker {
  /** Who is to be asked, and about which scene. */
  private due = new Map<string, { sceneId: string; at: number }>();
  private turns = new Map<string, Turn>();
  private timer: { handle: unknown; at: number } | null = null;

  constructor(private readonly deps: AskDeps) {}

  /** For a GM's client that has just become the one that asks. */
  askEverybody(): void {
    if (!this.deps.isActive()) return;
    for (const { id, viewing } of this.deps.players()) {
      const scene = viewing ?? this.deps.activeScene();
      if (scene !== null) this.ask(id, scene);
    }
  }

  /** The module socket. */
  heard(event: unknown): void {
    const said = planAskMe(event);
    if (!said || !this.deps.isActive()) return;
    if (this.deps.players().some(({ id }) => id === said.user)) this.ask(said.user, said.scene);
  }

  /** `updateWall`: a secret door of ours opened for the first time. */
  wallChanged(wall: unknown, change: unknown): void {
    if (ourChange(change)?.found === true) this.areaOpened(wall);
  }

  /** `updateTile`: a GM unhid the room by hand. */
  tileChanged(tile: unknown, change: unknown): void {
    if (record(change)?.hidden === false) this.areaOpened(tile);
  }

  /** `updateScene`: the map was sent again. */
  sceneChanged(scene: unknown, change: unknown): void {
    if (ourChange(change)?.parts) this.askAbout(scene as SceneLike);
  }

  private areaOpened(doc: unknown): void {
    const placed = doc as { flags?: Record<string, unknown> | null; parent?: SceneLike | null } | null;
    if (moduleFlags(placed)?.origin === ORIGIN_MOT && placed?.parent) this.askAbout(placed.parent);
  }

  private askAbout(scene: SceneLike): void {
    if (!this.deps.isActive() || !scene.id || !readParts(scene)) return;
    for (const { id, viewing } of this.deps.players()) {
      if (viewing === null || viewing === scene.id) this.ask(id, scene.id);
    }
  }

  private ask(userId: string, sceneId: string, after: number = ASK_AFTER_MS): void {
    this.due.set(userId, { sceneId, at: this.deps.now() + after });
    this.tickBy(this.deps.now() + after);
  }

  private tickBy(at: number): void {
    if (this.timer && this.timer.at <= at) return;
    if (this.timer) this.deps.clearTimer(this.timer.handle);
    const handle = this.deps.setTimer(() => {
      this.timer = null;
      this.tick();
    }, Math.max(0, at - this.deps.now()));
    this.timer = { handle, at };
  }

  private tick(): void {
    if (!this.deps.isActive()) return this.due.clear();

    const now = this.deps.now();
    const rounds = new Map<string, string[]>();
    let next = Infinity;
    for (const [userId, { sceneId, at }] of this.due) {
      const turn = this.turns.get(userId);
      // Whoever is still being asked is looked at again when they have answered.
      if (turn?.busy) continue;
      const when = Math.max(at, turn ? turn.askedAt + ASK_PLAYER_EVERY_MS : 0);
      if (when > now) {
        next = Math.min(next, when);
        continue;
      }
      this.due.delete(userId);
      rounds.set(sceneId, [...(rounds.get(sceneId) ?? []), userId]);
    }
    if (next < Infinity) this.tickBy(next);

    for (const [sceneId, userIds] of rounds) {
      void this.round(sceneId, userIds).catch((error: unknown) => {
        this.deps.log?.debug?.("[masteroftales-bridge] could not ask who sees a hidden room", error);
      });
    }
  }

  /** Everybody asked at once is counted at once, so the session log says it in one line. */
  private async round(sceneId: string, userIds: string[]): Promise<void> {
    const { tally } = this.deps;
    const scene = this.deps.scene(sceneId);
    const stored = scene && readParts(scene);
    if (!scene || !stored) return;
    const open = openParts(scene, stored).map(({ patchId }) => patchId);
    if (open.length === 0 || !tally.wants(stored.mapId)) return;

    const seen = new Map<string, string[]>();
    await Promise.all(
      userIds.map(async (userId) => {
        const parts = open.filter((id) => !tally.has(stored.mapId, userId, id));
        if (parts.length === 0) return;
        const found = await this.question(userId, { scene: sceneId, parts });
        if (found.length > 0) seen.set(userId, found);
      }),
    );
    if (seen.size > 0) tally.add(stored.mapId, scene.tokenVision === false, seen);
  }

  private async question(userId: string, question: SeenQuestion): Promise<string[]> {
    const turn: Turn = this.turns.get(userId) ?? { askedAt: 0, busy: false, unanswered: 0 };
    this.turns.set(userId, turn);
    turn.askedAt = this.deps.now();
    turn.busy = true;
    try {
      const answer = planAnswer(await this.inTime(this.deps.query(userId, question)));
      turn.unanswered = 0;
      return answer ? answer.seen.filter((id) => question.parts.includes(id)) : [];
    } catch (error) {
      this.deps.log?.debug?.("[masteroftales-bridge] a player's Foundry did not say what it sees", error);
      turn.unanswered += 1;
      if (turn.unanswered < TRIES && !this.due.has(userId)) this.ask(userId, question.scene, TRY_AGAIN_MS);
      return [];
    } finally {
      turn.busy = false;
      const due = this.due.get(userId);
      if (due) this.tickBy(Math.max(due.at, turn.askedAt + ASK_PLAYER_EVERY_MS));
    }
  }

  /** Foundry is told how long to wait too, but a player must not be stuck if it forgets. */
  private inTime(answer: Promise<unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const handle = this.deps.setTimer(() => reject(new Error("no answer in time")), ANSWER_WITHIN_MS + 500);
      answer.then(resolve, reject).finally(() => this.deps.clearTimer(handle));
    });
  }
}

/** This module's own flags in an update's diff, which Foundry gives nested. */
function ourChange(change: unknown): Record<string, unknown> | null {
  return record(record(record(change)?.flags)?.[MODULE_ID]);
}
