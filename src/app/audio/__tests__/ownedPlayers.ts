import type { AudioPlayer } from '../AudioPlayer';

/**
 * A started AudioPlayer listens on the document until it is stopped, and all rows
 * of a file share one document. So a fixture keeps every player it makes, and
 * stops them all in afterEach: whatever the row did, or wherever it failed.
 */

const owned: AudioPlayer[] = [];

export function own(player: AudioPlayer): AudioPlayer {
    owned.push(player);
    return player;
}

export function stopOwnedPlayers(): void {
    for (const player of owned.splice(0)) player.stop();
}

type Listener = { type: string; callback: unknown; capture: boolean };

/** What listens on the document now. As in the DOM, type, callback and capture together make one listener. */
let listeners: Listener[] = [];

const captures = (options?: boolean | EventListenerOptions) =>
    typeof options === 'object' ? options.capture === true : options === true;
const without = (type: string, callback: unknown, capture: boolean) =>
    listeners.filter((l) => l.type !== type || l.callback !== callback || l.capture !== capture);

// Set on the document itself, not as spies: vi.restoreAllMocks() must not end the count.
const { addEventListener, removeEventListener } = document;
document.addEventListener = (
    type: string,
    callback: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
) => {
    const capture = captures(options);
    listeners = [...without(type, callback, capture), { type, callback, capture }];
    addEventListener.call(document, type, callback, options);
};
document.removeEventListener = (
    type: string,
    callback: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
) => {
    listeners = without(type, callback, captures(options));
    removeEventListener.call(document, type, callback, options);
};

export function documentListeners(): readonly Listener[] {
    return listeners;
}
