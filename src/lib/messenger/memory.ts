import { defaultMessengerState } from "./defaults";
import type { MessengerContact, MessengerState, SetAsideSong } from "./types";

function wipeContact(contact: MessengerContact): void {
  contact.displayName = "";
  contact.notes = "";
  contact.password = "";
}

/** Remove decrypted messenger secrets from memory after vault lock. */
export function clearMessengerMemory(state: MessengerState): void {
  for (const contact of state.contacts) {
    wipeContact(contact);
  }
  for (const item of state.history) {
    item.body = "";
  }
  state.contacts.length = 0;
  state.inbox.length = 0;
  state.outbox.length = 0;
  state.history.length = 0;
  delete state.setAside;
  state.settings = defaultMessengerState().settings;
}

export function cloneMessengerState(state: MessengerState): MessengerState {
  return {
    contacts: state.contacts.map((c) => ({ ...c })),
    inbox: state.inbox.map((i) => ({ ...i })),
    outbox: state.outbox.map((o) => ({ ...o })),
    history: state.history.map((h) => ({ ...h })),
    settings: { ...state.settings },
    ...(state.setAside?.length
      ? { setAside: state.setAside.map((song) => ({ ...song, item: { ...song.item } }) as SetAsideSong) }
      : {}),
  };
}