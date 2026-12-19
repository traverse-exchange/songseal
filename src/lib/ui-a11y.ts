export type TabId =
  | "encrypt"
  | "decrypt"
  | "contacts"
  | "inbox"
  | "outbox"
  | "history"
  | "vault"
  | "passwords";

const TAB_ORDER: TabId[] = [
  "encrypt",
  "decrypt",
  "contacts",
  "inbox",
  "outbox",
  "history",
  "vault",
  "passwords",
];

export type StatusKind = "ok" | "error" | "";

/** Apply WCAG-friendly live region semantics for status and error messages. */
export function applyStatusA11y(el: HTMLElement, kind: StatusKind): void {
  el.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
  if (kind === "error") {
    el.setAttribute("role", "alert");
  } else {
    el.removeAttribute("role");
  }
}

export function updateTabListA11y(activeTab: TabId): void {
  const tabs = document.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  tabs.forEach((tab) => {
    const isActive = tab.dataset.tab === activeTab;
    tab.setAttribute("aria-selected", isActive ? "true" : "false");
    tab.tabIndex = isActive ? 0 : -1;
  });

  const panels = document.querySelectorAll<HTMLElement>('[role="tabpanel"]');
  panels.forEach((panel) => {
    const isActive = panel.dataset.panel === activeTab;
    panel.hidden = !isActive;
    if (isActive) {
      panel.classList.add("is-active");
    } else {
      panel.classList.remove("is-active");
    }
  });
}

function focusTab(tabId: TabId): void {
  const tab = document.querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${tabId}"]`);
  tab?.focus();
}

export function handleTabListKeydown(
  event: KeyboardEvent,
  activeTab: TabId,
  onSelect: (tab: TabId) => void,
): void {
  const currentIndex = TAB_ORDER.indexOf(activeTab);
  if (currentIndex < 0) return;

  let nextIndex: number | null = null;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
      nextIndex = (currentIndex + 1) % TAB_ORDER.length;
      break;
    case "ArrowLeft":
    case "ArrowUp":
      nextIndex = (currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length;
      break;
    case "Home":
      nextIndex = 0;
      break;
    case "End":
      nextIndex = TAB_ORDER.length - 1;
      break;
    default:
      return;
  }

  event.preventDefault();
  const nextTab = TAB_ORDER[nextIndex]!;
  onSelect(nextTab);
  focusTab(nextTab);
}

export function syncPasswordToggleButton(
  input: HTMLInputElement,
  button: HTMLButtonElement,
): void {
  const hidden = input.type === "password";
  button.textContent = hidden ? "Show" : "Hide";
  button.setAttribute("aria-label", hidden ? "Show password" : "Hide password");
}