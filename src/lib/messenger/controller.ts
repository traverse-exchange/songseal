import { createEntryId } from "../vault";
import { assertVaultSessionActive } from "../vault-session";
import { decryptWithWorkerOrMain, isCancelled } from "../worker-client";
import {
  deleteMessengerBlob,
  getMessengerBlob,
  putMessengerBlob,
  type MessengerBlobKind,
} from "./blob-store";
import {
  assertContactCapacity,
  assertHistoryCapacity,
  assertMailboxHasCapacity,
  assertMessengerAggregateAttachmentBytes,
  assertMessengerAttachmentSize,
  messengerStoredBytes,
} from "./limits";
import { askToKeepStorage, assertDeviceHasRoomFor } from "./device-storage";
import { dropSetAside, recoverableSongs, toSetAside } from "./set-aside";
import { defaultMessengerState } from "./defaults";
import { cloneMessengerState } from "./memory";
import { shareOrSaveWavBlob } from "./share";
import { sha256Hex } from "../spec-bytes";
import type {
  InboxItemMeta,
  MessageHistoryItem,
  MessengerContact,
  MessengerState,
  OutboxItemMeta,
  SetAsideSong,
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
  return decryptWithWorkerOrMain(file, password, { signal });
}

function assertSession(token: VaultSessionToken): void {
  assertVaultSessionActive(token);
}

/**
 * Whether stored audio is known to differ from what was saved. Rows from older versions have no hash to
 * compare. A check that fails says nothing about the song, so it must not get in the way.
 */
async function hasChanged(blob: Blob, meta: { sha256?: string }): Promise<boolean> {
  if (meta.sha256 === undefined) return false;
  try {
    return (await sha256Hex(new Uint8Array(await blob.arrayBuffer()))) !== meta.sha256;
  } catch {
    return false;
  }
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
    for (const { item } of this.state.setAside ?? []) {
      if (item.contactId === id) item.contactId = null;
    }
  }

  /** Check the limits, then store audio under a new id. Removes it again if the vault locks meanwhile. */
  private async storeAudio(
    kind: MessengerBlobKind,
    blob: Blob,
    vaultSession: VaultSessionToken,
  ): Promise<{ id: string; sizeBytes: number; sha256: string }> {
    assertSession(vaultSession);
    assertMessengerAttachmentSize(blob.size);
    assertMailboxHasCapacity(this.state[kind].length, kind === "inbox" ? "Inbox" : "Outbox");
    assertMessengerAggregateAttachmentBytes(messengerStoredBytes(this.state), blob.size);
    await assertDeviceHasRoomFor(blob.size);
    void askToKeepStorage();
    const id = createEntryId();
    // A write that fails stores nothing, so there is only something to remove after this.
    const sha256 = await putMessengerBlob(kind, id, blob);
    try {
      assertSession(vaultSession);
    } catch (error) {
      await deleteMessengerBlob(kind, id).catch(() => {});
      throw error;
    }
    return { id, sizeBytes: blob.size, sha256 };
  }

  /** Records the deletion in the same vault save that drops the row, so it can be finished later. */
  private removeMetadata(kind: MessengerBlobKind, id: string): boolean {
    const removed = toSetAside(this.state, kind, id, "deleted");
    if (!removed) return false;
    if (kind === "inbox") this.state.inbox = this.state.inbox.filter((item) => item.id !== id);
    else this.state.outbox = this.state.outbox.filter((item) => item.id !== id);
    if (!removed.item.audioMissing) this.state.setAside = [...(this.state.setAside ?? []), removed];
    return true;
  }

  private async purgeAudio(
    kind: MessengerBlobKind,
    id: string,
    vaultSession: VaultSessionToken,
  ): Promise<void> {
    assertSession(vaultSession);
    await deleteMessengerBlob(kind, id);
    assertSession(vaultSession);
    dropSetAside(this.state, kind, id);
  }

  /** Audio kept on this device that is in neither mailbox, newest first. */
  listSetAside(): SetAsideSong[] {
    return recoverableSongs(this.state).sort((a, b) => b.at - a.at);
  }

  putBackSetAside(kind: MessengerBlobKind, id: string): void {
    const song = this.listSetAside().find((entry) => entry.kind === kind && entry.item.id === id);
    if (!song) throw new Error("This song is no longer set aside.");
    const contactId = this.getContact(song.item.contactId ?? "") ? song.item.contactId : null;
    if (song.kind === "inbox") {
      assertMailboxHasCapacity(this.state.inbox.length, "Inbox");
      this.state.inbox = [{ ...song.item, contactId }, ...this.state.inbox];
    } else {
      assertMailboxHasCapacity(this.state.outbox.length, "Outbox");
      this.state.outbox = [{ ...song.item, contactId }, ...this.state.outbox];
    }
    dropSetAside(this.state, kind, id);
  }

  /** Mark a set-aside song as deleted (reversible until vault commit succeeds). */
  removeSetAside(kind: MessengerBlobKind, id: string): boolean {
    const song = this.listSetAside().find((entry) => entry.kind === kind && entry.item.id === id);
    if (!song) return false;
    dropSetAside(this.state, kind, id);
    this.state.setAside = [...(this.state.setAside ?? []), { ...song, reason: "deleted" }];
    return true;
  }

  /** Irreversible: run only after encrypted vault metadata persisted. */
  async purgeSetAsideBlob(kind: MessengerBlobKind, id: string, vaultSession: VaultSessionToken): Promise<void> {
    await this.purgeAudio(kind, id, vaultSession);
  }

  /** Drop the rows whose audio is not on this device. */
  removeRowsWithoutAudio(): number {
    const before = this.state.inbox.length + this.state.outbox.length;
    this.state.inbox = this.state.inbox.filter((item) => !item.audioMissing);
    this.state.outbox = this.state.outbox.filter((item) => !item.audioMissing);
    return before - this.state.inbox.length - this.state.outbox.length;
  }

  async importInboxFile(
    file: File,
    contactId: string | null,
    vaultSession: VaultSessionToken,
  ): Promise<InboxItemMeta> {
    const stored = await this.storeAudio("inbox", file, vaultSession);
    const meta: InboxItemMeta = {
      ...stored,
      filename: file.name,
      importedAt: Date.now(),
      contactId,
      status: "sealed",
    };
    this.state.inbox = [meta, ...this.state.inbox];
    return meta;
  }

  /** Remove inbox metadata only (reversible until vault commit succeeds). */
  removeInboxItemMetadata(id: string): boolean {
    return this.removeMetadata("inbox", id);
  }

  /** Irreversible attachment delete — run only after encrypted vault metadata persisted. */
  async purgeInboxAttachmentBlob(id: string, vaultSession: VaultSessionToken): Promise<void> {
    await this.purgeAudio("inbox", id, vaultSession);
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
    const stored = await this.storeAudio("outbox", blob, vaultSession);
    const meta: OutboxItemMeta = {
      ...stored,
      filename,
      createdAt: Date.now(),
      contactId,
      markedSent: false,
    };
    this.state.outbox = [meta, ...this.state.outbox];
    return meta;
  }

  /** Remove outbox metadata only (reversible until vault commit succeeds). */
  removeOutboxItemMetadata(id: string): boolean {
    return this.removeMetadata("outbox", id);
  }

  /** Irreversible attachment delete — run only after encrypted vault metadata persisted. */
  async purgeOutboxAttachmentBlob(id: string, vaultSession: VaultSessionToken): Promise<void> {
    await this.purgeAudio("outbox", id, vaultSession);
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
    desktop: SongsealDesktopSave | null | undefined,
    /** Asked when the stored audio is damaged. Returning false cancels. The audio is kept either way. */
    shareDamaged: () => boolean,
  ): Promise<boolean> {
    assertSession(vaultSession);
    const meta = this.state.outbox.find((item) => item.id === id);
    if (!meta) throw new Error("Outbox item not found.");
    const blob = await getMessengerBlob("outbox", id);
    assertSession(vaultSession);
    if (!blob) throw new Error("Audio file is missing from local storage.");
    const damaged = await hasChanged(blob, meta);
    assertSession(vaultSession);
    if (damaged && !shareDamaged()) return false;
    await shareOrSaveWavBlob(blob, meta.filename, desktop);
    return true;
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
      if (isCancelled(error)) {
        throw error;
      }
      // Whatever the error, because damage to the header makes the file unreadable as a WAV.
      if (await hasChanged(blob, meta)) {
        assertSession(options.vaultSession);
        throw new Error(
          "Could not decrypt: this song's stored audio has been damaged since you imported it. Import the original file again. The stored copy was kept.",
        );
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