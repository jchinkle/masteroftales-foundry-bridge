import type { CommandLog } from "../commands/index.js";
import { record } from "../commands/sceneWalls.js";
import type { BridgeInfo } from "../protocol/types.js";
import { backoffDelay, parseRetryAfter } from "../transport/backoff.js";
import type { PostResult } from "../transport/outbox.js";
import type { Tally } from "./ask.js";

/**
 * Tells Master of Tales who has seen which hidden rooms.
 *
 * Not the event outbox: events are dropped while no session is live, and what somebody
 * has seen is theirs whenever they saw it. Repeats are harmless there, so nothing here
 * has to be exact: what is lost with a closed tab is found again when it is next in view.
 *
 * The first thing said about a map is empty. It carries the roster, without which the
 * server would leave a new player out, and its answer says whether there is any use
 * asking anybody.
 */

/** Half of what the server allows in a minute. */
export const SEND_EVERY_MS = 2_000;
/** Lets answers that come together go together. */
export const SEND_AFTER_MS = 1_000;
export const MAX_PLAYERS = 50;
export const MAX_PATCHES = 200;
/** How long to leave a world alone that has this switched off. */
export const OFF_FOR_MS = 10 * 60_000;

/** `map id -> user id -> patch ids` that the server has been told. */
export type Sent = Record<string, Record<string, string[]>>;

export interface SightingsBody {
  mapId: string;
  everyone?: true;
  seen: { userId: string; patchIds: string[] }[];
  bridge: BridgeInfo;
}

export interface SightingsDeps {
  /** Whether there is a server to send to. */
  canSend(): boolean;
  /** Rejects only for a network failure. */
  post(body: SightingsBody): Promise<PostResult>;
  bridgeInfo(): BridgeInfo;
  /** What an earlier page load sent. */
  load(): unknown;
  save(sent: Sent): void;
  /** Switched off, and long enough ago to ask once more. */
  onWake(): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  random?(): number;
  log?: CommandLog;
}

interface Batch {
  mapId: string;
  everyone: boolean;
  /** Empty for the first word about a map. */
  seen: Map<string, Set<string>>;
}

export class Sightings implements Tally {
  private readonly sent: Sent;
  /** Maps the server has been asked about, and those it has never heard of. */
  private maps = new Map<string, "asked" | "gone">();
  private queue: Batch[] = [];
  private timer: unknown = null;
  private wake: unknown = null;
  private inFlight = false;
  private refused = false;
  private failures = 0;
  private lastSent = -Infinity;
  /** Goes up when the settings change, so a late answer from the old server is ignored. */
  private era = 0;

  constructor(private readonly deps: SightingsDeps) {
    this.sent = readSent(deps.load());
  }

  wants(mapId: string): boolean {
    if (this.refused || this.wake !== null || !this.deps.canSend()) return false;
    const known = this.maps.get(mapId);
    if (known === undefined) {
      this.maps.set(mapId, "asked");
      this.queue.push({ mapId, everyone: false, seen: new Map() });
      this.sendAfter(0);
    }
    return known !== "gone";
  }

  has(mapId: string, userId: string, patchId: string): boolean {
    if (this.sent[mapId]?.[userId]?.includes(patchId)) return true;
    return this.queue.some((batch) => batch.mapId === mapId && batch.seen.get(userId)?.has(patchId));
  }

  add(mapId: string, everyone: boolean, seen: Map<string, string[]>): void {
    if (!this.wants(mapId)) return;

    let batch = this.queue.find((one) => one.mapId === mapId && one.everyone === everyone && one.seen.size > 0);
    if (!batch) {
      batch = { mapId, everyone, seen: new Map() };
      this.queue.push(batch);
    }
    for (const [userId, patchIds] of seen) {
      const fresh = patchIds.filter((id) => !this.has(mapId, userId, id));
      if (fresh.length > 0) batch.seen.set(userId, new Set([...(batch.seen.get(userId) ?? []), ...fresh]));
    }
    this.queue = this.queue.filter((one) => one !== batch || one.seen.size > 0);
    this.sendAfter(SEND_AFTER_MS);
  }

  /** The settings changed: another server, another key, or on again. */
  restart(): void {
    this.era += 1;
    this.maps = new Map();
    this.queue = [];
    this.refused = false;
    this.failures = 0;
    this.stopTimer();
    if (this.wake !== null) this.deps.clearTimer(this.wake);
    this.wake = null;
  }

  private sendAfter(ms: number): void {
    if (this.timer !== null || this.inFlight || this.queue.length === 0) return;
    const wait = Math.max(ms, this.lastSent + SEND_EVERY_MS - this.deps.now(), 0);
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      void this.send();
    }, wait);
  }

  private stopTimer(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private async send(): Promise<void> {
    const batch = this.queue[0];
    if (!batch || this.inFlight || !this.deps.canSend()) return;

    // What goes now stays in the queue until it is answered, and what is added
    // meanwhile stays after that.
    const going = [...batch.seen]
      .slice(0, MAX_PLAYERS)
      .map(([userId, ids]) => ({ userId, patchIds: [...ids].slice(0, MAX_PATCHES) }));
    const era = this.era;
    this.inFlight = true;
    this.lastSent = this.deps.now();

    let result: PostResult | null = null;
    try {
      result = await this.deps.post({
        mapId: batch.mapId,
        ...(batch.everyone ? { everyone: true as const } : {}),
        seen: going,
        bridge: this.deps.bridgeInfo(),
      });
    } catch (error) {
      this.deps.log?.debug?.("[masteroftales-bridge] hidden rooms found could not be sent", error);
    }
    this.inFlight = false;

    const wait = era === this.era ? this.answered(batch, going, result) : 0;
    this.sendAfter(wait);
  }

  /** Deals with one answer, and says how long to wait before the next request. */
  private answered(batch: Batch, going: SightingsBody["seen"], result: PostResult | null): number {
    const status = result?.status ?? 0;

    if (result === null || status >= 500 || status === 429) {
      this.failures += 1;
      const asked = status === 429 ? parseRetryAfter(result?.retryAfter, this.deps.now()) : null;
      return asked ?? backoffDelay(this.failures - 1, this.deps.random);
    }
    this.failures = 0;

    if (status === 401 || status === 403) {
      // The outbox tells the GM about a bad key.
      this.refused = true;
      this.queue = [];
    } else if (status === 404) {
      // No such map in this world, or a server too old to have heard of any of this.
      this.maps.set(batch.mapId, "gone");
      this.queue = this.queue.filter(({ mapId }) => mapId !== batch.mapId);
    } else if (status === 202 && record(result.body)?.mirror === "off") {
      this.sleep();
    } else {
      // Refused for good goes down as sent too, or it would be found again at once.
      const landed = status >= 200 && status < 300;
      if (!landed) {
        this.deps.log?.warn?.(`[masteroftales-bridge] hidden rooms found were refused (HTTP ${status})`);
      }
      this.settle(batch, going, landed);
    }
    return 0;
  }

  private settle(batch: Batch, going: SightingsBody["seen"], landed: boolean): void {
    for (const { userId, patchIds } of going) {
      const waiting = batch.seen.get(userId);
      for (const id of patchIds) waiting?.delete(id);
      if (waiting?.size === 0) batch.seen.delete(userId);

      const users = (this.sent[batch.mapId] ??= {});
      users[userId] = [...new Set([...(users[userId] ?? []), ...patchIds])];
    }
    if (batch.seen.size === 0) this.queue = this.queue.filter((one) => one !== batch);
    if (landed && going.length > 0) this.deps.save(this.sent);
  }

  private sleep(): void {
    this.queue = [];
    this.maps = new Map();
    this.wake = this.deps.setTimer(() => {
      this.wake = null;
      this.deps.onWake();
    }, OFF_FOR_MS);
  }
}

function readSent(value: unknown): Sent {
  const sent: Sent = {};
  for (const [mapId, users] of Object.entries(record(value) ?? {})) {
    for (const [userId, ids] of Object.entries(record(users) ?? {})) {
      if (!Array.isArray(ids)) continue;
      (sent[mapId] ??= {})[userId] = ids.filter((id): id is string => typeof id === "string");
    }
  }
  return sent;
}
