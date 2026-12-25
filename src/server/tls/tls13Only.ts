import { constants } from 'crypto';
import type { ExtendedServerOption } from '../../types/Configuration';

/**
 * The options every HTTPS listener is created with: the entry's own, except
 * that the protocol is TLS 1.3 and nothing else.
 *
 * Four options of a `config.json` `server[]` entry can change the version, and
 * passing any of them on beside `minVersion: 'TLSv1.3'` goes wrong (measured on
 * Node 24.24.0, OpenSSL 3.5.10):
 *
 *  - `maxVersion: 'TLSv1.2'`, or `secureOptions` with `SSL_OP_NO_TLSv1_3`:
 *    the listener binds and refuses every client;
 *  - `secureProtocol`: `https.createServer` throws, which ends the boot;
 *  - `minVersion: 'TLSv1.2'`: TLS 1.2 is back.
 *
 * So an older request is ignored, not honored and not fatal: the listener comes
 * up on TLS 1.3, and `ignored` names what was dropped for the caller to log.
 * An entry that already says TLS 1.3 has nothing ignored.
 *
 * `maxVersion` is set as well as `minVersion` because Node's process-wide
 * default can be lower (`NODE_OPTIONS=--tls-max-v1.2`), and a minimum above the
 * maximum is again a listener that refuses every client.
 */
export function tls13OnlyOptions(entry: ExtendedServerOption): { options: ExtendedServerOption; ignored: string[] } {
    const { minVersion, maxVersion, secureProtocol, secureOptions, ...rest } = entry;
    const options: ExtendedServerOption = { ...rest, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' };
    const ignored: string[] = [];
    // `config.json` is hand-written, so a value can be of any type: JSON.stringify
    // shows it as it was written. Node treats an empty or null one as absent.
    const ignore = (name: string, value: unknown) => ignored.push(`${name} ${JSON.stringify(value)}`);

    if (minVersion && minVersion !== 'TLSv1.3') ignore('minVersion', minVersion);
    if (maxVersion && maxVersion !== 'TLSv1.3') ignore('maxVersion', maxVersion);
    if (secureProtocol) ignore('secureProtocol', secureProtocol);
    const written: unknown = secureOptions;
    if (written !== undefined && written !== null) {
        // Only the bit that turns TLS 1.3 off is dropped: the others are not
        // about the version. BigInt, because `&` on numbers keeps 32 bits and
        // OpenSSL's options go past that. Node takes a number in a string too.
        // Anything else is reported, not converted: Number() makes 1 of `true`,
        // 16384 of `[16384]` and 0 of a blank string.
        const numeric = typeof written === 'number' || (typeof written === 'string' && written.trim() !== '');
        const bits = numeric ? Number(written) : Number.NaN;
        const usable = Number.isSafeInteger(bits) && bits >= 0;
        const kept = usable ? Number(BigInt(bits) & ~BigInt(constants.SSL_OP_NO_TLSv1_3)) : 0;
        if (kept !== 0) options.secureOptions = kept;
        if (!usable || kept !== bits) ignore('secureOptions', written);
    }
    return { options, ignored };
}
