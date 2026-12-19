export type EncryptSaveStatus = {
  message: string;
  kind: "ok" | "error";
};

const ENCRYPT_OK =
  "Encrypted WAV saved. Keep it lossless, and share the password off-network.";

/**
 * Final encrypt tab status after file save and optional outbox metadata persist.
 * When outbox tracking is enabled, a failed vault persist must not be overwritten by success.
 */
export function encryptSaveStatusAfterOutboxPersist(options: {
  trackOutbox: boolean;
  outboxPersistCommitted: boolean;
  persistErrorMessage?: string;
}): EncryptSaveStatus {
  if (options.trackOutbox && !options.outboxPersistCommitted) {
    return {
      kind: "error",
      message: `Encrypted WAV saved, but outbox tracking could not be saved: ${
        options.persistErrorMessage ?? "Could not save changes to local storage."
      }`,
    };
  }
  return { message: ENCRYPT_OK, kind: "ok" };
}