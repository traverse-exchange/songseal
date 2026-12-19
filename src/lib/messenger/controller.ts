import { createEntryId } from "../vault";
import { assertVaultSessionActive } from "../vault-session";
import { decryptWithWorkerOrMain } from "../worker-client";
import {
  deleteMessengerBlob,
  getMessengerBlob,
  putMessengerBlob,
} from "./blob-store";
import {
  assertContactCapacity,
  assertHistoryCapacity,
  assertMailboxHasCapacity,
  assertMessengerAggregateAttachmentBytes,
  assertMessengerAttachmentSize,
  messengerAttachmentBytesUsed,
} from "./limits";
import { defaultMessengerState } from "./defaults";
import { cloneMessengerState } from "./memory";
import { shareOrSaveWavBlob } from "./share";
import type {
  InboxItemMeta,
  MessageHistoryItem,
  MessengerContact,
  MessengerState,
  OutboxItemMeta,
} from "./types";
import { StegoError } from "../stego";
import type { SongsealDesktopSave } from "../save-wav";

export type VaultSessionToken = number;

export type InboxDecryptFn = (
  file: File,
  password: string,
  signal?: AbortSignal,
) => Promise<string>;

function defaultInboxDecrypt(file: File, password: string, signal?: AbortSignal): Promise<string> {
  return decryptWithWorkerOrMain(file, password, { signal, forceMainThread: true });
}

function assertSession(token: VaultSessionToken): void {
  assertVaultSessionActive(token);
}

export class MessengerController {
  constructor(
    public state: MessengerState = defaultMessengerState(),
    private inboxDecrypt: InboxDecryptFn = defaultInboxDecrypt,
  ) {}

  replaceState(next: MessengerState): void {
    this.state = cloneMessengerState(next);
  }

  listContacts(): MessengerContact[] {
    return [...this.state.contacts].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  getContact(id: string): MessengerContact | undefined {
    return this.state.contacts.find((c) => c.id === id);
  }

  upsertContact(input: {
    id?: string;
    displayName: string;
    notes: string;
    password: string;
  }): MessengerContact {
    const now = Date.now();
    const existing = input.id ? this.getContact(input.id) : undefined;
    const contact: MessengerContact = {
      id: existing?.id ?? createEntryId(),
      displayName: input.displayName.trim(),
      notes: input.notes.trim(),
      password: input.password,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (!contact.displayName || !contact.password) {
      throw new Error("Display name and shared password are required.");
    }
    if (!existing) {
      assertContactCapacity(this.state.contacts.length);
    }
    this.state.contacts = [
      ...this.state.contacts.filter((c) => c.id !== contact.id),
      contact,
    ];
    return contact;
  }

  deleteContact(id: string): void {
    this.state.contacts = this.state.contacts.filter((c) => c.id !== id);
    for (const item of this.state.inbox) {
      if (item.contactId === id) item.contactId = null;
    }
    for (const item of this.state.outbox) {
      if (item.contactId === id) item.contactId = null;
    }
    for (const item of this.state.history) {
      if (item.contactId === id) item.contactId = null;
    }
  }

  async importInboxFile(
    file: File,
    contactId: string | null,
    vaultSession: VaultSessionToken,
  ): Promise<InboxItemMeta> {
    assertSession(vaultSession);
    assertMessengerAttachmentSize(file.size);
    assertMailboxHasCapacity(this.state.inbox.length, "Inbox");
    const used = messengerAttachmentBytesUsed(this.state.inbox, this.state.outbox);
    assertMessengerAggregateAttachmentBytes(used, file.size);
    const id = createEntryId();
    try {
      await putMessengerBlob("inbox", id, file);
      assertSession(vaultSession);
      const meta: InboxItemMeta = {
        id,
        filename: file.name,
        sizeBytes: file.size,
        importedAt: Date.now(),
        contactId,
        status: "sealed",
      };
      this.state.inbox = [meta, ...this.state.inbox];
      return meta;
    } catch (error) {
      await deleteMessengerBlob("inbox", id).catch(() => {});
      throw error;
    }
  }

  /** Remove inbox metadata only (reversible until vault commit succeeds). */
  removeInboxItemMetadata(id: string): boolean {
    if (!this.state.inbox.some((item) => item.id === id)) {
      return false;
    }
    this.state.inbox = this.state.inbox.filter((item) => item.id !== id);
    return true;
  }

  /** Irreversible attachment delete — run only after encrypted vault metadata persisted. */
  async purgeInboxAttachmentBlob(id: string, vaultSession: VaultSessionToken): Promise<void> {
    assertSession(vaultSession);
    await deleteMessengerBlob("inbox", id);
    assertSession(vaultSession);
  }

  async deleteInboxItem(id: string, vaultSession: VaultSessionToken): Promise<void> {
    assertSession(vaultSession);
    if (!this.removeInboxItemMetadata(id)) {
      return;
    }
    await this.purgeInboxAttachmentBlob(id, vaultSession);
  }

  listInbox(): InboxItemMeta[] {
    return [...this.state.inbox].sort((a, b) => b.importedAt - a.importedAt);
  }

  async addOutboxBlob(
    blob: Blob,
    filename: string,
    contactId: string | null,
    vaultSession: VaultSessionToken,
  ): Promise<OutboxItemMeta> {
    assertSession(vaultSession);
    assertMessengerAttachmentSize(blob.size);
    assertMailboxHasCapacity(this.state.outbox.length, "Outbox");
    const used = messengerAttachmentBytesUsed(this.state.inbox, this.state.outbox);
    assertMessengerAggregateAttachmentBytes(used, blob.size);
    const id = createEntryId();
    try {
      await putMessengerBlob("outbox", id, blob);
      assertSession(vaultSession);
      const meta: OutboxItemMeta = {
        id,
        filename,
        sizeBytes: blob.size,
        createdAt: Date.now(),
        contactId,
        markedSent: false,
      };
      this.state.outbox = [meta, ...this.state.outbox];
      return meta;
    } catch (error) {
      await deleteMessengerBlob("outbox", id).catch(() => {});
      throw error;
    }
  }

  /** Remove outbox metadata only (reversible until vault commit succeeds). */
  removeOutboxItemMetadata(id: string): boolean {
    if (!this.state.outbox.some((item) => item.id === id)) {
      return false;
    }
    this.state.outbox = this.state.outbox.filter((item) => item.id !== id);
    return true;
  }

  /** Irreversible attachment delete — run only after encrypted vault metadata persisted. */
  async purgeOutboxAttachmentBlob(id: string, vaultSession: VaultSessionToken): Promise<void> {
    assertSession(vaultSession);
    await deleteMessengerBlob("outbox", id);
    assertSession(vaultSession);
  }

  async deleteOutboxItem(id: string, vaultSession: VaultSessionToken): Promise<void> {
    assertSession(vaultSession);
    if (!this.removeOutboxItemMetadata(id)) {
      return;
    }
    await this.purgeOutboxAttachmentBlob(id, vaultSession);
  }

  listOutbox(): OutboxItemMeta[] {
    return [...this.state.outbox].sort((a, b) => b.createdAt - a.createdAt);
  }

  async shareOutboxItem(
    id: string,
    vaultSession: VaultSessionToken,
    desktop?: SongsealDesktopSave | null,
  ): Promise<void> {
    assertSession(vaultSession);
    const meta = this.state.outbox.find((item) => item.id === id);
    if (!meta) throw new Error("Outbox item not found.");
    const blob = await getMessengerBlob("outbox", id);
    assertSession(vaultSession);
    if (!blob) throw new Error("Audio file is missing from local storage.");
    await shareOrSaveWavBlob(blob, meta.filename, desktop);
  }

  setHistoryOptIn(enabled: boolean): void {
    this.state.settings.saveMessageHistory = enabled;
    if (!enabled) {
      for (const item of this.state.history) {
        item.body = "";
      }
      this.state.history = [];
    }
  }

  addHistoryItem(item: MessageHistoryItem): void {
    if (!this.state.settings.saveMessageHistory) return;
    assertHistoryCapacity(this.state.history.length);
    this.state.history = [item, ...this.state.history];
  }

  deleteHistoryItem(id: string): void {
    this.state.history = this.state.history.filter((item) => item.id !== id);
  }

  listHistory(): MessageHistoryItem[] {
    return [...this.state.history].sort((a, b) => b.recoveredAt - a.recoveredAt);
  }

  async decryptInboxItem(
    id: string,
    password: string,
    options: { vaultSession: VaultSessionToken; signal?: AbortSignal },
  ): Promise<{ message: string; meta: InboxItemMeta }> {
    assertSession(options.vaultSession);
    const meta = this.state.inbox.find((item) => item.id === id);
    if (!meta) throw new Error("Inbox item not found.");
    const blob = await getMessengerBlob("inbox", id);
    assertSession(options.vaultSession);
    if (!blob) throw new Error("Audio file is missing from local storage.");
    const file = new File([blob], meta.filename, { type: "audio/wav" });
    try {
      const message = await this.inboxDecrypt(file, password, options.signal);
      assertSession(options.vaultSession);
      meta.status = "opened";
      if (this.state.settings.saveMessageHistory) {
        assertSession(options.vaultSession);
        this.addHistoryItem({
          id: createEntryId(),
          body: message,
          contactId: meta.contactId,
          sourceFilename: meta.filename,
          recoveredAt: Date.now(),
          inboxItemId: meta.id,
        });
      }
      assertSession(options.vaultSession);
      return { message, meta };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error;
      }
      if (error instanceof StegoError && error.code === "NO_PAYLOAD") {
        throw new Error("This file does not contain a Songseal message.");
      }
      if (error instanceof StegoError && error.code === "AUTH_FAILED") {
        throw new Error(
          "Could not decrypt. The password may be wrong, or the audio may have been altered.",
        );
      }
      throw error instanceof Error ? error : new Error("Could not decrypt this file.");
    }
  }
}