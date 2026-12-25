import vm from 'node:vm';
import { PCM_WORKLET_NAME, PCM_WORKLET_SOURCE } from '../PcmWorklet';

export interface PcmProcessor {
    port: { onmessage(e: { data: unknown }): void };
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

/** The real worklet source, run as an AudioWorkletGlobalScope would, minus the browser. */
export function createPcmProcessor(sampleRate: number): PcmProcessor {
    const registered = new Map<string, new () => PcmProcessor>();
    vm.runInNewContext(PCM_WORKLET_SOURCE, {
        sampleRate,
        AudioWorkletProcessor: class {
            public port = {};
        },
        registerProcessor: (name: string, processor: new () => PcmProcessor) => registered.set(name, processor),
    });
    return new (registered.get(PCM_WORKLET_NAME)!)();
}
