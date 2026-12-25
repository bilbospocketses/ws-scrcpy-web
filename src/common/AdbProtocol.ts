/**
 * ADB sync protocol constants.
 * Replaces `@dead50f7/adbkit/lib/adb/protocol`.
 */
const AdbProtocol = {
    STAT: 'STAT',
    LIST: 'LIST',
    RECV: 'RECV',
    SEND: 'SEND',
    DATA: 'DATA',
    DONE: 'DONE',
    DENT: 'DENT',
    /**
     * Ours, not adb's: after the DENTs of a listing, why some of the folder is not
     * among them, laid out as a FAIL. A browser that does not know it logs it and
     * shows the names.
     */
    PART: 'PART',
    FAIL: 'FAIL',
    OKAY: 'OKAY',
} as const;

export default AdbProtocol;
