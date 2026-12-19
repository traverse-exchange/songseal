import type { MessengerSettings, MessengerState } from "./types";

export function defaultMessengerSettings(): MessengerSettings {
  return { saveMessageHistory: false };
}

export function defaultMessengerState(): MessengerState {
  return {
    contacts: [],
    inbox: [],
    outbox: [],
    history: [],
    settings: defaultMessengerSettings(),
  };
}