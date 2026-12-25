import { describe, expect, it } from 'vitest';
import {
    assertDeletablePaths,
    assertSafeRemotePath,
    assertSerial,
    isConnectAddress,
    isPairingAddress,
    isPairingCode,
    isSafeEncoderName,
    isValidSerial,
    shArg,
} from './deviceInput';

describe('deviceInput', () => {
    describe('shArg', () => {
        it('wraps a plain value in single quotes', () => {
            expect(shArg('/sdcard/Download')).toBe("'/sdcard/Download'");
        });

        it('neutralises shell metacharacters by quoting them literally', () => {
            expect(shArg('x; reboot')).toBe("'x; reboot'");
            expect(shArg('$(id)')).toBe("'$(id)'");
            expect(shArg('`id`')).toBe("'`id`'");
            expect(shArg('a|b>c')).toBe("'a|b>c'");
        });

        it('escapes embedded single quotes so the quote cannot be broken out of', () => {
            expect(shArg("a'b")).toBe("'a'\\''b'");
        });

        it('escapes a quote-breakout attempt into one inert sh token', () => {
            // Each ' becomes '\'' so sh re-parses the whole thing as the literal
            // input string rather than executing the embedded `rm`.
            expect(shArg("'; rm -rf /; '")).toBe("''\\''; rm -rf /; '\\'''");
        });
    });

    describe('isValidSerial', () => {
        it('accepts USB serials, emulator ids and host:port', () => {
            expect(isValidSerial('emulator-5554')).toBe(true);
            expect(isValidSerial('0123456789ABCDEF')).toBe(true);
            expect(isValidSerial('192.168.1.5:5555')).toBe(true);
        });

        it('rejects a leading dash (adb option injection)', () => {
            expect(isValidSerial('-Ltcp:evil:1234')).toBe(false);
            expect(isValidSerial('-H')).toBe(false);
        });

        it('rejects empty, whitespace, metacharacters and over-long values', () => {
            expect(isValidSerial('')).toBe(false);
            expect(isValidSerial('a b')).toBe(false);
            expect(isValidSerial('a;b')).toBe(false);
            expect(isValidSerial('a'.repeat(129))).toBe(false);
        });

        it('rejects non-strings', () => {
            expect(isValidSerial(undefined)).toBe(false);
            expect(isValidSerial(123 as unknown)).toBe(false);
        });
    });

    describe('assertSerial', () => {
        it('returns the serial when valid', () => {
            expect(assertSerial('emulator-5554')).toBe('emulator-5554');
        });

        it('throws on an invalid serial', () => {
            expect(() => assertSerial('-H')).toThrow();
            expect(() => assertSerial('a;b')).toThrow();
        });
    });

    describe('isSafeEncoderName', () => {
        it('accepts real encoder names', () => {
            expect(isSafeEncoderName('OMX.qcom.video.encoder.avc')).toBe(true);
            expect(isSafeEncoderName('c2.android.avc.encoder')).toBe(true);
        });

        it('rejects values with shell metacharacters or spaces', () => {
            expect(isSafeEncoderName('x;reboot')).toBe(false);
            expect(isSafeEncoderName('a b')).toBe(false);
            expect(isSafeEncoderName('$(id)')).toBe(false);
            expect(isSafeEncoderName('')).toBe(false);
        });
    });

    describe('assertSafeRemotePath', () => {
        it('returns a plausible device path unchanged', () => {
            expect(assertSafeRemotePath('/sdcard/Download/photo.jpg')).toBe('/sdcard/Download/photo.jpg');
        });

        it('rejects a leading dash (adb option injection)', () => {
            expect(() => assertSafeRemotePath('-rf')).toThrow();
        });

        it('rejects empty values and embedded NUL', () => {
            expect(() => assertSafeRemotePath('')).toThrow();
            expect(() => assertSafeRemotePath('a\0b')).toThrow();
        });
    });

    describe('assertDeletablePaths', () => {
        it('returns a bounded list of absolute paths unchanged', () => {
            const paths = ['/sdcard/Download/a.jpg', '/sdcard/DCIM/b.mp4'];
            expect(assertDeletablePaths(paths)).toEqual(paths);
        });

        it('rejects a non-array or empty array', () => {
            expect(() => assertDeletablePaths(undefined)).toThrow();
            expect(() => assertDeletablePaths('/sdcard/x' as unknown)).toThrow();
            expect(() => assertDeletablePaths([])).toThrow();
        });

        it('rejects more paths than the cap', () => {
            const tooMany = Array.from({ length: 1001 }, (_, i) => `/sdcard/f${i}`);
            expect(() => assertDeletablePaths(tooMany)).toThrow();
        });

        it('rejects a non-string or empty element', () => {
            expect(() => assertDeletablePaths(['/sdcard/ok', 123 as unknown])).toThrow();
            expect(() => assertDeletablePaths(['/sdcard/ok', ''])).toThrow();
        });

        it('rejects a relative path', () => {
            expect(() => assertDeletablePaths(['sdcard/x'])).toThrow();
            expect(() => assertDeletablePaths(['./x'])).toThrow();
        });

        it('rejects path traversal ("." or "..") segments', () => {
            expect(() => assertDeletablePaths(['/sdcard/../../system'])).toThrow();
            expect(() => assertDeletablePaths(['/sdcard/.'])).toThrow();
        });

        it('rejects an embedded NUL', () => {
            expect(() => assertDeletablePaths(['/sdcard/a\0b'])).toThrow();
        });

        it('refuses catastrophic storage/system roots', () => {
            for (const root of ['/', '/sdcard', '/storage', '/storage/emulated/0', '/data', '/system']) {
                expect(() => assertDeletablePaths([root])).toThrow();
            }
        });

        it('refuses a protected root regardless of trailing slashes', () => {
            expect(() => assertDeletablePaths(['/sdcard/'])).toThrow();
            expect(() => assertDeletablePaths(['/sdcard///'])).toThrow();
            expect(() => assertDeletablePaths(['///'])).toThrow();
        });

        it('drops a slash at the end: `rm` would follow a link through it, and empty the folder it leads to', () => {
            expect(assertDeletablePaths(['/mnt/x/link/', '/mnt/x/a.txt '])).toEqual(['/mnt/x/link', '/mnt/x/a.txt ']);
        });

        /** The storage itself holds a user's own files; in a folder of mounts they begin on a card. */
        const firstOfOnesOwn = (root: string): string => (/emulated|^\/data\//.test(root) ? root : `${root}/1234-ABCD`);

        it('makes several slashes one before it looks', () => {
            for (const root of ['//data', '//', '/storage//emulated///0', '//sdcard//']) {
                expect(() => assertDeletablePaths([root])).toThrow('refusing to delete a protected root');
            }
            expect(assertDeletablePaths(['//mnt//x///a.txt'])).toEqual(['/mnt/x/a.txt']);
        });

        it.each([
            '/data/media',
            '/data/media/0',
            '/mnt/user',
            '/mnt/media_rw',
            '/mnt/runtime',
            '/mnt/pass_through',
            '/mnt/installer',
            '/mnt/androidwritable',
            ...[
                '/mnt/user/0',
                '/mnt/runtime/default',
                '/mnt/runtime/read',
                '/mnt/runtime/write',
                '/mnt/runtime/full',
                '/mnt/pass_through/0',
                '/mnt/installer/0',
                '/mnt/androidwritable/0',
            ].flatMap((mount) => [mount, `${mount}/emulated`, `${mount}/emulated/0`]),
        ])('refuses the same storage under another mount: %s', (root) => {
            expect(() => assertDeletablePaths([root])).toThrow(`refusing to delete a protected root: ${root}`);
            const file = `${firstOfOnesOwn(root)}/x`;
            expect(assertDeletablePaths([file])).toEqual([file]);
        });

        it.each([
            '/data/media/10',
            '/data/media/99999',
            '/storage/emulated/10',
            '/mnt/user/10',
            '/mnt/user/10/emulated',
            '/mnt/user/10/emulated/0',
            '/mnt/user/0/emulated/10',
            '/mnt/user/10/emulated/11',
            '/mnt/runtime/full/emulated/150',
            '/mnt/pass_through/10/emulated/10',
            // Android 5: where the shared storage is mounted first
            '/mnt/shell',
            '/mnt/shell/emulated',
            '/mnt/shell/emulated/0',
            '/mnt/shell/emulated/10',
        ])('refuses the storage of any user of the phone: %s', (root) => {
            expect(() => assertDeletablePaths([root])).toThrow(`refusing to delete a protected root: ${root}`);
            const file = `${firstOfOnesOwn(root)}/x`;
            expect(assertDeletablePaths([file, `${file}/10`])).toEqual([file, `${file}/10`]);
        });

        it.each([
            '/data/media/obb',
            '/data/media/10x',
            '/data/media/100000',
            '/data/media/10/10',
            '/data/media/10/Download/10',
            '/storage/emulated/0/DCIM/0',
            '/mnt/user/10/emulated/0/0',
            '/data/10',
        ])('takes only the number of a user for one: %s', (path) => {
            expect(assertDeletablePaths([path])).toEqual([path]);
        });

        describe('a whole SD card or USB drive', () => {
            const WHOLE = 'refusing to delete a whole SD card, USB drive or other storage: ';
            const ADOPTED = '/mnt/expand/6f1c3a52-0c1e-4c53-8f39-1d1f8b0c9a11';
            const CARDS = [
                '/storage/1234-ABCD',
                '/storage/0123456789ABCDEF', // NTFS
                '/storage/6f1c3a52-0c1e-4c53-8f39-1d1f8b0c9a11', // ext4
                '/storage/public:179,1', // a drive that has no id
                '/storage/12345',
                '/storage/a\nb',
                // Android 5 and before, named by the maker; sdcard0 is a link there
                '/storage/sdcard0',
                '/storage/sdcard1',
                '/storage/extSdCard',
                '/storage/usbotg',
                '/mnt/sdcard',
                '/mnt/external_sd',
                '/mnt/media_rw/1234-ABCD',
                '/mnt/media_rw/sdcard1',
                '/mnt/shell/1234-ABCD',
                '/mnt/runtime/default/1234-ABCD',
                '/mnt/runtime/read/1234-ABCD',
                '/mnt/runtime/write/1234-ABCD',
                '/mnt/runtime/full/1234-ABCD',
                ...['0', '10', '150', '1000', '99999'].flatMap((user) => [
                    `/mnt/user/${user}/1234-ABCD`,
                    `/mnt/pass_through/${user}/1234-ABCD`,
                    `/mnt/installer/${user}/1234-ABCD`,
                    `/mnt/androidwritable/${user}/1234-ABCD`,
                ]),
            ];

            // The last three: adopted as a part of the phone, with the storage of its users.
            it.each([...CARDS, ADOPTED, `${ADOPTED}/media`, `${ADOPTED}/media/10`])(
                'is refused, and says what to do: %j',
                (whole) => {
                    const says = `${WHOLE}${whole}. Select what is on it instead, or format it in the phone's settings`;
                    for (const path of [whole, `/${whole}//`]) {
                        expect(() => assertDeletablePaths([path])).toThrow(says);
                    }
                },
            );

            it.each(CARDS)('lets go what is on it, whatever that is called: %j', (whole) => {
                const names = ['a.txt', 'DCIM', 'Android/data/x', '10', '10/10', '1234-ABCD', 'emulated/x', 'media'];
                const on = names.map((name) => `${whole}/${name}`);
                expect(assertDeletablePaths(on)).toEqual(on);
            });

            it.each([
                '/storage/emulated/0/1234-ABCD',
                '/sdcard/Android/data/x',
                '/sdcard/Download/1234-ABCD',
                '/storage/emulated/10/sdcard1',
                '/data/media/0/1234-ABCD',
                '/data/local/tmp/storage/1234-ABCD',
                '/mnt/user/0/emulated/0/1234-ABCD',
                '/mnt/user/123456/1234-ABCD', // no user has six digits
                `${ADOPTED}/media/0/a.txt`,
                `${ADOPTED}/local/tmp/media`,
            ])('is not every folder that is called like one: %s', (path) => {
                expect(assertDeletablePaths([path])).toEqual([path]);
            });

            it('leaves the words for the storage of the phone as they were', () => {
                for (const root of ['/storage', '/storage/emulated', '/storage/emulated/10', '/mnt/user/10', '/mnt']) {
                    expect(() => assertDeletablePaths([root])).toThrow(`refusing to delete a protected root: ${root}`);
                }
            });

            it('refuses the whole request it is ticked in, as a protected root does', () => {
                expect(() => assertDeletablePaths(['/storage/1234-ABCD/a.txt', '/storage/1234-ABCD'])).toThrow(WHOLE);
            });
        });

        it('refuses the link that `/sdcard` leads over', () => {
            expect(() => assertDeletablePaths(['/storage/self/primary'])).toThrow(
                'refusing to delete a protected root: /storage/self/primary',
            );
            expect(assertDeletablePaths(['/storage/self/primary/a.txt'])).toEqual(['/storage/self/primary/a.txt']);
        });

        it('allows entries beneath a protected root', () => {
            expect(assertDeletablePaths(['/sdcard/Download'])).toEqual(['/sdcard/Download']);
        });
    });

    // Moved here from api/PairingApi.ts. The route-level behaviour is covered by
    // pairingApi.test.ts; these pin the predicates directly, now that they sit
    // in a module whose other exports invite reuse.
    describe('isPairingAddress', () => {
        it('accepts the IP:port and host:port shapes the phone shows', () => {
            expect(isPairingAddress('192.168.86.190:41415')).toBe(true);
            expect(isPairingAddress('qa-android:5555')).toBe(true);
            expect(isPairingAddress('phone.local:37571')).toBe(true);
        });

        it('refuses option injection and anything that is not an endpoint', () => {
            // adb reads a leading '-' as a flag: `-H` redirects it to another
            // adb server entirely.
            expect(isPairingAddress('-H evil')).toBe(false);
            // …and that one does NOT test the hyphen. It fails on the space and
            // the missing port, so a pattern that happily allowed a leading
            // hyphen still rejected it — verified by mutation. The hazard needs
            // a value that is well-formed in every OTHER respect.
            expect(isPairingAddress('-Hevil.com:5555')).toBe(false);
            expect(isPairingAddress('-h:5555')).toBe(false);
            // Same rule at the other end: a label may not start or end with a
            // hyphen, which is also what DNS requires.
            expect(isPairingAddress('evil-:5555')).toBe(false);
            expect(isPairingAddress('a.-b:5555')).toBe(false);
            expect(isPairingAddress('10.0.0.5:41415;whoami')).toBe(false);
            expect(isPairingAddress('10.0.0.5:41415 extra')).toBe(false);
            expect(isPairingAddress('')).toBe(false);
            expect(isPairingAddress(`${'a'.repeat(301)}:5555`)).toBe(false);
        });

        it('checks the port numerically, which the pattern alone cannot', () => {
            expect(isPairingAddress('10.0.0.5:0')).toBe(false);
            expect(isPairingAddress('10.0.0.5:70000')).toBe(false);
            expect(isPairingAddress('10.0.0.5:65535')).toBe(true);
        });

        // THE TWO REFUSALS THAT MAKE THIS PAIRING-ONLY, pinned so the next
        // person to reach for it on another route sees why it does not fit.
        // `adb connect` documents `HOST[:PORT]` and accepts an IPv6 literal;
        // this rejects both, deliberately, for reasons specific to pairing.
        it('requires a port, which adb connect does not', () => {
            expect(isPairingAddress('192.168.86.190')).toBe(false);
        });

        it('refuses a bracketed IPv6 literal, though adb accepts one', () => {
            // PairingService.startCode derives its fallback IP with
            // `address.split(':')[0]`, which here yields '[' — so an IPv6
            // pairing could only ever finish paired-not-connected.
            expect(isPairingAddress('[fe80::1]:5555')).toBe(false);
        });
    });

    // `adb connect` documents HOST[:PORT] and accepts an IPv6 literal, so this
    // is a DIFFERENT shape from `isPairingAddress` rather than a relaxation of
    // it — the two refusals pinned directly above are exactly what must NOT
    // carry over. The hazard it does share is option injection: the value
    // reaches adb as an argv element of `adb connect <address>`, and then as a
    // serial for `adb shell <address> getprop`.
    describe('isConnectAddress', () => {
        it('accepts a bare host, which is the half adb connect allows and pairing does not', () => {
            expect(isConnectAddress('192.168.86.190')).toBe(true);
            expect(isConnectAddress('qa-android')).toBe(true);
            expect(isConnectAddress('phone.local')).toBe(true);
        });

        it('accepts the host:port shape as well', () => {
            expect(isConnectAddress('192.168.86.190:5555')).toBe(true);
            expect(isConnectAddress('phone.local:5555')).toBe(true);
        });

        it('accepts a bracketed IPv6 literal, with and without a port', () => {
            expect(isConnectAddress('[fe80::1]:5555')).toBe(true);
            expect(isConnectAddress('[::1]')).toBe(true);
            expect(isConnectAddress('[2001:db8::dead:beef]:5555')).toBe(true);
        });

        it('refuses option injection', () => {
            // adb reads a leading '-' as a flag: `-H` redirects it to another
            // adb server entirely. Each of these is well-formed in every OTHER
            // respect, so a pattern that allowed a leading hyphen would still
            // pass them — the same mutation check isPairingAddress documents.
            expect(isConnectAddress('-Hevil.com:5555')).toBe(false);
            expect(isConnectAddress('-h:5555')).toBe(false);
            expect(isConnectAddress('-Hevil.com')).toBe(false);
            expect(isConnectAddress('evil-:5555')).toBe(false);
            expect(isConnectAddress('a.-b')).toBe(false);
        });

        it('refuses anything that is not an endpoint', () => {
            expect(isConnectAddress('')).toBe(false);
            expect(isConnectAddress('10.0.0.5:5555 extra')).toBe(false);
            expect(isConnectAddress('10.0.0.5:5555;whoami')).toBe(false);
            expect(isConnectAddress('10.0.0.5\n')).toBe(false);
            expect(isConnectAddress('10.0.0.5\0')).toBe(false);
            expect(isConnectAddress('a'.repeat(301))).toBe(false);
        });

        it('checks the port numerically, which the pattern alone cannot', () => {
            expect(isConnectAddress('10.0.0.5:0')).toBe(false);
            expect(isConnectAddress('10.0.0.5:70000')).toBe(false);
            expect(isConnectAddress('10.0.0.5:65535')).toBe(true);
            expect(isConnectAddress('[fe80::1]:0')).toBe(false);
        });

        it('refuses a bare colon with no port, which adb would read as an empty port', () => {
            expect(isConnectAddress('10.0.0.5:')).toBe(false);
            expect(isConnectAddress('[fe80::1]:')).toBe(false);
        });
    });

    describe('isPairingCode', () => {
        it('accepts the digit strings a phone displays', () => {
            expect(isPairingCode('123456')).toBe(true);
            expect(isPairingCode('1234')).toBe(true);
            expect(isPairingCode('1234567890')).toBe(true);
        });

        it('refuses anything that could reach adb as an option or a control character', () => {
            expect(isPairingCode('-H')).toBe(false);
            expect(isPairingCode('abcdef')).toBe(false);
            expect(isPairingCode('12 34')).toBe(false);
            expect(isPairingCode('123')).toBe(false);
            expect(isPairingCode('12345678901')).toBe(false);
            expect(isPairingCode('123456\n')).toBe(false);
        });
    });
});
