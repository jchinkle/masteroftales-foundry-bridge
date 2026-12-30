import { describe, expect, it } from "vitest";
import { buildSecretDoorOpened, registerDoorCapture } from "../src/capture/doors.js";
import { DOOR as DOOR_KIND } from "../src/commands/sceneWalls.js";
import { openParts, readParts } from "../src/finds/parts.js";
import { planAnswer, planAskMe, planQuestion } from "../src/finds/protocol.js";
import { OFF_FOR_MS } from "../src/finds/sightings.js";
import { MODULE_ID } from "../src/protocol/version.js";
import { FindsTable } from "./findsTable.js";
import dungeons from "./fixtures/dungeons.json" with { type: "json" };
import { createHooks, createLog, documentContext } from "./stubs.js";

const tile = (patchId: string) => ({ patchId, part: "whole", level: 0, x: 0, y: 0, width: 9, height: 9 });

/** A hall, then a cellar behind a secret door in it, then a vault behind another. */
const DOOR = [100, 40, 100, 60];
const VAULT_DOOR = [200, 40, 200, 60];
function hall(): Record<string, unknown> {
  return {
    stamp: "hall",
    segments: [
      [0, 0, 300, 0], [300, 0, 300, 100], [0, 100, 300, 100], [0, 0, 0, 100],
      [100, 0, 100, 40], [100, 60, 100, 100], [200, 0, 200, 40], [200, 60, 200, 100],
    ],
    doors: [
      { line: DOOR, kind: "secret", opens: "area-1" },
      { line: VAULT_DOOR, kind: "secret", opens: "area-2", behind: "area-1" },
    ],
    hidden: [
      {
        id: "area-1",
        tiles: [tile("whole-1")],
        parts: [
          { patchId: "cellar", spots: [[120, 20], [150, 50]] },
          { patchId: "cellar-way", spots: [[100, 50]] },
        ],
      },
      {
        id: "area-2",
        tiles: [tile("whole-2")],
        parts: [
          { patchId: "vault", spots: [[250, 50]] },
          { patchId: "vault-way", spots: [[200, 50]] },
        ],
      },
    ],
  };
}

const AT_THE_DOOR = { x: 50, y: 50 };
const OUTSIDE = { x: -20, y: 50 };

async function table(...tokens: { x: number; y: number }[]) {
  const it = new FindsTable();
  await it.arrives(hall());
  const owen = it.joins("owen", ...tokens);
  return { it, owen };
}

describe("the parts a scene keeps", () => {
  it("are stored with the picture's shift, and follow a new grid while the walls are kept", async () => {
    const it = new FindsTable();
    await it.arrives(hall(), { x: 12, y: 50 });
    const spots = () => readParts(it.scene)?.parts.find(({ patchId }) => patchId === "cellar")?.spots;
    expect(spots()).toEqual([{ x: 108, y: 10 }, { x: 138, y: 40 }]);

    const made = it.scene.created.Wall.length;
    await it.arrives(hall(), { x: 0, y: 0 });
    expect(spots()).toEqual([{ x: 120, y: 20 }, { x: 150, y: 50 }]);
    expect(it.scene.created.Wall).toHaveLength(made);

    const writes = it.scene.updates.length;
    await it.arrives(hall(), { x: 0, y: 0 });
    expect(it.scene.updates).toHaveLength(writes);
  });

  it("arrive on a scene sent before there were any, and one the GM walled", async () => {
    const it = new FindsTable();
    const old = hall();
    old.hidden = (old.hidden as object[]).map((area) => ({ ...area, parts: undefined }));
    await it.arrives(old);
    expect(readParts(it.scene)).toBeNull();
    expect(it.scene.updates.some((update) => Object.keys(update).some((key) => key.endsWith("parts")))).toBe(false);
    await it.arrives(hall());
    expect(readParts(it.scene)?.parts).toHaveLength(4);

    const walled = new FindsTable();
    walled.scene.addEmbedded("Wall", { id: "gm-wall" });
    await walled.arrives(hall());
    expect(readParts(walled.scene)?.parts).toHaveLength(4);
    expect(openParts(walled.scene, readParts(walled.scene)!)).toEqual([]);
    walled.scene.embedded.Tile[0]!.hidden = false;
    expect(openParts(walled.scene, readParts(walled.scene)!)).toHaveLength(2);
  });

  it("say where and nothing else", async () => {
    const { it } = await table();
    const stored = (it.scene.flags[MODULE_ID] as { parts: { areas: { parts: object[] }[] } }).parts;
    expect(Object.keys(stored).sort()).toEqual(["areas", "mapId", "shift"]);
    for (const area of stored.areas) {
      expect(Object.keys(area).sort()).toEqual(["id", "parts"]);
      for (const part of area.parts) expect(Object.keys(part).sort()).toEqual(["patchId", "spots"]);
    }
  });

  it("does not count a second way in that nobody has opened", async () => {
    const { it } = await table();
    await it.turns(DOOR, 1);
    const open = () => openParts(it.scene, readParts(it.scene)!).map(({ patchId }) => patchId);
    expect(open()).toEqual(["cellar", "cellar-way"]);
    await it.turns(VAULT_DOOR, 1);
    expect(open()).toEqual(["cellar", "cellar-way", "vault", "vault-way"]);
  });
});

describe("who sees a room", () => {
  it("asks nobody anything until a door is opened, and then only about what is behind it", async () => {
    const { it, owen } = await table({ x: 150, y: 50 });
    it.moves(owen, { x: 150, y: 50 });
    it.asker.askEverybody();
    await it.wait(5_000);
    expect(owen.looks).toBe(0);
    expect(owen.asked).toEqual([]);
    expect(it.posted).toEqual([]);

    await it.turns(DOOR, 1);
    await it.wait(5_000);
    expect(owen.asked).toEqual([["cellar", "cellar-way"]]);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
  });

  it("counts a player whose token sees in, and one who only comes later", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    const mika = it.joins("mika", OUTSIDE);
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
    // They have it all, so their screen is left alone.
    const looks = owen.looks;
    it.moves(owen, AT_THE_DOOR);
    await it.wait(1_000);
    expect(owen.looks).toBe(looks);

    it.moves(mika, AT_THE_DOOR);
    await it.wait(5_000);
    expect(it.told.mika).toEqual(["cellar", "cellar-way"]);
  });

  it("adds up several tokens, and one shared by two players counts for both", async () => {
    const { it } = await table(OUTSIDE, AT_THE_DOOR);
    it.joins("mika", AT_THE_DOOR);
    it.joins("no-token");
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"], mika: ["cellar", "cellar-way"] });
    // Together, so that the session log has one line.
    expect(it.posted.filter(({ seen }) => seen.length > 0)).toHaveLength(1);
  });

  it("keeps a room that was only passed", async () => {
    const { it, owen } = await table(OUTSIDE);
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    it.moves(owen, AT_THE_DOOR);
    await it.wait(300);
    it.moves(owen, OUTSIDE);
    await it.wait(5_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
  });

  it("shut again before anybody looked: nobody has seen it, but one left inside has", async () => {
    const { it } = await table(AT_THE_DOOR);
    it.joins("mika", { x: 150, y: 20 });
    await it.turns(DOOR, 1);
    await it.turns(DOOR, 0);
    await it.wait(5_000);
    expect(it.told.owen ?? []).not.toContain("cellar");
    expect(it.told.mika).toContain("cellar");
  });

  it("without token vision everybody who is looking at the scene has seen it", async () => {
    const { it } = await table();
    it.scene.tokenVision = false;
    it.joins("mika");
    it.joins("elsewhere").viewing = "scene-2";
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    expect(it.posted.at(-1)).toMatchObject({
      everyone: true,
      seen: [{ userId: "owen" }, { userId: "mika" }],
    });
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"], mika: ["cellar", "cellar-way"] });
  });

  it("asks a player who was offline when they come back", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    owen.online = false;
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    expect(it.told).toEqual({});

    owen.online = true;
    owen.look.arrived();
    await it.wait(5_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
  });

  it("leaves it to the active GM, and a new one asks everybody", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    await it.turns(DOOR, 1);
    it.active = false;
    owen.look.arrived();
    await it.wait(5_000);
    expect(owen.asked).toEqual([]);

    it.active = true;
    it.asker.askEverybody();
    await it.wait(5_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
  });

  it("asks one player once a second however often they say so, and gives up on a dead one", async () => {
    const { it, owen } = await table(OUTSIDE);
    await it.turns(DOOR, 1);
    for (let i = 0; i < 100; i += 1) {
      it.asker.heard({ type: "finds.askMe", user: "owen", scene: "scene-1" });
      await it.wait(50);
    }
    expect(owen.asked.length).toBeLessThanOrEqual(6);

    owen.silent = true;
    const before = owen.asked.length;
    it.asker.heard({ type: "finds.askMe", user: "owen", scene: "scene-1" });
    await it.wait(120_000);
    expect(owen.asked.length - before).toBe(3);
  });

  it("looks four times a second at most, and at 300 spots a time", async () => {
    const { it, owen } = await table(OUTSIDE);
    const sent = hall() as { hidden: { parts: object[] }[] };
    const spots = Array.from({ length: 12 }, (_, i) => [110 + i, 90]);
    sent.hidden[0]!.parts = Array.from({ length: 60 }, (_, i) => ({ patchId: `room-${i}`, spots }));
    await it.arrives(sent);
    await it.turns(DOOR, 1);
    // Two goes to the end of them, and it stops there.
    await it.wait(5_000);
    const first = owen.looks;
    expect(first).toBeLessThanOrEqual(2 * 60 * 12);

    for (let i = 0; i < 40; i += 1) {
      owen.look.sightChanged();
      await it.wait(25);
    }
    expect(owen.looks - first).toBeLessThanOrEqual(5 * 300);
    await it.wait(5_000);
    const settled = owen.looks;
    await it.wait(60_000);
    expect(owen.looks).toBe(settled);
  });

  it("answers only for the scene on the screen, and only about its own parts", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    expect(owen.look.answer({ scene: "scene-1", parts: ["cellar", "elsewhere"] })).toEqual({ seen: [] });
    expect(owen.look.answer({ scene: "scene-2", parts: ["cellar"] })).toBeNull();
    expect(owen.look.answer("nonsense")).toBeNull();
    expect(planQuestion({ parts: [] })).toBeNull();
    expect(planAnswer(null)).toBeNull();
    expect(planAskMe({ type: "image.show", user: "a", scene: "b" })).toBeNull();
    it.asker.heard({ type: "finds.askMe", user: "stranger", scene: "scene-1" });
    expect(it.clock.pending).toBe(0);
  });
});

describe("telling Master of Tales", () => {
  it("says hello with the roster first, and never twice the same", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    expect(it.posted[0]).toEqual({ mapId: "map-42", seen: [], bridge: { world: "w" } });
    expect(it.posted).toHaveLength(2);
    expect(it.posted[1]?.everyone).toBeUndefined();

    it.gmLoads();
    owen.look.arrived();
    it.asker.askEverybody();
    await it.wait(5_000);
    expect(it.posted.filter(({ seen }) => seen.length > 0)).toHaveLength(1);
  });

  it("keeps what it has through an outage, and stays under the server's limit", async () => {
    const { it } = await table(AT_THE_DOOR);
    it.answers.push(new Error("offline"), { status: 503 }, { status: 429, retryAfter: "30" });
    await it.turns(DOOR, 1);
    await it.wait(20_000);
    expect(it.posted).toHaveLength(3);
    await it.wait(20_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
    expect(it.saved).toEqual({ "map-42": { owen: ["cellar", "cellar-way"] } });
  });

  it("sends no finds to a world that has it switched off, and tries again later", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    it.answers.push({ status: 202, body: { mirror: "off" } });
    await it.turns(DOOR, 1);
    owen.look.arrived();
    await it.wait(OFF_FOR_MS - 5_000);
    expect(it.posted).toHaveLength(1);
    expect(it.told).toEqual({});
    expect(it.saved).toEqual({});

    await it.wait(10_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
  });

  it.each([404, 401])("stops at a %i, without a word", async (status) => {
    const { it, owen } = await table(AT_THE_DOOR);
    it.answers.push({ status });
    await it.turns(DOOR, 1);
    owen.look.arrived();
    await it.wait(60_000);
    expect(it.posted).toHaveLength(1);
    expect([...it.log.lines.warn, ...it.log.lines.error]).toEqual([]);

    it.sightings.restart();
    it.asker.askEverybody();
    await it.wait(5_000);
    expect(it.told).toEqual({ owen: ["cellar", "cellar-way"] });
  });

  it("does not repeat what was refused for good", async () => {
    const { it, owen } = await table(AT_THE_DOOR);
    it.answers.push({ status: 204 }, { status: 422 });
    await it.turns(DOOR, 1);
    await it.wait(5_000);
    owen.look.arrived();
    await it.wait(60_000);
    expect(it.posted).toHaveLength(2);
    expect(it.saved).toEqual({});
  });

  it("splits what is too much for one request", async () => {
    const it = new FindsTable();
    const ids = Array.from({ length: 250 }, (_, i) => `part-${i}`);
    it.sightings.add("map-42", false, new Map(Array.from({ length: 60 }, (_, i) => [`user-${i}`, ids])));
    await it.wait(20_000);
    for (const { seen } of it.posted) {
      expect(seen.length).toBeLessThanOrEqual(50);
      for (const { patchIds } of seen) expect(patchIds.length).toBeLessThanOrEqual(200);
    }
    expect(Object.keys(it.told)).toHaveLength(60);
    expect(Object.values(it.told).every((told) => new Set(told).size === 250 && told.length === 250)).toBe(true);
  });
});

/**
 * Real dungeons: the walls and the spots have to agree about what can be seen from
 * where. Every hidden room is looked at from its own middle and from every place in
 * every other area, door shut and door open.
 */
describe.each(Object.entries(dungeons))("a %s dungeon", (_name, dungeon) => {
  describe.each([null, { x: 13, y: 27 }])("with its grid at %o", (origin) => {
    const sent = { stamp: "real", ...dungeon, hidden: dungeon.hidden.map((area) => ({ ...area, tiles: [tile(area.id)] })) };
    const shift = origin ? { x: -13, y: -27 } : { x: 0, y: 0 };
    const at = ([x, y]: number[]) => ({ x: x! + shift.x, y: y! + shift.y });
    const isWay = (part: { patchId: string }) => part.patchId.endsWith("-way");

    it("shows each room to whoever stands in it, and none from the next secret", async () => {
      for (const area of dungeon.hidden) {
        const it = new FindsTable();
        await it.arrives(sent, origin);
        const rooms = area.parts.filter((part) => !isWay(part));
        for (const room of rooms) it.joins(room.patchId, at(room.spots[0]!));
        for (const other of dungeon.hidden) if (other !== area) it.joins(other.id, at(other.parts[0]!.spots[0]!));

        for (const door of dungeon.doors) if ("opens" in door && door.opens === area.id) await it.turns(door.line, 1);
        await it.wait(10_000);

        for (const room of rooms) expect(it.told[room.patchId]).toContain(room.patchId);
        for (const other of dungeon.hidden) if (other !== area) expect(it.told[other.id]).toBeUndefined();
      }
    });

    it("shows a room through its open door and not through a shut one", async () => {
      for (const door of dungeon.doors) {
        if (!("opens" in door) || !door.opens) continue;
        const [x1, y1, x2, y2] = door.line as [number, number, number, number];
        const way = [(x1 + x2) / 2, (y1 + y2) / 2];
        const step = [(y2 - y1) / 2, (x1 - x2) / 2];
        // Half a square to either side of the doorway: one of them is outside.
        const sides = [1, -1].map((side) => at([way[0]! + side * step[0]!, way[1]! + side * step[1]!]));

        const it = new FindsTable();
        await it.arrives(sent, origin);
        sides.forEach((side, index) => it.joins(`side-${index}`, side));
        await it.turns(door.line, 1);
        // Some have a short passage first, with an ordinary door at the end of it.
        for (const wall of it.scene.embedded.Wall) if (wall.door === DOOR_KIND.DOOR) wall.ds = 1;
        await it.turns(door.line, 0);
        await it.wait(5_000);
        const seenShut = [0, 1].filter((index) => (it.told[`side-${index}`] ?? []).some((id) => !id.endsWith("-way")));
        expect(seenShut).toHaveLength(1);

        await it.turns(door.line, 1);
        await it.wait(10_000);
        const area = dungeon.hidden.find(({ id }) => id === door.opens)!;
        for (const index of [0, 1]) {
          const told = it.told[`side-${index}`] ?? [];
          expect(told.filter((id) => id.endsWith("-way"))).toHaveLength(1);
          expect(told.some((id) => !id.endsWith("-way"))).toBe(true);
          expect(told.every((id) => area.parts.some(({ patchId }) => patchId === id))).toBe(true);
        }
      }
    });
  });
});

describe("secretDoor.opened", () => {
  const door = (flags: Record<string, unknown> = {}) =>
    ({
      uuid: "Scene.s.Wall.w",
      flags: { [MODULE_ID]: { origin: "mot", mapId: "map-42", kind: "secret", line: DOOR, ...flags } },
      c: [88, 28, 88, 48],
      _stats: { modifiedTime: 1_787_000_000_000 },
    }) as unknown as FoundryDocument;

  it("names the door as it was sent, wherever it stands", () => {
    expect(buildSecretDoorOpened(door(), { ds: 1 }, documentContext())).toEqual({
      v: 1,
      type: "secretDoor.opened",
      id: "fvtt:door:Scene.s.Wall.w:opened",
      ts: new Date(1_787_000_000_000).toISOString(),
      payload: { mapId: "map-42", door: DOOR },
    });
  });

  it("is not for shutting one, another door, a wall of the GM's, or one sent before lines were kept", () => {
    expect(buildSecretDoorOpened(door(), { ds: 0 }, documentContext())).toBeNull();
    expect(buildSecretDoorOpened(door({ kind: "door" }), { ds: 1 }, documentContext())).toBeNull();
    expect(buildSecretDoorOpened(door({ origin: undefined }), { ds: 1 }, documentContext())).toBeNull();
    expect(buildSecretDoorOpened(door({ line: undefined }), { ds: 1 }, documentContext())).toBeNull();
  });

  it("is sent by the active GM's client when a GM opened it", () => {
    const hooks = createHooks();
    const sent: string[] = [];
    let active = true;
    registerDoorCapture(
      { hooks, isActive: () => active, context: documentContext, emit: ({ id }) => void sent.push(String(id)), log: createLog() },
      (userId) => userId === "gm",
    );
    hooks.emit("updateWall", door(), { ds: 1 }, {}, "player");
    expect(sent).toEqual([]);
    hooks.emit("updateWall", door(), { ds: 1 }, {}, "gm");
    active = false;
    hooks.emit("updateWall", door(), { ds: 1 }, {}, "gm");
    expect(sent).toHaveLength(1);
  });
});
