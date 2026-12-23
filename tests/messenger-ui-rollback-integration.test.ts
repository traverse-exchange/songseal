/**
 * @vitest-environment happy-dom
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __test_setPutMessengerBlobDelayMs,
  countMessengerBlobs,
  getMessengerBlob,
} from "../src/lib/messenger/blob-store";
import { MessengerController } from "../src/lib/messenger/controller";
import { defaultMessengerState } from "../src/lib/messenger/defaults";
import { clearMessengerMemory } from "../src/lib/messenger/memory";
import type { MessengerState } from "../src/lib/messenger/types";
import { bindMessengerUi, type MessengerUiDeps } from "../src/lib/messenger-ui";
import { beginVaultLifecycle } from "../src/lib/vault-lifecycle";
import { drainVaultWriteQueue, enqueueVaultBlobWrite } from "../src/lib/vault-persist";
import { sealVaultPayloadShape } from "../src/lib/vault-payload";
import {
  assertVaultSessionActive,
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import * as vaultSessionMutation from "../src/lib/vault-session-mutation";
import { restoreVaultBackupFromFile } from "../src/lib/vault-unlock-flow";
import {
  __test_setOnVaultBlobPut,
  __test_setSaveVaultTxCompleteDelayMs,
  loadVaultBlob,
  openVault,
  saveVaultBlob,
  sealVault,
  type VaultBlob,
} from "../src/lib/vault";
import * as vaultModule from "../src/lib/vault";

function deferredBarrier(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function installMessengerDom(): void {
  document.body.innerHTML = `
    <form id="contact-form"></form>
    <input id="contact-display-name" />
    <input id="contact-notes" />
    <input id="contact-password" />
    <input id="contact-edit-id" />
    <input type="file" id="inbox-import-file" />
    <select id="inbox-import-contact"></select>
    <div id="contacts-list"></div>
    <p id="contacts-empty"></p>
    <ul id="inbox-list"></ul>
    <p id="inbox-empty"></p>
    <ul id="outbox-list"></ul>
    <p id="outbox-empty"></p>
    <ul id="history-list"></ul>
    <p id="history-empty"></p>
    <input type="checkbox" id="history-opt-in" />
    <input id="inbox-active-item-id" />
    <input id="inbox-decrypt-password" />
    <div id="inbox-decrypt-result" class="hidden"></div>
    <p id="inbox-decrypt-message"></p>
    <p id="messenger-identity-note"></p>
    <p id="messenger-storage-note"></p>
    <select id="encrypt-contact-fill"></select>
    <select id="decrypt-contact-fill"></select>
    <button id="inbox-decrypt-run"></button>
  `;
}

function assertNoMessengerSecrets(controller: MessengerController): void {
  expect(controller.state.contacts).toHaveLength(0);
  expect(controller.state.inbox).toHaveLength(0);
  expect(controller.state.outbox).toHaveLength(0);
  expect(controller.state.history).toHaveLength(0);
  for (const contact of controller.state.contacts) {
    expect(contact.password).toBe("");
  }
}

describe("Messenger UI rollback integration", () => {
  const master = "ui-rollback-master";
  let vaultUnlocked = true;
  let controller: MessengerController;
  let sessionGeneration: number;
  let commitPayload: {
    masterPassphrase: string;
    entries: never[];
    messenger: MessengerState;
  };

  const deps = (): MessengerUiDeps => ({
    controller,
    isVaultUnlocked: () =>
      vaultUnlocked && currentVaultLockGeneration() === sessionGeneration,
    bumpVaultActivity: () => {},
    commitVaultToDisk: async () => {
      commitPayload.messenger = controller.state;
      await vaultSessionMutation.commitVaultPayloadToDisk(commitPayload);
    },
    switchTab: () => {},
    setStatus: () => {},
    formatBytes: (n) => `${n} B`,
    getDesktopBridge: () => undefined,
    fillEncryptPassword: () => {},
    fillDecryptPassword: () => {},
    vaultSessionGeneration: currentVaultLockGeneration,
    assertVaultSessionActive: (g) => assertVaultSessionActive(g),
    beginInboxDecrypt: () => new AbortController().signal,
      cancelInboxDecrypt: () => {},
  });

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    bumpVaultLockGeneration();
    vaultUnlocked = true;
    controller = new MessengerController({
      ...defaultMessengerState(),
      contacts: [
        {
          id: "stale",
          displayName: "StaleBeforeRestore",
          notes: "",
          password: "stale-secret",
        },
      ],
    });
    sessionGeneration = currentVaultLockGeneration();
    commitPayload = {
      masterPassphrase: master,
      entries: [],
      messenger: controller.state,
    };
    __test_setPutMessengerBlobDelayMs(0);
    __test_setSaveVaultTxCompleteDelayMs(0);
    installMessengerDom();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __test_setPutMessengerBlobDelayMs(0);
    __test_setSaveVaultTxCompleteDelayMs(0);
    __test_setOnVaultBlobPut(null);
  });

  it("invalid contact submit during restore does not roll back to pre-restore contacts (UI handler)", async () => {
    const restored = {
      id: "restored",
      displayName: "RestoredContact",
      notes: "",
      password: "restored-secret",
    };
    const backupJson = await sealVault(
      master,
      sealVaultPayloadShape([], {
        ...defaultMessengerState(),
        contacts: [restored],
      }),
    );
    const lifecycle = beginVaultLifecycle();
    const originalOpenVault = vaultModule.openVault;
    vi.spyOn(vaultModule, "openVault").mockImplementation(async (passphrase, blob: VaultBlob) => {
      if (blob === backupJson) {
        return {
          entries: [],
          messenger: { ...defaultMessengerState(), contacts: [restored] },
        };
      }
      return originalOpenVault(passphrase, blob);
    });
    __test_setSaveVaultTxCompleteDelayMs(120);

    let memoryMessenger = controller.state;
    const restorePromise = restoreVaultBackupFromFile({
      confirmReplace: () => true,
      masterPassphrase: master,
      backupJson,
      fileSizeBytes: 4096,
      lifecycle,
      readMemory: () => ({
        entries: [],
        messenger: memoryMessenger,
      }),
      applyMemory: (snapshot) => {
        memoryMessenger = snapshot.messenger;
        controller.replaceState(snapshot.messenger);
        commitPayload.messenger = controller.state;
      },
    });

    bindMessengerUi(deps());
    await new Promise((resolve) => setTimeout(resolve, 25));

    const nameInput = document.getElementById("contact-display-name") as HTMLInputElement;
    const passInput = document.getElementById("contact-password") as HTMLInputElement;
    nameInput.value = "";
    passInput.value = "will-fail-validation";

    const form = document.getElementById("contact-form") as HTMLFormElement;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await Promise.all([restorePromise, new Promise((r) => setTimeout(r, 400))]);
    await drainVaultWriteQueue();

    expect(controller.listContacts()).toHaveLength(1);
    expect(controller.listContacts()[0]?.displayName).toBe("RestoredContact");
    expect(controller.listContacts()[0]?.displayName).not.toBe("StaleBeforeRestore");

    const blob = await loadVaultBlob();
    expect(blob).not.toBeNull();
    const opened = await openVault(master, blob!);
    expect(opened.messenger.contacts[0]?.displayName).toBe("RestoredContact");
  }, 120_000);

  it("vault lock during inbox import leaves zero secrets in memory (UI handler)", async () => {
    controller.upsertContact({
      displayName: "SecretContact",
      notes: "",
      password: "secret-password",
    });
    commitPayload.messenger = controller.state;
    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([], commitPayload.messenger)),
    );
    bindMessengerUi(deps());

    __test_setPutMessengerBlobDelayMs(80);
    const file = new File([new Uint8Array([1, 2, 3, 4])], "sealed.wav", { type: "audio/wav" });
    const input = document.getElementById("inbox-import-file") as HTMLInputElement;

  const importDone = new Promise<void>((resolve) => {
      const onEnd = () => resolve();
      input.addEventListener("change", onEnd, { once: true });
    });

    queueMicrotask(() => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      input.files = dataTransfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    vaultUnlocked = false;
    bumpVaultLockGeneration();
    clearMessengerMemory(controller.state);

    await importDone;
    await drainVaultWriteQueue();

    assertNoMessengerSecrets(controller);
    expect(await countMessengerBlobs("inbox")).toBe(0);
  }, 60_000);

  it("committed-but-locked inbox import keeps attachment blob and leaves memory empty (UI handler)", async () => {
    commitPayload.messenger = controller.state;
    await saveVaultBlob(
      await sealVault(master, sealVaultPayloadShape([], commitPayload.messenger)),
    );
    const vaultCiphertextBeforeImport = (await loadVaultBlob())!.ciphertext;
    const writeEnqueued = deferredBarrier();
    const vaultPutReached = deferredBarrier();
    bindMessengerUi({
      ...deps(),
      commitVaultToDisk: async () => {
        commitPayload.messenger = controller.state;
        const generation = currentVaultLockGeneration();
        const blob = await sealVault(
          master,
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
    });

    __test_setPutMessengerBlobDelayMs(0);

    const file = new File([new Uint8Array([9, 9, 9])], "lock-after-commit.wav", {
      type: "audio/wav",
    });
    const input = document.getElementById("inbox-import-file") as HTMLInputElement;
    queueMicrotask(() => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      input.files = dataTransfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await writeEnqueued.promise;
    await vaultPutReached.promise;
    bumpVaultLockGeneration();
    await drainVaultWriteQueue();
    expect(controller.state.inbox).toHaveLength(1);
    vaultUnlocked = false;
    clearMessengerMemory(controller.state);

    assertNoMessengerSecrets(controller);

    const vaultBlob = await loadVaultBlob();
    expect(vaultBlob).not.toBeNull();
    expect(vaultBlob!.ciphertext).not.toBe(vaultCiphertextBeforeImport);
    const opened = await openVault(master, vaultBlob!);
    expect(opened.messenger.inbox).toHaveLength(1);
    const persistedInboxId = opened.messenger.inbox[0]?.id;
    expect(persistedInboxId).toBeTruthy();
    expect(opened.messenger.inbox[0]?.filename).toBe("lock-after-commit.wav");
    expect(await countMessengerBlobs("inbox")).toBe(1);
    const attachment = await getMessengerBlob("inbox", persistedInboxId!);
    expect(attachment).not.toBeNull();
    expect(attachment!.size).toBe(file.size);
  }, 60_000);
});