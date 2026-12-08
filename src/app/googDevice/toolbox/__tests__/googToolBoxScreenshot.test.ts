// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../ui/SvgImage', () => ({
    default: {
        Icon: new Proxy({}, { get: (_target, key) => String(key) }),
        create: () => document.createElement('span'),
    },
}));

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock('../fullResScreenshot', () => ({ captureFullResolutionScreenshot: capture }));

import type { BasePlayer } from '../../../player/BasePlayer';
import type { StreamClientScrcpy } from '../../client/StreamClientScrcpy';
import { GoogToolBox } from '../GoogToolBox';

afterEach(() => {
    vi.clearAllMocks();
});

function build() {
    const createScreenshot = vi.fn();
    const client = {
        sendMessage: () => undefined,
        setHandleKeyboardEvents: () => undefined,
        toggleUhid: () => undefined,
        setDpadMode: () => undefined,
        refreshStream: () => undefined,
        getDeviceName: () => 'SM-A515F',
    } as unknown as StreamClientScrcpy;
    const player = {
        getName: () => 'fake',
        supportsScreenshot: true,
        createScreenshot,
        setShowQualityStats: () => undefined,
        getDisplayInfo: () => ({ displayId: 2 }),
    } as unknown as BasePlayer;
    const holder = GoogToolBox.createToolBox('device-1', player, client, 'phone').getHolderElement();
    return { holder, createScreenshot };
}

describe('GoogToolBox screenshot button', () => {
    it('left-click keeps the canvas screenshot', () => {
        const { holder, createScreenshot } = build();
        const button = holder.querySelector<HTMLButtonElement>('button[title^="Take screenshot"]')!;
        button.click();
        expect(createScreenshot).toHaveBeenCalledWith('SM-A515F');
        expect(capture).not.toHaveBeenCalled();
    });

    it('right-click requests a full-resolution screenshot for the stream display', async () => {
        capture.mockResolvedValue(undefined);
        const { holder } = build();
        const button = holder.querySelector<HTMLButtonElement>('button[title^="Take screenshot"]')!;
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });

        button.dispatchEvent(event);
        await Promise.resolve();

        expect(event.defaultPrevented).toBe(true);
        expect(capture).toHaveBeenCalledWith('device-1', 'SM-A515F', 2);
    });
});
