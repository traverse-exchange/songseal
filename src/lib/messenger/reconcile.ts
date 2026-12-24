import {
  deleteMessengerBlob,
  getMessengerBlob,
  listMessengerBlobIds,
  type MessengerBlobKind,
} from "./blob-store";
import { dropSetAside, isListed } from "./set-aside";
import type { MessengerState, SetAsideSong } from "./types";

const KINDS = ["inbox", "outbox"] as const;

export interface MessengerAudioCheck {
  /** False when the audio could not be listed. Nothing was changed, and nothing is known to be missing. */
  checked: boolean;
  /** Listed songs whose audio is not on this device. Their rows are kept. */
  missingAudio: number;
  /** Audio the vault did not list, now set aside for the user to put back or delete. */
  newlySetAside: number;
}

async function storedSize(kind: MessengerBlobKind, id: string): Promise<number> {
  // One damaged file must not stop the vault from opening. Its size stays unknown.
  const blob = await getMessengerBlob(kind, id).catch(() => null);
  return blob?.size ?? 0;
}

function unlistedSong(kind: MessengerBlobKind, id: string, sizeBytes: number, number: number): SetAsideSong {
  const at = Date.now();
  const song = { id, filename: `recovered-${kind}-${number}.wav`, sizeBytes, contactId: null };
  return kind === "inbox"
    ? { kind, reason: "unlisted", at, item: { ...song, importedAt: at, status: "sealed" } }
    : { kind, reason: "unlisted", at, item: { ...song, createdAt: at, markedSent: false } };
}

/**
 * Compare the vault's song list with the audio on this device. The list may be stale or incomplete,
 * so the only audio removed is what the vault itself records as deleted by the user. Everything else
 * is kept: unlisted audio is set aside, and a row without audio is marked.
 *
 * Reads keys only, except for audio of unknown size, which is read one file at a time.
 */
export async function reconcileMessengerAttachments(
  state: MessengerState,
  mayApply: () => void = () => {},
): Promise<MessengerAudioCheck> {
  let stored: Record<MessengerBlobKind, Set<string>>;
  try {
    stored = {
      inbox: new Set(await listMessengerBlobIds("inbox")),
      outbox: new Set(await listMessengerBlobIds("outbox")),
    };
  } catch {
    mayApply();
    return { checked: false, missingAudio: 0, newlySetAside: 0 };
  }
  mayApply();

  const setAside = state.setAside ?? [];
  const settled = ({ kind, item }: SetAsideSong) => isListed(state, kind, item.id) || !stored[kind].has(item.id);
  const gone = setAside.filter(settled);
  // Chosen before anything is deleted: locking empties `state`, and then no song looks listed.
  const toDelete = setAside.filter((song) => song.reason === "deleted" && !settled(song));
  for (const song of toDelete) {
    const removed = await deleteMessengerBlob(song.kind, song.item.id).then(() => true, () => false);
    mayApply();
    if (removed) gone.push(song);
  }

  const known = new Set(setAside.map((song) => `${song.kind}/${song.item.id}`));
  const found: SetAsideSong[] = [];
  // By mailbox and id: ids are only unique within one mailbox.
  const sizes = { inbox: new Map<string, number>(), outbox: new Map<string, number>() };
  for (const kind of KINDS) {
    for (const id of stored[kind]) {
      if (isListed(state, kind, id) || known.has(`${kind}/${id}`)) continue;
      found.push(unlistedSong(kind, id, await storedSize(kind, id), found.length + 1));
    }
    for (const row of [...state[kind]]) {
      if (row.sizeBytes === 0 && stored[kind].has(row.id)) sizes[kind].set(row.id, await storedSize(kind, row.id));
    }
  }

  // Locking empties `state` in place, so nothing may be written to it after that.
  mayApply();
  for (const song of gone) dropSetAside(state, song.kind, song.item.id);
  if (found.length > 0) state.setAside = [...(state.setAside ?? []), ...found];
  let missingAudio = 0;
  for (const kind of KINDS) {
    for (const row of state[kind]) {
      row.sizeBytes = sizes[kind].get(row.id) ?? row.sizeBytes;
      if (stored[kind].has(row.id)) {
        delete row.audioMissing;
      } else {
        row.audioMissing = true;
        missingAudio += 1;
      }
    }
  }
  return { checked: true, missingAudio, newlySetAside: found.length };
}
