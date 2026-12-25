import { drainVaultOperationQueue } from "./vault-lifecycle";

/**
 * Only one window may have the vault open. Each window keeps its own decrypted copy and saves
 * all of it, so a second one would overwrite the first one's changes. Songs that the overwritten
 * vault no longer lists would be set aside, and their names lost.
 *
 * The browser drops the claim by itself when the window closes or crashes.
 */
const CLAIM_NAME = "songseal-vault-open";

export class VaultOpenElsewhereError extends Error {
  constructor() {
    super("Your vault is open in another Songseal window. Lock it or close that window, then try again.");
    this.name = "VaultOpenElsewhereError";
  }
}

let letGo: (() => void) | null = null;
/** Settles once the browser has really dropped the previous claim. */
let previousClaim: Promise<unknown> = Promise.resolve();
let pending: Promise<void> | null = null;
let claims = 0;

async function requestClaim(): Promise<void> {
  if (!navigator.locks) {
    throw new Error("This browser is too old to open the vault safely. Update it and try again.");
  }
  await previousClaim;
  const granted = await new Promise<boolean>((resolve, reject) => {
    previousClaim = navigator.locks
      .request(CLAIM_NAME, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        return lock ? new Promise<void>((done) => (letGo = done)) : undefined;
      })
      .catch(reject);
  });
  if (!granted) throw new VaultOpenElsewhereError();
}

/** Call before reading or creating the vault. Throws if another window has it open. */
export async function claimVaultForThisWindow(): Promise<void> {
  claims += 1;
  if (letGo) return;
  pending ??= requestClaim().finally(() => (pending = null));
  await pending;
}

/** Take this before claiming, so a failed attempt cannot release a later attempt's claim. */
export function nextVaultClaim(): number {
  return claims + 1;
}

/**
 * Call after locking, or with its number when an unlock attempt fails. Waits for saves already
 * under way, and does nothing if this window has claimed the vault again since.
 */
export async function releaseVaultClaim(claim = claims): Promise<void> {
  await drainVaultOperationQueue();
  if (claim !== claims) return;
  letGo?.();
  letGo = null;
}
