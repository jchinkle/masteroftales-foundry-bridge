import { DOOR, DOOR_STATE, createDoorHandler, planWalls, SENSE, writeWalls } from "../src/commands/sceneWalls.js";
import { Asker } from "../src/finds/ask.js";
import { Look } from "../src/finds/look.js";
import type { Point } from "../src/finds/parts.js";
import { ASK_ME_EVENT } from "../src/finds/protocol.js";
import type { SightingsBody } from "../src/finds/sightings.js";
import { Sightings } from "../src/finds/sightings.js";
import { MODULE_ID } from "../src/protocol/version.js";
import type { PostResult } from "../src/transport/outbox.js";
import type { FakeEmbedded } from "./sceneStubs.js";
import { stampedScene } from "./sceneStubs.js";
import { createLog, FakeClock, flushMicrotasks } from "./stubs.js";

/** Whether a wall stops sight now, as Foundry has it. */
const stopsSight = (wall: FakeEmbedded): boolean =>
  wall.sight === SENSE.NORMAL && !(wall.door !== DOOR.NONE && wall.ds === DOOR_STATE.OPEN);

function cross(a: Point, b: Point, [x1, y1, x2, y2]: number[]): boolean {
  const side = (p: Point, q: Point, x: number, y: number) =>
    Math.sign((q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x));
  const from = { x: x1!, y: y1! };
  const to = { x: x2!, y: y2! };
  return side(a, b, x1!, y1!) * side(a, b, x2!, y2!) <= 0 && side(from, to, a.x, a.y) * side(from, to, b.x, b.y) <= 0;
}

/**
 * Stands in for `testVisibility`: a straight line from any of a player's tokens that
 * no wall crosses. No light and no range. A token on a wall's own line sees nothing.
 */
export function sees(walls: FakeEmbedded[], eyes: Point[], spot: Point): boolean {
  const blocking = walls.filter(stopsSight).map((wall) => wall.c as number[]);
  return eyes.some((eye) => !blocking.some((line) => cross(eye, spot, line)));
}

export interface FakePlayer {
  id: string;
  viewing: string | null;
  tokens: Point[];
  look: Look;
  looks: number;
  online: boolean;
  /** Its browser hangs. */
  silent: boolean;
  asked: string[][];
}

/** One GM, any number of players, one scene, and a server that writes down what it is told. */
export class FindsTable {
  readonly clock = new FakeClock();
  readonly log = createLog();
  readonly scene = Object.assign(stampedScene("scene-1", "map-42"), { tokenVision: true });
  readonly players: FakePlayer[] = [];
  readonly posted: SightingsBody[] = [];
  /** What the server says next, then 204 for good. */
  readonly answers: (PostResult | Error)[] = [];
  saved: unknown = {};
  active = true;
  asker!: Asker;
  sightings!: Sightings;

  private readonly door = createDoorHandler({ isActive: () => this.active, isGM: () => true, notify: () => undefined });

  constructor() {
    this.gmLoads();
  }

  /** A fresh page on the GM's side. */
  gmLoads(): void {
    const timers = { now: this.clock.now, setTimer: this.clock.setTimer, clearTimer: this.clock.clearTimer };
    this.sightings = new Sightings({
      ...timers,
      canSend: () => true,
      post: (body) => {
        this.posted.push(structuredClone(body));
        const answer = this.answers.shift() ?? { status: 204 };
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      bridgeInfo: () => ({ world: "w" }) as never,
      load: () => structuredClone(this.saved),
      save: (sent) => void (this.saved = structuredClone(sent)),
      onWake: () => this.asker.askEverybody(),
      random: () => 0.5,
      log: this.log,
    });
    this.asker = new Asker({
      ...timers,
      isActive: () => this.active,
      players: () => this.players.filter(({ online }) => online),
      activeScene: () => "scene-1",
      scene: (id) => (id === "scene-1" ? this.scene : null),
      query: (userId, question) => {
        const player = this.players.find(({ id }) => id === userId)!;
        player.asked.push(question.parts);
        return player.silent ? new Promise(() => undefined) : Promise.resolve(player.look.answer(structuredClone(question)));
      },
      tally: this.sightings,
      log: this.log,
    });
  }

  async arrives(sent: unknown, origin: { x: number; y: number } | null = null): Promise<void> {
    await writeWalls(planWalls(sent), {
      scene: this.scene,
      mapId: "map-42",
      grid: origin && { size: 40, originX: origin.x, originY: origin.y, distance: 5, units: "ft" },
      anchoredTiles: true,
      picture: () => Promise.resolve("p.png"),
    });
  }

  joins(id: string, ...tokens: Point[]): FakePlayer {
    const player: FakePlayer = {
      id,
      viewing: "scene-1",
      tokens,
      looks: 0,
      online: true,
      silent: false,
      asked: [],
      look: new Look({
        now: this.clock.now,
        setTimer: this.clock.setTimer,
        clearTimer: this.clock.clearTimer,
        scene: () => (player.viewing === "scene-1" ? this.scene : null),
        tokenVision: () => this.scene.tokenVision,
        sees: (spot) => {
          player.looks += 1;
          return sees(this.scene.embedded.Wall, player.tokens, spot);
        },
        askMe: (scene) => this.asker.heard({ type: ASK_ME_EVENT, user: id, scene }),
      }),
    };
    this.players.push(player);
    return player;
  }

  wall(line: number[]): FakeEmbedded {
    const flags = (wall: FakeEmbedded) => wall.flags[MODULE_ID] as { line?: number[] };
    const wall = this.scene.embedded.Wall.find((one) => String(flags(one).line) === String(line));
    if (!wall) throw new Error(`no secret door ${String(line)}`);
    return wall;
  }

  /** The GM works a secret door, and every client hears of it. */
  async turns(line: number[], ds: number): Promise<void> {
    const wall = this.wall(line);
    wall.ds = ds;
    this.door(wall, { ds }, {}, "gm");
    await flushMicrotasks(40);
    if (ds === DOOR_STATE.OPEN) this.asker.wallChanged(wall, { flags: { [MODULE_ID]: { found: true } } });
    for (const player of this.players) player.look.sightChanged();
  }

  moves(player: FakePlayer, ...tokens: Point[]): void {
    player.tokens = tokens;
    player.look.sightChanged();
  }

  async wait(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 50) {
      this.clock.advance(Math.min(50, left));
      await flushMicrotasks(20);
    }
  }

  /** Everything told to the server so far, by player. */
  get told(): Record<string, string[]> {
    const told: Record<string, string[]> = {};
    for (const { seen } of this.posted) {
      for (const { userId, patchIds } of seen) (told[userId] ??= []).push(...patchIds);
    }
    return told;
  }
}
