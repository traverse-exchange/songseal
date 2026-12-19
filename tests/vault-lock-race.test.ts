/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertVaultSessionActive,
  bumpVaultLockGeneration,
  currentVaultLockGeneration,
} from "../src/lib/vault-session";
import { clearSensitiveUi, querySensitiveUiElements } from "../src/lib/ui-secrets";

function mountDecryptUi(): void {
  document.body.innerHTML = `
    <div id="decrypt-result" class="hidden"><pre id="decrypt-message"></pre></div>
  `;
}

describe("vault lock invalidates async crypto session", () => {
  beforeEach(() => {
    mountDecryptUi();
  });

  it("rejects applying decrypt results after lock generation bumps", async () => {
    const session = currentVaultLockGeneration();
    let resolvedMessage = "secret payload";

    const decryptPromise = new Promise<string>((resolve) => {
      setTimeout(() => resolve(resolvedMessage), 20);
    });

    bumpVaultLockGeneration();
    const elements = querySensitiveUiElements(document);
    clearSensitiveUi(elements);

    const message = await decryptPromise;
    expect(() => assertVaultSessionActive(session)).toThrow();

    const pre = document.getElementById("decrypt-message");
    expect(pre?.textContent).toBe("");
    expect(message).toBe("secret payload");
    expect(pre?.textContent).not.toBe(message);
  });
});