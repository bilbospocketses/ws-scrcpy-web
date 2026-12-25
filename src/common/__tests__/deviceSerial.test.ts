import { describe, expect, it } from 'vitest';
import { deviceKey, isUniqueSerial } from '../deviceSerial';

// M11 fix 1, m4: a serial many devices share must not key a device's row,
// settings or card.
describe('isUniqueSerial', () => {
    it.each([
        '',
        '   ',
        'unknown',
        'UNKNOWN',
        'unidentified',
        '0123456789ABCDEF',
        '0123456789abcdef',
        'EMULATOR37X1X11X0',
        'EMULATOR30X0X26X0',
        'EMULATOR37.1.11.0',
    ])('rejects the placeholder %j', (serial) => {
        expect(isUniqueSerial(serial)).toBe(false);
    });

    it('rejects a missing serial', () => {
        expect(isUniqueSerial(undefined)).toBe(false);
        expect(isUniqueSerial(null)).toBe(false);
    });

    it.each(['R5CN30ABCDE', '5C061JEA327610', 'emulator-5554', 'EMULATORS', '0123456789ABCDEF0'])(
        'accepts the real serial %j',
        (serial) => {
            expect(isUniqueSerial(serial)).toBe(true);
        },
    );
});

describe('deviceKey (issue 1003)', () => {
    it.each([undefined, null, '', 'unknown', '0123456789ABCDEF', 'EMULATOR37X1X11X0'])(
        'is the transport when the serial is %j',
        (serial) => {
            expect(deviceKey(serial, '10.0.0.5:5555')).toBe('10.0.0.5:5555');
        },
    );

    it('is the serial when that names one device', () => {
        expect(deviceKey('R5CN30ABCDE', '10.0.0.5:5555')).toBe('R5CN30ABCDE');
    });
});
