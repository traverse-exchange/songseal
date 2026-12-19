/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearSensitiveUi,
  querySensitiveUiElements,
  readSensitiveUiSnapshot,
} from "../src/lib/ui-secrets";

function mountSensitiveUiFixture(): void {
  document.body.innerHTML = `
    <textarea id="encrypt-message"></textarea>
    <input id="encrypt-password" type="password" />
    <input id="decrypt-password" type="password" />
    <div id="decrypt-result" class="hidden"><pre id="decrypt-message"></pre></div>
    <input id="vault-password" />
    <input id="vault-label" />
    <input id="vault-note" />
    <p id="generated-secret"></p>
    <p id="pass-secret"></p>
    <canvas id="qr-canvas" width="240" height="240"></canvas>
    <select id="encrypt-vault-fill"></select>
    <select id="decrypt-vault-fill"></select>
  `;
}

describe("clearSensitiveUi on vault lock", () => {
  beforeEach(() => {
    mountSensitiveUiFixture();
  });

  it("clears encrypt, decrypt, password creator, and vault form secrets", () => {
    const elements = querySensitiveUiElements(document);
    if (elements.encryptMessage) elements.encryptMessage.value = "top secret msg";
    if (elements.encryptPassword) elements.encryptPassword.value = "enc-pass";
    if (elements.decryptPassword) elements.decryptPassword.value = "dec-pass";
    if (elements.decryptMessage) elements.decryptMessage.textContent = "revealed";
    elements.decryptResult?.classList.remove("hidden");
    if (elements.vaultPassword) elements.vaultPassword.value = "vault-entry";
    if (elements.vaultLabel) elements.vaultLabel.value = "Label";
    if (elements.generatedSecret) elements.generatedSecret.textContent = "gen-secret";
    if (elements.passSecret) elements.passSecret.textContent = "card-secret";

    const before = readSensitiveUiSnapshot(elements);
    expect(before.encryptMessage).toBe("top secret msg");
    expect(before.decryptMessage).toBe("revealed");

    clearSensitiveUi(elements);
    const after = readSensitiveUiSnapshot(elements);
    expect(after.encryptMessage).toBe("");
    expect(after.encryptPassword).toBe("");
    expect(after.decryptPassword).toBe("");
    expect(after.decryptMessage).toBe("");
    expect(after.vaultPassword).toBe("");
    expect(after.generatedSecret).toBe("");
    expect(after.passSecret).toBe("");
    expect(after.decryptResultVisible).toBe(false);
  });
});