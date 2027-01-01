import { Button, KeyboardKey, KeyboardShortcut, Modal } from "@earendil-works/elanor-react";
import { useSyncExternalStore } from "react";
import { useClosedByBack } from "./hooks.ts";
import { keyNames, SINGLE } from "./shortcuts.ts";
import type { Keys } from "./shortcuts.ts";

export function KeysView({ keys }: { keys: Keys }) {
  return (
    <KeyboardShortcut className="only-keys">
      {keyNames(keys).map((name) => (
        <KeyboardKey key={name}>{name}</KeyboardKey>
      ))}
    </KeyboardShortcut>
  );
}

/** The key alone that runs the command `name`, beside its button. */
export function KeyHint({ name }: { name: string }) {
  const key = SINGLE.get(name);
  return key === undefined ? null : <KeysView keys={{ key }} />;
}

let isShown = false;
const listeners = new Set<() => void>();

export function showKeys(shows: boolean): void {
  isShown = shows;
  for (const listener of listeners) {
    listener();
  }
}

const hideKeys = () => showKeys(false);

const GROUPS: ReadonlyArray<{ title: string; keys: ReadonlyArray<readonly [string, string]> }> = [
  {
    title: "Navigate",
    keys: [
      ["next", "Next agent in the list"],
      ["previous", "Previous agent"],
      ["focus", "Open Focus"],
      ["new", "New agent"],
      ["changes", "Show or hide files"],
      ["keys", "Show or hide shortcuts"],
    ],
  },
  {
    title: "Answer",
    keys: [
      ["answer-1", "Pick the first answer, 2 the second, and so on"],
      ["send-answers", "Send all answers, when there are several questions"],
      ["approve", "Approve"],
      ["refuse", "Decline"],
      ["reply", "Write a message (Esc to leave the box)"],
    ],
  },
  {
    title: "Organise",
    keys: [
      ["archive", "Archive"],
      ["pin", "Pin or unpin"],
      ["later", "Hide until later"],
      ["unread", "Mark as unread"],
      ["undo", "Undo"],
    ],
  },
];

/** Every key, shown by "?". They work while nothing is being written. */
export function AllKeys() {
  useClosedByBack(hideKeys);
  const shows = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => isShown,
  );
  return (
    <Modal.Root open={shows} onOpenChange={showKeys}>
      <Modal.Portal>
        <Modal.Backdrop />
        <Modal.Viewport>
          <Modal.Popup className="keys">
            <Modal.Title>Keyboard shortcuts</Modal.Title>
            <Modal.Body>
              <p className="quiet">Shortcuts work when you aren’t typing.</p>
              {GROUPS.map(({ title, keys }) => (
                <section key={title}>
                  <h3>{title}</h3>
                  <dl>
                    {keys.map(([name, does]) => (
                      <div key={name}>
                        <dt>
                          <KeyHint name={name} />
                        </dt>
                        <dd>{does}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </Modal.Body>
            <Modal.Actions>
              <Modal.Close render={<Button hierarchy="secondary" />}>Close</Modal.Close>
            </Modal.Actions>
          </Modal.Popup>
        </Modal.Viewport>
      </Modal.Portal>
    </Modal.Root>
  );
}
