import { dismissFirstRun, shouldShowFirstRun } from "./onboarding";

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function syncFirstRunVisibility(): void {
  const card = byId<HTMLElement>("first-run-card");
  if (!card) return;
  card.classList.toggle("hidden", !shouldShowFirstRun());
}

export function mountFirstRunGuide(): void {
  const card = byId<HTMLElement>("first-run-card");
  const dismiss = byId<HTMLButtonElement>("first-run-dismiss");
  const help = byId<HTMLButtonElement>("first-run-help");
  if (!card || !dismiss || !help) return;

  syncFirstRunVisibility();

  dismiss.addEventListener("click", () => {
    dismissFirstRun();
    card.classList.add("hidden");
  });

  help.addEventListener("click", () => {
    card.classList.remove("hidden");
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    dismiss.focus();
  });
}