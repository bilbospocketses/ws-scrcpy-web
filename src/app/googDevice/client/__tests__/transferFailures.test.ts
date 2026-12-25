import { describe, expect, it } from 'vitest';
import { describeTransferFailures, type TransferFailure } from '../transferFailures';

const failed = (kind: TransferFailure['kind'], reason: string, ...names: string[]): TransferFailure[] =>
    names.map((name) => ({ kind, name, reason }));
const BIG = 'files over 50 MB cannot be downloaded yet';

describe('describeTransferFailures', () => {
    it.each<[string, TransferFailure[], string]>([
        ['nothing', [], ''],
        ['one', failed('download', BIG, 'a.mp4'), `download failed: a.mp4: ${BIG}`],
        [
            'several with one reason, the reason once',
            failed('download', BIG, 'a.mp4', 'b.mp4', 'c.mp4'),
            `3 downloads failed: a.mp4, b.mp4, c.mp4: ${BIG}`,
        ],
        [
            'several with their own reasons',
            [
                ...failed('upload', 'no space', 'a'),
                ...failed('upload', 'incorrect size', 'b'),
                ...failed('upload', 'no space', 'c'),
            ],
            '3 uploads failed: a, c: no space; b: incorrect size',
        ],
        [
            'more than five, by five names and the number of the others',
            failed('download', BIG, 'a', 'b', 'c', 'd', 'e', 'f', 'g'),
            `7 downloads failed: a, b, c, d, e: ${BIG} (+2 more)`,
        ],
        [
            'downloads and uploads, each in their own words',
            [...failed('upload', 'no space', 'u'), ...failed('download', BIG, 'a', 'b')],
            `2 downloads failed: a, b: ${BIG} \u00b7 upload failed: u: no space`,
        ],
    ])('names %s', (_what, list, text) => {
        expect(describeTransferFailures(list)).toBe(text);
    });
});
