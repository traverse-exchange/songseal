import qrcode from "qrcode-generator";
import "./styles.css";
import { decodeAudioFile, decodeEncodedWav } from "./lib/audio-decode";
import { synthesizeDemoTrack } from "./lib/demo";
import {
  estimatePasswordStrength,
  generatePassphrase,
  generatePassword,
  passphraseEntropyBits,
  passwordEntropyBits,
  strengthFromBits,
  type PassphraseOptions,
  type PasswordOptions,
} from "./lib/password";
import { isCapacitorNativePlatform, removeOldExports, saveVaultBackupViaCapacitor } from "./lib/mobile-save";
import { saveWavBlob, suggestSealedName } from "./lib/save-wav";
import { maxMessageBytes, StegoError } from "./lib/stego";
import { MessengerController } from "./lib/messenger/controller";
import { deleteMessengerBlob } from "./lib/messenger/blob-store";
import { clearMessengerMemory, cloneMessengerState } from "./lib/messenger/memory";
import type { MessengerAudioCheck } from "./lib/messenger/reconcile";
import { defaultMessengerState } from "./lib/messenger/defaults";
import { encryptSaveStatusAfterOutboxPersist } from "./lib/encrypt-save-status";
import { formatPersistenceFailure } from "./lib/messenger-ui-persist";
import {
  runRollbackIfVaultSessionMatches,
  shouldRevertMemoryAfterMutationFailure,
} from "./lib/vault-session-rollback";
import {
  beginVaultLifecycle,
  assertVaultLifecycleUiTransition,
  runVaultOperationExclusive,
} from "./lib/vault-lifecycle";
import { claimVaultForThisWindow, nextVaultClaim, releaseVaultClaim } from "./lib/vault-window-claim";
import {
  createNewVaultOnDevice,
  restoreVaultBackupFromFileCore,
  type VaultRestoreLoss,
  unlockExistingVaultFromDisk,
} from "./lib/vault-unlock-flow";
import { VaultPersistNotCommittedError } from "./lib/vault-persist";
import {
  commitVaultPayloadToDisk,
  type VaultCommitOptions,
  runVaultSessionMutation,
} from "./lib/vault-session-mutation";
import { assertVaultBackupImportSize, formatStorage, MAX_VAULT_BACKUP_IMPORT_BYTES } from "./lib/messenger/limits";
import {
  bindMessengerUi,
  clearMessengerUiOnLock,
  forgetInboxMessage,
  renderMessengerPanels,
  type MessengerUiDeps,
} from "./lib/messenger-ui";
import {
  clearVaultEntries,
  createEntryId,
  loadVaultBlob,
  serializeVaultBackup,
  type VaultBlob,
  type VaultEntry,
} from "./lib/vault";
import {
  formatLockCountdown,
  InactivityLockTimer,
  readVaultLockOnHidden,
  readVaultLockTimeoutMs,
  LocalPreferenceStorageError,
  writeVaultLockOnHidden,
  writeVaultLockTimeoutMs,
  type VaultLockTimeoutMs,
} from "./lib/vault-lock";
import { clearSensitiveUi, querySensitiveUiElements } from "./lib/ui-secrets";
import type { AudioIntegrityReport } from "./lib/audio-integrity";
import { mountFirstRunGuide } from "./lib/onboarding-ui";
import { EncryptVerificationError, type PipelineProgress } from "./lib/songseal-pipeline";
import {
  assertVaultSessionActive,
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "./lib/vault-session";
import {
  applyStatusA11y,
  handleTabListKeydown,
  syncPasswordToggleButton,
  updateTabListA11y,
  type TabId,
} from "./lib/ui-a11y";
import {
  integritySummaryBadge,
  renderIntegrityReportHtml,
} from "./lib/ui-integrity";
import {
  decryptWithWorkerOrMain,
  isCancelled,
  encryptWithWorkerOrMain,
  preferSongsealWorker,
  terminateActiveCryptoWorker,
} from "./lib/worker-client";
import {
  clonePcm,
  durationSeconds,
  encodeWav,
  yieldToUi,
  type PcmAudio,
} from "./lib/wav";
import SongsealWorker from "./workers/songseal.worker?worker";

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab"));

let originalAudio: PcmAudio | null = null;
let originalName = "";
/** Goes up each time the user picks a song, so work started for an earlier one can tell. */
let encryptChoice = 0;
let decryptChoice = 0;
let encodedAudio: PcmAudio | null = null;
let originalBlob: Blob | null = null;
let encodedBlob: Blob | null = null;
let originalUrl: string | null = null;
let encodedUrl: string | null = null;
let playingEncoded = false;
let decryptFile: File | null = null;
let vaultEntries: VaultEntry[] = [];
const messengerController = new MessengerController();
let vaultUnlocked = false;
/** The passphrase that opened the vault. Never read again from its box, which can change meanwhile. */
let vaultMaster = "";
let vaultExists = false;
let lockCountdownTimer: ReturnType<typeof setInterval> | null = null;

const vaultLockTimer = new InactivityLockTimer(readVaultLockTimeoutMs(), () => {
  lockVault(true);
});
let generatedSecret = "";
let creatorMode: "password" | "passphrase" = "password";
let activeTab: TabId = "encrypt";
let encryptAbort: AbortController | null = null;
let decryptAbort: AbortController | null = null;
let inboxDecryptAbort: AbortController | null = null;

function messengerUiDeps(): MessengerUiDeps {
  return {
    controller: messengerController,
    isVaultUnlocked: () => vaultUnlocked,
    bumpVaultActivity,
    commitVaultToDisk: commitUnlockedVaultToDisk,
    switchTab,
    setStatus,
    formatBytes,
    getDesktopBridge: () => window.songsealDesktop,
    fillEncryptPassword: (password) => {
      $<HTMLInputElement>("encrypt-password").value = password;
    },
    fillDecryptPassword: (password) => {
      fillDecryptPassword(password);
    },
    vaultSessionGeneration: currentVaultLockGeneration,
    assertVaultSessionActive,
    beginInboxDecrypt: () => {
      inboxDecryptAbort?.abort();
      inboxDecryptAbort = new AbortController();
      return inboxDecryptAbort.signal;
    },
    cancelInboxDecrypt: () => inboxDecryptAbort?.abort(),
  };
}

function setStatus(id: string, message: string, kind: "ok" | "error" | "" = ""): void {
  const el = $(id);
  el.textContent = message;
  el.classList.remove("ok", "error");
  if (kind) el.classList.add(kind);
  applyStatusA11y(el, kind);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${mins}:${secs}`;
}

function switchTab(tab: TabId): void {
  activeTab = tab;
  tabs.forEach((button) => {
    button.classList.toggle("is-active", button.dataset.tab === tab);
  });
  updateTabListA11y(tab);
}

function revokeUrl(url: string | null): void {
  if (url) URL.revokeObjectURL(url);
}

function pcmToWavBlob(audio: PcmAudio): Blob {
  return new Blob([encodeWav(audio)], { type: "audio/wav" });
}

function drawWaveform(original: PcmAudio | null, encoded: PcmAudio | null): void {
  const canvas = $<HTMLCanvasElement>("waveform");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#10131a";
  ctx.fillRect(0, 0, width, height);

  const draw = (audio: PcmAudio, color: string, alpha: number) => {
    const samples = audio.samples;
    const step = Math.max(1, Math.floor(samples.length / width));
    const stride = Math.max(1, Math.floor(step / 192));
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      let min = 1;
      let max = -1;
      const start = x * step;
      for (let i = 0; i < step && start + i < samples.length; i += stride) {
        const value = samples[start + i]! / 32768;
        if (value < min) min = value;
        if (value > max) max = value;
      }
      const y1 = ((1 - max) * height) / 2;
      const y2 = ((1 - min) * height) / 2;
      ctx.moveTo(x + 0.5, y1);
      ctx.lineTo(x + 0.5, y2);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  if (original) draw(original, "#8fbfb0", encoded ? 0.55 : 1);
  if (encoded) draw(encoded, "#e4b56a", 0.9);
}

function stageLabel(progress: PipelineProgress): string {
  switch (progress.stage) {
    case "decode":
      return progress.detail ?? "Decoding audio…";
    case "derive":
      return progress.detail ?? "Deriving keys (PBKDF2)…";
    case "embed":
      return progress.detail ?? "Embedding message…";
    case "wav":
      return progress.detail ?? "Building WAV…";
    case "verify":
      return progress.detail ?? "Verifying integrity…";
    case "done":
      return "Complete";
    default:
      return progress.detail ?? "Working…";
  }
}

function setEncryptProgress(progress: PipelineProgress | null): void {
  const panel = $("encrypt-pipeline");
  const fill = $<HTMLSpanElement>("encrypt-progress-fill");
  const label = $("encrypt-progress-label");
  const percent = $("encrypt-progress-percent");
  if (!progress) {
    panel.classList.add("hidden");
    fill.style.width = "0%";
    return;
  }
  panel.classList.remove("hidden");
  fill.style.width = `${Math.round(progress.percent)}%`;
  label.textContent = stageLabel(progress);
  percent.textContent = `${Math.round(progress.percent)}%`;
}

function renderIntegrityReport(report: AudioIntegrityReport): void {
  const card = $("integrity-report");
  const badge = $("integrity-badge");
  const body = $("integrity-report-body");
  const summary = integritySummaryBadge(report);
  badge.textContent = summary.text;
  badge.className = `integrity-badge is-${summary.kind}`;
  body.innerHTML = renderIntegrityReportHtml(report);
  card.classList.remove("hidden");
}

function hideIntegrityReport(): void {
  $("integrity-report").classList.add("hidden");
  $("integrity-report-body").innerHTML = "";
}

function updateCapacity(): void {
  const message = $<HTMLTextAreaElement>("encrypt-message").value;
  const used = new TextEncoder().encode(message).length;
  const capacity = originalAudio ? maxMessageBytes(originalAudio.samples.length) : 0;
  const fill = $("capacity-fill");
  const label = $("capacity-label");
  if (!originalAudio) {
    fill.style.width = "0%";
    label.textContent = "Load a song to see how much it can hold.";
    return;
  }
  const ratio = capacity > 0 ? Math.min(1, used / capacity) : 1;
  fill.style.width = `${Math.max(2, ratio * 100)}%`;
  label.textContent = `${formatBytes(used)} used · ${formatBytes(capacity)} available in this song`;
  if (used > capacity) {
    label.textContent += " — the message is too large.";
  }
}

function stopPlayback(): void {
  const player = $<HTMLAudioElement>("audio-player");
  player.pause();
  player.currentTime = 0;
  $("play-toggle").textContent = "Play";
}

async function refreshPlayers(rebuild: "all" | "encoded" | "none" = "all"): Promise<void> {
  stopPlayback();
  if (rebuild === "all") {
    revokeUrl(originalUrl);
    originalBlob = originalAudio ? pcmToWavBlob(originalAudio) : null;
    originalUrl = originalBlob ? URL.createObjectURL(originalBlob) : null;
    await yieldToUi();
  }
  if (rebuild === "all" || rebuild === "encoded") {
    revokeUrl(encodedUrl);
    encodedUrl = encodedBlob ? URL.createObjectURL(encodedBlob) : null;
    await yieldToUi();
  }
  const player = $<HTMLAudioElement>("audio-player");
  player.src = (playingEncoded ? encodedUrl : originalUrl) ?? "";
  $<HTMLButtonElement>("play-toggle").disabled = !originalAudio;
  $<HTMLButtonElement>("play-encoded").disabled = !encodedAudio;
  $("player-hint").textContent = originalAudio
    ? "Play the original or encoded song and compare the waveforms."
    : "Load a song to preview it here.";
  drawWaveform(originalAudio, encodedAudio);
}

/**
 * Call when the user picks a song. The one before goes at once, so it cannot be sealed while the
 * new one loads. Sealing already under way stops, unless the song is being saved.
 */
function chooseEncryptSong(label: string): number {
  cancelEncryptPipeline();
  originalAudio = null;
  originalName = "";
  encodedAudio = null;
  encodedBlob = null;
  hideIntegrityReport();
  $("encrypt-file-meta").textContent = label;
  updateCapacity();
  $<HTMLButtonElement>("play-toggle").disabled = true;
  $<HTMLButtonElement>("play-encoded").disabled = true;
  void refreshPlayers("all");
  return ++encryptChoice;
}

async function loadEncryptAudio(audio: PcmAudio, label: string): Promise<void> {
  originalAudio = clonePcm(audio);
  originalName = label;
  await yieldToUi();
  playingEncoded = false;
  $("play-original").classList.add("is-active");
  $("play-encoded").classList.remove("is-active");
  $("encrypt-file-meta").textContent =
    `${label} · ${formatDuration(durationSeconds(audio))} · ${audio.channels} ch · ${audio.sampleRate} Hz`;
  setStatus("encrypt-status", "Preparing playback and waveform…");
  await refreshPlayers("all");
  updateCapacity();
}

async function handleEncryptFile(file: File): Promise<void> {
  const choice = chooseEncryptSong(file.name);
  setStatus("encrypt-status", "Decoding audio on this device…");
  try {
    await window.songsealDesktop?.protectOriginal?.(file);
    const audio = await decodeAudioFile(file);
    if (choice !== encryptChoice) return;
    await loadEncryptAudio(audio, file.name);
    if (choice !== encryptChoice) return;
    setStatus("encrypt-status", "Song ready. Add a message and password.", "ok");
  } catch (error) {
    if (choice !== encryptChoice) return;
    $("encrypt-file-meta").textContent = "No song loaded yet.";
    setStatus(
      "encrypt-status",
      error instanceof Error ? error.message : "Could not read that audio file.",
      "error",
    );
  }
}

async function saveWavFile(blob: Blob, suggestedName: string): Promise<void> {
  const result = await saveWavBlob(blob, suggestedName, window.songsealDesktop);
  if (result === "cancelled") {
    throw new DOMException("The user aborted a request.", "AbortError");
  }
}

function cancelEncryptPipeline(): void {
  encryptAbort?.abort();
}

function cancelDecryptPipeline(): void {
  decryptAbort?.abort();
}

function cancelAllCryptoWork(): void {
  cancelEncryptPipeline();
  cancelDecryptPipeline();
  inboxDecryptAbort?.abort();
  inboxDecryptAbort = null;
  terminateActiveCryptoWorker();
}

function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Songseal operation cancelled.", "AbortError");
}

async function encryptAndSave(): Promise<void> {
  // Pressing Enter in the password field gets here even while the button is disabled.
  if ($<HTMLButtonElement>("encrypt-save").disabled) return;
  if (!originalAudio) {
    setStatus("encrypt-status", "Load a song or generate a demo track first.", "error");
    return;
  }
  const message = $<HTMLTextAreaElement>("encrypt-message").value;
  const password = $<HTMLInputElement>("encrypt-password").value;
  if (!message.trim()) {
    setStatus("encrypt-status", "Enter the secret message you want to hide.", "error");
    return;
  }
  if (!password) {
    setStatus("encrypt-status", "Enter a password, generate one, or fill it from the vault.", "error");
    return;
  }

  const button = $<HTMLButtonElement>("encrypt-save");
  const cancelButton = $<HTMLButtonElement>("encrypt-cancel");
  button.disabled = true;
  cancelButton.disabled = false;
  hideIntegrityReport();
  const abort = new AbortController();
  encryptAbort = abort;
  setEncryptProgress({ stage: "derive", percent: 0 });
  setStatus("encrypt-status", "");
  const vaultSession = currentVaultLockGeneration();
  // Everything the user chose is read now, so changing it while this runs cannot redirect the song.
  const audio = originalAudio;
  const choice = encryptChoice;
  let saving = false;
  const report = (text: string, kind: "ok" | "error" | "" = "") => {
    if (choice === encryptChoice) setStatus("encrypt-status", text, kind);
    // The user has moved on to another song, so say which one this is about.
    else if (saving) setStatus("encrypt-status", `Previous song, ${suggestedName}: ${text}`, kind);
  };
  const suggestedName = suggestSealedName(originalName);
  const contactId = $<HTMLSelectElement>("encrypt-contact-fill").value || null;
  const trackOutbox = vaultUnlocked && $<HTMLInputElement>("encrypt-track-outbox").checked;
  try {
    const result = await encryptWithWorkerOrMain(
      { pcm: audio },
      message,
      password,
      {
        signal: abort.signal,
        onProgress: setEncryptProgress,
      },
    );
    assertVaultSessionActive(vaultSession);
    if (result.integrity.payloadAuthenticated !== "pass") {
      throw new EncryptVerificationError(
        "Post-encode verification failed. The output was discarded and cannot be saved.",
      );
    }
    throwIfStopped(abort.signal);
    // The verified bytes themselves are saved, played and kept in the Outbox, never a rebuilt copy.
    const sealedWav = new Blob([result.encodedWav], { type: "audio/wav" });
    encodedAudio = result.encoded;
    encodedBlob = sealedWav;
    setStatus("encrypt-status", "Writing the encoded WAV…");
    await refreshPlayers("encoded");
    assertVaultSessionActive(vaultSession);
    throwIfStopped(abort.signal);
    renderIntegrityReport(result.integrity);
    // From here the song belongs to the save dialog, and picking another one does not stop it.
    saving = true;
    cancelButton.disabled = true;
    await saveWavFile(sealedWav, suggestedName);
    let outboxPersistCommitted = true;
    let persistErrorMessage: string | undefined;
    if (trackOutbox) {
      try {
        await runVaultSessionMutation(vaultSession, async () => {
          const before = cloneMessengerState(messengerController.state);
          const meta = await messengerController.addOutboxBlob(
            sealedWav,
            suggestedName,
            contactId,
            vaultSession,
          );
          try {
            await commitUnlockedVaultToDisk();
          } catch (error) {
            // Otherwise the Outbox would show a song that the saved vault does not have.
            if (shouldRevertMemoryAfterMutationFailure(error)) {
              runRollbackIfVaultSessionMatches(vaultSession, () => messengerController.replaceState(before));
              await deleteMessengerBlob("outbox", meta.id).catch(() => {});
            }
            throw error;
          }
        });
        renderMessengerPanels(messengerUiDeps());
      } catch (persistError) {
        outboxPersistCommitted = false;
        persistErrorMessage = formatPersistenceFailure(persistError);
      }
    }
    const finalStatus = encryptSaveStatusAfterOutboxPersist({
      trackOutbox,
      outboxPersistCommitted,
      persistErrorMessage,
    });
    report(finalStatus.message, finalStatus.kind);
    if (!outboxPersistCommitted) {
      return;
    }
  } catch (error) {
    if (originalAudio === audio) {
      encodedAudio = null;
      encodedBlob = null;
      hideIntegrityReport();
      await refreshPlayers("encoded");
    }
    if (isCancelled(error)) {
      report("Encryption cancelled.");
    } else if (error instanceof EncryptVerificationError) {
      report(error.message, "error");
    } else {
      report(
        error instanceof Error ? error.message : "Could not encrypt this song.",
        "error",
      );
    }
  } finally {
    setEncryptProgress(null);
    button.disabled = false;
    cancelButton.disabled = true;
    encryptAbort = null;
  }
}

/** The message shown belongs to one song and one password, so it goes when either changes. */
function forgetRecoveredMessage(): void {
  cancelDecryptPipeline();
  $("decrypt-result").classList.add("hidden");
  $("decrypt-message").textContent = "";
}

function fillDecryptPassword(password: string): void {
  forgetRecoveredMessage();
  $<HTMLInputElement>("decrypt-password").value = password;
}

async function handleDecryptFile(file: File): Promise<void> {
  const choice = ++decryptChoice;
  forgetRecoveredMessage();
  decryptFile = null;
  $("decrypt-file-meta").textContent = file.name;
  setStatus("decrypt-status", "Reading the WAV on this device…");
  try {
    const audio = await decodeEncodedWav(file);
    if (choice !== decryptChoice) return;
    decryptFile = file;
    $("decrypt-file-meta").textContent =
      `${file.name} · ${formatDuration(durationSeconds(audio))} · ${audio.sampleRate} Hz`;
    setStatus("decrypt-status", "WAV loaded. Enter the password and decrypt.", "ok");
  } catch (error) {
    if (choice !== decryptChoice) return;
    $("decrypt-file-meta").textContent = "No WAV loaded yet.";
    setStatus(
      "decrypt-status",
      error instanceof Error ? error.message : "Could not read that WAV file.",
      "error",
    );
  }
}

async function decryptCurrent(): Promise<void> {
  if ($<HTMLButtonElement>("decrypt-run").disabled) return;
  forgetRecoveredMessage();
  const file = decryptFile;
  if (!file) {
    setStatus("decrypt-status", "Upload the encoded WAV file first.", "error");
    return;
  }
  const password = $<HTMLInputElement>("decrypt-password").value;
  if (!password) {
    setStatus("decrypt-status", "Enter the password for this song.", "error");
    return;
  }
  const button = $<HTMLButtonElement>("decrypt-run");
  button.disabled = true;
  setStatus("decrypt-status", "Checking the hidden payload and decrypting…");
  const vaultSession = currentVaultLockGeneration();
  const abort = new AbortController();
  decryptAbort = abort;
  const contactId = $<HTMLSelectElement>("decrypt-contact-fill").value || null;
  try {
    const message = await decryptWithWorkerOrMain(file, password, { signal: abort.signal });
    throwIfStopped(abort.signal);
    assertVaultSessionActive(vaultSession);
    $("decrypt-message").textContent = message;
    $("decrypt-result").classList.remove("hidden");
    if (vaultUnlocked && messengerController.state.settings.saveMessageHistory) {
      try {
        const historyId = createEntryId();
        await runVaultSessionMutation(vaultSession, async () => {
          messengerController.addHistoryItem({
            id: historyId,
            body: message,
            contactId: contactId || null,
            sourceFilename: file.name,
            recoveredAt: Date.now(),
            inboxItemId: null,
          });
          try {
            await commitUnlockedVaultToDisk();
          } catch (error) {
            // Otherwise the next save would store a message the user was told is not saved.
            if (shouldRevertMemoryAfterMutationFailure(error)) {
              runRollbackIfVaultSessionMatches(vaultSession, () => messengerController.deleteHistoryItem(historyId));
            }
            throw error;
          }
        });
        renderMessengerPanels(messengerUiDeps());
      } catch (persistError) {
        if (!abort.signal.aborted) setStatus(
          "decrypt-status",
          `Message recovered, but history could not be saved: ${formatPersistenceFailure(persistError)}`,
          "error",
        );
        return;
      }
    }
    if (!abort.signal.aborted) setStatus("decrypt-status", "Message recovered.", "ok");
  } catch (error) {
    if (isCancelled(error)) {
      if (file === decryptFile) setStatus("decrypt-status", "Decryption stopped. Press Decrypt to try again.");
      return;
    }
    if (error instanceof StegoError && error.code === "NO_PAYLOAD") {
      setStatus("decrypt-status", "This file does not contain a Songseal message.", "error");
    } else if (error instanceof StegoError && error.code === "AUTH_FAILED") {
      setStatus(
        "decrypt-status",
        "Could not decrypt this file. The password may be wrong, or the audio may have been changed or re-compressed.",
        "error",
      );
    } else {
      setStatus(
        "decrypt-status",
        error instanceof Error ? error.message : "Could not decrypt this file.",
        "error",
      );
    }
  } finally {
    decryptAbort = null;
    button.disabled = false;
  }
}

function currentPasswordOptions(): PasswordOptions {
  return {
    length: Number($<HTMLInputElement>("pw-length").value),
    uppercase: $<HTMLInputElement>("pw-upper").checked,
    lowercase: $<HTMLInputElement>("pw-lower").checked,
    digits: $<HTMLInputElement>("pw-digits").checked,
    symbols: $<HTMLInputElement>("pw-symbols").checked,
    avoidAmbiguous: $<HTMLInputElement>("pw-ambiguous").checked,
  };
}

function currentPassphraseOptions(): PassphraseOptions {
  return {
    words: Number($<HTMLInputElement>("pp-words").value),
    separator: $<HTMLInputElement>("pp-separator").value || "-",
    capitalize: $<HTMLInputElement>("pp-capitalize").checked,
    includeNumber: $<HTMLInputElement>("pp-number").checked,
  };
}

function renderStrength(bits: number): void {
  const strength = strengthFromBits(bits);
  $("strength-fill").style.width = `${Math.min(100, (strength.score / 4) * 100)}%`;
  $("strength-label").textContent = `${strength.label} · ${bits.toFixed(1)} bits of entropy`;
  document.querySelector(".strength-bar")?.setAttribute("data-score", String(strength.score));
}

function renderQr(text: string): void {
  const canvas = $<HTMLCanvasElement>("qr-canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!text) return;
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const modules = qr.getModuleCount();
  const margin = 2;
  const scale = Math.floor(canvas.width / (modules + margin * 2));
  const offset = Math.floor((canvas.width - modules * scale) / 2);
  ctx.fillStyle = "#111111";
  for (let row = 0; row < modules; row++) {
    for (let col = 0; col < modules; col++) {
      if (qr.isDark(row, col)) {
        ctx.fillRect(offset + col * scale, offset + row * scale, scale, scale);
      }
    }
  }
}

function setGeneratedSecret(secret: string, bits: number): void {
  generatedSecret = secret;
  $("generated-secret").textContent = secret;
  $("pass-secret").textContent = secret;
  renderStrength(bits);
  renderQr(secret);
}

function generateCreatorSecret(): void {
  try {
    if (creatorMode === "password") {
      const options = currentPasswordOptions();
      setGeneratedSecret(generatePassword(options), passwordEntropyBits(options));
    } else {
      const options = currentPassphraseOptions();
      setGeneratedSecret(generatePassphrase(options), passphraseEntropyBits(options));
    }
  } catch (error) {
    setStatus(
      "encrypt-status",
      error instanceof Error ? error.message : "Could not generate a secret.",
      "error",
    );
    $("generated-secret").textContent =
      error instanceof Error ? error.message : "Could not generate a secret.";
  }
}

function fillVaultSelects(): void {
  for (const id of ["encrypt-vault-fill", "decrypt-vault-fill"]) {
    const select = $<HTMLSelectElement>(id);
    select.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = vaultUnlocked ? "Choose a saved password" : "Unlock vault to fill";
    select.append(placeholder);
    select.disabled = !vaultUnlocked;
    if (vaultUnlocked) {
      for (const entry of vaultEntries) {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = entry.label;
        select.append(option);
      }
    }
  }
}

function renderVaultList(): void {
  const list = $("vault-list");
  const empty = $("vault-empty");
  list.replaceChildren();
  if (!vaultUnlocked) {
    empty.classList.remove("hidden");
    empty.textContent = "Unlock the vault to see saved entries.";
    return;
  }
  if (vaultEntries.length === 0) {
    empty.classList.remove("hidden");
    empty.textContent = "No passwords saved yet.";
    return;
  }
  empty.classList.add("hidden");
  for (const entry of vaultEntries) {
    const item = document.createElement("li");
    item.className = "vault-item";
    const title = document.createElement("h3");
    title.textContent = entry.label;
    const note = document.createElement("p");
    note.textContent = entry.note || "No note";
    const actions = document.createElement("div");
    actions.className = "row-actions wrap";

    const copy = document.createElement("button");
    copy.className = "btn ghost";
    copy.type = "button";
    copy.textContent = "Copy";
    copy.addEventListener("click", () => void copyText(entry.password, "vault-status"));

    const fillEncrypt = document.createElement("button");
    fillEncrypt.className = "btn ghost";
    fillEncrypt.type = "button";
    fillEncrypt.textContent = "Fill Encrypt";
    fillEncrypt.addEventListener("click", () => {
      $<HTMLInputElement>("encrypt-password").value = entry.password;
      switchTab("encrypt");
    });

    const fillDecrypt = document.createElement("button");
    fillDecrypt.className = "btn ghost";
    fillDecrypt.type = "button";
    fillDecrypt.textContent = "Fill Decrypt";
    fillDecrypt.addEventListener("click", () => {
      fillDecryptPassword(entry.password);
      switchTab("decrypt");
    });

    const card = document.createElement("button");
    card.className = "btn ghost";
    card.type = "button";
    card.textContent = "Pass card";
    card.addEventListener("click", () => {
      setGeneratedSecret(entry.password, estimatePasswordStrength(entry.password).bits);
      switchTab("passwords");
    });

    const remove = document.createElement("button");
    remove.className = "btn ghost";
    remove.type = "button";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => {
      void deleteVaultEntry(entry.id);
    });

    actions.append(copy, fillEncrypt, fillDecrypt, card, remove);
    item.append(title, note, actions);
    list.append(item);
  }
}

function vaultCommitPayload() {
  return {
    masterPassphrase: vaultMaster,
    entries: vaultEntries,
    messenger: messengerController.state,
  };
}

async function commitUnlockedVaultToDisk(options?: VaultCommitOptions): Promise<void> {
  if (!vaultUnlocked) {
    throw new VaultPersistNotCommittedError("Vault is locked; changes were not saved to disk.");
  }
  await commitVaultPayloadToDisk(vaultCommitPayload(), options);
}

function unlockedStatus(check?: MessengerAudioCheck): string {
  const notes = ["Vault unlocked. Entries stay encrypted on disk."];
  if (check && !check.checked) {
    notes.push("The audio of your inbox and outbox songs could not be checked. Nothing was changed.");
  }
  if (check && check.newlySetAside > 0) {
    notes.push(
      `${check.newlySetAside} song(s) on this device were not listed in your vault. They are kept under Song storage.`,
    );
  }
  if (check && check.missingAudio > 0) {
    notes.push(`${check.missingAudio} inbox or outbox song(s) have no audio on this device.`);
  }
  return notes.join(" ");
}

async function unlockOrCreate(create: boolean): Promise<void> {
  const master = $<HTMLInputElement>("vault-master").value;
  if (!master) {
    setStatus("vault-status", "Enter a master passphrase.", "error");
    return;
  }
  setStatus("vault-status", create ? "Creating encrypted vault…" : "Unlocking vault…");
  const lifecycle = beginVaultLifecycle();
  const claim = nextVaultClaim();
  let audioCheck: MessengerAudioCheck | undefined;
  let masterPassphrase = master;
  try {
    await claimVaultForThisWindow();
    if (create) {
      vaultEntries = [];
      messengerController.replaceState(defaultMessengerState());
      await createNewVaultOnDevice(master, messengerController.state, lifecycle);
      vaultExists = true;
    } else {
      ({ audioCheck, masterPassphrase } = await unlockExistingVaultFromDisk(master, lifecycle, (snapshot) => {
        vaultEntries = snapshot.entries;
        messengerController.replaceState(snapshot.messenger);
      }));
      vaultExists = true;
    }
    assertVaultLifecycleUiTransition(lifecycle);
    vaultUnlocked = true;
    vaultMaster = masterPassphrase;
    $<HTMLInputElement>("vault-master").value = "";
    $("vault-locked").classList.add("hidden");
    $("vault-unlocked").classList.remove("hidden");
    fillVaultSelects();
    renderVaultList();
    renderMessengerPanels(messengerUiDeps());
    startVaultLockWatch();
    setStatus("vault-status", unlockedStatus(audioCheck), "ok");
  } catch (error) {
    setStatus(
      "vault-status",
      error instanceof Error ? error.message : "Could not open the vault.",
      "error",
    );
    if (!vaultUnlocked) void releaseVaultClaim(claim);
  }
}

function updateVaultLockUi(): void {
  const countdown = $("vault-lock-countdown");
  if (!vaultUnlocked) {
    countdown.textContent = "";
    return;
  }
  const remaining = vaultLockTimer.remainingMs();
  countdown.textContent =
    readVaultLockTimeoutMs() > 0
      ? formatLockCountdown(remaining) || "Activity resets auto-lock"
      : "Auto-lock disabled";
}

function startVaultLockWatch(): void {
  vaultLockTimer.setTimeoutMs(readVaultLockTimeoutMs());
  vaultLockTimer.bump();
  if (lockCountdownTimer) clearInterval(lockCountdownTimer);
  lockCountdownTimer = setInterval(updateVaultLockUi, 1000);
  updateVaultLockUi();
}

function stopVaultLockWatch(): void {
  vaultLockTimer.stop();
  if (lockCountdownTimer) {
    clearInterval(lockCountdownTimer);
    lockCountdownTimer = null;
  }
  $("vault-lock-countdown").textContent = "";
}

function bumpVaultActivity(): void {
  if (vaultUnlocked) {
    vaultLockTimer.bump();
    updateVaultLockUi();
  }
}

function lockVault(fromAutoLock = false): void {
  bumpVaultLockGeneration();
  cancelAllCryptoWork();
  stopVaultLockWatch();
  vaultUnlocked = false;
  vaultMaster = "";
  void releaseVaultClaim();
  clearVaultEntries(vaultEntries);
  clearMessengerMemory(messengerController.state);
  clearMessengerUiOnLock();
  generatedSecret = "";
  clearSensitiveUi(querySensitiveUiElements(document));
  $("vault-locked").classList.remove("hidden");
  $("vault-unlocked").classList.add("hidden");
  $<HTMLInputElement>("vault-master").value = "";
  fillVaultSelects();
  renderVaultList();
  renderMessengerPanels(messengerUiDeps());
  const lockMessage = fromAutoLock ? "Vault locked after inactivity." : "Vault locked.";
  setStatus("vault-status", lockMessage);
  if (fromAutoLock) {
    const announce = document.getElementById("vault-lock-announce");
    if (announce) announce.textContent = lockMessage;
  }
}

async function deleteVaultEntry(id: string): Promise<void> {
  const vaultSession = currentVaultLockGeneration();
  try {
    await runVaultSessionMutation(vaultSession, async () => {
      const previous = vaultEntries;
      vaultEntries = vaultEntries.filter((entry) => entry.id !== id);
      try {
        await commitUnlockedVaultToDisk({ addsNothing: true });
      } catch (error) {
        if (shouldRevertMemoryAfterMutationFailure(error)) {
          runRollbackIfVaultSessionMatches(vaultSession, () => {
            vaultEntries = previous;
          });
        }
        throw error;
      }
    });
  } catch (error) {
    setStatus(
      "vault-status",
      formatPersistenceFailure(error, "Could not delete that vault entry."),
      "error",
    );
    return;
  }
  fillVaultSelects();
  renderVaultList();
  setStatus("vault-status", "Vault entry removed.", "ok");
}

async function exportVault(): Promise<void> {
  const blob = await loadVaultBlob();
  if (!blob) {
    setStatus("vault-status", "Nothing to export yet.", "error");
    return;
  }
  const file = new Blob([serializeVaultBackup(blob)], { type: "application/json" });
  // Only a vault from an earlier version can be this large. The file is still worth having.
  const tooLarge =
    file.size > MAX_VAULT_BACKUP_IMPORT_BYTES
      ? `This backup is too large to import again (maximum ${formatStorage(MAX_VAULT_BACKUP_IMPORT_BYTES)}), so do not rely on it. Delete old messages from your history, then export again.`
      : null;
  const fileName = "songseal-vault-backup.json";
  if (isCapacitorNativePlatform()) {
    try {
      const result = await saveVaultBackupViaCapacitor(file, fileName);
      if (result === "saved" && tooLarge) setStatus("vault-status", tooLarge, "error");
      else if (result === "saved") setStatus("vault-status", "Encrypted vault backup shared. It does not include inbox or outbox audio.", "ok");
      else setStatus("vault-status", "Sharing was cancelled, so the backup may not have been saved.");
    } catch {
      setStatus("vault-status", "Could not export the backup.", "error");
    }
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
  if (tooLarge) setStatus("vault-status", tooLarge, "error");
  else setStatus("vault-status", "Encrypted vault backup downloaded. It does not include inbox or outbox audio.", "ok");
}

function confirmVaultReplace(loss: VaultRestoreLoss): boolean {
  if (loss.songs === 0 && loss.records === 0 && loss.changed === 0) return true;
  const warnings = ["This backup replaces your current vault."];
  if (loss.records > 0) {
    warnings.push(
      `It is missing ${loss.records} saved password, contact, history or mailbox item(s). Those will be permanently deleted.`,
    );
  }
  if (loss.songs > 0) {
    warnings.push(
      `It does not list ${loss.songs} of your inbox or outbox song(s). Their audio is kept, and you can put them back under Song storage.`,
    );
  }
  if (loss.changed > 0) {
    warnings.push(
      `${loss.changed} item(s) are different in the backup, such as a changed contact password. Your current versions will be lost.`,
    );
  }
  return window.confirm(`${warnings.join(" ")} Replace the vault?`);
}

async function importVault(file: File): Promise<void> {
  try {
    const result = await runVaultOperationExclusive(async () => {
      // Begun only when its turn comes: it must not stop an earlier import that is already saved.
      if (!vaultUnlocked) throw new Error("The vault was locked before the backup was imported. Your vault is unchanged.");
      const lifecycle = beginVaultLifecycle();
      const master = vaultMaster;
      assertVaultBackupImportSize(file.size);
      const parsed = JSON.parse(await file.text()) as VaultBlob;
      const outcome = await restoreVaultBackupFromFileCore({
        masterPassphrase: master,
        backupJson: parsed,
        fileSizeBytes: file.size,
        lifecycle,
        readMemory: () => ({
          entries: vaultEntries,
          messenger: messengerController.state,
        }),
        applyMemory: (snapshot) => {
          vaultEntries = snapshot.entries;
          messengerController.replaceState(snapshot.messenger);
        },
        confirmReplace: confirmVaultReplace,
      });
      assertVaultLifecycleUiTransition(lifecycle);
      // Work begun with the vault before must not be recorded in this one.
      if (outcome.restored) bumpVaultLockGeneration();
      return outcome;
    });
    if (!result.restored) {
      setStatus("vault-status", "Import cancelled. Your vault is unchanged.");
      return;
    }
    vaultExists = true;
    forgetInboxMessage(messengerUiDeps());
    fillVaultSelects();
    renderVaultList();
    renderMessengerPanels(messengerUiDeps());
    const missing = result.songsWithoutAudio;
    setStatus(
      "vault-status",
      missing > 0
        ? `Encrypted backup imported. ${missing} inbox or outbox song(s) have no audio on this device, because backups do not include it.`
        : "Encrypted backup imported and unlocked.",
      "ok",
    );
  } catch (error) {
    setStatus(
      "vault-status",
      error instanceof Error ? error.message : "Could not import that backup.",
      "error",
    );
  }
}

function bindDropzone(zoneId: string, inputId: string, onFile: (file: File) => void): void {
  const zone = $(zoneId);
  const input = $<HTMLInputElement>(inputId);
  zone.addEventListener("dragover", (event) => {
    event.preventDefault();
  });
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file) onFile(file);
  });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) onFile(file);
  });
}

function togglePassword(inputId: string, buttonId: string): void {
  const input = $<HTMLInputElement>(inputId);
  const button = $<HTMLButtonElement>(buttonId);
  const hidden = input.type === "password";
  input.type = hidden ? "text" : "password";
  syncPasswordToggleButton(input, button);
}

async function copyText(text: string, statusId: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    setStatus(statusId, "Copied to the clipboard.", "ok");
  } catch {
    setStatus(statusId, "Could not copy. Select the text and copy it yourself.", "error");
  }
}

function bindUi(): void {
  const tablist = document.querySelector('[role="tablist"]');
  tablist?.addEventListener("keydown", (event) => {
    handleTabListKeydown(event as KeyboardEvent, activeTab, switchTab);
  });

  tabs.forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tab as TabId));
  });

  syncPasswordToggleButton(
    $<HTMLInputElement>("encrypt-password"),
    $<HTMLButtonElement>("toggle-encrypt-password"),
  );
  syncPasswordToggleButton(
    $<HTMLInputElement>("decrypt-password"),
    $<HTMLButtonElement>("toggle-decrypt-password"),
  );

  bindDropzone("encrypt-drop", "encrypt-file", (file) => {
    void handleEncryptFile(file);
  });
  bindDropzone("decrypt-drop", "decrypt-file", (file) => {
    void handleDecryptFile(file);
  });

  $("generate-demo").addEventListener("click", () => {
    const choice = chooseEncryptSong("Demo track");
    void loadEncryptAudio(synthesizeDemoTrack(), "Demo track").then(() => {
      if (choice === encryptChoice) setStatus("encrypt-status", "Demo track generated locally.", "ok");
    });
  });
  $("encrypt-message").addEventListener("input", updateCapacity);
  $("encrypt-save").addEventListener("click", () => {
    void encryptAndSave();
  });
  $("encrypt-cancel").addEventListener("click", () => {
    cancelEncryptPipeline();
  });
  $("encrypt-password-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void encryptAndSave();
  });
  $("decrypt-run").addEventListener("click", () => {
    void decryptCurrent();
  });
  $("decrypt-password").addEventListener("input", forgetRecoveredMessage);
  $("decrypt-password-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void decryptCurrent();
  });
  $("vault-locked").addEventListener("submit", (event) => {
    event.preventDefault();
    void unlockOrCreate(false);
  });
  $("toggle-encrypt-password").addEventListener("click", () => {
    togglePassword("encrypt-password", "toggle-encrypt-password");
  });
  $("toggle-decrypt-password").addEventListener("click", () => {
    togglePassword("decrypt-password", "toggle-decrypt-password");
  });

  $("encrypt-generate-password").addEventListener("click", () => {
    const options: PasswordOptions = {
      length: 20,
      uppercase: true,
      lowercase: true,
      digits: true,
      symbols: true,
      avoidAmbiguous: true,
    };
    const secret = generatePassword(options);
    $<HTMLInputElement>("encrypt-password").value = secret;
    setGeneratedSecret(secret, passwordEntropyBits(options));
    setStatus("encrypt-status", "Generated a strong password on this device.", "ok");
  });
  $("encrypt-generate-passphrase").addEventListener("click", () => {
    const options: PassphraseOptions = {
      words: 6,
      separator: "-",
      capitalize: false,
      includeNumber: true,
    };
    const secret = generatePassphrase(options);
    $<HTMLInputElement>("encrypt-password").value = secret;
    setGeneratedSecret(secret, passphraseEntropyBits(options));
    setStatus("encrypt-status", "Generated a Diceware-style passphrase on this device.", "ok");
  });

  $("play-original").addEventListener("click", () => {
    playingEncoded = false;
    $("play-original").classList.add("is-active");
    $("play-encoded").classList.remove("is-active");
    void refreshPlayers("none");
  });
  $("play-encoded").addEventListener("click", () => {
    if (!encodedAudio) return;
    playingEncoded = true;
    $("play-encoded").classList.add("is-active");
    $("play-original").classList.remove("is-active");
    void refreshPlayers("none");
  });
  const playToggle = $<HTMLButtonElement>("play-toggle");
  const syncPlayToggle = (playing: boolean) => {
    playToggle.textContent = playing ? "Pause" : "Play";
    playToggle.setAttribute("aria-label", playing ? "Pause audio" : "Play audio");
  };
  playToggle.addEventListener("click", () => {
    const player = $<HTMLAudioElement>("audio-player");
    if (player.paused) {
      void player.play();
      syncPlayToggle(true);
    } else {
      player.pause();
      syncPlayToggle(false);
    }
  });
  $<HTMLAudioElement>("audio-player").addEventListener("ended", () => {
    syncPlayToggle(false);
  });

  $("copy-message").addEventListener("click", () => {
    void copyText($("decrypt-message").textContent ?? "", "decrypt-status");
  });

  $("vault-create").addEventListener("click", () => {
    void unlockOrCreate(true);
  });
  $("vault-lock").addEventListener("click", () => lockVault(false));
  $<HTMLSelectElement>("vault-lock-timeout").addEventListener("change", (event) => {
    const select = event.target as HTMLSelectElement;
    const value = Number(select.value) as VaultLockTimeoutMs;
    try {
      writeVaultLockTimeoutMs(value);
      if (vaultUnlocked) startVaultLockWatch();
    } catch (error) {
      const message =
        error instanceof LocalPreferenceStorageError
          ? error.message
          : "Could not save auto-lock preference.";
      setStatus("vault-status", message, "error");
      select.value = String(readVaultLockTimeoutMs());
    }
  });
  $<HTMLInputElement>("vault-lock-hidden").addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    try {
      writeVaultLockOnHidden(input.checked);
    } catch (error) {
      const message =
        error instanceof LocalPreferenceStorageError
          ? error.message
          : "Could not save auto-lock preference.";
      setStatus("vault-status", message, "error");
      input.checked = readVaultLockOnHidden();
    }
  });
  document.addEventListener("pointerdown", bumpVaultActivity);
  document.addEventListener("keydown", bumpVaultActivity);
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "hidden" &&
      vaultUnlocked &&
      readVaultLockOnHidden()
    ) {
      lockVault(true);
    }
  });
  $("vault-export").addEventListener("click", () => {
    void exportVault();
  });
  $<HTMLInputElement>("vault-import").addEventListener("change", () => {
    const file = $<HTMLInputElement>("vault-import").files?.[0];
    // Clear the choice so the same file can be picked again after cancelling.
    $<HTMLInputElement>("vault-import").value = "";
    if (file) void importVault(file);
  });
  $("vault-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!vaultUnlocked) return;
    const label = $<HTMLInputElement>("vault-label").value.trim();
    const password = $<HTMLInputElement>("vault-password").value;
    const note = $<HTMLInputElement>("vault-note").value.trim();
    if (!label || !password) {
      setStatus("vault-status", "A label and password are required.", "error");
      return;
    }
    const vaultSession = currentVaultLockGeneration();
    const entry = { id: createEntryId(), label, password, note, createdAt: Date.now() };
    void (async () => {
      try {
        await runVaultSessionMutation(vaultSession, async () => {
          const previous = vaultEntries;
          vaultEntries = [...vaultEntries, entry];
          try {
            await commitUnlockedVaultToDisk();
          } catch (error) {
            if (shouldRevertMemoryAfterMutationFailure(error)) {
              runRollbackIfVaultSessionMatches(vaultSession, () => {
                vaultEntries = previous;
              });
            }
            throw error;
          }
        });
        $<HTMLInputElement>("vault-label").value = "";
        $<HTMLInputElement>("vault-password").value = "";
        $<HTMLInputElement>("vault-note").value = "";
        fillVaultSelects();
        renderVaultList();
        bumpVaultActivity();
        setStatus("vault-status", "Password saved in the encrypted vault.", "ok");
      } catch (error) {
        fillVaultSelects();
        renderVaultList();
        setStatus(
          "vault-status",
          formatPersistenceFailure(error, "Could not save password to the vault."),
          "error",
        );
      }
    })();
  });

  for (const id of ["encrypt-vault-fill", "decrypt-vault-fill"]) {
    $<HTMLSelectElement>(id).addEventListener("change", (event) => {
      const entry = vaultEntries.find((item) => item.id === (event.target as HTMLSelectElement).value);
      if (!entry) return;
      if (id === "encrypt-vault-fill") {
        $<HTMLInputElement>("encrypt-password").value = entry.password;
      } else {
        fillDecryptPassword(entry.password);
      }
    });
  }

  $("mode-password").addEventListener("click", () => {
    creatorMode = "password";
    $("mode-password").classList.add("is-active");
    $("mode-passphrase").classList.remove("is-active");
    $("password-options").classList.remove("hidden");
    $("passphrase-options").classList.add("hidden");
  });
  $("mode-passphrase").addEventListener("click", () => {
    creatorMode = "passphrase";
    $("mode-passphrase").classList.add("is-active");
    $("mode-password").classList.remove("is-active");
    $("passphrase-options").classList.remove("hidden");
    $("password-options").classList.add("hidden");
  });
  $("pw-length").addEventListener("input", () => {
    $("pw-length-value").textContent = $<HTMLInputElement>("pw-length").value;
  });
  $("pp-words").addEventListener("input", () => {
    $("pp-words-value").textContent = $<HTMLInputElement>("pp-words").value;
  });
  $("generate-secret").addEventListener("click", generateCreatorSecret);
  $("copy-secret").addEventListener("click", () => {
    if (generatedSecret) void copyText(generatedSecret, "creator-status");
  });
  $("use-on-encrypt").addEventListener("click", () => {
    if (!generatedSecret) generateCreatorSecret();
    $<HTMLInputElement>("encrypt-password").value = generatedSecret;
    switchTab("encrypt");
  });
  $("save-generated-vault").addEventListener("click", () => {
    if (!generatedSecret) generateCreatorSecret();
    if (!vaultUnlocked) {
      switchTab("vault");
      setStatus("vault-status", "Unlock or create the vault, then save this password.", "error");
      return;
    }
    $<HTMLInputElement>("vault-password").value = generatedSecret;
    switchTab("vault");
  });
  $("show-pass-card").addEventListener("click", () => {
    if (!generatedSecret) generateCreatorSecret();
    $("pass-card").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  // Phone web views have no print support.
  $("print-pass-card").classList.toggle("hidden", isCapacitorNativePlatform());
  $("print-pass-card").addEventListener("click", () => {
    if (!generatedSecret) generateCreatorSecret();
    window.print();
  });
}

async function init(): Promise<void> {
  preferSongsealWorker(() => new SongsealWorker());
  void removeOldExports();
  bindUi();
  bindMessengerUi(messengerUiDeps());
  mountFirstRunGuide();
  updateTabListA11y(activeTab);
  drawWaveform(null, null);
  fillVaultSelects();
  renderVaultList();
  const timeoutSelect = $<HTMLSelectElement>("vault-lock-timeout");
  const storedTimeout = readVaultLockTimeoutMs();
  for (const option of timeoutSelect.options) {
    option.selected = Number(option.value) === storedTimeout;
  }
  $<HTMLInputElement>("vault-lock-hidden").checked = readVaultLockOnHidden();
  try {
    vaultExists = Boolean(await loadVaultBlob());
    $("vault-master-label").textContent = vaultExists
      ? "Master passphrase"
      : "Create a master passphrase";
  } catch {
    vaultExists = false;
  }
}

function dismissBootSplash(): void {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  splash.classList.add("is-hidden");
  splash.addEventListener(
    "transitionend",
    () => {
      splash.remove();
    },
    { once: true },
  );
}

void init().then(dismissBootSplash);
