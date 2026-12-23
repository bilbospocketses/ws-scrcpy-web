/**
 * Native-resolution screenshot through the server's `adb exec-out screencap`
 * route. Unlike the canvas screenshot, this is the device's full framebuffer
 * and leaves no file on the device.
 */

export function fullResScreenshotUrl(udid: string, displayId?: number): string {
    const params = new URLSearchParams({ udid });
    if (typeof displayId === 'number' && displayId > 0) {
        params.set('displayId', String(displayId));
    }
    return `/api/devices/screenshot?${params.toString()}`;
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

export async function captureFullResolutionScreenshot(
    udid: string,
    deviceName: string,
    displayId?: number,
): Promise<void> {
    const response = await fetch(fullResScreenshotUrl(udid, displayId), { cache: 'no-store' });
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
