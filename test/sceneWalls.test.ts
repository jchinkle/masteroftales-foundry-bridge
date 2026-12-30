import { beforeEach, describe, expect, it } from "vitest";
import { ORIGIN_MOT } from "../src/capture/loopGuard.js";
import type { SceneBackgroundResponse } from "../src/commands/scenes.js";
import { createSceneUpsertHandler, resolveSceneApi } from "../src/commands/scenes.js";
import { createDoorHandler, doorSenses, planWalls, tilesInOrder } from "../src/commands/sceneWalls.js";
import { MODULE_ID } from "../src/protocol/version.js";
import { areaPicturePath } from "../src/settings.js";
import type { EmbeddedName, FakeEmbedded, FakeScene } from "./sceneStubs.js";
import { createSceneWorld } from "./sceneStubs.js";
import { createLog, fakePicker, flushMicrotasks, PNG_BYTES } from "./stubs.js";

/** Two hidden areas side by side, the second reached through the first. */
function walls(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const tile = (patchId: string, part: string, level: number, x: number) => ({
    patchId, part, level, x, y: 80, width: 120, height: 110,
  });
  return {
    stamp: "9c1f0a77b2d4e613",
    segments: [[0, 0, 400, 0], [100, 90, 200, 90]],
    doors: [
      { line: [0, 50, 0, 90], kind: "barred" },
      { line: [100, 100, 100, 140], kind: "secret", opens: "area-1" },
      { line: [210, 100, 210, 140], kind: "secret", opens: "area-2", behind: "area-1" },
      { line: [150, 90, 190, 90], kind: "portcullis", hidden: "area-1" },
      { line: [220, 90, 260, 90], kind: "door", hidden: "area-2" },
    ],
    windows: [[300, 0, 320, 0]],
    lights: [
      { x: 20, y: 30, radius: 200, kind: "hearth" },
      { x: 120, y: 110, radius: 80, kind: "hearth", hidden: "area-1" },
    ],
    hidden: [
      { id: "area-1", box: {}, tiles: [tile("cellar", "rock", 0, 90), tile("cellar", "floor", 1, 90)] },
      { id: "area-2", box: {}, tiles: [tile("vault", "rock", 0, 200), tile("vault", "floor", 1, 200)] },
    ],
    ...overrides,
  };
}

const own = (doc: FakeEmbedded | undefined): Record<string, unknown> =>
  (doc?.flags[MODULE_ID] ?? {}) as Record<string, unknown>;

/** A table with the real handler on it, on either Foundry, and its doors wired up. */
class Table {
  readonly world;
  readonly picker = fakePicker();
  readonly notices: string[] = [];
  readonly fetched: string[] = [];
  readonly log = createLog();
  /** Patches whose picture the server will not give. */
  broken: string[] = [];
  /** Whether it has stopped answering at all. */
  silent = false;
  active = true;

  private readonly send;
  private readonly onDoor;

  constructor(readonly generation: "v13" | "v14" = "v14") {
    this.world = createSceneWorld({ levelsOnCreate: generation === "v14" });
    const picture = (): SceneBackgroundResponse => ({ status: 200, bytes: PNG_BYTES, contentType: "image/png" });
    const notify = (level: string, message: string) => void this.notices.push(`${level}: ${message}`);
    this.send = createSceneUpsertHandler({
      isActive: () => this.active,
      fetchBackground: () => Promise.resolve(picture()),
      fetchAreaPicture: (patchId, part) => {
        this.fetched.push(`${patchId} ${part}`);
        if (this.silent) return Promise.reject(new Error("The operation timed out."));
        return Promise.resolve(
          this.broken.includes(patchId) ? { status: 404, bytes: null, contentType: null } : picture(),
        );
      },
      api: () => resolveSceneApi(generation === "v14" ? this.world.v14Scope : this.world.v13Scope),
      files: () => this.picker.api,
      world: () => this.world.world,
      notify,
      log: this.log,
    });
    this.onDoor = createDoorHandler({
      isActive: () => this.active,
      isGM: (userId) => userId === "gm",
      notify,
      log: this.log,
    });
  }

  get scene(): FakeScene {
    return this.world.scenes.contents[0]!;
  }

  async sends(sent: unknown, overrides: Record<string, unknown> = {}): Promise<void> {
    this.press(sent, overrides);
    await flushMicrotasks(200);
  }

  press(sent: unknown, overrides: Record<string, unknown> = {}): void {
    this.send({ mapId: "map-42", title: "The Deep", width: 800, height: 600, grid: grid(), walls: sent, ...overrides });
  }

  at(line: number[]): FakeEmbedded {
    const wall = this.scene.embedded.Wall.find((one) => String(one.c) === String(line));
    if (!wall) throw new Error(`no wall at ${String(line)}`);
    return wall;
  }

  /** A click on a door, as every client's hook hears it. */
  async turns(wall: FakeEmbedded, ds: number, by: unknown = "gm"): Promise<void> {
    wall.ds = ds;
    this.onDoor(wall, { ds }, {}, by);
    await flushMicrotasks(40);
  }

  hidden(kind: EmbeddedName): Record<string, unknown> {
    return Object.fromEntries(
      this.scene.embedded[kind].map((doc) => [[own(doc).area, own(doc).part].filter(Boolean).join(" "), doc.hidden]),
    );
  }
}

const grid = (originX = 0, originY = 0) => ({ size: 40, originX, originY, distance: 5, units: "ft" });

describe("planWalls", () => {
  it("is null for a map without walls, and for walls with no stamp", () => {
    for (const nothing of [undefined, null, [], "walls", {}, walls({ stamp: "" }), walls({ stamp: 7 })]) {
      expect(planWalls(nothing)).toBeNull();
    }
  });

  // One wall Foundry will not have costs the whole lot it was sent in.
  it("drops what Foundry would refuse and keeps the rest", () => {
    const plan = planWalls(
      walls({
        segments: [[1, 1, 1, 1], [1, 2, 3], [1, 2, 3, "4"], null, [1.4, 2, 3, 4]],
        doors: [{ kind: "door" }, { line: [1, 2, 3, 4] }],
        lights: [{ x: 1, y: 1, radius: 0 }],
        hidden: [{ id: "../up" }, { id: "area-1", tiles: [{ patchId: "a", part: "whole", x: 1, y: 1, width: 0, height: 4 }] }],
      }),
    )!;

    expect(plan.segments).toEqual([[1, 2, 3, 4]]);
    expect(plan.doors).toEqual([{ line: [1, 2, 3, 4], kind: "door", opens: null, behind: null, hidden: null }]);
    expect(plan.lights).toEqual([]);
    expect(plan.hidden).toEqual([{ id: "area-1", tiles: [], parts: [] }]);
  });
});

describe("doorSenses", () => {
  const solid = { move: 20, sight: 20, light: 20, sound: 20 };

  it("is Foundry's own idea of each kind", () => {
    expect(doorSenses("door")).toEqual({ ...solid, door: 1, ds: 0 });
    expect(doorSenses("locked")).toEqual({ ...solid, door: 1, ds: 2 });
    expect(doorSenses("barred")).toEqual({ ...solid, door: 1, ds: 2 });
    expect(doorSenses("portcullis")).toEqual({ move: 20, sight: 0, light: 0, sound: 0, door: 1, ds: 2 });
    expect(doorSenses("collapsed")).toEqual({ ...solid, door: 0 });
    expect(doorSenses("secret")).toEqual({ ...solid, door: 2, ds: 0 });
    // A kind a later Master of Tales thinks of is a door, not a hole in the wall.
    expect(doorSenses("revolving")).toEqual(doorSenses("door"));
  });
});

describe.each(["v13", "v14"] as const)("a map with walls on %s", (generation) => {
  let table: Table;

  beforeEach(async () => {
    table = new Table(generation);
    await table.sends(walls());
  });

  it("builds every wall, door and window, stamped as ours", () => {
    expect(table.scene.embedded.Wall).toHaveLength(8);
    expect(table.at([0, 0, 400, 0])).toMatchObject({ move: 20, sight: 20, door: 0 });
    expect(table.at([0, 50, 0, 90])).toMatchObject({ door: 1, ds: 2 });
    expect(table.at([100, 100, 100, 140])).toMatchObject({ door: 2, ds: 0 });
    // Foundry's own window: seen through from two squares off.
    expect(table.at([300, 0, 320, 0])).toMatchObject({
      move: 20, sight: 30, light: 30, threshold: { sight: 10, light: 10, attenuation: true },
    });
    for (const wall of table.scene.embedded.Wall) expect(own(wall)).toMatchObject({ origin: ORIGIN_MOT, mapId: "map-42" });
    expect(table.notices).toEqual([
      'info: Scene "The Deep" created from Master of Tales. Activate it when the party is ready.',
    ]);
  });

  it("shows no door on blank rock: one inside a hidden area is plain wall for now", () => {
    expect(table.at([150, 90, 190, 90])).toMatchObject({ door: 0, sight: 20, move: 20 });
    expect(table.at([220, 90, 260, 90])).toMatchObject({ door: 0 });
  });

  it("gives a light its reach in the scene's own feet", () => {
    expect(table.scene.embedded.AmbientLight[0]).toMatchObject({ x: 20, y: 30, hidden: false, config: { dim: 25, bright: 12.5 } });
    expect(table.scene.embedded.AmbientLight[1]).toMatchObject({ hidden: true });
  });

  it("lays every rock under every floor, out of the players' sight and under the GM's furniture", () => {
    const tiles = table.scene.embedded.Tile;

    expect(tiles.map((tile) => [own(tile).patchId, own(tile).part, tile.sort])).toEqual([
      ["cellar", "rock", -4], ["vault", "rock", -3], ["cellar", "floor", -2], ["vault", "floor", -1],
    ]);
    expect(tiles.every((tile) => tile.hidden === true)).toBe(true);
    expect(tiles[0]).toMatchObject({ x: 90, y: 80, width: 120, height: 110 });
    expect(table.picker.uploads.map(({ file }) => file.name)).toContain("cellar-rock.png");
  });

  it("puts a tile's corner where it was told, by each Foundry's idea of x and y", () => {
    const texture = table.scene.embedded.Tile[0]!.texture as Record<string, unknown>;
    const src = "masteroftales-scenes/cellar-rock.png";

    expect(texture).toEqual(generation === "v14" ? { src, anchorX: 0, anchorY: 0 } : { src });
  });

  it("shows the room, its light and its doors when the secret door opens, and keeps them", async () => {
    const way = table.at([100, 100, 100, 140]);
    await table.turns(way, 1);

    expect(table.hidden("Tile")).toEqual({
      "area-1 rock": false, "area-1 floor": false, "area-2 rock": true, "area-2 floor": true,
    });
    expect(table.hidden("AmbientLight")).toEqual({ "": false, "area-1": false });
    expect(table.at([150, 90, 190, 90])).toMatchObject({ door: 1, ds: 2, sight: 0 });
    expect(table.at([220, 90, 260, 90])).toMatchObject({ door: 0 });

    // The GM raises the portcullis, and shuts and opens the secret door again.
    table.at([150, 90, 190, 90]).ds = 1;
    await table.turns(way, 0);
    await table.turns(way, 1);
    expect(table.hidden("Tile")).toMatchObject({ "area-1 rock": false });
    expect(table.at([150, 90, 190, 90]).ds).toBe(1);
  });

  it("shows both rooms when the door between them opens, from whichever side", async () => {
    await table.turns(table.at([210, 100, 210, 140]), 1);

    expect(Object.values(table.hidden("Tile"))).toEqual([false, false, false, false]);
    expect(table.at([220, 90, 260, 90])).toMatchObject({ door: 1, ds: 0 });
  });

  it("shows nothing when it was a player who opened it, from the browser console", async () => {
    for (const by of ["player", 7, null]) await table.turns(table.at([100, 100, 100, 140]), 1, by);

    expect(Object.values(table.hidden("Tile"))).toEqual([true, true, true, true]);
    expect(own(table.at([100, 100, 100, 140])).found).toBeUndefined();
  });

  it("leaves it all to the active GM's client, and other people's doors alone", async () => {
    table.active = false;
    await table.turns(table.at([100, 100, 100, 140]), 1);
    table.active = true;
    await table.turns(table.at([0, 50, 0, 90]), 1);
    table.scene.addEmbedded("Wall", { id: "theirs" });
    await table.turns({ ...table.scene.embedded.Wall.at(-1)!, parent: table.scene }, 1);

    expect(Object.values(table.hidden("Tile"))).toEqual([true, true, true, true]);
  });

  describe("sent again", () => {
    it("touches nothing a session changed while the walls are the same", async () => {
      await table.turns(table.at([100, 100, 100, 140]), 1);
      table.scene.embedded.Wall = table.scene.embedded.Wall.filter((wall) => String(wall.c) !== "0,0,400,0");
      const before = structuredClone(
        [table.scene.embedded.Wall, table.scene.embedded.Tile, table.scene.embedded.AmbientLight].map((all) =>
          all.map(({ parent: _parent, ...doc }) => doc),
        ),
      );
      const fetched = table.fetched.length;

      for (const sent of [walls(), null]) await table.sends(sent, { title: "The Deep, again" });

      expect(
        [table.scene.embedded.Wall, table.scene.embedded.Tile, table.scene.embedded.AmbientLight].map((all) =>
          all.map(({ parent: _parent, ...doc }) => doc),
        ),
      ).toEqual(before);
      expect(table.fetched).toHaveLength(fetched);
      expect(table.notices.at(-1)).toBe('info: Scene "The Deep, again" updated from Master of Tales.');
      // Vision, darkness and the rest of the scene are the GM's.
      const written = table.scene.updates.flatMap((update) => Object.keys(update));
      expect(written.filter((key) => /vision|light|dark|fog|environment/i.test(key))).toEqual([]);
    });

    it("moves with the picture when the grid is set straight, and shuts no door", async () => {
      const way = table.at([100, 100, 100, 140]);
      await table.turns(way, 1);

      for (const sent of [walls(), null, walls()]) {
        await table.sends(sent, { grid: grid(12, 50) });
        // 12 back, and 50 is 10 past a line of 40.
        expect(way).toMatchObject({ c: [88, 90, 88, 130], ds: 1 });
        expect(table.scene.embedded.Tile[0]).toMatchObject({ x: 78, y: 70, hidden: false });
        expect(table.scene.embedded.AmbientLight[0]).toMatchObject({ x: 8, y: 20 });
      }
      // Once: the later two sends moved nothing.
      const told = table.notices.filter((notice) => notice.includes("Its picture moved"));
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("moved 12 pixels left and 10 pixels up to fit the grid. Walls, lights and tokens you");

      await table.sends(walls());
      expect(way).toMatchObject({ c: [100, 100, 100, 140], ds: 1 });
      expect(table.scene.created.Wall).toHaveLength(8);
    });

    it("replaces ours and only ours when the map was drawn again, and says the doors are shut", async () => {
      await table.turns(table.at([100, 100, 100, 140]), 1);
      for (const kind of ["Wall", "AmbientLight", "Tile"]) table.scene.addEmbedded(kind, { id: `gm-${kind}` });

      const [first] = walls().hidden as [{ tiles: object[] }];
      const tiles = first.tiles.map((tile) => ({ ...tile, patchId: "cellar-2" }));
      await table.sends(walls({ stamp: "another", segments: [[5, 5, 9, 9]], hidden: [{ id: "area-1", tiles }] }));

      expect(table.scene.embedded.Wall).toHaveLength(8);
      expect(table.at([100, 100, 100, 140]).ds).toBe(0);
      expect(table.scene.embedded.Tile.map((tile) => own(tile).patchId)).toEqual([undefined, "cellar-2", "cellar-2"]);
      expect(table.scene.embedded.Tile.slice(1).every((tile) => tile.hidden === true)).toBe(true);
      for (const kind of ["Wall", "AmbientLight", "Tile"] as const) {
        expect(table.scene.embedded[kind].map(({ id }) => id)).toContain(`gm-${kind}`);
      }
      expect(table.notices.at(-1)).toContain("every door is shut again");
    });
  });
});

describe("a scene that was there first", () => {
  it("gets walls if it has none, and says tokens stop at them", async () => {
    const table = new Table();
    await table.sends(null);
    await table.sends(walls());

    expect(table.scene.embedded.Wall).toHaveLength(8);
    expect(table.notices.at(-1)).toContain("tokens stop at them");
  });

  // 0.10.x nudged a v13 picture the wrong way, so putting it right moves it twice as far.
  it("says how far a v13 picture from an older module moved", async () => {
    const table = new Table("v13");
    await table.sends(null, { grid: grid(12, 0) });
    table.scene.background = { src: "x.png", offsetX: -12, offsetY: 0 };
    await table.sends(null, { grid: grid(12, 0) });

    expect(table.notices.at(-1)).toContain("Its picture moved 24 pixels left to fit the grid.");
  });

  it("keeps the GM's own walls instead of ours, but still has the hidden rooms", async () => {
    const table = new Table();
    await table.sends(null);
    table.scene.addEmbedded("Wall", { id: "theirs" });
    for (let send = 0; send < 2; send += 1) await table.sends(walls());

    expect(table.scene.embedded.Wall.map(({ id }) => id)).toEqual(["theirs"]);
    expect(table.scene.embedded.AmbientLight).toEqual([]);
    expect(table.scene.embedded.Tile).toHaveLength(4);
    expect(table.notices.at(-1)).toMatch(/You drew walls on this scene yourself.*Unhide them by hand/);

    const plain = new Table();
    await plain.sends(null);
    plain.scene.addEmbedded("Wall", { id: "theirs" });
    await plain.sends(walls({ hidden: [] }));
    expect(plain.notices.at(-1)).not.toContain("hidden rooms");

    // And ours once theirs are gone.
    await table.scene.deleteEmbeddedDocuments("Wall", ["theirs"]);
    await table.sends(walls());
    expect(table.scene.embedded.Wall).toHaveLength(8);
    expect(table.scene.embedded.Tile).toHaveLength(4);
  });
});

describe("when something goes wrong", () => {
  it("keeps the scene, says which picture is missing, and fetches only that one next time", async () => {
    const table = new Table();
    table.broken = ["cellar"];
    await table.sends(walls());

    expect(table.scene.embedded.Wall).toHaveLength(8);
    expect(table.scene.embedded.Tile).toHaveLength(2);
    expect(table.notices.at(-1)).toMatch(/^warn: Scene "The Deep": the picture of one hidden room could not be copied/);

    // Found in the meantime, so it arrives in plain sight. The other's door was
    // opened by a player, so that one does not count.
    await table.turns(table.at([100, 100, 100, 140]), 1);
    await table.turns(table.at([210, 100, 210, 140]), 1, "player");
    table.broken = [];
    table.fetched.length = 0;
    await table.sends(walls());

    expect(table.fetched).toEqual(["cellar rock", "cellar floor"]);
    expect(table.hidden("Tile")).toEqual({
      "area-1 rock": false, "area-1 floor": false, "area-2 rock": true, "area-2 floor": true,
    });
    expect(table.at([100, 100, 100, 140]).ds).toBe(1);
  });

  it("says so when Master of Tales has no picture of a room", async () => {
    const table = new Table();
    await table.sends(walls({ hidden: [{ id: "area-1", tiles: [] }] }));

    expect(table.notices.at(-1)).toContain("Build the map again there");
  });

  it("stops asking a server that does not answer", async () => {
    const table = new Table();
    table.silent = true;
    await table.sends(walls());

    expect(table.fetched).toHaveLength(1);
    expect(table.scene.embedded.Wall).toHaveLength(8);
    expect(table.notices.at(-1)).toContain("the picture of 2 hidden rooms could not be copied");
  });

  it("remembers ours were there when replacing them failed beside a wall of the GM's", async () => {
    const table = new Table();
    await table.sends(walls());
    table.scene.addEmbedded("Wall", { id: "theirs" });
    table.scene.refuse = { kind: "Wall", after: 0 };
    for (let send = 0; send < 2; send += 1) {
      await table.sends(walls({ stamp: "another" }));
      expect(table.scene.embedded.Wall.map(({ id }) => id)).toEqual(["theirs"]);
      expect(table.notices.at(-1)).toContain("Foundry refused its walls");
    }

    table.scene.refuse = null;
    await table.sends(walls({ stamp: "another" }));
    expect(table.scene.embedded.Wall).toHaveLength(9);
    expect(table.notices.at(-1)).toContain("every door is shut again");

    // Paid. A GM who then takes ours out and keeps their own is left to it.
    table.scene.embedded.Wall = table.scene.embedded.Wall.filter(({ id }) => id === "theirs");
    await table.sends(walls({ stamp: "a third" }));
    expect(table.scene.embedded.Wall).toHaveLength(1);
  });

  it("leaves no half-built walls behind, and tries again on the next send", async () => {
    const table = new Table();
    await table.sends(null);
    table.scene.refuse = { kind: "Wall", after: 500 };
    const segments = Array.from({ length: 1_100 }, (_, n) => [n, 0, n, 9]);
    await table.sends(walls({ segments }));

    expect(table.scene.embedded.Wall).toEqual([]);
    expect(table.notices.at(-1)).toContain("Foundry refused its walls");

    table.scene.refuse = null;
    await table.sends(walls({ segments }));
    expect(table.scene.embedded.Wall).toHaveLength(1_106);
    expect(Math.max(...table.scene.lots)).toBe(500);
  });

  it("writes one set of walls for two presses in a row", async () => {
    const table = new Table();
    table.press(walls());
    table.press(walls());
    await flushMicrotasks(400);

    expect(table.world.createdScenes).toHaveLength(1);
    expect(table.scene.embedded.Wall).toHaveLength(8);
  });
});

describe("tilesInOrder", () => {
  it("keeps the order of the areas within a level", () => {
    const tile = (patchId: string, level: number) => ({ patchId, part: "whole", level, x: 0, y: 0, width: 1, height: 1 });
    const laid = tilesInOrder([
      { id: "a", parts: [], tiles: [tile("a1", 1), tile("a0", 0)] },
      { id: "b", parts: [], tiles: [tile("b0", 0)] },
    ]);

    expect(laid.map(({ patchId, sort }) => [patchId, sort])).toEqual([["a0", -3], ["b0", -2], ["a1", -1]]);
  });
});

describe("areaPicturePath", () => {
  it("addresses the bridge's own door, by piece and part", () => {
    expect(areaPicturePath("p 1", "rock")).toBe("/api/v1/bridge/map_patches/p%201/picture?part=rock");
  });
});
