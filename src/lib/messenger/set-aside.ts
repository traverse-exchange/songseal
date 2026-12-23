import type { MessengerBlobKind } from "./blob-store";
import type { MessengerState, SetAsideReason, SetAsideSong } from "./types";

export function isListed(state: MessengerState, kind: MessengerBlobKind, id: string): boolean {
  return state[kind].some((item) => item.id === id);
}

export function toSetAside(
  state: MessengerState,
  kind: MessengerBlobKind,
  id: string,
  reason: SetAsideReason,
): SetAsideSong | undefined {
  const at = Date.now();
  if (kind === "inbox") {
    const item = state.inbox.find((row) => row.id === id);
    return item && { kind, reason, at, item };
  }
  const item = state.outbox.find((row) => row.id === id);
  return item && { kind, reason, at, item };
}

export function dropSetAside(state: MessengerState, kind: MessengerBlobKind, id: string): void {
  const left = (state.setAside ?? []).filter((song) => song.kind !== kind || song.item.id !== id);
  if (left.length > 0) state.setAside = left;
  else delete state.setAside;
}

/** Songs the user can put back. Deleted ones are only waiting for their audio to be removed. */
export function recoverableSongs(state: MessengerState): SetAsideSong[] {
  return (state.setAside ?? []).filter((song) => song.reason !== "deleted");
}

/**
 * The list to save with a restored backup: every song on this device that the backup does not list,
 * so replacing the vault never loses track of audio. "Deleted" marks in the backup itself are old
 * and ignored, because the user may have put that song back since.
 */
export function setAsideAfterRestore(current: MessengerState, backup: MessengerState): SetAsideSong[] {
  const songs = [
    ...(current.setAside ?? []),
    ...current.inbox.map((item) => toSetAside(current, "inbox", item.id, "replaced")!),
    ...current.outbox.map((item) => toSetAside(current, "outbox", item.id, "replaced")!),
    ...recoverableSongs(backup),
  ];
  const seen = new Set<string>();
  return songs.filter((song) => {
    const key = `${song.kind}/${song.item.id}`;
    if (song.item.audioMissing || seen.has(key) || isListed(backup, song.kind, song.item.id)) return false;
    seen.add(key);
    return true;
  });
}
