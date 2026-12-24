// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../ui/SvgImage', () => ({
    default: {
        Icon: new Proxy({}, { get: (_target, key) => String(key) }),
        create: () => document.createElement('span'),
    },
}));

import { DisplayInfo } from '../../../DisplayInfo';
import { BasePlayer } from '../../../player/BasePlayer';
import Size from '../../../Size';
import VideoSettings from '../../../VideoSettings';
import type { StreamClientScrcpy } from '../../client/StreamClientScrcpy';
import { GoogToolBox } from '../GoogToolBox';

const NORMAL_TITLE = 'Take screenshot (right-click: full resolution)';
const BUSY_TITLE = 'capturing full-resolution screenshot…';

/** A real BasePlayer: its video settings are what the stream is opened with. */
class TestPlayer extends BasePlayer {
    public override readonly supportsScreenshot = true;
    public getImageDataURL(): string {
        return '';
    }
    public getPreferredVideoSetting() {
        return new VideoSettings({ bitrate: 8_000_000, maxFps: 15, iFrameInterval: 2 });
    }
    protected calculateMomentumStats(): void {
        /* not under test */
    }
    public getFitToScreenStatus(): boolean {
        return false;
    }
    public loadVideoSettings() {
        return this.getPreferredVideoSetting();
    }
}

/** Requests in flight; the server's answer is up to each test. */
let requests: { url: string; answer: (response: Partial<Response>) => void }[];

const PNG_ANSWER = { ok: true, status: 200, blob: async () => new Blob([new Uint8Array([0x89])]) };
const failureAnswer = (error: string) => ({ ok: false, status: 502, json: async () => ({ error }) });

beforeEach(() => {
    vi.useFakeTimers();
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => new Promise((resolve) => requests.push({ url, answer: resolve as never }))),
    );
    (URL as unknown as Record<string, unknown>)['createObjectURL'] = () => 'blob:mock-screenshot';
    (URL as unknown as Record<string, unknown>)['revokeObjectURL'] = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function build(displayId = 0) {
    const client = {
        sendMessage: () => undefined,
        setHandleKeyboardEvents: () => undefined,
        toggleUhid: () => undefined,
        setDpadMode: () => undefined,
        refreshStream: () => undefined,
        getDeviceName: () => 'SM-A515F',
    } as unknown as StreamClientScrcpy;
    // What production has for a stream of display N: the settings carry N, and
    // the display info is always the default display's.
    const player = new TestPlayer('device-1', new DisplayInfo(DisplayInfo.DEFAULT_DISPLAY, new Size(1, 1), 0, 0, 0));
    player.setVideoSettings(
        new VideoSettings({ bitrate: 8_000_000, maxFps: 15, iFrameInterval: 2, displayId }),
        false,
        false,
    );
    const createScreenshot = vi.spyOn(player, 'createScreenshot').mockImplementation(() => undefined);
    const holder = GoogToolBox.createToolBox('device-1', player, client, 'phone').getHolderElement();
    const button = holder.querySelector<HTMLButtonElement>('button[title^="Take screenshot"]')!;
    return { button, createScreenshot };
}

async function rightClick(button: HTMLButtonElement): Promise<MouseEvent> {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    await vi.advanceTimersByTimeAsync(0);
    return event;
}

async function answer(index: number, response: Partial<Response>): Promise<void> {
    requests[index]!.answer(response);
    await vi.advanceTimersByTimeAsync(0);
}

describe('GoogToolBox screenshot button', () => {
    it('left-click keeps the canvas screenshot', () => {
        const { button, createScreenshot } = build();
        button.click();
        expect(createScreenshot).toHaveBeenCalledWith('SM-A515F');
        expect(requests).toHaveLength(0);
    });

    it('right-click requests a full-resolution screenshot of the stream display', async () => {
        const { button, createScreenshot } = build();

        const event = await rightClick(button);

        expect(event.defaultPrevented).toBe(true);
        expect(requests.map((r) => r.url)).toEqual(['/api/devices/screenshot?udid=device-1']);
        expect(createScreenshot).not.toHaveBeenCalled();
        expect(button.disabled).toBe(true);
        expect(button.title).toBe(BUSY_TITLE);

        await answer(0, PNG_ANSWER);
        expect(button.disabled).toBe(false);
        expect(button.title).toBe(NORMAL_TITLE);
    });

    it('refuses a stream of another display instead of saving the main one', async () => {
        const { button } = build(2);

        await rightClick(button);

        expect(requests).toHaveLength(0);
        expect(button.title).toBe(
            'full-resolution screenshot failed: full-resolution screenshots work on the main display only',
        );
        expect(button.disabled).toBe(false);
    });

    it('shows a failure for 5 s, then the normal title again', async () => {
        const { button } = build();
        await rightClick(button);
        await answer(0, failureAnswer('adb could not be started'));

        expect(button.disabled).toBe(false);
        expect(button.title).toBe('full-resolution screenshot failed: adb could not be started');
        await vi.advanceTimersByTimeAsync(4_999);
        expect(button.title).toBe('full-resolution screenshot failed: adb could not be started');
        await vi.advanceTimersByTimeAsync(1);
        expect(button.title).toBe(NORMAL_TITLE);
    });

    it('a retry while the failure still shows ends on the normal title', async () => {
        const { button } = build();
        await rightClick(button);
        await answer(0, failureAnswer('adb could not be started'));
        await vi.advanceTimersByTimeAsync(1_000);

        await rightClick(button);
        await answer(1, PNG_ANSWER);

        expect(button.title).toBe(NORMAL_TITLE);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(button.title).toBe(NORMAL_TITLE);
    });

    it("the first failure's timer does not cut short the second failure", async () => {
        const { button } = build();
        await rightClick(button);
        await answer(0, failureAnswer('first'));
        await vi.advanceTimersByTimeAsync(3_000);
        await rightClick(button);
        await answer(1, failureAnswer('second'));

        await vi.advanceTimersByTimeAsync(4_999);
        expect(button.title).toBe('full-resolution screenshot failed: second');
        await vi.advanceTimersByTimeAsync(1);
        expect(button.title).toBe(NORMAL_TITLE);
    });

    it('ignores a second right-click while a capture is running', async () => {
        const { button } = build();
        await rightClick(button);
        const event = await rightClick(button);
        expect(event.defaultPrevented).toBe(true);
        expect(requests).toHaveLength(1);
    });
});
