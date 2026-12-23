/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { putMessengerBlob } from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { clearMessengerMemory } from "../src/lib/messenger/memory";
import { bindMessengerUi, clearMessengerUiOnLock, type MessengerUiDeps } from "../src/lib/messenger-ui";
import { persistMessengerChange } from "../src/lib/messenger-ui-persist";
import { drainVaultWriteQueue, enqueueVaultBlobWrite } from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  commitVaultPayloadToDisk,
} from "../src/lib/vault-session-mutation";
import {
  assertVaultSessionActive,
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import {
  __test_setOnVaultBlobPut,
  __test_setSaveVaultTxCompleteDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
} from "../src/lib/vault";
function deferredBarrier(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("SS-M09-06 post-commit presentation guards", () => {
  const master = "presentation-m09-master";

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    __test_setSaveVaultTxCompleteDelayMs(0);
    __test_setOnVaultBlobPut(null);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    __test_setSaveVaultTxCompleteDelayMs(0);
    __test_setOnVaultBlobPut(null);
    await drainVaultWriteQueue();
  });

  it("SS-M09-06: committed-but-ended session returns sessionEnded without onSuccess", async () => {
    const vaultSession = currentVaultLockGeneration();
    const controller = new MessengerController();
    await saveVaultBlob(await sealVault(master, sealVaultPayloadShape([], controller.state)));
    const onSuccess = vi.fn();
    const vaultPutReached = deferredBarrier();
    const writeEnqueued = deferredBarrier();

    const outcome = await persistMessengerChange({
      vaultSession,
      mutateAndCommit: async () => {
        controller.upsertContact({
          displayName: "SavedBeforeLock",
          notes: "",
          password: "pw",
        });
        const generation = currentVaultLockGeneration();
        const blob = await sealVault(
          master,
          sealVaultPayloadShape([], controller.state),
        );
        __test_setSaveVaultTxCompleteDelayMs(80);
        __test_setOnVaultBlobPut(() => {
          vaultPutReached.resolve();
        });
        const write = enqueueVaultBlobWrite(generation, blob);
        writeEnqueued.resolve();
        await vaultPutReached.promise;
        bumpVaultLockGeneration();
        await write;
      },
      setStatus: () => {},
      successMessage: "Contact saved in the encrypted vault.",
      onSuccess,
    });

    expect(outcome.saved).toBe(true);
    expect(outcome.sessionEnded).toBe(true);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("SS-M09-06: vault lock during post-commit purge skips onSuccess", async () => {
    const vaultSession = currentVaultLockGeneration();
    const controller = new MessengerController();
    const meta = await controller.importInboxFile(
      new File([new Uint8Array([5, 6])], "lock-purge.wav", { type: "audio/wav" }),
      null,
      vaultSession,
    );
    await saveVaultBlob(await sealVault(master, sealVaultPayloadShape([], controller.state)));
    const onSuccess = vi.fn();
    const purgePhaseEntered = deferredBarrier();
    const purgeMayContinue = deferredBarrier();

    const outcomePromise = persistMessengerChange({
      vaultSession,
      mutateAndCommit: async ({
        schedulePostCommitAttachmentPurge,
      }) => {
        controller.removeInboxItemMetadata(meta.id);
        schedulePostCommitAttachmentPurge(async () => {
          purgePhaseEntered.resolve();
          await purgeMayContinue.promise;
          await controller.purgeInboxAttachmentBlob(meta.id, vaultSession);
        });
        await commitVaultPayloadToDisk({
          masterPassphrase: master,
          entries: [],
          messenger: controller.state,
        });
      },
      setStatus: () => {},
      successMessage: "Deleted.",
      onSuccess,
    });

    await purgePhaseEntered.promise;
    bumpVaultLockGeneration();
    clearMessengerMemory(controller.state);
    purgeMayContinue.resolve();
    const outcome = await outcomePromise;

    expect(outcome.saved).toBe(true);
    expect(outcome.sessionEnded).toBe(true);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("SS-M09-06: subsequent vault session does not run stale-session onSuccess", async () => {
    const staleSession = currentVaultLockGeneration();
    const controller = new MessengerController();
    await saveVaultBlob(await sealVault(master, sealVaultPayloadShape([], controller.state)));
    const onSuccess = vi.fn();

    const outcome = await persistMessengerChange({
      vaultSession: staleSession,
      mutateAndCommit: async () => {
        controller.upsertContact({
          displayName: "CrossSession",
          notes: "",
          password: "pw",
        });
        await commitVaultPayloadToDisk({
          masterPassphrase: master,
          entries: [],
          messenger: controller.state,
        });
        bumpVaultLockGeneration();
      },
      setStatus: () => {},
      successMessage: "saved",
      onSuccess,
    });

    expect(outcome.saved).toBe(true);
    expect(outcome.sessionEnded).toBe(true);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(currentVaultLockGeneration()).not.toBe(staleSession);
  });

  it("SS-M09-06: inbox decrypt UI does not present plaintext after lock during commit", async () => {
    const wavBytes = readFileSync(join(import.meta.dirname, "../spec/fixtures/v2-regression.wav"));
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "../spec/fixtures/manifest.json"), "utf8"),
    ) as { fixtures: { password: string; message: string }[] };
    const fixture = manifest.fixtures.find((f) => f.password);
    expect(fixture).toBeTruthy();

    const masterPass = "decrypt-ui-master";
    let vaultUnlocked = true;
    const controller = new MessengerController();
    const inboxId = "inbox-decrypt-item";
    await putMessengerBlob("inbox", inboxId, new Blob([wavBytes], { type: "audio/wav" }));
    controller.replaceState({
      ...defaultMessengerState(),
      inbox: [
        {
          id: inboxId,
          filename: "vector.wav",
          sizeBytes: wavBytes.byteLength,
          importedAt: 1,
          contactId: null,
          status: "sealed",
        },
      ],
    });
  const commitPayload = {
      masterPassphrase: masterPass,
      entries: [] as never[],
      messenger: controller.state,
    };
    await saveVaultBlob(await sealVault(masterPass, sealVaultPayloadShape([], controller.state)));
    const vaultCiphertextBeforeDecrypt = (await loadVaultBlob())!.ciphertext;

    document.body.innerHTML = `
      <input id="inbox-active-item-id" />
      <input id="inbox-decrypt-password" />
      <div id="inbox-decrypt-result" class="hidden"></div>
      <p id="inbox-decrypt-message"></p>
      <button id="inbox-decrypt-run"></button>
      <div id="contacts-list"></div><p id="contacts-empty"></p>
      <ul id="inbox-list"></ul><p id="inbox-empty"></p>
      <ul id="outbox-list"></ul><p id="outbox-empty"></p>
      <ul id="history-list"></ul><p id="history-empty"></p>
      <input type="checkbox" id="history-opt-in" />
      <p id="messenger-identity-note"></p><p id="messenger-storage-note"></p>
      <select id="encrypt-contact-fill"></select><select id="decrypt-contact-fill"></select>
    `;

    const writeEnqueued = deferredBarrier();
    const vaultPutReached = deferredBarrier();
    const decryptHandlerTerminal = deferredBarrier();

    const deps = (): MessengerUiDeps => ({
      controller,
      isVaultUnlocked: () => vaultUnlocked,
      bumpVaultActivity: () => {},
      commitVaultToDisk: async () => {
        commitPayload.messenger = controller.state;
        const generation = currentVaultLockGeneration();
        const blob = await sealVault(
          masterPass,
          sealVaultPayloadShape(commitPayload.entries, commitPayload.messenger),
        );
        __test_setSaveVaultTxCompleteDelayMs(80);
        __test_setOnVaultBlobPut(() => {
          vaultPutReached.resolve();
        });
        const write = enqueueVaultBlobWrite(generation, blob);
        writeEnqueued.resolve();
        await write;
      },
      switchTab: () => {},
      setStatus: (id) => {
        if (id === "inbox-status") {
          decryptHandlerTerminal.resolve();
        }
      },
      formatBytes: (n) => `${n} B`,
      getDesktopBridge: () => undefined,
      fillEncryptPassword: () => {},
      fillDecryptPassword: () => {},
      vaultSessionGeneration: currentVaultLockGeneration,
      assertVaultSessionActive: (g) => assertVaultSessionActive(g),
      beginInboxDecrypt: () => new AbortController().signal,
      cancelInboxDecrypt: () => {},
    });

    bindMessengerUi(deps());

    const activeId = document.getElementById("inbox-active-item-id") as HTMLInputElement;
    const passInput = document.getElementById("inbox-decrypt-password") as HTMLInputElement;
    activeId.value = inboxId;
    passInput.value = fixture!.password;

    document.getElementById("inbox-decrypt-run")?.dispatchEvent(
      new Event("click", { bubbles: true }),
    );

    await writeEnqueued.promise;
    await vaultPutReached.promise;
    vaultUnlocked = false;
    bumpVaultLockGeneration();
    clearMessengerMemory(controller.state);
    clearMessengerUiOnLock();

    await decryptHandlerTerminal.promise;
    await drainVaultWriteQueue();

    const messageEl = document.getElementById("inbox-decrypt-message");
    const resultEl = document.getElementById("inbox-decrypt-result");
    expect(messageEl?.textContent ?? "").toBe("");
    expect(messageEl?.textContent).not.toContain(fixture!.message);
    expect(resultEl?.classList.contains("hidden")).toBe(true);
    expect(document.body.textContent).not.toContain(fixture!.message);

    const vaultBlob = await loadVaultBlob();
    expect(vaultBlob).not.toBeNull();
    expect(vaultBlob!.ciphertext).not.toBe(vaultCiphertextBeforeDecrypt);
    const reopened = await openVault(masterPass, vaultBlob!);
    expect(reopened.messenger.inbox).toHaveLength(1);
    expect(reopened.messenger.inbox[0]?.id).toBe(inboxId);
    expect(reopened.messenger.inbox[0]?.status).toBe("opened");
  }, 60_000);
});