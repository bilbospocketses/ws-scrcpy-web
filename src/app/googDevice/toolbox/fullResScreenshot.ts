/**
 * Native-resolution screenshot through the server's `adb exec-out screencap`
 * route. Unlike the canvas screenshot, this is the device's full framebuffer
 * and leaves no file on the device.
 */

import { DisplayInfo } from '../../DisplayInfo';

export function fullResScreenshotUrl(udid: string): string {
    return `/api/devices/screenshot?${new URLSearchParams({ udid }).toString()}`;
}

async function errorMessage(response: Response): Promise<string> {
    try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === 'string' && body.error) return body.error;
    } catch {
        // fall through to the status
    }
    return `screenshot failed (HTTP ${response.status})`;
}

/**
 * `displayId` is the display being streamed. Only the main one can be captured:
 * screencap names displays by a different id than scrcpy does, so for any other
 * the server would save the main display's picture instead.
 */
export async function captureFullResolutionScreenshot(
    udid: string,
    deviceName: string,
    displayId: number = DisplayInfo.DEFAULT_DISPLAY,
): Promise<void> {
    if (displayId !== DisplayInfo.DEFAULT_DISPLAY) {
        throw new Error('full-resolution screenshots work on the main display only');
    }
    // POST: the server refuses anything an image tag on another page could send.
    const response = await fetch(fullResScreenshotUrl(udid), { method: 'POST', cache: 'no-store' });
    if (!response.ok) {
        throw new Error(await errorMessage(response));
    }
    const blob = await response.blob();
    if (blob.size === 0) {
        throw new Error('screenshot was empty');
    }
    const url = URL.createObjectURL(blob);
    try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${deviceName || 'device'} ${new Date().toLocaleString()}.png`;
        anchor.rel = 'noopener';
        anchor.click();
    } finally {
        // Let the download start before dropping the object URL.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}
