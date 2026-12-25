/**
 * A small model of how Songseal keeps its vault and songs, for checking every order of events.
 * docs/STORAGE_INVARIANTS.md explains it. storage-conformance.test.ts compares it with the real code.
 *
 * Each operation is split where the app waits for storage or for the password step. Between two
 * parts the vault can lock, the app can die, or another operation can be asked for.
 */

/**
 * One character for each song: `-` not mentioned, `L` listed, `M` listed without audio, or set aside
 * as `D` deleted, `R` replaced or `U` unlisted.
 */
export type Songs = string;
/** `text` stands for passwords, contacts and messages. `opens`: the passphrase the person gave opens it. */
export type Vault = { songs: Songs; text: number; opens: boolean };

export const CHANGES = ["import", "delete", "putBack", "edit", "saveMessage", "dropMissing"] as const;
export type ChangeKind = (typeof CHANGES)[number];
export type Kind = ChangeKind | "create" | "unlock" | "restore";

type Operation = {
  kind: Kind;
  /** The song to change. While songs are checked, the last one looked at. */
  song: number;
  at: string;
  /** The vault has locked, or been replaced, since the person asked for this. */
  stale: boolean;
  /** A newer unlock, create or restore was asked for. */
  superseded: boolean;
  /** Only for checking: a restore has replaced the vault this was asked for in. */
  older: boolean;
  /** Memory before the change, for undoing it. */
  before: Vault | null;
  /** The vault read from disk or from the backup. */
  loaded: Vault | null;
  /** The audio found when the songs were checked. */
  stored: string;
};

export type Window = {
  memory: Vault | null;
  /** The audio could not be listed at unlock or restore, so nothing is known to be missing. */
  unchecked: boolean;
  /** The passphrase box no longer holds what opened the vault. */
  boxChanged: boolean;
  running: Operation | null;
  /** Asked for while another operation runs. The app's queue starts it afterwards. */
  waiting: Operation | null;
};

export type State = {
  audio: string;
  disk: Vault | null;
  windows: Window[];
  /** Which window holds the claim on the vault, or -1. */
  claim: number;
  /** Only for checking: `n` unused id, `p` a new import that no vault lists yet, `s` in use, `d` the person deleted it. */
  history: string;
};

/** Each rule can be switched off, to show that the checks notice when it is missing. */
export type Rules = {
  /** Saves use the passphrase that opened the vault, not what the box holds now. */
  keepPassphrase: boolean;
  /** A restore begins when its turn comes, so asking for another cannot cut short one that is already saved. */
  finishRestore: boolean;
  /** Every failed change is undone in memory. */
  undoMessage: boolean;
  /** Only one window may open the vault. */
  claim: boolean;
  /** A save checks that the vault has not locked since it was asked for. */
  checkSession: boolean;
  /** The vault is saved before a deleted song's audio is removed. */
  saveBeforeDelete: boolean;
  /** Audio nobody lists is set aside, not removed. */
  keepUnlisted: boolean;
  /** A restore sets aside the current songs that the backup does not list. */
  setAsideOnRestore: boolean;
  /** A restore ignores the backup's own `deleted` notes. */
  ignoreOldDeletes: boolean;
  /** Work asked for before a restore is refused after it. */
  restoreEndsSession: boolean;
  /** Audio of a failed import is removed only if the vault was not saved. */
  keepAudioOnceSaved: boolean;
};

export const ALL_RULES: Rules = {
  keepPassphrase: true,
  finishRestore: true,
  undoMessage: true,
  claim: true,
  checkSession: true,
  saveBeforeDelete: true,
  keepUnlisted: true,
  setAsideOnRestore: true,
  ignoreOldDeletes: true,
  restoreEndsSession: true,
  keepAudioOnceSaved: true,
};

/** Rules broken by the event being worked out. */
let broken: string[] = [];
const breaks = (rule: string) => void broken.push(rule);

const set = (text: string, at: number, to: string) => text.slice(0, at) + to + text.slice(at + 1);
const has = (audio: string, song: number) => audio[song] === "1";
const listed = (songs: Songs, song: number) => "LM".includes(songs[song]!);
const recoverable = (songs: Songs, song: number) => "RU".includes(songs[song]!);
/** Same text, and the same songs in the mailboxes. Set-aside notes may be saved later. */
const agree = (a: Vault, b: Vault) => a.text === b.text && indexes(a.songs).every((song) => listed(a.songs, song) === listed(b.songs, song));
const indexes = (songs: Songs) => [...songs].map((_, song) => song);
const newWindow = (): Window => ({ memory: null, unchecked: false, boxChanged: false, running: null, waiting: null });

export function start(songs: number, windows = 1): State {
  return {
    audio: "0".repeat(songs),
    disk: null,
    windows: Array.from({ length: windows }, newWindow),
    claim: -1,
    history: "n".repeat(songs),
  };
}

/** What is saved of a vault: whether audio is missing is worked out again at each unlock. */
export function saved(vault: Vault): Vault {
  return { ...vault, songs: vault.songs.replaceAll("M", "L") };
}

/** The songs after `reconcileMessengerAttachments`, given the audio it found. */
export function reconciled(songs: Songs, stored: string, rules: Rules = ALL_RULES): Songs {
  return indexes(songs)
    .map((song) => {
      if (listed(songs, song)) return has(stored, song) ? "L" : "M";
      if (!has(stored, song)) return "-";
      return songs[song] === "-" && rules.keepUnlisted ? "U" : songs[song];
    })
    .join("");
}

/** The songs to save with a restored backup, as `setAsideAfterRestore` works them out. */
export function restoredSongs(current: Songs, backup: Songs, rules: Rules = ALL_RULES): Songs {
  return indexes(backup)
    .map((song) => {
      if (listed(backup, song)) return "L";
      if (rules.setAsideOnRestore) {
        if (current[song] === "L") return "R";
        if ("DRU".includes(current[song]!)) return current[song];
      }
      return backup[song] === "D" && rules.ignoreOldDeletes ? "-" : backup[song];
    })
    .join("");
}

/** The change an operation makes to the open vault, or null if it does not apply. */
export function changed(kind: ChangeKind, memory: Vault, song: number): Vault | null {
  const { songs } = memory;
  switch (kind) {
    case "import":
      return { ...memory, songs: set(songs, song, "L") };
    case "delete":
      if (!listed(songs, song) && !recoverable(songs, song)) return null;
      return { ...memory, songs: set(songs, song, songs[song] === "M" ? "-" : "D") };
    case "putBack":
      return recoverable(songs, song) ? { ...memory, songs: set(songs, song, "L") } : null;
    case "edit":
    case "saveMessage":
      return { ...memory, text: 1 - memory.text };
    case "dropMissing":
      return { ...memory, songs: songs.replaceAll("M", "-") };
  }
}

function removeAudio(state: State, song: number): void {
  if (!has(state.audio, song)) return;
  if (!"pd".includes(state.history[song]!)) breaks("audio was removed that nobody deleted");
  state.audio = set(state.audio, song, "0");
}

function save(state: State, window: Window, operation: Operation, vault: Vault, rules: Rules): void {
  if (operation.stale) breaks("a locked session saved the vault");
  if (operation.older) breaks("work begun in the vault before a restore was saved in the restored one");
  const { disk } = state;
  if (disk && operation.before && disk.text !== operation.before.text) {
    breaks("a save overwrote a change it did not know about");
  }
  for (const song of indexes(vault.songs)) {
    const known = operation.kind === "delete" && operation.song === song;
    if (disk && !known && has(state.audio, song) && "LRU".includes(disk.songs[song]!) && vault.songs[song] === "-") {
      breaks("a save forgot the name of a song whose audio is stored");
    }
  }
  state.disk = { ...saved(vault), opens: rules.keepPassphrase || !window.boxChanged };
  for (const song of indexes(vault.songs)) {
    if (listed(vault.songs, song)) state.history = set(state.history, song, "s");
    else if (operation.kind === "delete" && operation.song === song) state.history = set(state.history, song, "d");
  }
}

/** Run the next part of a window's operation. `fails`: its write to storage is refused, as on a full disk. */
function advance(state: State, index: number, rules: Rules, fails: boolean): void {
  const window = state.windows[index]!;
  const operation = window.running!;
  const { kind, song } = operation;
  const end = (outcome: "saved" | "failed" | "ended") => {
    window.running = null;
    if (outcome === "failed" && operation.before && window.memory && !operation.stale) {
      const { before } = operation;
      if (state.disk && !agree(state.disk, before)) {
        breaks("an operation was reported as failed, but it had changed the saved vault");
      }
      if (window.memory.text !== before.text || window.memory.songs !== before.songs) {
        breaks("a failed change stayed in memory");
      }
    }
  };
  const goTo = (at: string) => void (operation.at = at);
  const comesLater = (next: Operation) => next.kind === "restore" && rules.finishRestore;
  const stopped = () => (operation.stale && rules.checkSession) || operation.superseded;
  const nextDelete = (songs: Songs) =>
    indexes(songs).find((each) => each > song && has(operation.stored, each) && (songs[each] === "D" || (songs[each] === "-" && !rules.keepUnlisted)));

  if (kind === "unlock" || kind === "create") {
    switch (operation.at) {
      case "begin":
        if (rules.claim && state.claim >= 0 && state.claim !== index) return end("failed");
        state.claim = index;
        if (kind === "create") {
          if (state.disk) return end("failed");
          operation.loaded = { songs: "-".repeat(state.audio.length), text: 0, opens: true };
          return goTo("save");
        }
        if (!state.disk) return end("failed");
        operation.loaded = state.disk;
        return goTo("list");
      case "save":
        if (operation.stale || fails) return end("failed");
        save(state, window, operation, operation.loaded!, { ...rules, keepPassphrase: true });
        return goTo("apply");
      case "list":
        if (stopped()) return end("ended");
        operation.stored = state.audio;
        window.unchecked = fails;
        return goTo(fails ? "apply" : "clean");
      case "clean": {
        const next = nextDelete(operation.loaded!.songs);
        if (next === undefined) {
          operation.loaded = { ...operation.loaded!, songs: reconciled(operation.loaded!.songs, state.audio, rules) };
          return goTo("apply");
        }
        operation.song = next;
        if (!fails) removeAudio(state, next);
        return;
      }
      default:
        if (stopped()) return end("ended");
        window.memory = operation.loaded;
        return end("saved");
    }
  }

  if (kind === "restore") {
    switch (operation.at) {
      case "begin":
        if (stopped() || !window.memory || !operation.loaded) return end("failed");
        operation.before = window.memory;
        operation.loaded = {
          ...operation.loaded,
          songs: restoredSongs(window.memory.songs, operation.loaded.songs, rules),
        };
        return goTo("save");
      case "save":
        if ((operation.stale && rules.checkSession) || fails) return end("failed");
        save(state, window, operation, operation.loaded!, rules);
        return goTo("apply");
      case "apply":
        if (operation.stale && rules.checkSession) return end("ended");
        if (operation.superseded) return end("failed");
        window.memory = saved(operation.loaded!);
        operation.before = null;
        operation.stored = state.audio;
        window.unchecked = fails;
        if (window.waiting && !comesLater(window.waiting)) window.waiting.older = true;
        return goTo(fails ? "finish" : "clean");
      case "clean": {
        const next = nextDelete(operation.loaded!.songs);
        if (next === undefined) return goTo("finish");
        operation.song = next;
        if (!fails) removeAudio(state, next);
        return;
      }
      default:
        if (operation.stale && rules.checkSession) return end("ended");
        if (operation.superseded) return end("ended");
        if (!window.unchecked) window.memory = { ...window.memory!, songs: reconciled(window.memory!.songs, state.audio, rules) };
        if (rules.restoreEndsSession && window.waiting && !comesLater(window.waiting)) window.waiting.stale = true;
        return end("saved");
    }
  }

  const undo = () => {
    if (!operation.stale && (rules.undoMessage || kind !== "saveMessage")) window.memory = operation.before;
  };
  switch (operation.at) {
    case "begin": {
      if ((operation.stale && rules.checkSession) || !window.memory) return end("failed");
      operation.before = window.memory;
      if (kind === "import") {
        if (fails) return end("failed");
        state.audio = set(state.audio, song, "1");
        state.history = set(state.history, song, "p");
        return goTo("stored");
      }
      const next = changed(kind, window.memory, song);
      if (!next) return end("failed");
      window.memory = next;
      if (kind === "delete" && !rules.saveBeforeDelete) removeAudio(state, song);
      return goTo("save");
    }
    case "stored":
      if (operation.stale && rules.checkSession) return goTo("remove new audio");
      window.memory = changed("import", window.memory ?? operation.before!, song);
      return goTo("save");
    case "save":
      if ((operation.stale && rules.checkSession) || fails) {
        undo();
        return kind === "import" ? goTo("remove new audio") : end("failed");
      }
      save(state, window, operation, window.memory ?? operation.before!, rules);
      return goTo("saved");
    case "remove new audio":
      if (!fails) removeAudio(state, song);
      return end("failed");
    case "saved":
      if (kind === "import" && operation.stale && !rules.keepAudioOnceSaved) return goTo("remove new audio");
      if (kind !== "delete" || operation.stale || fails) return end("saved");
      removeAudio(state, song);
      return goTo("forget");
    default:
      // The note about a deleted song is only needed until its audio is gone.
      if (!operation.stale && window.memory!.songs[song] === "D") {
        window.memory = { ...window.memory!, songs: set(window.memory!.songs, song, "-") };
      }
      return end("saved");
  }
}

/** Everything that must hold whenever nothing is halfway. */
function check(state: State): void {
  if (state.disk && !state.disk.opens) breaks("the vault was saved under a passphrase the person did not open it with");
  if (state.windows.filter((window) => window.memory).length > 1) breaks("two windows have the vault open");
  for (const { memory, running, unchecked } of state.windows) {
    if (!memory || running) continue;
    if (!state.disk || !agree(memory, state.disk)) breaks("the open vault differs from the saved one");
    for (const song of indexes(memory.songs)) {
      const [open, onDisk] = [memory.songs[song]!, state.disk?.songs[song] ?? "-"];
      if (!unchecked && open === "L" && !has(state.audio, song)) breaks("a song without audio is not marked");
      if (has(state.audio, song) && open === "-" && onDisk !== "-") breaks("the app lost track of audio");
    }
  }
}

/** What the next unlock would show, if the app died now and nothing went wrong from then on. */
export function afterRestart(state: State): Vault | null {
  return state.disk && { ...state.disk, songs: reconciled(state.disk.songs, removeDeleted(state.disk.songs, state.audio)) };
}
function removeDeleted(songs: Songs, audio: string): string {
  return indexes(songs).map((song) => (songs[song] === "D" ? "0" : audio[song])).join("");
}

/** After a crash at this moment, every song the person did not delete can still be found, and a second check changes nothing. */
function checkRestart(state: State): void {
  const next = afterRestart(state);
  if (!next) return;
  const audio = removeDeleted(state.disk!.songs, state.audio);
  for (const song of indexes(next.songs)) {
    if (has(state.audio, song) && !has(audio, song) && state.history[song] !== "d") {
      breaks("the next unlock would remove audio that nobody deleted");
    }
    if (has(audio, song) && !listed(next.songs, song) && !recoverable(next.songs, song)) breaks("audio cannot be found after a restart");
  }
  if (reconciled(saved(next).songs, audio) !== next.songs) breaks("checking the songs twice gives a different result");
}

/** Every copy of the vault, each once. */
function allVaults(state: State): Set<Vault> {
  const all = state.windows.flatMap(({ memory, running, waiting }) => [memory, running?.before, running?.loaded, waiting?.loaded]);
  return new Set([state.disk, ...all].filter((vault) => vault != null));
}

/** Not mentioned anywhere, so this place can stand for the new random id of the next import. */
function unused(state: State, song: number): boolean {
  if (has(state.audio, song)) return false;
  for (const vault of allVaults(state)) if (vault.songs[song] !== "-") return false;
  return !state.windows.some(({ running, waiting }) => running?.song === song || waiting?.song === song);
}

function tidy(state: State): void {
  for (const song of indexes(state.audio)) {
    if (unused(state, song)) state.history = set(state.history, song, "n");
    else if (state.history[song] === "n") state.history = set(state.history, song, "s");
  }
  // Only whether two texts differ matters, so count them from the saved one.
  if (!state.disk?.text) return;
  for (const vault of allVaults(state)) vault.text = 1 - vault.text;
}

export type Limits = {
  /** The operations a person may ask for. All of them if left out. */
  kinds?: Kind[];
  /** False if a person waits for each operation to end before asking for the next. */
  overlap?: boolean;
  /** Something outside the app, such as restoring the whole device, may put an older vault back while it is closed. */
  staleVault?: boolean;
  untilViolation?: boolean;
};

/** Every vault with these marks. A backup file can come from any time or device, so all of them are tried. */
function anyVault(songs: number, marks: string, limits: Limits): Vault[] {
  let all = [""];
  for (let song = 0; song < songs; song += 1) all = all.flatMap((start) => [...marks].map((mark) => start + mark));
  const texts = !limits.kinds || limits.kinds.includes("edit") ? [0, 1] : [0];
  return all.flatMap((each) => texts.map((text) => ({ songs: each, text, opens: true })));
}

function settle(state: State): void {
  state.windows.forEach((window, index) => {
    if (window.running) return;
    // The queue starts the next operation. A locked window with nothing left to do lets go of the claim.
    window.running = window.waiting;
    window.waiting = null;
    if (window.running || window.memory) return;
    state.windows[index] = newWindow();
    if (state.claim === index) state.claim = -1;
  });
  tidy(state);
}

export type Event =
  | { type: "step" | "fail" | "die" | "lock" | "type"; window: number }
  | { type: "ask"; window: number; kind: Kind; song: number; backup: Vault | null }
  | { type: "older vault"; vault: Vault };

/** The state after an event, and the rules it broke. */
export function apply(from: State, event: Event, rules: Rules): { state: State; broken: string[] } {
  const state = structuredClone(from);
  broken = [];
  if (event.type === "older vault") {
    state.disk = event.vault;
  } else {
    const window = state.windows[event.window]!;
    const operations = [window.running, window.waiting].filter((operation) => operation !== null);
    switch (event.type) {
      case "step":
      case "fail":
        advance(state, event.window, rules, event.type === "fail");
        break;
      case "die":
        state.windows[event.window] = newWindow();
        if (state.claim === event.window) state.claim = -1;
        break;
      case "lock":
        window.memory = null;
        for (const operation of operations) operation.stale = true;
        break;
      case "type":
        window.boxChanged = true;
        break;
      case "ask": {
        const { kind, song, backup } = event;
        if (kind === "unlock" || kind === "create" || (kind === "restore" && !rules.finishRestore)) for (const operation of operations) operation.superseded = true;
        window.waiting = { kind, song, at: "begin", stale: false, superseded: false, older: false, before: null, loaded: backup, stored: "" };
      }
    }
  }
  settle(state);
  check(state);
  checkRestart(state);
  return { state, broken };
}

/** Everything that can happen next. */
export function possible(state: State, limits: Limits = {}): Event[] {
  const events: Event[] = [];
  state.windows.forEach(({ running, waiting, memory, boxChanged }, window) => {
    if (running) events.push({ type: "step", window }, { type: "fail", window });
    if (running && ["unlock", "create"].includes(running.kind) && !boxChanged) events.push({ type: "type", window });
    events.push({ type: "die", window });
    if (memory) events.push({ type: "lock", window });
    if (waiting || (running && limits.overlap === false)) return;

    const ask = (kind: Kind, song = -1, backup: Vault | null = null) => {
      if (!limits.kinds || limits.kinds.includes(kind)) events.push({ type: "ask", window, kind, song, backup });
    };
    if (!memory) {
      ask("unlock");
      ask("create");
      return;
    }
    for (const vault of anyVault(memory.songs.length, "-LDRU", limits)) ask("restore", -1, vault);
    ask("edit");
    ask("saveMessage");
    if (memory.songs.includes("M")) ask("dropMissing");
    if (state.history.includes("n")) ask("import", state.history.indexOf("n"));
    for (const song of indexes(memory.songs)) {
      if (listed(memory.songs, song) || recoverable(memory.songs, song)) ask("delete", song);
      if (recoverable(memory.songs, song)) ask("putBack", song);
    }
  });
  if (limits.staleVault && state.disk && state.windows.every((window) => !window.memory && !window.running)) {
    for (const vault of anyVault(state.audio.length, "-LRU", limits)) events.push({ type: "older vault", vault });
  }
  return events;
}

/** An event in words. */
export function describe(event: Event, { windows }: State): string {
  if (event.type === "older vault") return `the device goes back to an older vault (${event.vault.songs})`;
  const who = windows.length > 1 ? `window ${event.window + 1}: ` : "";
  const running = windows[event.window]!.running;
  switch (event.type) {
    case "step":
      return `${who}${running!.kind} (${running!.at})`;
    case "fail":
      return `${who}${running!.kind} (${running!.at}), storage fails`;
    case "die":
      return `${who}app dies`;
    case "lock":
      return `${who}lock`;
    case "type":
      return `${who}type in the passphrase box`;
    case "ask":
      return `${who}ask to ${event.kind}${event.song < 0 ? "" : ` song ${event.song + 1}`}${event.backup ? ` a backup (${event.backup.songs})` : ""}`;
  }
}

export type Exploration = {
  states: number;
  events: number;
  /** True if no event leads to a state that was not checked, so the result holds for any number of events. */
  complete: boolean;
  /** Each broken rule, with the shortest events that lead to it. */
  violations: Map<string, string[]>;
};

export function explore(from: State, rules: Rules, limits: Limits = {}): Exploration {
  const seen = new Set([JSON.stringify(from)]);
  const queue: { state: State | null; parent: number; event: string }[] = [{ state: from, parent: -1, event: "" }];
  const violations = new Map<string, string[]>();
  let events = 0;
  let at = 0;
  for (; at < queue.length && !(limits.untilViolation && violations.size > 0); at += 1) {
    const { state } = queue[at]!;
    queue[at]!.state = null;
    for (const event of possible(state!, limits)) {
      events += 1;
      const next = apply(state!, event, rules);
      if (next.broken.length > 0) {
        if (next.broken.every((rule) => violations.has(rule))) continue;
        const path = [describe(event, state!)];
        for (let step = at; step > 0; step = queue[step]!.parent) path.unshift(queue[step]!.event);
        for (const rule of next.broken) if (!violations.has(rule)) violations.set(rule, path);
        continue;
      }
      const key = JSON.stringify(next.state);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ state: next.state, parent: at, event: describe(event, state!) });
    }
  }
  return { states: queue.length, events, complete: at === queue.length, violations };
}
