/**
 * @vitest-environment happy-dom
 *
 * Presses the real app's buttons in random order, with locks, full disks, crashes and overlapping work
 * at random moments, and checks after each step that storage-model.ts allows what happened.
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { IDBDatabase } from "fake-indexeddb";
import { afterEach, describe as group, expect, it, vi } from "vitest";
import type { MessengerController } from "../../src/lib/messenger/controller";
import type { InboxItemMeta, MessengerState, OutboxItemMeta, SetAsideReason, SetAsideSong } from "../../src/lib/messenger/types";
import { encodeWav } from "../../src/lib/wav";
import { FUZZ_TIMEOUT, runs } from "../fuzz/config";
import { freshStorage, injectStorageFault, type StorageFault } from "../helpers/storage-faults";
import { ALL_RULES, apply, start, type Event as ModelEvent, type Kind, type State, type Vault } from "./storage-model";

const hooks = vi.hoisted(() => ({ onWait: () => {} }));
vi.mock("../../src/workers/songseal.worker?worker", () => ({ default: class {} }));
vi.mock("../../src/lib/crypto", async (original) => {
  const { deriveBitsFromPassword } = await import("../fuzz/fast-kdf");
  return {
    ...(await original<object>()),
    deriveBitsFromPassword: (...input: Parameters<typeof deriveBitsFromPassword>) => {
      hooks.onWait();
      return deriveBitsFromPassword(...input);
    },
  };
});
vi.mock("../../src/lib/worker-client", async (original) => ({
  ...(await original<object>()),
  decryptWithWorkerOrMain: async () => "a recovered message",
}));

const PASSPHRASE = "right passphrase";
const EDITED = "right passphrasex";
const SONGS = 3;
type Mailbox = "inbox" | "outbox";
type Place = { mailbox: Mailbox; id: string };
/** The first two share an id, because ids are only unique within one mailbox. */
const PLACES: Place[] = [
  { mailbox: "inbox", id: "same" },
  { mailbox: "outbox", id: "same" },
  { mailbox: "inbox", id: "other" },
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const type = (id: string, value: string) => void ($<HTMLInputElement>(id).value = value);
const submit = (id: string) => void $(id).dispatchEvent(new Event("submit", { cancelable: true }));
const isOpen = () => !$("vault-unlocked").classList.contains("hidden");
const hop = () => new Promise((resolve) => setImmediate(resolve));
function pick(id: string, file: File): void {
  Object.defineProperty($(id), "files", { value: [file], configurable: true });
  $(id).dispatchEvent(new Event("change"));
}

const silence = new File([encodeWav({ sampleRate: 8000, channels: 1, samples: new Int16Array(800) })], "a.wav", { type: "audio/wav" });
let claimHeld: object | null = null;

/** What keeps an earlier app alive: its timers and its listeners on the document. */
let leftovers: (() => void)[] = [];
const { setInterval: realSetInterval } = globalThis;
const realListen = document.addEventListener;

/** Every module fresh, as after starting the app again. */
async function startApp() {
  for (const remove of leftovers.splice(0)) remove();
  globalThis.setInterval = ((...input: Parameters<typeof realSetInterval>) => {
    const timer = realSetInterval(...input);
    leftovers.push(() => clearInterval(timer));
    return timer;
  }) as typeof realSetInterval;
  document.addEventListener = (name: string, listener: EventListenerOrEventListenerObject) => {
    realListen.call(document, name, listener);
    leftovers.push(() => document.removeEventListener(name, listener));
  };
  vi.resetModules();
  hooks.onWait = () => {};
  claimHeld = null;
  const request = async (_name: string, _options: object, run: (lock: object | null) => unknown) => {
    if (claimHeld) return run(null);
    const mine = (claimHeld = {});
    await run(mine);
    if (claimHeld === mine) claimHeld = null;
  };
  Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
  window.confirm = () => true;
  document.body.innerHTML = readFileSync("index.html", "utf8")
    .replace(/^[\s\S]*<body[^>]*>/, "")
    .replace(/<script[\s\S]*?<\/script>/g, "");

  const { MessengerController: Controller } = await import("../../src/lib/messenger/controller");
  let controller = null as MessengerController | null;
  const listContacts = Controller.prototype.listContacts;
  Controller.prototype.listContacts = function () {
    controller = this;
    return listContacts.call(this);
  };
  await import("../../src/main");
  const vault = await import("../../src/lib/vault");
  const payload = await import("../../src/lib/vault-payload");
  const blobs = await import("../../src/lib/messenger/blob-store");
  const { defaultMessengerState } = await import("../../src/lib/messenger/defaults");
  const { drainVaultOperationQueue } = await import("../../src/lib/vault-lifecycle");
  pick("decrypt-file", silence);
  await vi.waitFor(() => expect($("decrypt-status").textContent).toMatch(/WAV loaded/));
  return {
    vault,
    payload,
    blobs,
    state: () => controller?.state ?? defaultMessengerState(),
    controller: () => controller!,
    drained: drainVaultOperationQueue,
    idle: async () => {
      for (let round = 0; round < 4; round += 1) {
        await drainVaultOperationQueue();
        for (let turn = 0; turn < 4; turn += 1) await hop();
      }
    },
  };
}
type App = Awaited<ReturnType<typeof startApp>>;

const REASONS = { D: "deleted", R: "replaced", U: "unlisted" } as const;
const markOf = (reason: SetAsideReason) => ({ deleted: "D", replaced: "R", unlisted: "U" })[reason];

/** One app, the real storage under it, and every model state that explains what has been seen. */
class Run {
  app!: App;
  places = [...PLACES];
  /** The bytes first stored for each song. */
  audio = new Map<string, string>();
  explains: State[] = [];
  count = 0;

  key = (song: number) => `${this.places[song]!.mailbox}/${this.places[song]!.id}`;
  bytes = (key: string) => `RIFF ${key} ${"~".repeat(key.length * 3)}`;

  async begin(stored: string, songs: string | null): Promise<void> {
    freshStorage();
    this.app = await startApp();
    for (let song = 0; song < SONGS; song += 1) {
      if (stored[song] !== "1") continue;
      const { mailbox, id } = this.places[song]!;
      await this.app.blobs.putMessengerBlob(mailbox, id, new Blob([this.bytes(this.key(song))]));
      this.audio.set(this.key(song), this.bytes(this.key(song)));
    }
    if (songs !== null) await this.app.vault.saveVaultBlob(await this.seal(songs, 0));
    const disk = songs === null ? null : { songs, text: 0, opens: true };
    // The step from the empty state only fills in which songs are in use.
    const state = { ...start(SONGS), audio: stored };
    this.explains = [apply(state, { type: "older vault", vault: disk! }, ALL_RULES).state];
  }

  /** A vault or backup with these songs. `contacts` stands for the model's text. */
  seal(songs: string, contacts: number) {
    const state: MessengerState = { contacts: [], inbox: [], outbox: [], history: [], settings: { saveMessageHistory: true }, setAside: [] };
    for (let each = 0; each < contacts; each += 1) {
      state.contacts.push({ id: `c${each}`, displayName: `Contact ${each}`, notes: "", password: "p", createdAt: 1, updatedAt: 1 });
    }
    [...songs].forEach((mark, song) => {
      if (mark === "-") return;
      const { mailbox: kind, id } = this.places[song]!;
      const row = { id, filename: `${kind}-${id}.wav`, sizeBytes: 0, contactId: null };
      const inbox: InboxItemMeta = { ...row, importedAt: 1, status: "sealed" };
      const outbox: OutboxItemMeta = { ...row, createdAt: 1, markedSent: false };
      if (mark === "L") kind === "inbox" ? state.inbox.push(inbox) : state.outbox.push(outbox);
      else {
        const note = { reason: REASONS[mark as keyof typeof REASONS], at: 1 };
        state.setAside!.push(kind === "inbox" ? { ...note, kind, item: inbox } : { ...note, kind, item: outbox });
      }
    });
    return this.app.vault.sealVault(PASSPHRASE, this.app.payload.sealVaultPayloadShape([], state));
  }

  text = (state: MessengerState) => (state.contacts.length + state.history.length) % 2;

  songs(state: MessengerState): string {
    const marks = this.places.map(({ mailbox, id }) => {
      const row = state[mailbox].find((each) => each.id === id);
      const note = state.setAside?.find((each) => each.kind === mailbox && each.item.id === id);
      expect(row && note, "a song is both listed and set aside").toBeFalsy();
      return row ? (row.audioMissing ? "M" : "L") : note ? markOf(note.reason) : "-";
    });
    const known = marks.filter((mark) => mark !== "-").length;
    expect(state.inbox.length + state.outbox.length + (state.setAside?.length ?? 0), "songs the test does not know").toBe(known);
    return marks.join("");
  }

  async openDisk(): Promise<{ messenger: MessengerState; opens: boolean } | null> {
    const blob = await this.app.vault.loadVaultBlob();
    if (!blob) return null;
    const open = (passphrase: string) => this.app.vault.openVault(passphrase, blob);
    const right = await open(PASSPHRASE).catch(() => null);
    return right ? { ...right, opens: true } : { ...(await open(EDITED)), opens: false };
  }

  /** Give an imported song its place, now that the app has chosen its id. */
  async learnNewSong(song: number, disk: MessengerState | undefined): Promise<void> {
    const ids = [
      ...(await this.app.blobs.listMessengerBlobIds("inbox")),
      ...(disk?.inbox ?? []).map((row) => row.id),
      ...(this.app.state().inbox).map((row) => row.id),
    ];
    const id = ids.find((each) => !this.places.some((place) => place.mailbox === "inbox" && place.id === each));
    if (!id) return;
    this.places[song] = { mailbox: "inbox", id };
    this.audio.set(this.key(song), `RIFF import ${this.count}`);
  }

  async compare(what: string): Promise<void> {
    const disk = await this.openDisk();
    const memory = this.app.state();
    const audio = (
      await Promise.all(this.places.map(async ({ mailbox, id }) => (await this.app.blobs.listMessengerBlobIds(mailbox)).includes(id)))
    ).map(Number).join("");
    const base = disk ? this.text(disk.messenger) : 0;
    const vault = (messenger: MessengerState, opens: boolean): Vault => ({ songs: this.songs(messenger), text: this.text(messenger) ^ base, opens });
    const seen = {
      audio,
      disk: disk && vault(disk.messenger, disk.opens),
      open: isOpen() ? vault(memory, true) : null,
      claimed: claimHeld !== null,
    };
    const inModel = (state: State) => ({
      audio: state.audio,
      disk: state.disk,
      open: state.windows[0]!.memory && { ...state.windows[0]!.memory, opens: true },
      claimed: state.claim === 0,
    });
    const allowed = this.explains.map(inModel);
    this.explains = this.explains.filter((state) => JSON.stringify(sorted(inModel(state))) === JSON.stringify(sorted(seen)));
    if (this.explains.length === 0) {
      const options = [...new Set(allowed.map((each) => JSON.stringify(each)))].join("\n  ");
      throw new Error(`${what}\nled to ${JSON.stringify(seen)}\nbut the model only allows\n  ${options}`);
    }

    if (!isOpen()) {
      const { contacts, inbox, outbox, history, setAside } = memory;
      expect([contacts, inbox, outbox, history, setAside ?? []].flat(), "a locked vault left something in memory").toEqual([]);
    }
    for (const [song, { mailbox, id }] of this.places.entries()) {
      if (audio[song] !== "1") continue;
      const blob = (await this.app.blobs.getMessengerBlob(mailbox, id))!;
      expect(await blob.text(), "stored audio changed").toBe(this.audio.get(this.key(song)));
      if (!isOpen()) continue;
      const row = memory[mailbox].find((each) => each.id === id);
      const note = memory.setAside?.find((each) => each.kind === mailbox && each.item.id === id && each.reason === "unlisted");
      for (const item of [row, note?.item]) if (item) expect([0, blob.size], `the size of ${mailbox}/${id}`).toContain(item.sizeBytes);
    }
  }
}
const sorted = (value: unknown): unknown =>
  value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, each]) => [key, sorted(each)]))
    : value;

type Ask = { kind: Kind; song: number; backup: string; text: number };
type Meanwhile = { at: number; turns: number; what: "lock" | "type" | Ask };
type Step = { ask: Ask; meanwhile: Meanwhile[]; fault: { fault: StorageFault; write: number } | null };

/** The model's event for an operation, and a way to press its button, which says whether the app offered it. */
async function prepare(run: Run, { kind, song, backup, text }: Ask): Promise<{ event: ModelEvent; press: () => boolean }> {
  const { app } = run;
  const event = (of: Partial<Extract<ModelEvent, { type: "ask" }>> = {}): ModelEvent => ({ type: "ask", window: 0, kind, song: -1, backup: null, ...of });
  const button = (list: string, index: number, label: string) =>
    [...(document.querySelectorAll(`#${list} > li`)[index]?.querySelectorAll("button") ?? [])].find((each) => each.textContent === label);
  const whenOpen = (press: () => boolean | void) => () => isOpen() && press() !== false;
  const click = (find: () => HTMLElement | undefined) => whenOpen(() => (find()?.click(), true));
  const inList = (label: string) => () => {
    const { mailbox, id } = run.places[song]!;
    const rows = mailbox === "inbox" ? app.controller().listInbox() : app.controller().listOutbox();
    const row = rows.findIndex((each) => each.id === id);
    const note = app.controller().listSetAside().findIndex((each: SetAsideSong) => each.kind === mailbox && each.item.id === id);
    return row >= 0 && label === "Delete" ? button(`${mailbox}-list`, row, label) : note >= 0 ? button("song-storage-list", note, label) : undefined;
  };
  const whenLocked = (press: () => void) => () => {
    if (isOpen()) return false;
    type("vault-master", PASSPHRASE);
    press();
    return true;
  };

  switch (kind) {
    case "unlock":
      return { event: event(), press: whenLocked(() => submit("vault-locked")) };
    case "create":
      return { event: event(), press: whenLocked(() => $("vault-create").click()) };
    case "restore": {
      const disk = await run.openDisk();
      const file = new File([JSON.stringify(await run.seal(backup, text ^ (disk ? run.text(disk.messenger) : 0)))], "backup.json");
      return { event: event({ backup: { songs: backup, text, opens: true } }), press: whenOpen(() => pick("vault-import", file)) };
    }
    case "import": {
      run.count += 1;
      const file = new File([`RIFF import ${run.count}`], `import-${run.count}.wav`);
      return { event: event({ song }), press: whenOpen(() => pick("inbox-import-file", file)) };
    }
    case "delete":
      return { event: event({ song }), press: click(inList("Delete")) };
    case "putBack":
      return { event: event({ song }), press: click(inList("Put back")) };
    case "dropMissing":
      return { event: event(), press: whenOpen(() => !$("song-storage-missing").classList.contains("hidden") && ($("song-storage-remove-missing").click(), true)) };
    case "saveMessage":
      return { event: event(), press: whenOpen(() => {
          // Locking empties this box.
          type("decrypt-password", "song password");
          if (!app.state().settings.saveMessageHistory) return false;
          $("decrypt-run").click();
        }),
      };
    case "edit":
      return {
        event: event(),
        press: whenOpen(() => {
          type("contact-edit-id", "");
          type("contact-display-name", "Someone");
          type("contact-password", "p");
          submit("contact-form");
        }),
      };
  }
}

/** `during`: it surely came before the operation the person asked for first had ended. */
type Extra = { event: ModelEvent; during: boolean };

/** Every state the model allows once the app is idle again. The extra events come at any moment, in this order, or have no effect. */
function outcomes(from: State[], extras: Extra[]): State[] {
  const ends = new Map<string, State>();
  const seen = new Set<string>();
  const visit = (state: State, next: number) => {
    const key = `${next} ${JSON.stringify(state)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const { running, waiting, memory } = state.windows[0]!;
    if (!running) ends.set(JSON.stringify(state), state);
    if (running) visit(apply(state, { type: "step", window: 0 }, ALL_RULES).state, next);
    for (let at = next; at < extras.length; at += 1) {
      const { event: extra, during } = extras[at]!;
      if (during && !running) continue;
      if (extra.type === "ask") {
        const needsLocked = extra.kind === "unlock" || extra.kind === "create";
        if (waiting || needsLocked === (memory !== null)) continue;
      }
      if (extra.type === "lock" && !memory) continue;
      if ((extra.type === "fail" || extra.type === "type") && !running) continue;
      visit(apply(state, extra, ALL_RULES).state, at + 1);
    }
  };
  for (const state of from) visit(state, 0);
  return [...ends.values()];
}

async function perform(run: Run, { ask, meanwhile, fault }: Step): Promise<void> {
  // A new song needs a place that nothing uses, and no backup may already know its random id.
  const free = run.explains[0]!.history.split("").findIndex((_, song) => run.explains.every((state) => state.history[song] === "n"));
  const imports = [ask, ...meanwhile.map(({ what }) => what)].some((what) => typeof what === "object" && what.kind === "import");
  const place = (each: Ask): Ask | null => {
    if (each.kind === "import") return free < 0 ? null : { ...each, song: free };
    if (!imports || free < 0) return each;
    return { ...each, backup: each.backup && each.backup.slice(0, free) + "-" + each.backup.slice(free + 1) };
  };
  const first = place(ask);
  if (!first) return;
  const main = await prepare(run, first);
  const later: { at: number; turns: number; event: ModelEvent; press: () => boolean }[] = [];
  let importing = first.kind === "import";
  for (const { at, turns, what } of meanwhile) {
    if (what === "lock") later.push({ at, turns, event: { type: "lock", window: 0 }, press: () => isOpen() && ($("vault-lock").click(), true) });
    else if (what === "type") later.push({ at, turns, event: { type: "type", window: 0 }, press: () => !isOpen() && (type("vault-master", EDITED), true) });
    else if (what.kind !== "import" || !importing) {
      const placed = place(what);
      importing ||= what.kind === "import";
      if (placed) later.push({ at, turns, ...(await prepare(run, placed)) });
    }
  }

  const pressed: Extra[] = [];
  let ended = false;
  let waits = 0;
  hooks.onWait = () => {
    waits += 1;
    for (const each of later.filter(({ at }) => at === waits)) {
      void (async () => {
        for (let turn = 0; turn < each.turns; turn += 1) await hop();
        if (alive && each.press()) pressed.push({ event: each.event, during: !ended });
      })();
    }
  };
  const injected = injectStorageFault(fault?.fault ?? null, fault?.write);
  const { transaction } = IDBDatabase.prototype;
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...input) {
    hooks.onWait();
    return transaction.apply(this, input);
  } as typeof transaction;
  let alive = true;
  if (main.press()) run.explains = run.explains.map((state) => apply(state, main.event, ALL_RULES).state);
  const { idle, drained } = run.app;
  void drained().then(() => (ended = true));
  // A killed app never becomes idle.
  const outcome = await Promise.race([injected.death, idle().then(() => "idle" as const)]);
  alive = false;
  for (let turn = 0; turn < 5; turn += 1) await hop();
  injected.restore();
  hooks.onWait = () => {};
  if (outcome === "killed") run.app = await startApp();

  const ends = new Map<string, State>();
  const what = outcome === "killed" ? "die" : fault?.fault === "full" ? "fail" : null;
  const faults: Extra[] = what ? [{ event: { type: what, window: 0 }, during: false }] : [];
  for (let at = 0; at <= pressed.length; at += 1) {
    for (const end of outcomes(run.explains, pressed.toSpliced(at, 0, ...faults))) ends.set(JSON.stringify(end), end);
  }
  run.explains = [...ends.values()];
  const newSong = [main.event, ...pressed.map(({ event }) => event)].find((event) => event.type === "ask" && event.kind === "import");
  if (newSong?.type === "ask") await run.learnNewSong(newSong.song, (await run.openDisk())?.messenger);
  await run.compare(JSON.stringify({ ask, meanwhile, fault }));
}

const songs = (marks: string) => fc.string({ unit: fc.constantFrom(...marks), minLength: SONGS, maxLength: SONGS });
const openAsk = fc.record<Ask>({
  kind: fc.constantFrom("import", "import", "delete", "delete", "putBack", "edit", "saveMessage", "dropMissing", "restore", "restore"),
  song: fc.nat(SONGS - 1),
  backup: songs("-LDRU"),
  text: fc.nat(1),
});
const lockedAsk = openAsk.map((ask): Ask => ({ ...ask, kind: "unlock" }));
const anyAsk = fc.oneof({ weight: 5, arbitrary: openAsk }, { weight: 2, arbitrary: lockedAsk }, { weight: 1, arbitrary: openAsk.map((ask): Ask => ({ ...ask, kind: "create" })) });
const step = fc.record<Step>({
  ask: anyAsk,
  meanwhile: fc.array(
    fc.record<Meanwhile>({
      at: fc.integer({ min: 1, max: 6 }),
      turns: fc.nat(4),
      what: fc.oneof(fc.constantFrom("lock" as const, "lock" as const, "type" as const), anyAsk, anyAsk),
    }),
    { maxLength: 2 },
  ),
  fault: fc.option(fc.record({ fault: fc.constantFrom<StorageFault>("full", "killed-before", "killed-after"), write: fc.integer({ min: 1, max: 3 }) }), { freq: 2 }),
});

afterEach(() => injectStorageFault(null).restore());

const asking = (kind: Kind, song = 0, backup = "---"): Ask => ({ kind, song, backup, text: 0 });

group("the real app only does what the model allows", () => {
  const first = [asking("unlock"), asking("import"), asking("delete"), asking("edit"), asking("restore", 0, "L-R")];
  const second = ["lock", "type", asking("import"), asking("delete"), asking("edit"), asking("restore", 0, "-L-"), asking("unlock")] as const;
  const pairs = first.flatMap((ask) => second.map((what) => ({ ask, what, name: `${ask.kind}, then ${typeof what === "string" ? what : what.kind}` })));

  it.each(pairs)("at every moment of $name", async ({ ask, what }) => {
    const run = new Run();
    await run.begin("001", "--L");
    const alone = (each: Ask) => perform(run, { ask: each, meanwhile: [], fault: null });
    for (let at = 1; at <= 6; at += 1) {
      for (let turns = 0; turns < 5; turns += 1) {
        // Start from an open vault with a song in the first place, or a locked one.
        if (isOpen() === (ask.kind === "unlock")) {
          if (isOpen()) $("vault-lock").click();
          await run.app.idle();
          run.explains = run.explains.map((state) => (isOpen() ? state : apply(state, { type: "lock", window: 0 }, ALL_RULES).state));
          if (ask.kind !== "unlock") await alone(asking("unlock"));
        }
        if (ask.kind === "delete") await alone(asking("import"));
        await perform(run, { ask, meanwhile: [{ at, turns, what }], fault: null });
      }
    }
  }, FUZZ_TIMEOUT);

  it("when a vault is opened with any mix of listed, set-aside and stored songs", async () => {
    for (const stored of ["000", "100", "010", "110"]) {
      for (const inbox of "-LDRU") {
        for (const outbox of "-LDRU") {
          const run = new Run();
          await run.begin(stored, `${inbox}${outbox}-`);
          await perform(run, { ask: asking("unlock"), meanwhile: [], fault: null });
        }
      }
    }
  }, FUZZ_TIMEOUT);

  it("in random order, with full disks and crashes", async () => {
    await fc.assert(
      fc.asyncProperty(songs("01"), fc.option(songs("-LDRU"), { freq: 9 }), fc.array(step, { minLength: 1, maxLength: 8 }), async (stored, listed, steps) => {
        const run = new Run();
        await run.begin(stored, listed);
        if (listed !== null) await perform(run, { ask: asking("unlock"), meanwhile: [], fault: null });
        for (const each of steps) await perform(run, each);
      }),
      runs(40),
    );
  }, FUZZ_TIMEOUT);
});
