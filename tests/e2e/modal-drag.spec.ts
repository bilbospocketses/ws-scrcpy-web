import { type BrowserContext, expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { openSettings } from './support/auth';
import { gotoHome } from './support/consent';
import { deviceRow } from './support/device';

/**
 * Workspace windows: the stream is movable by its title bar, header controls
 * (close, theme) still behave as buttons, and a shell opened over a stream is
 * docked inside the same dialog. Two top-level modals would make the lower one
 * inert — clicks could never reach the video — so the pane must stay part of
 * the stream window.
 */

/** src/packages/multiplexer/MessageType.ts. */
const CREATE_CHANNEL = 4;
const RAW_STRING_DATA = 32;

const UDID = 'e2e-modal-drag-device';
const TRACKER = { id: 'e2e-modal-drag-tracker', name: 'e2e modal drag tracker' };

/** A whole GoogDeviceDescriptor once the server has read its properties. */
const DEVICE = {
    udid: UDID,
    state: 'device',
    'ro.build.version.release': '14',
    'ro.build.version.sdk': '34',
    'ro.product.cpu.abi': 'arm64-v8a',
    'ro.product.manufacturer': 'E2E',
    'ro.product.model': 'E2E Fake Phone',
    'ro.serialno': UDID,
    'wifi.interface': '',
    interfaces: [],
    pid: 0,
    'last.update.timestamp': 0,
    'screen.state': 'awake',
};

/** `[u8 type][u32 LE channelId][payload]` — src/packages/multiplexer/Message.ts. */
function stringFrame(channelId: number, message: unknown): Buffer {
    const head = Buffer.alloc(5);
    head.writeUInt8(RAW_STRING_DATA, 0);
    head.writeUInt32LE(channelId, 1);
    return Buffer.concat([head, Buffer.from(JSON.stringify(message), 'utf8')]);
}

/**
 * One local android device the way stream-link.spec.ts builds one: the tracker
 * channel answers HSTS/GTRC, and the stream socket is accepted but silent.
 * The shell channel (SHEL) is ignored, which is enough for its dialog to open.
 */
async function stubDevice(context: BrowserContext): Promise<void> {
    await context.routeWebSocket(/\?action=multiplex$/, (ws: WebSocketRoute) => {
        ws.onMessage((message) => {
            if (typeof message === 'string') return;
            if (message.length < 5 || message.readUInt8(0) !== CREATE_CHANNEL) return;
            const channelId = message.readUInt32LE(1);
            const code = message.subarray(5).toString('utf8');
            if (code === 'HSTS') {
                ws.send(stringFrame(channelId, { id: -1, type: 'hosts', data: { local: [{ type: 'android' }] } }));
            } else if (code === 'GTRC') {
                ws.send(stringFrame(channelId, { id: -1, type: 'devicelist', data: { list: [DEVICE], ...TRACKER } }));
            }
        });
    });
    await context.routeWebSocket(/[&?]action=stream&/, () => {});
}

async function openStream(page: Page): Promise<void> {
    await page.goto('/');
    await deviceRow(page, UDID).locator('a.link-stream').click();
    await expect(page.locator('dialog.connect-modal[open]')).toBeVisible();
}

test.describe('movable dialogs', () => {
    test('the Settings window can be dragged by its title bar and still closes', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 1200 });
        await gotoHome(page);
        const settings = await openSettings(page);
        const frame = settings.locator('.modal-frame');
        const title = settings.locator('.modal-title');

        // Resizing is opt-in: a content-sized dialog carries no grip.
        await expect(settings.locator('.modal-resize-handle')).toHaveCount(0);

        const before = await frame.boundingBox();
        const titleBox = await title.boundingBox();
        expect(before).not.toBeNull();
        expect(titleBox).not.toBeNull();

        await page.mouse.move(titleBox!.x + titleBox!.width / 2, titleBox!.y + titleBox!.height / 2);
        await page.mouse.down();
        await page.mouse.move(titleBox!.x + titleBox!.width / 2 + 140, titleBox!.y + titleBox!.height / 2, {
            steps: 8,
        });
        await page.mouse.up();

        const after = await frame.boundingBox();
        expect(after).not.toBeNull();
        expect(after!.x, 'the frame should have moved right').toBeGreaterThan(before!.x + 40);

        // The close button is a header control, not part of the drag surface.
        await settings.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(settings).toBeHidden();
    });
});

test.describe('shell beside the stream', () => {
    test('the shell docks beside the stream and leaves the video interactive', async ({ page, context }) => {
        await page.setViewportSize({ width: 1600, height: 1000 });
        await stubDevice(context);
        await openStream(page);

        const stream = page.locator('dialog.connect-modal[open]');
        const frame = stream.locator(':scope > .modal-frame');
        const before = await frame.boundingBox();
        expect(before).not.toBeNull();

        await stream.locator('button.control-button[title="Open shell"]').click();
        const pane = stream.locator('dialog.modal-hosted[open]');
        await expect(pane).toBeVisible();

        // The stream window grows by the pane so the video keeps its size.
        await expect
            .poll(async () => (await frame.boundingBox())?.width ?? 0, {
                message: 'the stream frame grows to fit the pane',
            })
            .toBeGreaterThan(before!.width + 300);

        // The point of docking instead of a second modal: the video is still
        // hit-testable. A modal on top would answer with the dialog/backdrop.
        const underVideoCentre = await stream.evaluate((dialog) => {
            const video = dialog.querySelector('.video');
            if (!video) return 'no video';
            const rect = video.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            if (!hit) return 'nothing';
            if (hit.closest('dialog.modal-hosted')) return 'shell pane';
            return hit.closest('dialog.connect-modal') ? 'stream' : 'page';
        });
        expect(underVideoCentre).toBe('stream');
    });
});
