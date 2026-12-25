import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION } from '../../common/Action';
import type { ProbeResult } from '../../common/ProbeResult';
import { waitFor } from '../../testSupport/waitFor';

/**
 * Which encoder list a probe answers with. `dumpsys media.player` is cheap, but
 * Android 9 and 10 run it without printing any encoder, and a probe that then
 * answered "none" left the dialog offering h264 alone.
 */

const { shellMock, pushMock, sdk } = vi.hoisted(() => ({
    shellMock: vi.fn(),
    pushMock: vi.fn(),
    sdk: { value: '29' },
}));

vi.mock('../AdbClient', () => ({
    AdbClient: class {
        shell = shellMock;
    },
}));

vi.mock('../Config', () => ({
    Config: { getInstance: () => ({ adbPath: 'adb', dependenciesPath: '/deps' }) },
}));

vi.mock('../goog-device/services/ControlCenter', () => ({
    ControlCenter: {
        hasInstance: () => true,
        getInstance: () => ({ getDevice: () => ({ descriptor: { 'ro.build.version.sdk': sdk.value } }) }),
    },
}));

vi.mock('../ensureScrcpyServerPushed', () => ({ ensureScrcpyServerPushed: pushMock }));

vi.mock('../scrcpyServerVersion', () => ({ getInstalledScrcpyServerVersion: () => '4.0' }));

vi.mock('../Logger', () => {
    const quiet = { info() {}, warn() {}, error() {}, debug() {} };
    return { Logger: { for: () => quiet } };
});

import { DeviceProbe } from '../DeviceProbe';

const SCRCPY_LIST = `[server] INFO: List of video encoders:
    --video-codec=h264 --video-encoder=OMX.qcom.video.encoder.avc
    --video-codec=h265 --video-encoder=OMX.qcom.video.encoder.hevc
[server] INFO: List of audio encoders:
    --audio-codec=aac --audio-encoder=OMX.google.aac.encoder
`;

const outputs = { dumpsys: '', scrcpy: SCRCPY_LIST, getprop: '' };

const ranScrcpy = () => shellMock.mock.calls.some(([, command]) => String(command).includes('list_encoders=true'));
const ranDumpsys = () => shellMock.mock.calls.some(([, command]) => String(command).includes('dumpsys'));

async function probe(): Promise<ProbeResult> {
    const ws = { OPEN: 1, readyState: 1, send: vi.fn(), close: vi.fn(), addEventListener: vi.fn(), on: vi.fn() };
    DeviceProbe.processRequest(ws as never, {
        action: ACTION.PROBE_DEVICE,
        url: new URL('http://localhost/?action=probe&udid=device-1'),
        request: {} as never,
    });
    await waitFor(() => expect(ws.close).toHaveBeenCalled());
    expect(ws.close).toHaveBeenCalledWith(1000, 'Probe complete');
    return JSON.parse(ws.send.mock.calls[0]![0] as string) as ProbeResult;
}

beforeEach(() => {
    sdk.value = '29';
    outputs.dumpsys = '';
    outputs.scrcpy = SCRCPY_LIST;
    outputs.getprop = '';
    pushMock.mockReset();
    pushMock.mockResolvedValue(undefined);
    shellMock.mockReset();
    shellMock.mockImplementation(async (_serial: string, command: string) => {
        if (command === 'wm size') return 'Physical size: 1080x1920';
        if (command === 'wm density') return 'Physical density: 420';
        if (command.includes('dumpsys')) return outputs.dumpsys;
        if (command.startsWith('getprop')) return outputs.getprop;
        return outputs.scrcpy;
    });
});

describe('DeviceProbe encoder list', () => {
    it.each(['28', '29'])('asks scrcpy-server on SDK %s when dumpsys prints no encoders', async (value) => {
        sdk.value = value;
        outputs.dumpsys = 'Client\n  pid(1234)\n';
        const result = await probe();
        expect(result.videoEncoders).toEqual(['OMX.qcom.video.encoder.avc', 'OMX.qcom.video.encoder.hevc']);
        expect(result.audioEncoders).toEqual(['OMX.google.aac.encoder']);
        expect(pushMock).toHaveBeenCalledOnce();
    });

    it('does not start scrcpy-server when dumpsys lists video encoders', async () => {
        outputs.dumpsys = '  Encoder "c2.android.avc.encoder" supports\n';
        const result = await probe();
        expect(result.videoEncoders).toEqual(['c2.android.avc.encoder']);
        expect(ranScrcpy()).toBe(false);
        expect(pushMock).not.toHaveBeenCalled();
    });

    it('still never runs dumpsys below SDK 28', async () => {
        sdk.value = '25';
        const result = await probe();
        expect(result.videoEncoders).toEqual(['OMX.qcom.video.encoder.avc', 'OMX.qcom.video.encoder.hevc']);
        expect(ranDumpsys()).toBe(false);
    });

    it('asks the device for its SDK when the device list has not read it yet', async () => {
        sdk.value = '';
        outputs.getprop = '25\n';
        const result = await probe();
        expect(result.sdkInt).toBe(25);
        expect(ranDumpsys()).toBe(false);
    });

    it.each(['', 'garbage'])('reports an unknown SDK as 0 when the device answers %j', async (answer) => {
        sdk.value = '';
        outputs.getprop = answer;
        outputs.dumpsys = '  Encoder "c2.android.avc.encoder" supports\n';
        expect(await probe()).toMatchObject({ sdkInt: 0, videoEncoders: ['c2.android.avc.encoder'] });
    });

    it('answers with what dumpsys gave when the scrcpy-server list cannot be read', async () => {
        outputs.dumpsys = '  Encoder "c2.android.aac.encoder" supports\n';
        pushMock.mockRejectedValue(new Error('no scrcpy-server'));
        const result = await probe();
        expect(result).toMatchObject({
            width: 1080,
            height: 1920,
            videoEncoders: [],
            audioEncoders: ['c2.android.aac.encoder'],
        });
    });
});
