import { isCancelled } from "./worker-client";
import { MessengerController } from "./messenger/controller";
import { cloneMessengerState } from "./messenger/memory";
import { formatPersistenceFailure, persistMessengerChange } from "./messenger-ui-persist";
import {
  MESSENGER_IDENTITY_DISCLAIMER,
  MESSENGER_STORAGE_DISCLAIMER,
  type MessengerContact,
} from "./messenger/types";
import type { SongsealDesktopSave } from "./save-wav";
import type { TabId } from "./ui-a11y";
import { VaultPersistNotCommittedError } from "./vault-persist-errors";
import { currentVaultLockGeneration } from "./vault-session";

export type MessengerUiDeps = {
  controller: MessengerController;
  isVaultUnlocked: () => boolean;
  bumpVaultActivity: () => void;
  commitVaultToDisk: () => Promise<void>;
  switchTab: (tab: TabId) => void;
  setStatus: (id: string, message: string, kind?: "ok" | "error" | "") => void;
  formatBytes: (bytes: number) => string;
  getDesktopBridge: () => SongsealDesktopSave | null | undefined;
  fillEncryptPassword: (password: string) => void;
  fillDecryptPassword: (password: string) => void;
  vaultSessionGeneration: () => number;
  assertVaultSessionActive: (capturedGeneration: number) => void;
  beginInboxDecrypt: () => AbortSignal;
  cancelInboxDecrypt: () => void;
};

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

function contactLabel(contact: MessengerContact): string {
  return contact.displayName || "Unnamed contact";
}

function renderContactOptions(
  select: HTMLSelectElement,
  contacts: MessengerContact[],
  placeholder: string,
  includeNone = true,
): void {
  select.innerHTML = "";
  if (includeNone) {
    const none = document.createElement("option");
    none.value = "";
    none.textContent = placeholder;
    select.append(none);
  }
  for (const contact of contacts) {
    const option = document.createElement("option");
    option.value = contact.id;
    option.textContent = contactLabel(contact);
    select.append(option);
  }
}

export function renderMessengerPanels(deps: MessengerUiDeps): void {
  const unlocked = deps.isVaultUnlocked();
  const contacts = unlocked ? deps.controller.listContacts() : [];

  const contactEmpty = $("contacts-empty");
  const contactList = $("contacts-list");
  if (contactList) {
    contactList.replaceChildren();
    if (!unlocked) {
      contactEmpty?.classList.remove("hidden");
      if (contactEmpty) contactEmpty.textContent = "Unlock the vault to manage contacts.";
    } else if (contacts.length === 0) {
      contactEmpty?.classList.remove("hidden");
      if (contactEmpty) contactEmpty.textContent = "No contacts yet.";
    } else {
      contactEmpty?.classList.add("hidden");
      for (const contact of contacts) {
        const item = document.createElement("li");
        item.className = "vault-item";
        const title = document.createElement("h3");
        title.textContent = contactLabel(contact);
        const note = document.createElement("p");
        note.textContent = contact.notes || "No notes";
        const actions = document.createElement("div");
        actions.className = "row-actions wrap";

        const fillEnc = document.createElement("button");
        fillEnc.className = "btn ghost";
        fillEnc.type = "button";
        fillEnc.textContent = "Fill Encrypt";
        fillEnc.addEventListener("click", () => {
          deps.fillEncryptPassword(contact.password);
          deps.switchTab("encrypt");
        });

        const fillDec = document.createElement("button");
        fillDec.className = "btn ghost";
        fillDec.type = "button";
        fillDec.textContent = "Fill Decrypt";
        fillDec.addEventListener("click", () => {
          deps.fillDecryptPassword(contact.password);
          deps.switchTab("decrypt");
        });

        const edit = document.createElement("button");
        edit.className = "btn ghost";
        edit.type = "button";
        edit.textContent = "Edit";
        edit.addEventListener("click", () => {
          const nameInput = $<HTMLInputElement>("contact-display-name");
          const notesInput = $<HTMLInputElement>("contact-notes");
          const passInput = $<HTMLInputElement>("contact-password");
          const idInput = $<HTMLInputElement>("contact-edit-id");
          if (nameInput) nameInput.value = contact.displayName;
          if (notesInput) notesInput.value = contact.notes;
          if (passInput) passInput.value = contact.password;
          if (idInput) idInput.value = contact.id;
        });

        const remove = document.createElement("button");
        remove.className = "btn ghost";
        remove.type = "button";
        remove.textContent = "Delete";
        remove.addEventListener("click", () => {
          void (async () => {
            const vaultSession = deps.vaultSessionGeneration();
            await persistMessengerChange({
              vaultSession,
              mutateAndCommit: async ({ registerMemoryRollback }) => {
                const snapshot = cloneMessengerState(deps.controller.state);
                registerMemoryRollback(() => deps.controller.replaceState(snapshot));
                deps.controller.deleteContact(contact.id);
                await deps.commitVaultToDisk();
              },
              setStatus: (message, kind) => deps.setStatus("contacts-status", message, kind),
              successMessage: "Contact deleted.",
              onSuccess: () => renderMessengerPanels(deps),
            });
          })();
        });

        actions.append(fillEnc, fillDec, edit, remove);
        item.append(title, note, actions);
        contactList.append(item);
      }
    }
  }

  for (const id of [
    "encrypt-contact-fill",
    "decrypt-contact-fill",
    "inbox-import-contact",
    "outbox-contact-hint",
  ]) {
    const select = $<HTMLSelectElement>(id);
    if (!select) continue;
    if (id === "outbox-contact-hint") continue;
    renderContactOptions(
      select,
      contacts,
      unlocked ? "No contact" : "Unlock vault for contacts",
    );
    select.disabled = !unlocked;
  }

  const inboxList = $("inbox-list");
  const inboxEmpty = $("inbox-empty");
  if (inboxList) {
    inboxList.replaceChildren();
    const items = unlocked ? deps.controller.listInbox() : [];
    if (!unlocked) {
      inboxEmpty?.classList.remove("hidden");
      if (inboxEmpty) inboxEmpty.textContent = "Unlock the vault to view the inbox.";
    } else if (items.length === 0) {
      inboxEmpty?.classList.remove("hidden");
      if (inboxEmpty) inboxEmpty.textContent = "Import a sealed WAV to get started.";
    } else {
      inboxEmpty?.classList.add("hidden");
      for (const item of items) {
        const li = document.createElement("li");
        li.className = "vault-item";
        const title = document.createElement("h3");
        title.textContent = item.filename;
        const meta = document.createElement("p");
        const contactName =
          item.contactId && deps.controller.getContact(item.contactId)?.displayName;
        meta.textContent = `${item.status === "sealed" ? "Sealed" : "Opened"} · ${deps.formatBytes(item.sizeBytes)} · ${contactName ?? "No contact"}`;
        const actions = document.createElement("div");
        actions.className = "row-actions wrap";

        const openBtn = document.createElement("button");
        openBtn.className = "btn primary";
        openBtn.type = "button";
        openBtn.textContent = "Decrypt message";
        openBtn.addEventListener("click", () => {
          const pass = $<HTMLInputElement>("inbox-decrypt-password");
          forgetInboxMessage(deps);
          if (pass) pass.value = "";
          const activeId = $<HTMLInputElement>("inbox-active-item-id");
          if (activeId) activeId.value = item.id;
          if (item.contactId) {
            const c = deps.controller.getContact(item.contactId);
            if (c && pass) pass.value = c.password;
          }
          deps.setStatus("inbox-status", `Ready to decrypt «${item.filename}». Enter password and confirm.`, "ok");
        });

        const del = document.createElement("button");
        del.className = "btn ghost";
        del.type = "button";
        del.textContent = "Delete";
        del.addEventListener("click", () => {
          void (async () => {
            const vaultSession = deps.vaultSessionGeneration();
            const inboxItemId = item.id;
            await persistMessengerChange({
              vaultSession,
              mutateAndCommit: async ({
                registerMemoryRollback,
                schedulePostCommitAttachmentPurge,
              }) => {
                const snapshot = cloneMessengerState(deps.controller.state);
                registerMemoryRollback(() => deps.controller.replaceState(snapshot));
                if (!deps.controller.removeInboxItemMetadata(inboxItemId)) {
                  throw new VaultPersistNotCommittedError("Inbox item no longer exists.");
                }
                schedulePostCommitAttachmentPurge(() =>
                  deps.controller.purgeInboxAttachmentBlob(inboxItemId, vaultSession),
                );
                await deps.commitVaultToDisk();
              },
              setStatus: (message, kind) => deps.setStatus("inbox-status", message, kind),
              successMessage: "Inbox item and audio removed.",
              failureFallback: "Could not delete inbox item.",
              onSuccess: () => renderMessengerPanels(deps),
            });
          })();
        });

        actions.append(openBtn, del);
        li.append(title, meta, actions);
        inboxList.append(li);
      }
    }
  }

  const outboxList = $("outbox-list");
  const outboxEmpty = $("outbox-empty");
  if (outboxList) {
    outboxList.replaceChildren();
    const items = unlocked ? deps.controller.listOutbox() : [];
    if (!unlocked) {
      outboxEmpty?.classList.remove("hidden");
      if (outboxEmpty) outboxEmpty.textContent = "Unlock the vault to view the outbox.";
    } else if (items.length === 0) {
      outboxEmpty?.classList.remove("hidden");
      if (outboxEmpty) outboxEmpty.textContent = "Sealed songs you prepare will appear here.";
    } else {
      outboxEmpty?.classList.add("hidden");
      for (const item of items) {
        const li = document.createElement("li");
        li.className = "vault-item";
        const title = document.createElement("h3");
        title.textContent = item.filename;
        const meta = document.createElement("p");
        const contactName =
          item.contactId && deps.controller.getContact(item.contactId)?.displayName;
        meta.textContent = `${item.markedSent ? "Marked sent" : "Prepared"} · ${deps.formatBytes(item.sizeBytes)} · ${contactName ?? "No contact"}`;
        const actions = document.createElement("div");
        actions.className = "row-actions wrap";

        const share = document.createElement("button");
        share.className = "btn primary";
        share.type = "button";
        share.textContent = "Share / export";
        share.addEventListener("click", () => {
          void (async () => {
            try {
              const vaultSession = deps.vaultSessionGeneration();
              await deps.controller.shareOutboxItem(
                item.id,
                vaultSession,
                deps.getDesktopBridge(),
              );
              deps.setStatus("outbox-status", "Share sheet or save dialog opened.", "ok");
            } catch (error) {
              deps.setStatus(
                "outbox-status",
                error instanceof Error ? error.message : "Could not share this file.",
                "error",
              );
            }
          })();
        });

        const sent = document.createElement("button");
        sent.className = "btn ghost";
        sent.type = "button";
        sent.textContent = item.markedSent ? "Unmark sent" : "Mark sent";
        sent.addEventListener("click", () => {
          void (async () => {
            const vaultSession = deps.vaultSessionGeneration();
            const outboxItemId = item.id;
            const markAsSent = !item.markedSent;
            await persistMessengerChange({
              vaultSession,
              mutateAndCommit: async ({ registerMemoryRollback }) => {
                const snapshot = cloneMessengerState(deps.controller.state);
                registerMemoryRollback(() => deps.controller.replaceState(snapshot));
                const current = deps.controller.state.outbox.find((o) => o.id === outboxItemId);
                if (!current) {
                  throw new VaultPersistNotCommittedError("Outbox item no longer exists.");
                }
                current.markedSent = markAsSent;
                await deps.commitVaultToDisk();
              },
              setStatus: (message, kind) => deps.setStatus("outbox-status", message, kind),
              successMessage: markAsSent ? "Marked as sent." : "Marked as not sent.",
              onSuccess: () => renderMessengerPanels(deps),
            });
          })();
        });

        const del = document.createElement("button");
        del.className = "btn ghost";
        del.type = "button";
        del.textContent = "Delete";
        del.addEventListener("click", () => {
          void (async () => {
            const vaultSession = deps.vaultSessionGeneration();
            const outboxDeleteId = item.id;
            await persistMessengerChange({
              vaultSession,
              mutateAndCommit: async ({
                registerMemoryRollback,
                schedulePostCommitAttachmentPurge,
              }) => {
                const snapshot = cloneMessengerState(deps.controller.state);
                registerMemoryRollback(() => deps.controller.replaceState(snapshot));
                if (!deps.controller.removeOutboxItemMetadata(outboxDeleteId)) {
                  throw new VaultPersistNotCommittedError("Outbox item no longer exists.");
                }
                schedulePostCommitAttachmentPurge(() =>
                  deps.controller.purgeOutboxAttachmentBlob(outboxDeleteId, vaultSession),
                );
                await deps.commitVaultToDisk();
              },
              setStatus: (message, kind) => deps.setStatus("outbox-status", message, kind),
              successMessage: "Outbox item and audio removed.",
              failureFallback: "Could not delete outbox item.",
              onSuccess: () => renderMessengerPanels(deps),
            });
          })();
        });

        actions.append(share, sent, del);
        li.append(title, meta, actions);
        outboxList.append(li);
      }
    }
  }

  const historyList = $("history-list");
  const historyEmpty = $("history-empty");
  const historyToggle = $<HTMLInputElement>("history-opt-in");
  if (historyToggle) {
    historyToggle.checked = unlocked && deps.controller.state.settings.saveMessageHistory;
    historyToggle.disabled = !unlocked;
  }
  if (historyList) {
    historyList.replaceChildren();
    const items = unlocked ? deps.controller.listHistory() : [];
    if (!unlocked) {
      historyEmpty?.classList.remove("hidden");
      if (historyEmpty) historyEmpty.textContent = "Unlock the vault to manage history.";
    } else if (!deps.controller.state.settings.saveMessageHistory) {
      historyEmpty?.classList.remove("hidden");
      if (historyEmpty) {
        historyEmpty.textContent = "Message history is off. Enable the toggle above to store recovered messages.";
      }
    } else if (items.length === 0) {
      historyEmpty?.classList.remove("hidden");
      if (historyEmpty) historyEmpty.textContent = "No saved messages yet.";
    } else {
      historyEmpty?.classList.add("hidden");
      for (const item of items) {
        const li = document.createElement("li");
        li.className = "vault-item";
        const title = document.createElement("h3");
        title.textContent = item.sourceFilename || "Recovered message";
        const preview = document.createElement("p");
        preview.textContent = item.body;
        const actions = document.createElement("div");
        actions.className = "row-actions wrap";
        const remove = document.createElement("button");
        remove.className = "btn ghost";
        remove.type = "button";
        remove.textContent = "Delete";
        remove.addEventListener("click", () => {
          void (async () => {
            const vaultSession = deps.vaultSessionGeneration();
            await persistMessengerChange({
              vaultSession,
              mutateAndCommit: async ({ registerMemoryRollback }) => {
                const snapshot = cloneMessengerState(deps.controller.state);
                registerMemoryRollback(() => deps.controller.replaceState(snapshot));
                deps.controller.deleteHistoryItem(item.id);
                await deps.commitVaultToDisk();
              },
              setStatus: (message, kind) => deps.setStatus("history-status", message, kind),
              successMessage: "History entry removed.",
              onSuccess: () => renderMessengerPanels(deps),
            });
          })();
        });
        actions.append(remove);
        li.append(title, preview, actions);
        historyList.append(li);
      }
    }
  }

  const disclaimer = $("messenger-identity-note");
  if (disclaimer) disclaimer.textContent = MESSENGER_IDENTITY_DISCLAIMER;
  const storageNote = $("messenger-storage-note");
  if (storageNote) storageNote.textContent = MESSENGER_STORAGE_DISCLAIMER;
}

export function clearMessengerUiOnLock(): void {
  const name = $<HTMLInputElement>("contact-display-name");
  if (name) name.value = "";
  const fields = [
    "contact-display-name",
    "contact-notes",
    "contact-password",
    "contact-edit-id",
    "inbox-decrypt-password",
  ];
  for (const id of fields) {
    const el = $<HTMLInputElement>(id);
    if (el) el.value = "";
  }
  const msg = $("inbox-decrypt-message");
  if (msg) msg.textContent = "";
  $("inbox-decrypt-result")?.classList.add("hidden");
  const activeId = $<HTMLInputElement>("inbox-active-item-id");
  if (activeId) activeId.value = "";
}

/** The message shown belongs to one song and one password, so it goes when either changes. */
export function forgetInboxMessage(deps: MessengerUiDeps): void {
  deps.cancelInboxDecrypt();
  const body = $("inbox-decrypt-message");
  if (body) body.textContent = "";
  $("inbox-decrypt-result")?.classList.add("hidden");
}

export function bindMessengerUi(deps: MessengerUiDeps): void {
  $("inbox-decrypt-password")?.addEventListener("input", () => forgetInboxMessage(deps));
  $("contact-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!deps.isVaultUnlocked()) {
      deps.setStatus("contacts-status", "Unlock the vault first.", "error");
      return;
    }
    const displayName = $<HTMLInputElement>("contact-display-name")?.value.trim() ?? "";
    const notes = $<HTMLInputElement>("contact-notes")?.value.trim() ?? "";
    const password = $<HTMLInputElement>("contact-password")?.value ?? "";
    const editId = $<HTMLInputElement>("contact-edit-id")?.value.trim() || undefined;
    const vaultSession = deps.vaultSessionGeneration();
    void (async () => {
      try {
        await persistMessengerChange({
          vaultSession,
          mutateAndCommit: async ({ registerMemoryRollback }) => {
            const snapshot = cloneMessengerState(deps.controller.state);
            registerMemoryRollback(() => deps.controller.replaceState(snapshot));
            deps.controller.upsertContact({ id: editId, displayName, notes, password });
            await deps.commitVaultToDisk();
          },
          setStatus: (message, kind) => deps.setStatus("contacts-status", message, kind),
          successMessage: "Contact saved in the encrypted vault.",
          onSuccess: () => {
            if ($<HTMLInputElement>("contact-display-name")) $<HTMLInputElement>("contact-display-name")!.value = "";
            if ($<HTMLInputElement>("contact-notes")) $<HTMLInputElement>("contact-notes")!.value = "";
            if ($<HTMLInputElement>("contact-password")) $<HTMLInputElement>("contact-password")!.value = "";
            if ($<HTMLInputElement>("contact-edit-id")) $<HTMLInputElement>("contact-edit-id")!.value = "";
            renderMessengerPanels(deps);
            deps.bumpVaultActivity();
          },
        });
      } catch (error) {
        deps.setStatus(
          "contacts-status",
          error instanceof Error ? error.message : "Could not save contact.",
          "error",
        );
      }
    })();
  });

  const importInput = $<HTMLInputElement>("inbox-import-file");
  importInput?.addEventListener("change", () => {
    const file = importInput.files?.[0];
    if (!file) return;
    void (async () => {
      if (!deps.isVaultUnlocked()) {
        deps.setStatus("inbox-status", "Unlock the vault before importing.", "error");
        return;
      }
      try {
        const contactId = $<HTMLSelectElement>("inbox-import-contact")?.value || null;
        const vaultSession = deps.vaultSessionGeneration();
        await persistMessengerChange({
          vaultSession,
          mutateAndCommit: async ({
            registerMemoryRollback,
            registerOrphanAttachmentIfReverted,
          }) => {
            const snapshot = cloneMessengerState(deps.controller.state);
            registerMemoryRollback(() => deps.controller.replaceState(snapshot));
            const meta = await deps.controller.importInboxFile(
              file,
              contactId || null,
              vaultSession,
            );
            registerOrphanAttachmentIfReverted("inbox", meta.id);
            await deps.commitVaultToDisk();
          },
          setStatus: (message, kind) => deps.setStatus("inbox-status", message, kind),
          successMessage: "Sealed WAV stored locally (not decrypted).",
          onSuccess: () => {
            importInput.value = "";
            renderMessengerPanels(deps);
          },
        });
      } catch (error) {
        deps.setStatus(
          "inbox-status",
          error instanceof Error ? error.message : "Import failed.",
          "error",
        );
      }
    })();
  });

  $("inbox-decrypt-run")?.addEventListener("click", () => {
    void (async () => {
      const id = $<HTMLInputElement>("inbox-active-item-id")?.value.trim();
      const password = $<HTMLInputElement>("inbox-decrypt-password")?.value ?? "";
      if (!id) {
        deps.setStatus("inbox-status", "Choose an inbox item and tap Decrypt message first.", "error");
        return;
      }
      if (!password) {
        deps.setStatus("inbox-status", "Enter the shared password.", "error");
        return;
      }
      if (!deps.isVaultUnlocked()) {
        deps.setStatus("inbox-status", "Unlock the vault before decrypting inbox items.", "error");
        return;
      }
      const vaultSession = deps.vaultSessionGeneration();
      const signal = deps.beginInboxDecrypt();
      const movedOn = () => signal.aborted && vaultSession === currentVaultLockGeneration();
      try {
        let messageBody = "";
        const outcome = await persistMessengerChange({
          vaultSession,
          mutateAndCommit: async ({ registerMemoryRollback }) => {
            const snapshot = cloneMessengerState(deps.controller.state);
            registerMemoryRollback(() => {
              deps.controller.replaceState(snapshot);
              $("inbox-decrypt-message") && ($("inbox-decrypt-message")!.textContent = "");
              $("inbox-decrypt-result")?.classList.add("hidden");
            });
            const result = await deps.controller.decryptInboxItem(id, password, {
              vaultSession,
              signal,
            });
            messageBody = result.message;
            await deps.commitVaultToDisk();
          },
          setStatus: (message, kind) => {
            if (!movedOn()) deps.setStatus("inbox-status", message, kind);
          },
          successMessage: "Message recovered on your device.",
          onSuccess: () => {
            // The vault save takes a moment, and the user can pick another song during it.
            if (movedOn()) {
              renderMessengerPanels(deps);
              return;
            }
            if (vaultSession !== currentVaultLockGeneration()) {
              $("inbox-decrypt-message") && ($("inbox-decrypt-message")!.textContent = "");
              $("inbox-decrypt-result")?.classList.add("hidden");
              return;
            }
            const body = $("inbox-decrypt-message");
            if (body) body.textContent = messageBody;
            $("inbox-decrypt-result")?.classList.remove("hidden");
            renderMessengerPanels(deps);
          },
        });
        if (outcome.saved) return;
        if (!isCancelled(outcome.error)) {
          // Always say so, even if the user has moved on to another song.
          deps.setStatus("inbox-status", formatPersistenceFailure(outcome.error), "error");
        } else if (!movedOn()) {
          deps.setStatus("inbox-status", "Vault locked or replaced before decrypt finished.");
        }
      } catch (error) {
        deps.setStatus(
          "inbox-status",
          error instanceof Error ? error.message : "Decrypt failed.",
          "error",
        );
      }
    })();
  });

  $<HTMLInputElement>("history-opt-in")?.addEventListener("change", (event) => {
    const enabled = (event.target as HTMLInputElement).checked;
    const vaultSession = deps.vaultSessionGeneration();
    const checkbox = event.target as HTMLInputElement;
    void persistMessengerChange({
      vaultSession,
      mutateAndCommit: async ({ registerMemoryRollback }) => {
        const snapshot = cloneMessengerState(deps.controller.state);
        registerMemoryRollback(() => {
          deps.controller.replaceState(snapshot);
          checkbox.checked = snapshot.settings.saveMessageHistory;
        });
        deps.controller.setHistoryOptIn(enabled);
        await deps.commitVaultToDisk();
      },
      setStatus: (message, kind) => deps.setStatus("history-status", message, kind),
      successMessage: enabled
        ? "Future recovered messages will be saved encrypted in the vault."
        : "Message history disabled and cleared.",
      onSuccess: () => renderMessengerPanels(deps),
    });
  });

  for (const [selectId, fill] of [
    ["encrypt-contact-fill", deps.fillEncryptPassword],
    ["decrypt-contact-fill", deps.fillDecryptPassword],
  ] as const) {
    $<HTMLSelectElement>(selectId)?.addEventListener("change", (event) => {
      const contactId = (event.target as HTMLSelectElement).value;
      const contact = contactId ? deps.controller.getContact(contactId) : undefined;
      if (contact) fill(contact.password);
    });
  }

  renderMessengerPanels(deps);
}