// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParamsStreamScrcpy } from '../../../../types/ParamsStreamScrcpy';
import type { BasePlayer } from '../../../player/BasePlayer';
import VideoSettings from '../../../VideoSettings';
import { ConnectModal } from '../ConnectModal';

vi.mock('../../../public/startStream', () => ({
    startStream: vi.fn((container: HTMLElement, deviceId: string) => {
        // What a running stream leaves in the body, with a layout jsdom cannot compute.
        const canvas = document.createElement('canvas');
        canvas.className = 'video-layer';
        Object.defineProperty(canvas, 'clientWidth', { value: 300 });
        const toolbar = document.createElement('div');
        toolbar.className = 'control-buttons-list';
        Object.defineProperty(toolbar, 'clientWidth', { value: 52 });
        container.append(canvas, toolbar);
        return { stop: vi.fn(), isConnected: false, deviceId };
    }),
}));

const LABEL = 'the living room streamer behind the big television on the second floor';

describe('ConnectModal frame', () => {
    beforeEach(() => {
        HTMLDialogElement.prototype.showModal = vi.fn();
        HTMLDialogElement.prototype.close = vi.fn();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    function open(): HTMLDialogElement {
        const params = { udid: 'serial-1', hostname: '', port: 0, videoCodec: 'h264' } as unknown as ParamsStreamScrcpy;
        const settings = new VideoSettings({ bitrate: 0, maxFps: 0, iFrameInterval: 2 });
        new ConnectModal(params, {} as BasePlayer, true, settings, LABEL);
        return document.querySelector<HTMLDialogElement>('dialog.connect-modal')!;
    }

    it('gives the title, which CSS truncates, the full device name as its tooltip', () => {
        const title = open().querySelector<HTMLElement>('.modal-title')!;
        expect(title.textContent).toBe(LABEL);
        expect(title.title).toBe(LABEL);
    });

    it('never pins a width on the frame, which would outlive the stream and squeeze the error text', () => {
        expect(open().querySelector<HTMLElement>('.modal-frame')!.style.width).toBe('');
    });
});
