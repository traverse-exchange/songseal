/**
 * @vitest-environment happy-dom
 */
import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyStatusA11y,
  handleTabListKeydown,
  syncPasswordToggleButton,
  type TabId,
} from "../src/lib/ui-a11y";

describe("applyStatusA11y", () => {
  it("marks errors as assertive alerts", () => {
    const el = document.createElement("p");
    applyStatusA11y(el, "error");
    expect(el.getAttribute("aria-live")).toBe("assertive");
    expect(el.getAttribute("role")).toBe("alert");
    applyStatusA11y(el, "ok");
    expect(el.getAttribute("aria-live")).toBe("polite");
    expect(el.hasAttribute("role")).toBe(false);
  });
});

describe("handleTabListKeydown", () => {
  it("cycles tabs with arrow keys", () => {
    const order: TabId[] = [];
    const onSelect = (tab: TabId) => order.push(tab);

    handleTabListKeydown(
      new KeyboardEvent("keydown", { key: "ArrowRight" }),
      "encrypt",
      onSelect,
    );
    handleTabListKeydown(
      new KeyboardEvent("keydown", { key: "ArrowRight" }),
      "decrypt",
      onSelect,
    );
    handleTabListKeydown(
      new KeyboardEvent("keydown", { key: "ArrowLeft" }),
      "vault",
      onSelect,
    );
    handleTabListKeydown(new KeyboardEvent("keydown", { key: "Home" }), "passwords", onSelect);
    handleTabListKeydown(new KeyboardEvent("keydown", { key: "End" }), "encrypt", onSelect);

    expect(order).toEqual(["decrypt", "contacts", "history", "encrypt", "passwords"]);
  });

  it("ignores unrelated keys", () => {
    const onSelect = vi.fn();
    handleTabListKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "encrypt", onSelect);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("syncPasswordToggleButton", () => {
  let window: Window;

  beforeEach(() => {
    window = new Window();
    vi.stubGlobal("document", window.document);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates label for show and hide", () => {
    const input = window.document.createElement("input");
    input.type = "password";
    const button = window.document.createElement("button");
    syncPasswordToggleButton(input as HTMLInputElement, button as HTMLButtonElement);
    expect(button.textContent).toBe("Show");
    expect(button.getAttribute("aria-label")).toBe("Show password");
    input.type = "text";
    syncPasswordToggleButton(input as HTMLInputElement, button as HTMLButtonElement);
    expect(button.textContent).toBe("Hide");
    expect(button.getAttribute("aria-label")).toBe("Hide password");
  });
});