import { vi } from 'vitest';
import { StreamClientScrcpy } from '../app/googDevice/client/StreamClientScrcpy';

/**
 * Remember every stream a test starts, however it starts it, so that the test
 * can end them all. One left running keeps its keyboard listener on
 * `document.body`, where it swallows the keys of the tests after it.
 *
 * Call it in `beforeEach`, and the function it returns in `afterEach`, before
 * `vi.restoreAllMocks()`.
 */
export function trackStreams(): () => void {
    const stops: Array<() => void> = [];
    const start = StreamClientScrcpy.start.bind(StreamClientScrcpy);
    vi.spyOn(StreamClientScrcpy, 'start').mockImplementation((...args) => {
        const stream = start(...args);
        stops.push(stream.stop);
        return stream;
    });
    return () => {
        for (const stop of stops) stop();
    };
}

/** Whether a key pressed on the page is taken from it (`preventDefault`). */
export function pageKeyIsTaken(target: EventTarget = document.body, code = 'KeyA'): boolean {
    return !target.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
}
