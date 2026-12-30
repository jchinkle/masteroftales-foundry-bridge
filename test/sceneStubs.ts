import { ORIGIN_MOT } from "../src/capture/loopGuard.js";
import { MODULE_ID } from "../src/protocol/version.js";
import { FakeCollection, FakeFolder, FakeJournalEntry } from "./stubs.js";

/**
 * `scene.upsert`'s world, and the two behaviours a naive fake would get wrong.
 *
 * **Embedded documents are collections, not arrays.** `scene.notes` and
 * `scene.drawings` are Map subclasses like every other Foundry collection, which
 * is exactly the trap `values()` in commands/scenes.ts exists to avoid.
 *
 * **`deleteEmbeddedDocuments` really deletes.** The whole of rule 3, this
 * module replaces what it owns and touches nothing else, is only evidence if a
 * second write over a world containing one of ours and one of the GM's leaves
 * the GM's alone. A stub that recorded the call without removing anything would
 * pass a test that proves nothing.
 *
 * Its own file rather than more of test/stubs.ts: the journal stubs there are
 * shared by three commands and this is one command's furniture.
 */

let sequence = 0;
const nextId = (prefix: string): string => `${prefix}${(sequence += 1)}`;

/** The kinds of embedded document this module ever writes. */
const EMBEDDED_NAMES = ["Note", "Drawing", "Wall", "AmbientLight", "Tile"] as const;
export type EmbeddedName = (typeof EMBEDDED_NAMES)[number];

/** One bucket per embedded name, all always present. */
export type EmbeddedTable<T> = Record<EmbeddedName, T>;

const buckets = <T>(): EmbeddedTable<T[]> => ({ Note: [], Drawing: [], Wall: [], AmbientLight: [], Tile: [] });

/** Whether a string off a test is one of the names this fake knows. */
function embeddedName(value: string): EmbeddedName {
  const name = EMBEDDED_NAMES.find((one) => one === value);
  if (!name) throw new Error(`no such embedded document: ${value}`);
  return name;
}

/** Foundry's update: dotted keys reach inside, and objects are merged, never replaced. */
function merge(target: Record<string, unknown>, data: Record<string, unknown>): void {
  for (const [path, value] of Object.entries(data)) {
    const keys = path.split(".");
    const last = keys.pop() as string;
    let into = target;
    for (const key of keys) into = (into[key] ??= {}) as Record<string, unknown>;

    if (value && typeof value === "object" && !Array.isArray(value)) {
      merge((into[last] ??= {}) as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      into[last] = value;
    }
  }
}

export interface FakeEmbedded {
  id: string;
  flags: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * A v14 `Level`: the one embedded document whose `background.src` the canvas
 * actually draws from v14 on. Applies dotted-key updates the way Foundry's own
 * `update` expands them, so a test reads the resulting value rather than the
 * spelling of the call.
 */
export class FakeLevel {
  /** Every `update`, exactly as it arrived. */
  readonly updates: Record<string, unknown>[] = [];
  background: Record<string, unknown> = { src: null, tint: "#ffffff", color: "#999999" };
  textures: Record<string, unknown> = { anchorX: 0.5, anchorY: 0.5, offsetX: 0, offsetY: 0, fit: "fill" };

  constructor(readonly id: string) {}

  update(data: Record<string, unknown>): Promise<unknown> {
    this.updates.push(data);
    for (const [key, value] of Object.entries(data)) {
      const [head, tail] = key.split(".", 2);
      if (tail === undefined) continue;
      if (head === "background") this.background[tail] = value;
      if (head === "textures") this.textures[tail] = value;
    }
    return Promise.resolve(this);
  }
}

/** A `Scene`, with the two embedded collections this module writes into. */
export class FakeScene {
  name: string | null = null;
  flags: Record<string, unknown> = {};

  /** Every `update`, exactly as it arrived. */
  readonly updates: Record<string, unknown>[] = [];
  /** Every `createEmbeddedDocuments` argument list, by embedded name. */
  readonly created: EmbeddedTable<Record<string, unknown>[]> = buckets();
  /** Every `deleteEmbeddedDocuments` id list, by embedded name. */
  readonly deleted: EmbeddedTable<string[]> = buckets();
  /** How many documents each create carried, for the lots. */
  readonly lots: number[] = [];
  /** Makes Foundry refuse a create of this kind, once this many have been made. */
  refuse: { kind: EmbeddedName; after: number } | null = null;
  /** What is actually on the scene right now. */
  embedded: EmbeddedTable<FakeEmbedded[]> = buckets();

  /**
   * Whether anything ever activated this scene. Must stay false: pulling the
   * whole table onto a new map because somebody pressed a button in a browser
   * tab is the one thing this command promises never to do.
   */
  activated = false;

  /**
   * v14+ only: the scene's levels. Undefined on a v13 scene, which is exactly
   * how a v13 scene reads: there is no such collection at all.
   */
  levels?: FakeCollection<FakeLevel>;
  /** v13 only: the picture, and where it stands. */
  background?: Record<string, unknown>;
  /** Where a client opens it. Nulls until somebody says, as Foundry has it. */
  initial: Record<string, unknown> = { x: null, y: null, scale: null };
  /** v14+ only: the id of the level the scene opens on. */
  initialLevel?: string;

  /** Every top-level key any create or update ever carried, for the padding and deprecation tests. */
  readonly writes: Record<string, unknown>[] = [];

  constructor(
    readonly id: string,
    data: Record<string, unknown> = {},
    levels?: FakeLevel[],
  ) {
    if (levels) {
      this.levels = new FakeCollection(levels);
      this.initialLevel = levels[0]?.id;
    }
    this.writes.push(data);
    this.apply(data);
  }

  get notes(): FakeCollection<FakeEmbedded> {
    return new FakeCollection(this.embedded.Note);
  }

  get drawings(): FakeCollection<FakeEmbedded> {
    return new FakeCollection(this.embedded.Drawing);
  }

  get walls(): FakeCollection<FakeEmbedded> {
    return new FakeCollection(this.embedded.Wall);
  }

  get lights(): FakeCollection<FakeEmbedded> {
    return new FakeCollection(this.embedded.AmbientLight);
  }

  get tiles(): FakeCollection<FakeEmbedded> {
    return new FakeCollection(this.embedded.Tile);
  }

  update(data: Record<string, unknown>): Promise<unknown> {
    this.updates.push(data);
    this.writes.push(data);
    if (data.active === true) this.activated = true;
    this.apply(data);
    return Promise.resolve(this);
  }

  createEmbeddedDocuments(name: string, data: Record<string, unknown>[]): Promise<unknown> {
    const kind = embeddedName(name);
    if (this.refuse?.kind === kind && this.created[kind].length >= this.refuse.after) {
      return Promise.reject(new Error("validation errors"));
    }

    this.lots.push(data.length);
    this.created[kind].push(...data);
    const documents = data.map(
      (entry) => ({ ...structuredClone(entry), id: nextId(kind.toLowerCase()), parent: this }) as unknown as FakeEmbedded,
    );
    this.embedded[kind].push(...documents);
    return Promise.resolve(documents);
  }

  updateEmbeddedDocuments(name: string, data: Record<string, unknown>[]): Promise<unknown> {
    const kind = embeddedName(name);
    for (const { _id, ...change } of data) {
      const doc = this.embedded[kind].find((one) => one.id === _id);
      if (!doc) return Promise.reject(new Error(`${kind} [${String(_id)}] does not exist`));
      merge(doc, change);
    }
    return Promise.resolve(data);
  }

  deleteEmbeddedDocuments(name: string, ids: string[]): Promise<unknown> {
    const kind = embeddedName(name);

    this.deleted[kind].push(...ids);
    this.embedded[kind] = this.embedded[kind].filter((doc) => !ids.includes(doc.id));
    return Promise.resolve(ids);
  }

  /** Something the GM put there, or a leftover from an earlier send. */
  addEmbedded(name: string, doc: { id: string; flags?: Record<string, unknown> }): void {
    this.embedded[embeddedName(name)].push({ flags: {}, ...doc } as FakeEmbedded);
  }

  private apply(data: Record<string, unknown>): void {
    if (typeof data.name === "string") this.name = data.name;
    if (data.initial) this.initial = data.initial as Record<string, unknown>;
    if (data.background) this.background = data.background as Record<string, unknown>;
    for (const [key, value] of Object.entries(data)) {
      if (key.split(".")[0] === "flags") merge(this as unknown as Record<string, unknown>, { [key]: value });
    }
  }
}

export interface FakeSceneWorldOptions {
  scenes?: FakeScene[];
  entries?: FakeJournalEntry[];
  folders?: FakeFolder[];
  /** Make `Scene.create` resolve to null, the way a refused create does. */
  createReturnsNull?: boolean;
  /**
   * Make `Scene.create` answer a v14 scene: one with a levels collection holding
   * the single default level Foundry gives every new scene.
   */
  levelsOnCreate?: boolean;
}

export interface FakeSceneWorld {
  /** A v13 scope: the classes live under `foundry.documents…`. */
  v13Scope: Record<string, unknown>;
  /** A v14 scope: the v13 one, plus the `Level` document class v14 introduced. */
  v14Scope: Record<string, unknown>;
  /** A v12-era scope: bare globals only. */
  legacyScope: Record<string, unknown>;
  /** `game.scenes`, `game.journal` and `game.folders`, as the handler reads them. */
  world: { scenes(): unknown; entries(): unknown; folders(): unknown };
  scenes: FakeCollection<FakeScene>;
  entries: FakeCollection<FakeJournalEntry>;
  folders: FakeCollection<FakeFolder>;
  createdScenes: Record<string, unknown>[];
  createdEntries: Record<string, unknown>[];
  createdFolders: Record<string, unknown>[];
  /**
   * Anything that reached the **deprecated bare globals** on the v13 scope. Must
   * stay empty: on v13 both spellings exist, and reaching for the global first
   * is the mistake this bucket is here to catch.
   */
  decoyed: string[];
}

export function createSceneWorld(options: FakeSceneWorldOptions = {}): FakeSceneWorld {
  const scenes = new FakeCollection<FakeScene>(options.scenes ?? []);
  const entries = new FakeCollection<FakeJournalEntry>(options.entries ?? []);
  const folders = new FakeCollection<FakeFolder>(options.folders ?? []);
  const createdScenes: Record<string, unknown>[] = [];
  const createdEntries: Record<string, unknown>[] = [];
  const createdFolders: Record<string, unknown>[] = [];
  const decoyed: string[] = [];

  function Scene(): void {
    /* never constructed */
  }
  Scene.create = (data: Record<string, unknown>): Promise<unknown> => {
    createdScenes.push(data);
    if (options.createReturnsNull) return Promise.resolve(null);
    const scene = new FakeScene(
      nextId("scene"),
      data,
      options.levelsOnCreate ? [new FakeLevel(nextId("level"))] : undefined,
    );
    scenes.push(scene);
    return Promise.resolve(scene);
  };

  function JournalEntry(): void {
    /* never constructed */
  }
  JournalEntry.create = (data: Record<string, unknown>): Promise<unknown> => {
    createdEntries.push(data);
    const entry = new FakeJournalEntry(nextId("entry"), data);
    entries.push(entry);
    return Promise.resolve(entry);
  };

  function Folder(): void {
    /* never constructed */
  }
  Folder.create = (data: Record<string, unknown>): Promise<unknown> => {
    createdFolders.push(data);
    const folder = new FakeFolder(nextId("folder"), data);
    folders.push(folder);
    return Promise.resolve(folder);
  };

  function Level(): void {
    /* never constructed: only its presence is read */
  }

  const decoy = (name: string, method: string): Record<string, unknown> => {
    const stub = (): void => undefined;
    (stub as unknown as Record<string, unknown>)[method] = (): Promise<unknown> => {
      decoyed.push(name);
      return Promise.resolve(null);
    };
    return stub as unknown as Record<string, unknown>;
  };

  const CONST = {
    GRID_TYPES: { GRIDLESS: 0, SQUARE: 1, HEXODDR: 2 },
    DOCUMENT_OWNERSHIP_LEVELS: { INHERIT: -1, NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 },
    JOURNAL_ENTRY_PAGE_FORMATS: { HTML: 1, MARKDOWN: 2 },
  };

  return {
    scenes,
    entries,
    folders,
    createdScenes,
    createdEntries,
    createdFolders,
    decoyed,
    world: { scenes: () => scenes, entries: () => entries, folders: () => folders },
    v13Scope: {
      foundry: { documents: { Scene, JournalEntry, Folder }, CONST },
      // The deprecated aliases a real v13 also carries. Resolution must never
      // reach these.
      Scene: decoy("Scene", "create"),
      JournalEntry: decoy("JournalEntry", "create"),
      Folder: decoy("Folder", "create"),
      CONST,
    },
    v14Scope: {
      foundry: { documents: { Scene, JournalEntry, Folder, Level }, CONST },
      Scene: decoy("Scene", "create"),
      JournalEntry: decoy("JournalEntry", "create"),
      Folder: decoy("Folder", "create"),
      CONST,
    },
    legacyScope: { Scene, JournalEntry, Folder, CONST },
  };
}

/** A stamped scene, for the tests that start below the writer. */
export function stampedScene(id: string, mapId: string, levels?: FakeLevel[]): FakeScene {
  return new FakeScene(id, { flags: { [MODULE_ID]: { origin: ORIGIN_MOT, mapId } } }, levels);
}
