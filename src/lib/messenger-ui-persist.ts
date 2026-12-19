import type { MessengerBlobKind } from "./messenger/blob-store";
import { deleteMessengerBlob } from "./messenger/blob-store";
import {
  isVaultPersistNotCommittedError,
  VaultPersistCommittedButSessionEndedError,
  VaultPersistNotCommittedError,
  VaultStorageError,
} from "./vault-persist-errors";
import { runVaultSessionMutation } from "./vault-session-mutation";
import {
  runRollbackIfVaultSessionMatches,
  shouldRevertMemoryAfterMutationFailure,
} from "./vault-session-rollback";
import { currentVaultLockGeneration } from "./vault-session";

export function formatPersistenceFailure(
  error: unknown,
  fallback = "Could not save changes to local storage.",
): string {
  if (
    error instanceof VaultPersistNotCommittedError ||
    error instanceof VaultPersistCommittedButSessionEndedError ||
    error instanceof VaultStorageError
  ) {
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

const ATTACHMENT_CLEANUP_WARNING_SUFFIX =
  " The encrypted vault change was saved, but local attachment cleanup was incomplete.";

const SESSION_ENDED_AFTER_COMMIT_STATUS =
  "Your encrypted vault was updated before the vault locked.";

export type MessengerMutateContext = {
  registerMemoryRollback: (rollback: () => void) => void;
  /** Run irreversible blob deletes only after vault metadata commit succeeds (still inside the queue). */
  schedulePostCommitAttachmentPurge: (purge: () => Promise<void>) => void;
  /**
   * Attachment written before vault commit (e.g. inbox import). Purged directly if the transaction
   * rolls back RAM on an uncommitted vault failure — never on VaultPersistCommittedButSessionEndedError.
   */
  registerOrphanAttachmentIfReverted: (kind: MessengerBlobKind, attachmentId: string) => void;
};

export type MessengerPersistOutcome =
  | { saved: true; sessionEnded?: boolean; attachmentCleanupWarning?: string }
  | { saved: false; error: unknown };

export async function persistMessengerChange(options: {
  vaultSession: number;
  mutateAndCommit: (ctx: MessengerMutateContext) => Promise<void>;
  setStatus: (message: string, kind: "ok" | "error") => void;
  successMessage: string;
  failureFallback?: string;
  onSuccess?: () => void;
}): Promise<MessengerPersistOutcome> {
  let memoryRollback: (() => void) | undefined;
  let persistenceError: unknown;
  const attachmentCleanupErrors: unknown[] = [];

  try {
    await runVaultSessionMutation(options.vaultSession, async () => {
      const postCommitPurge: Array<() => Promise<void>> = [];
      const orphanIfReverted: Array<{ kind: MessengerBlobKind; id: string }> = [];

      try {
        await options.mutateAndCommit({
          registerMemoryRollback: (rollback) => {
            memoryRollback = rollback;
          },
          schedulePostCommitAttachmentPurge: (purge) => {
            postCommitPurge.push(purge);
          },
          registerOrphanAttachmentIfReverted: (kind, id) => {
            orphanIfReverted.push({ kind, id });
          },
        });
      } catch (error) {
        if (error instanceof VaultPersistCommittedButSessionEndedError) {
          // Durable vault commit succeeded; session ended before the handler finished.
        } else {
          persistenceError = error;
          if (shouldRevertMemoryAfterMutationFailure(error)) {
            runRollbackIfVaultSessionMatches(options.vaultSession, memoryRollback);
            for (const orphan of orphanIfReverted) {
              await deleteMessengerBlob(orphan.kind, orphan.id).catch(() => {});
            }
          }
          throw error;
        }
      }

      for (const purge of postCommitPurge) {
        try {
          await purge();
        } catch (cleanupError) {
          attachmentCleanupErrors.push(cleanupError);
        }
      }
    });
  } catch (error) {
    const err = persistenceError ?? error;
    options.setStatus(formatPersistenceFailure(err, options.failureFallback), "error");
    return { saved: false, error: err };
  }

  const cleanupWarning =
    attachmentCleanupErrors.length > 0
      ? formatPersistenceFailure(
          attachmentCleanupErrors[0],
          "Local attachment cleanup failed after the vault was saved.",
        ) + ATTACHMENT_CLEANUP_WARNING_SUFFIX
      : undefined;

  const sessionActive = options.vaultSession === currentVaultLockGeneration();
  if (!sessionActive) {
    const statusMessage = cleanupWarning
      ? `${SESSION_ENDED_AFTER_COMMIT_STATUS}${cleanupWarning}`
      : SESSION_ENDED_AFTER_COMMIT_STATUS;
    options.setStatus(statusMessage, cleanupWarning ? "error" : "ok");
    return {
      saved: true,
      sessionEnded: true,
      ...(cleanupWarning ? { attachmentCleanupWarning: cleanupWarning } : {}),
    };
  }

  try {
    options.onSuccess?.();
    options.setStatus(
      cleanupWarning ?? options.successMessage,
      cleanupWarning ? "error" : "ok",
    );
  } catch (uiError) {
    options.setStatus(
      uiError instanceof Error ? uiError.message : "Saved, but the UI could not refresh.",
      "error",
    );
  }
  return cleanupWarning
    ? { saved: true, attachmentCleanupWarning: cleanupWarning }
    : { saved: true };
}

export { isVaultPersistNotCommittedError, shouldRevertMemoryAfterMutationFailure };