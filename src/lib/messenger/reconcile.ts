import {
  deleteMessengerBlob,
  getMessengerBlob,
  listMessengerBlobIds,
} from "./blob-store";
import type { MessengerState } from "./types";

export interface MessengerReconcileResult {
  orphanedBlobsRemoved: number;
  missingBlobMetaRemoved: number;
}

/**
 * On vault unlock: drop IndexedDB blobs not referenced by metadata, and metadata rows whose blob is missing.
 */
export async function reconcileMessengerAttachments(
  state: MessengerState,
): Promise<MessengerReconcileResult> {
  let orphanedBlobsRemoved = 0;
  let missingBlobMetaRemoved = 0;

  const inboxIds = new Set(state.inbox.map((item) => item.id));
  const outboxIds = new Set(state.outbox.map((item) => item.id));

  for (const kind of ["inbox", "outbox"] as const) {
    const referenced = kind === "inbox" ? inboxIds : outboxIds;
    const stored = await listMessengerBlobIds(kind);
    for (const id of stored) {
      if (!referenced.has(id)) {
        await deleteMessengerBlob(kind, id);
        orphanedBlobsRemoved += 1;
      }
    }
  }

  const keptInbox = [];
  for (const meta of state.inbox) {
    const blob = await getMessengerBlob("inbox", meta.id);
    if (blob) {
      keptInbox.push(meta);
    } else {
      missingBlobMetaRemoved += 1;
    }
  }
  state.inbox = keptInbox;

  const keptOutbox = [];
  for (const meta of state.outbox) {
    const blob = await getMessengerBlob("outbox", meta.id);
    if (blob) {
      keptOutbox.push(meta);
    } else {
      missingBlobMetaRemoved += 1;
    }
  }
  state.outbox = keptOutbox;

  return { orphanedBlobsRemoved, missingBlobMetaRemoved };
}