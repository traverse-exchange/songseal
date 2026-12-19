/** DOM ids and selectors for fields that may hold passwords or decrypted secrets. */
export interface SensitiveUiSnapshot {
  encryptMessage: string;
  encryptPassword: string;
  decryptPassword: string;
  decryptMessage: string;
  vaultPassword: string;
  vaultLabel: string;
  vaultNote: string;
  generatedSecret: string;
  passSecret: string;
  decryptResultVisible: boolean;
}

export type SensitiveUiElements = {
  encryptMessage: HTMLTextAreaElement | null;
  encryptPassword: HTMLInputElement | null;
  decryptPassword: HTMLInputElement | null;
  decryptMessage: HTMLElement | null;
  decryptResult: HTMLElement | null;
  vaultPassword: HTMLInputElement | null;
  vaultLabel: HTMLInputElement | null;
  vaultNote: HTMLInputElement | null;
  generatedSecret: HTMLElement | null;
  passSecret: HTMLElement | null;
  passCardCanvas: HTMLCanvasElement | null;
};

export function querySensitiveUiElements(root: ParentNode): SensitiveUiElements {
  const q = <T extends Element>(id: string) => root.querySelector(`#${id}`) as T | null;
  return {
    encryptMessage: q<HTMLTextAreaElement>("encrypt-message"),
    encryptPassword: q<HTMLInputElement>("encrypt-password"),
    decryptPassword: q<HTMLInputElement>("decrypt-password"),
    decryptMessage: q<HTMLElement>("decrypt-message"),
    decryptResult: q<HTMLElement>("decrypt-result"),
    vaultPassword: q<HTMLInputElement>("vault-password"),
    vaultLabel: q<HTMLInputElement>("vault-label"),
    vaultNote: q<HTMLInputElement>("vault-note"),
    generatedSecret: q<HTMLElement>("generated-secret"),
    passSecret: q<HTMLElement>("pass-secret"),
    passCardCanvas: q<HTMLCanvasElement>("qr-canvas"),
  };
}

export function readSensitiveUiSnapshot(elements: SensitiveUiElements): SensitiveUiSnapshot {
  return {
    encryptMessage: elements.encryptMessage?.value ?? "",
    encryptPassword: elements.encryptPassword?.value ?? "",
    decryptPassword: elements.decryptPassword?.value ?? "",
    decryptMessage: elements.decryptMessage?.textContent ?? "",
    vaultPassword: elements.vaultPassword?.value ?? "",
    vaultLabel: elements.vaultLabel?.value ?? "",
    vaultNote: elements.vaultNote?.value ?? "",
    generatedSecret: elements.generatedSecret?.textContent ?? "",
    passSecret: elements.passSecret?.textContent ?? "",
    decryptResultVisible: !elements.decryptResult?.classList.contains("hidden"),
  };
}

/** Clear secret-bearing inputs and displays across Encrypt, Decrypt, Vault, and Password Creator. */
export function clearSensitiveUi(elements: SensitiveUiElements): void {
  if (elements.encryptMessage) elements.encryptMessage.value = "";
  if (elements.encryptPassword) {
    elements.encryptPassword.value = "";
    elements.encryptPassword.type = "password";
  }
  if (elements.decryptPassword) {
    elements.decryptPassword.value = "";
    elements.decryptPassword.type = "password";
  }
  if (elements.decryptMessage) elements.decryptMessage.textContent = "";
  elements.decryptResult?.classList.add("hidden");

  if (elements.vaultPassword) elements.vaultPassword.value = "";
  if (elements.vaultLabel) elements.vaultLabel.value = "";
  if (elements.vaultNote) elements.vaultNote.value = "";

  if (elements.generatedSecret) elements.generatedSecret.textContent = "";
  if (elements.passSecret) elements.passSecret.textContent = "";
  if (elements.passCardCanvas) {
    const ctx = elements.passCardCanvas.getContext("2d");
    ctx?.clearRect(0, 0, elements.passCardCanvas.width, elements.passCardCanvas.height);
  }

  for (const selectId of ["encrypt-vault-fill", "decrypt-vault-fill"]) {
    const select = elements.encryptMessage?.ownerDocument.querySelector(
      `#${selectId}`,
    ) as HTMLSelectElement | null;
    if (select) select.value = "";
  }
}