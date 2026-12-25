import {
    type AudioSource,
    audioCaptureSupported,
    audioDupSupported,
    audioEnabledDefault,
    defaultAudioSourceForSdk,
    knownSdk,
} from '../../../common/AudioDefaults';
import { encoderNameHasPart } from '../../../common/encoderName';
import type { ProbeResult } from '../../../common/ProbeResult';
import type GoogDeviceDescriptor from '../../../types/GoogDeviceDescriptor';
import type { ParamsStreamScrcpy } from '../../../types/ParamsStreamScrcpy';
import { Attribute } from '../../Attribute';
import { AudioSettingsStore, type StoredAudioSettings } from '../../client/AudioSettingsStore';
import { DeviceProbeClient } from '../../client/DeviceProbeClient';
import { settingsService } from '../../client/SettingsService';
import { DisplayInfo } from '../../DisplayInfo';
import { BasePlayer, type PlayerClass } from '../../player/BasePlayer';
import { CODEC_PROBE_STRINGS, probeDecodeSupport } from '../../player/webCodecsConfig';
import { WEBCODECS_PREFERRED_SETTINGS } from '../../player/webCodecsDefaults';
import Size from '../../Size';
import { insecureOriginNotice, statusAfterProbe } from '../../secureContext';
import Util from '../../Util';
import { Modal } from '../../ui/Modal';
import VideoSettings from '../../VideoSettings';
import {
    CODEC_ENCODER_PATTERNS,
    encoderMatchesCodec as matchesCodec,
    NO_SHARED_FORMAT,
    pickEncoderForCodec,
    savedCodecOf,
} from './codecSelection';
import type { DeviceTracker } from './DeviceTracker';
import { StreamClientScrcpy } from './StreamClientScrcpy';

type Range = {
    max: number;
    min: number;
    step: number;
    formatter?: (value: number) => string;
};

/** `binding` before the saved settings have been read: equal to none that bindingOf returns. */
const NOT_READ = -1;

export class ConfigureScrcpy extends Modal {
    private readonly TAG: string;
    private readonly udid: string;
    private readonly escapedUdid: string;
    private readonly tracker: DeviceTracker;
    private readonly params: ParamsStreamScrcpy;
    private playerName?: string;
    private videoCodecSelect?: HTMLSelectElement;
    private audioCodecSelect?: HTMLSelectElement;
    private audioSourceSelect?: HTMLSelectElement;
    private audioEnabledCheckbox?: HTMLInputElement;
    private readonly deviceKind?: 'phone' | 'tablet' | 'tv' | undefined;
    /** Undefined until it is known, which is not the same as too old for audio. */
    private sdkInt: number | undefined;
    private savedAudio: ReturnType<typeof AudioSettingsStore.load>;
    /** The audio values the user changed in this dialog; the others stay as saved. */
    private chosenAudio: Partial<StoredAudioSettings> = {};
    private audioEnabledLabel?: HTMLLabelElement;
    /** Which binding of the address the saved settings were read under (SettingsService.bindingOf). */
    private binding = NOT_READ;
    /** False after a reset: a probe that answers later must not bring the saved values back. */
    private showsSaved = true;
    /** A probe is out. */
    private probing = false;
    /** A probe has answered and the form was filled from it. */
    private probeDone = false;
    /** The dialog was closed: whatever still answers is dropped. */
    private gone = false;
    private displayInfo?: DisplayInfo;
    private connectButton?: HTMLButtonElement;
    private fitToScreenCheckbox?: HTMLInputElement;
    private stayAwakeCheckbox?: HTMLInputElement;
    private saveSettingsButton?: HTMLButtonElement;
    private displayIdSelectElement?: HTMLSelectElement;
    private encoderSelectElement?: HTMLSelectElement;
    private allVideoEncoders: string[] = [];
    private statusElement?: HTMLElement;
    private advancedChevron?: HTMLElement;
    private statusText = '';
    private statusKind?: 'error' | undefined;

    // advancedSection is queried from DOM in populateUI, used by toggleAdvanced
    private advancedSection?: HTMLElement;

    constructor(
        tracker: DeviceTracker,
        descriptor: GoogDeviceDescriptor,
        deviceLabel: string,
        params: ParamsStreamScrcpy,
        onClose?: (result: boolean) => void,
    ) {
        super({
            title: deviceLabel,
            onClose: onClose as ((result: unknown) => void) | undefined,
        });
        this.tracker = tracker;
        this.params = params;
        this.udid = descriptor.udid;
        this.escapedUdid = Util.escapeUdid(this.udid);
        this.deviceKind = descriptor.deviceKind;
        this.sdkInt = knownSdk(descriptor['ro.build.version.sdk']);
        this.savedAudio = null;
        this.TAG = `ConfigureScrcpy[${this.udid}]`;
        // Hydrate then render: the device cache must be populated before
        // populateUI() reads savedAudio (lines ~615/633) and before runProbe()
        // reads it again (onProbeResult ~136). hydrateDevice covers both audio
        // and video scopes so Task 4c's video reads also benefit from this call.
        void this.init();
    }

    /**
     * Async init: hydrate the per-device settings cache, set savedAudio from
     * the now-populated cache, then render the UI and start the device probe.
     * Called fire-and-forget from the constructor (`void this.init()`).
     *
     * populateUI() already tolerates a deferred run (it queries DOM built in
     * buildBody), so the one-microtask defer is invisible to the user.
     */
    private async init(): Promise<void> {
        try {
            await settingsService.hydrateDevice(this.udid);
        } catch (err) {
            if (this.gone) return;
            // Without a probe, save and connect stay disabled: a save would
            // store defaults over settings that are only out of reach.
            this.populateUI();
            this.setStatus(`Could not read the saved settings: ${(err as Error).message}`, 'error');
            return;
        }
        if (this.gone) return;
        this.binding = settingsService.bindingOf(this.udid);
        this.savedAudio = AudioSettingsStore.load(this.udid);
        this.populateUI();
        void this.runProbe();
    }

    /**
     * Have the saved settings at hand again when the device list has bound this
     * address to another serial since they were read. False when it has not.
     */
    private async followBinding(): Promise<boolean> {
        if (settingsService.bindingOf(this.udid) === this.binding) return false;
        await settingsService.hydrateDevice(this.udid);
        this.binding = settingsService.bindingOf(this.udid);
        return true;
    }

    public getTracker(): DeviceTracker {
        return this.tracker;
    }

    protected override onBeforeClose(): void {
        this.gone = true;
        // A label finds its field by id in the whole page: hand the ids over to
        // the next dialog for this device, which can open before this one is gone.
        for (const element of this.dialog.querySelectorAll('[id]')) element.removeAttribute('id');
    }

    /** Probe the device and fill the form from it. One at a time: a second answer would undo edits. */
    private async runProbe(): Promise<void> {
        if (this.probing || this.gone) return;
        this.probing = true;
        this.setStatus('Probing...');
        try {
            const result = await DeviceProbeClient.probe(this.udid, {
                hostname: this.params.hostname || window.location.hostname,
                port: this.params.port || Number.parseInt(window.location.port, 10) || 80,
                secure: this.params.secure || false,
            });
            if (!this.gone) await this.onProbeResult(result);
        } catch (err) {
            if (!this.gone) this.setStatus(`Probe failed: ${(err as Error).message}`);
        } finally {
            this.probing = false;
        }
    }

    private async onProbeResult(result: ProbeResult): Promise<void> {
        // Stash full encoder list; dropdown is filtered by codec further down
        this.allVideoEncoders = result.videoEncoders;
        if (!this.encoderSelectElement) {
            this.encoderSelectElement = document.createElement('select');
        }
        this.populateEncoderDropdown('');
        let child;

        // Every wait comes first: from here on the saved settings are read, and
        // the address must not change hands between two of those reads.
        const offered = this.detectVideoCodecs(result.videoEncoders);
        const playable = await this.filterSupportedCodecs(offered);
        // With nothing to play, the list still shows what the device has.
        const videoCodecs = playable.length > 0 ? playable : offered;
        if (this.gone) return;
        const rebound = await this.followBinding();
        if (this.gone) return;
        if (rebound && this.showsSaved) {
            this.savedAudio = AudioSettingsStore.load(this.udid);
        }
        // The descriptor this dialog was opened with can predate the properties
        this.sdkInt =
            knownSdk(result.sdkInt) ??
            knownSdk(this.tracker.getDescriptorByUdid(this.udid)?.['ro.build.version.sdk']) ??
            this.sdkInt;

        // Populate video codec dropdown; one is selected further down
        if (this.videoCodecSelect) {
            while ((child = this.videoCodecSelect.firstChild)) {
                this.videoCodecSelect.removeChild(child);
            }
            videoCodecs.forEach((codec) => {
                const opt = document.createElement('option');
                opt.value = codec;
                opt.textContent = codec;
                this.videoCodecSelect!.appendChild(opt);
            });
        }

        // Populate audio codec dropdown
        if (this.audioCodecSelect) {
            while ((child = this.audioCodecSelect.firstChild)) {
                this.audioCodecSelect.removeChild(child);
            }
            const audioCodecs = this.detectAudioCodecs(result.audioEncoders);
            audioCodecs.forEach((codec) => {
                const opt = document.createElement('option');
                opt.value = codec;
                opt.textContent = codec;
                this.audioCodecSelect!.appendChild(opt);
            });
        }
        this.showAudio();

        // Populate display selector with probe data (single default display)
        if (this.displayIdSelectElement) {
            while ((child = this.displayIdSelectElement.firstChild)) {
                this.displayIdSelectElement.removeChild(child);
            }
            const displayId = DisplayInfo.DEFAULT_DISPLAY;
            const optionElement = document.createElement('option');
            optionElement.setAttribute('value', displayId.toString());
            optionElement.textContent = `ID: ${displayId}; ${result.width}x${result.height}`;
            this.displayIdSelectElement.appendChild(optionElement);
            this.displayInfo = new DisplayInfo(displayId, new Size(result.width, result.height), 0, 0, 0);
        }

        // Apply player video settings (may reset dropdowns from stored prefs)
        if (this.showsSaved) this.updateVideoSettingsForPlayer();

        // Settle the codec (saved or default), and the encoder list with it
        if (!this.showsSaved || !this.restoreSavedCodec()) this.selectDefaultVideoCodec();

        // Mark ready — unless no player registered on an insecure origin, where
        // the status keeps the notice updateVideoSettingsForPlayer just set, or
        // the browser refuses every format the device offers: then connect stays
        // disabled, and save does not, because the settings may be meant for
        // another browser.
        const status: { text: string; kind?: 'error' } =
            playable.length > 0
                ? statusAfterProbe(!!this.getPlayer(), window)
                : { text: NO_SHARED_FORMAT, kind: 'error' };
        this.setStatus(status.text, status.kind);
        if (this.connectButton) {
            this.connectButton.disabled = playable.length === 0;
        }
        if (this.saveSettingsButton) {
            this.saveSettingsButton.disabled = false;
        }
        this.probeDone = true;
    }

    /**
     * Delegates to the shared table. This used to be a private switch with its
     * own spellings, which is how it drifted from automatic selection: this one
     * knew about `.h264.`, `codecSelection` did not, and the two disagreed
     * about which encoders a device had.
     */
    private encoderMatchesCodec(encoderName: string, codec: string): boolean {
        // Blank means "any encoder", and an unknown codec is not something to
        // filter on.
        if (!encoderName) return true;
        if (!CODEC_ENCODER_PATTERNS[codec]) return true;
        return matchesCodec(encoderName, codec);
    }

    /** Offer the encoders for `codec` (all of them while it is not known yet) and select the best one. */
    private populateEncoderDropdown(codec: string): void {
        if (!this.encoderSelectElement) return;
        while (this.encoderSelectElement.firstChild) {
            this.encoderSelectElement.removeChild(this.encoderSelectElement.firstChild);
        }
        const matching = codec
            ? this.allVideoEncoders.filter((e) => this.encoderMatchesCodec(e, codec))
            : this.allVideoEncoders;
        const options = ['', ...matching];
        options.forEach((value) => {
            const opt = document.createElement('option');
            opt.value = value;
            opt.textContent = value;
            this.encoderSelectElement!.appendChild(opt);
        });
        this.encoderSelectElement.value = pickEncoderForCodec(matching, codec) ?? '';
    }

    private onVideoCodecChange = (): void => {
        if (!this.videoCodecSelect) return;
        this.populateEncoderDropdown(this.videoCodecSelect.value);
    };

    /**
     * Select the codec saved for this device and the encoder saved with it.
     * False, changing nothing, when no codec was saved or the device/browser
     * pair no longer offers it. A saved blank encoder ("device default") stays
     * blank; one the device no longer has is replaced by the best for the codec.
     */
    private restoreSavedCodec(): boolean {
        const saved = settingsService.getDeviceVideo(this.udid);
        const codec = savedCodecOf(saved);
        if (!codec || !this.videoCodecSelect) return false;
        if (!Array.from(this.videoCodecSelect.options).some((o) => o.value === codec)) return false;
        this.videoCodecSelect.value = codec;
        this.populateEncoderDropdown(codec);
        const encoderName = saved?.settings?.['encoderName'] || '';
        const offered = Array.from(this.encoderSelectElement?.options ?? []).find((o) => o.value === encoderName);
        if (this.encoderSelectElement && offered) {
            this.encoderSelectElement.selectedIndex = offered.index;
        }
        return true;
    }

    /**
     * Select the codec a device with nothing saved opens with, and the best
     * encoder for it: H.265, or the first one offered (H.264 on nearly every
     * device) when H.265 is not; AV1 is software-only and slow.
     */
    private selectDefaultVideoCodec(): void {
        if (!this.videoCodecSelect) return;
        const options = Array.from(this.videoCodecSelect.options);
        const option = options.find((o) => o.value === 'h265') ?? options[0];
        if (option) this.videoCodecSelect.selectedIndex = option.index;
        this.populateEncoderDropdown(this.videoCodecSelect.value);
    }

    /**
     * Which codecs this device can encode, in the dropdown's display order.
     * Driven by the shared spelling table so it cannot drift from automatic
     * selection again.
     */
    private detectVideoCodecs(encoders: string[]): string[] {
        const codecs = ['h264', 'h265', 'av1', 'vp8', 'vp9'].filter((codec) =>
            encoders.some((e) => matchesCodec(e, codec)),
        );
        // A device that reported nothing usable still gets the default offered,
        // rather than an empty dropdown.
        return codecs.length > 0 ? codecs : ['h264'];
    }

    /** Those of `codecs` that the browser does not refuse; none when it refuses them all. */
    private async filterSupportedCodecs(codecs: string[]): Promise<string[]> {
        const supported: string[] = [];
        for (const codec of codecs) {
            // A codec we have no probe strings for is unanswerable by
            // definition, so keep it on offer. Resolving the list up front also
            // keeps everything below working from this map's own contents
            // rather than from the caller's string.
            const probeStrings = CODEC_PROBE_STRINGS[codec];
            if (!probeStrings) {
                supported.push(codec);
                continue;
            }
            // Only a definite `false` drops a codec from the list. An
            // unanswerable probe leaves it on offer rather than hiding
            // something that might work — but a real "no" is now honoured for
            // H.264 too, which it previously was not. See issue #498.
            if ((await probeDecodeSupport(codec)) === false) {
                // `this.TAG` embeds the device UDID, so it is externally
                // influenced and must not occupy argument 0 — console.log
                // treats that as the format string, which CodeQL flags as
                // js/tainted-format-string. Keep a literal there and pass
                // every variable through a %s substitution instead.
                console.log(
                    '%s Browser does not support decoding %s (tried %s)',
                    this.TAG,
                    codec,
                    probeStrings.join(', '),
                );
                continue;
            }
            supported.push(codec);
        }
        return supported;
    }

    private detectAudioCodecs(encoders: string[]): string[] {
        const codecs = ['opus', 'aac', 'flac'].filter((codec) => encoders.some((e) => encoderNameHasPart(e, [codec])));
        return [...codecs, 'raw'];
    }

    private setStatus(text: string, kind?: 'error'): void {
        this.statusText = text.toLowerCase();
        this.statusKind = kind;
        this.updateStatus();
    }

    private updateStatus(): void {
        if (!this.statusElement) {
            return;
        }
        this.statusElement.textContent = this.statusText;
        this.statusElement.className = 'status-text';
        if (this.statusText.startsWith('probing')) {
            this.statusElement.classList.add('status-probing');
        } else if (this.statusText === 'ready') {
            this.statusElement.classList.add('status-ready');
        } else if (this.statusKind === 'error' || this.statusText.startsWith('probe failed')) {
            this.statusElement.classList.add('status-error');
        }
    }

    private onDisplayIdChange = (): void => {
        // Display info is set during probe; just refresh player settings
        this.updateVideoSettingsForPlayer();
    };

    private getPlayer(): PlayerClass | undefined {
        return StreamClientScrcpy.getPlayers()[0];
    }

    private updateVideoSettingsForPlayer(): void {
        const player = this.getPlayer();
        if (player) {
            this.playerName = player.playerFullName;
            const storedOrPreferred = player.loadVideoSettings(this.udid, this.displayInfo);
            const fitToScreen = player.getFitToScreenStatus(this.udid, this.displayInfo);
            this.fillInputsFromVideoSettings(storedOrPreferred, fitToScreen);
            this.applyStayAwakeFromStorage();
            return;
        }
        // No player class registered (WebCodecs unsupported). Still load the
        // stored settings so the dialog shows what was saved, and so the
        // fallback save path below can round-trip them. Previously this branch
        // only showed the insecure-origin notice and left every field at its
        // HTML default.
        // Read as WebCodecsPlayer would, without importing it: it is a chunk of
        // its own, and a static import here put it in the start bundle.
        const storedOrPreferred = BasePlayer.getVideoSettingFromStorage(WEBCODECS_PREFERRED_SETTINGS, '', this.udid);
        const fitToScreen = BasePlayer.getFitToScreenFromStorage('', this.udid);
        this.fillInputsFromVideoSettings(storedOrPreferred, fitToScreen);
        this.applyStayAwakeFromStorage();
        const notice = insecureOriginNotice(window);
        if (notice) {
            this.setStatus(notice, 'error');
        }
    }

    private applyStayAwakeFromStorage(): void {
        if (this.stayAwakeCheckbox) {
            this.stayAwakeCheckbox.checked = settingsService.getDeviceVideo(this.udid)?.stayAwake === true;
        }
    }

    private getBasicInput(id: string): HTMLInputElement | null {
        return this.findField<HTMLInputElement>(id);
    }

    /**
     * A field of this dialog. Not document.getElementById: the ids name the
     * device, so for the length of its fade-out the last dialog for the same
     * device has the same ones, and it comes first in the page.
     */
    private findField<T extends HTMLElement>(name: string): T | null {
        return this.bodyEl.querySelector<T>(`[id="${name}_${this.escapedUdid}"]`);
    }

    private fillInputsFromVideoSettings(videoSettings: VideoSettings, fitToScreen: boolean): void {
        if (this.displayInfo && this.displayInfo.displayId !== videoSettings.displayId) {
            console.error(this.TAG, `Display id from VideoSettings and DisplayInfo don't match`);
        }
        this.fillBasicInput({ id: 'bitrate' }, videoSettings);
        this.fillBasicInput({ id: 'maxFps' }, videoSettings);
        this.fillBasicInput({ id: 'iFrameInterval' }, videoSettings);
        // this.fillBasicInput({ id: 'displayId' }, videoSettings);
        this.fillBasicInput({ id: 'codecOptions' }, videoSettings);
        if (videoSettings.bounds) {
            const { width, height } = videoSettings.bounds;
            // Also drop the value a ticked "fit to screen" set aside, or
            // onFitToScreenChanged below would put it back over this one.
            const widthInput = this.getBasicInput('maxWidth');
            if (widthInput) {
                widthInput.value = width.toString(10);
                widthInput.removeAttribute(Attribute.VALUE);
            }
            const heightInput = this.getBasicInput('maxHeight');
            if (heightInput) {
                heightInput.value = height.toString(10);
                heightInput.removeAttribute(Attribute.VALUE);
            }
        }
        if (this.encoderSelectElement) {
            const encoderName = videoSettings.encoderName || '';
            const option = Array.from(this.encoderSelectElement.options).find((element) => {
                return element.value === encoderName;
            });
            if (option) {
                this.encoderSelectElement.selectedIndex = option.index;
            }
        }
        if (this.fitToScreenCheckbox) {
            this.fitToScreenCheckbox.checked = fitToScreen;
            this.onFitToScreenChanged(fitToScreen);
        }
    }

    private onFitToScreenChanged(checked: boolean) {
        const heightInput = this.getBasicInput('maxHeight');
        const widthInput = this.getBasicInput('maxWidth');
        if (!this.fitToScreenCheckbox || !heightInput || !widthInput) {
            return;
        }
        heightInput.disabled = widthInput.disabled = checked;
        if (checked) {
            heightInput.setAttribute(Attribute.VALUE, heightInput.value);
            heightInput.value = '';
            widthInput.setAttribute(Attribute.VALUE, widthInput.value);
            widthInput.value = '';
        } else {
            const storedHeight = heightInput.getAttribute(Attribute.VALUE);
            if (typeof storedHeight === 'string') {
                heightInput.value = storedHeight;
                heightInput.removeAttribute(Attribute.VALUE);
            }
            const storedWidth = widthInput.getAttribute(Attribute.VALUE);
            if (typeof storedWidth === 'string') {
                widthInput.value = storedWidth;
                widthInput.removeAttribute(Attribute.VALUE);
            }
        }
    }

    private fillBasicInput(opts: { id: keyof VideoSettings }, videoSettings: VideoSettings): void {
        const input = this.getBasicInput(opts.id);
        const value = videoSettings[opts.id];
        if (input) {
            if (typeof value !== 'undefined' && value !== '-' && value !== 0 && value !== null) {
                input.value = value.toString(10);
                if (input.getAttribute('type') === 'range') {
                    input.dispatchEvent(new Event('input'));
                }
            } else {
                input.value = '';
            }
        }
    }

    private appendBasicInput(
        parent: HTMLElement,
        opts: { label: string; id: string; range?: Range },
    ): HTMLInputElement {
        const label = document.createElement('label');
        label.classList.add('label');
        label.textContent = `${opts.label}:`;
        label.id = `label_${opts.id}_${this.escapedUdid}`;
        parent.appendChild(label);
        const input = document.createElement('input');
        input.classList.add('input');
        input.id = label.htmlFor = `${opts.id}_${this.escapedUdid}`;
        const { range } = opts;
        if (range) {
            label.setAttribute('title', opts.label);
            input.oninput = () => {
                const value = range.formatter ? range.formatter(Number.parseInt(input.value, 10)) : input.value;
                label.textContent = `${opts.label} (${value}):`;
            };
            input.setAttribute('type', 'range');
            input.setAttribute('max', range.max.toString());
            input.setAttribute('min', range.min.toString());
            input.setAttribute('step', range.step.toString());
        }
        parent.appendChild(input);
        return input;
    }

    private getNumberValueFromInput(name: string): number {
        const value = this.findField<HTMLInputElement>(name)!.value;
        return Number.parseInt(value, 10);
    }

    private getStringValueFromInput(name: string): string {
        return this.findField<HTMLInputElement>(name)!.value;
    }

    private getValueFromSelect(name: string): string {
        const select = this.findField<HTMLSelectElement>(name)!;
        return select.options[select.selectedIndex]!.value;
    }

    private buildVideoSettings(): VideoSettings | null {
        try {
            const bitrate = this.getNumberValueFromInput('bitrate');
            const maxFps = this.getNumberValueFromInput('maxFps');
            const iFrameInterval = this.getNumberValueFromInput('iFrameInterval');
            const maxWidth = this.getNumberValueFromInput('maxWidth');
            const maxHeight = this.getNumberValueFromInput('maxHeight');
            const displayId = this.getNumberValueFromInput('displayId');
            const codecOptions = this.getStringValueFromInput('codecOptions') || undefined;
            let bounds: Size | undefined;
            if (!Number.isNaN(maxWidth) && !Number.isNaN(maxHeight) && maxWidth && maxHeight) {
                bounds = new Size(maxWidth, maxHeight);
            }
            const encoderName = this.getValueFromSelect('encoderName') || undefined;
            return new VideoSettings({
                bitrate,
                bounds,
                maxFps,
                iFrameInterval,
                displayId,
                codecOptions,
                encoderName,
            });
        } catch (error: any) {
            console.error(this.TAG, error.message);
            return null;
        }
    }

    private getFitToScreenValue(): boolean {
        if (!this.fitToScreenCheckbox) {
            return false;
        }
        return this.fitToScreenCheckbox.checked;
    }

    protected buildBody(container: HTMLElement): void {
        // Create empty skeleton — instance fields are NOT available yet (super() is still running).
        // With ES2022 useDefineForClassFields, ALL field declarations (even !:) emit initializers
        // that run after super(), clobbering anything set here. So we store nothing — populateUI()
        // queries these elements from the DOM via this.bodyEl after super() completes.
        const controls = document.createElement('div');
        controls.classList.add('modal-controls');
        container.appendChild(controls);

        const advancedSeparator = document.createElement('div');
        advancedSeparator.classList.add('modal-advanced-separator');
        container.appendChild(advancedSeparator);

        const advancedToggle = document.createElement('button');
        advancedToggle.classList.add('modal-advanced-toggle');
        advancedToggle.type = 'button';
        container.appendChild(advancedToggle);

        const advancedSection = document.createElement('div');
        advancedSection.classList.add('modal-advanced');
        container.appendChild(advancedSection);
    }

    protected override buildFooter(): HTMLElement | null {
        // Create the footer structure — populateUI() will fill in the status element and connect button
        const footer = document.createElement('div');
        return footer;
    }

    private populateUI(): void {
        const controls = this.bodyEl.querySelector('.modal-controls') as HTMLElement;

        // Display dropdown
        const displayIdLabel = document.createElement('label');
        displayIdLabel.classList.add('label');
        displayIdLabel.textContent = 'display:';
        controls.appendChild(displayIdLabel);
        if (!this.displayIdSelectElement) {
            this.displayIdSelectElement = document.createElement('select');
        }
        controls.appendChild(this.displayIdSelectElement);
        this.displayIdSelectElement.classList.add('input');
        this.displayIdSelectElement.id = displayIdLabel.htmlFor = `displayId_${this.escapedUdid}`;
        this.displayIdSelectElement.onchange = this.onDisplayIdChange;

        // ── Video settings group ──────────────────────────────────────────
        // Video codec dropdown
        const videoCodecLabel = document.createElement('label');
        videoCodecLabel.classList.add('label');
        videoCodecLabel.textContent = 'video codec:';
        controls.appendChild(videoCodecLabel);
        const videoCodecSelect = (this.videoCodecSelect = document.createElement('select'));
        videoCodecSelect.classList.add('input');
        videoCodecSelect.id = videoCodecLabel.htmlFor = `videoCodec_${this.escapedUdid}`;
        videoCodecSelect.addEventListener('change', this.onVideoCodecChange);
        controls.appendChild(videoCodecSelect);

        // Encoder dropdown
        const encoderLabel = document.createElement('label');
        encoderLabel.classList.add('label');
        encoderLabel.textContent = 'encoder:';
        controls.appendChild(encoderLabel);
        if (!this.encoderSelectElement) {
            this.encoderSelectElement = document.createElement('select');
        }
        controls.appendChild(this.encoderSelectElement);
        this.encoderSelectElement.classList.add('input');
        this.encoderSelectElement.id = encoderLabel.htmlFor = `encoderName_${this.escapedUdid}`;

        // Max FPS slider
        this.appendBasicInput(controls, {
            label: 'max fps',
            id: 'maxFps',
            range: { min: 1, max: 60, step: 1 },
        });

        // ── Audio settings group ──────────────────────────────────────────
        // Audio codec dropdown
        const audioCodecLabel = document.createElement('label');
        audioCodecLabel.classList.add('label');
        audioCodecLabel.textContent = 'audio codec:';
        controls.appendChild(audioCodecLabel);
        const audioCodecSelect = (this.audioCodecSelect = document.createElement('select'));
        audioCodecSelect.classList.add('input');
        audioCodecSelect.id = audioCodecLabel.htmlFor = `audioCodec_${this.escapedUdid}`;
        controls.appendChild(audioCodecSelect);

        // Audio source dropdown. Three options:
        //   playback — capture playback and also keep audio on the device (Android 13+)
        //   output   — capture the whole output; device goes silent during the session
        //   mic      — capture the device microphone
        const audioSourceLabel = document.createElement('label');
        audioSourceLabel.classList.add('label');
        audioSourceLabel.textContent = 'audio source:';
        controls.appendChild(audioSourceLabel);
        const audioSourceSelect = (this.audioSourceSelect = document.createElement('select'));
        audioSourceSelect.classList.add('input');
        audioSourceSelect.id = audioSourceLabel.htmlFor = `audioSource_${this.escapedUdid}`;
        audioSourceSelect.addEventListener('change', () => {
            this.chosenAudio.source = audioSourceSelect.value as AudioSource;
        });
        audioCodecSelect.addEventListener('change', () => {
            this.chosenAudio.codec = audioCodecSelect.value;
        });
        controls.appendChild(audioSourceSelect);

        // Enable-audio checkbox; showAudio below fills in all three
        const audioEnabledLabel = (this.audioEnabledLabel = document.createElement('label'));
        audioEnabledLabel.classList.add('label');
        audioEnabledLabel.textContent = 'enable audio:';
        controls.appendChild(audioEnabledLabel);
        const audioEnabledCheckbox = (this.audioEnabledCheckbox = document.createElement('input'));
        audioEnabledCheckbox.type = 'checkbox';
        audioEnabledCheckbox.id = audioEnabledLabel.htmlFor = `audioEnabled_${this.escapedUdid}`;
        audioEnabledCheckbox.addEventListener('change', () => {
            this.chosenAudio.enabled = audioEnabledCheckbox.checked;
            this.onAudioEnabledChange();
        });
        controls.appendChild(audioEnabledCheckbox);
        this.showAudio();

        // ── Overall bitrate (covers video + audio + control) ─────────────
        this.appendBasicInput(controls, {
            label: 'bitrate',
            id: 'bitrate',
            range: { min: 524288, max: 8388608, step: 524288, formatter: Util.prettyBytes },
        });

        // Set up the advanced toggle button (already in DOM from buildBody)
        const advancedToggle = this.bodyEl.querySelector('.modal-advanced-toggle') as HTMLButtonElement;
        const advancedText = document.createTextNode('advanced ');
        advancedToggle.appendChild(advancedText);
        const advancedChevron = (this.advancedChevron = document.createElement('span'));
        advancedChevron.classList.add('chevron');
        advancedChevron.innerHTML = '\u25bc';
        advancedToggle.appendChild(advancedChevron);
        advancedToggle.addEventListener('click', this.toggleAdvanced);

        // Fill advanced section
        const advancedSection = this.bodyEl.querySelector('.modal-advanced') as HTMLElement;
        this.advancedSection = advancedSection;

        // I-Frame interval
        this.appendBasicInput(advancedSection, { label: 'i-frame interval', id: 'iFrameInterval' });

        // Fit to screen toggle
        const fitLabel = document.createElement('label');
        fitLabel.textContent = 'fit to screen';
        fitLabel.classList.add('label');
        advancedSection.appendChild(fitLabel);
        const fitCheckbox = (this.fitToScreenCheckbox = document.createElement('input'));
        fitCheckbox.type = 'checkbox';
        fitCheckbox.id = fitLabel.htmlFor = `fit_to_screen_${this.escapedUdid}`;
        fitCheckbox.addEventListener('change', () => {
            this.onFitToScreenChanged(fitCheckbox.checked);
        });
        advancedSection.appendChild(fitCheckbox);

        // Keep the device awake while it is plugged in, to any charger. Off by
        // default, like desktop scrcpy's --stay-awake.
        const stayAwakeLabel = document.createElement('label');
        stayAwakeLabel.textContent = 'stay awake';
        stayAwakeLabel.classList.add('label');
        stayAwakeLabel.title = 'keep the device awake during this stream, while it is plugged in to any charger';
        advancedSection.appendChild(stayAwakeLabel);
        const stayAwakeCheckbox = (this.stayAwakeCheckbox = document.createElement('input'));
        stayAwakeCheckbox.type = 'checkbox';
        stayAwakeCheckbox.id = stayAwakeLabel.htmlFor = `stayAwake_${this.escapedUdid}`;
        stayAwakeCheckbox.checked = settingsService.getDeviceVideo(this.udid)?.stayAwake === true;
        advancedSection.appendChild(stayAwakeCheckbox);

        // Max width / Max height
        this.appendBasicInput(advancedSection, { label: 'max width', id: 'maxWidth' });
        this.appendBasicInput(advancedSection, { label: 'max height', id: 'maxHeight' });

        // Codec options
        this.appendBasicInput(advancedSection, { label: 'codec options', id: 'codecOptions' });

        // Settings row
        const settingsRow = document.createElement('div');
        settingsRow.classList.add('modal-settings');

        const resetSettingsButton = document.createElement('button');
        resetSettingsButton.classList.add('button');
        resetSettingsButton.textContent = 'reset';
        resetSettingsButton.addEventListener('click', this.resetSettings);
        settingsRow.appendChild(resetSettingsButton);

        const loadSettingsButton = document.createElement('button');
        loadSettingsButton.classList.add('button');
        loadSettingsButton.textContent = 'load';
        loadSettingsButton.addEventListener('click', this.loadSettings);
        settingsRow.appendChild(loadSettingsButton);

        const saveSettingsButton = (this.saveSettingsButton = document.createElement('button'));
        saveSettingsButton.classList.add('button');
        saveSettingsButton.textContent = 'save';
        // Until the probe answers, the codec and encoder lists are empty: a
        // save then would store blanks over a good row. onProbeResult enables
        // it; after a failed probe it stays disabled, like connect.
        saveSettingsButton.disabled = true;
        saveSettingsButton.addEventListener('click', this.saveSettings);
        settingsRow.appendChild(saveSettingsButton);

        this.bodyEl.appendChild(settingsRow);

        // Footer: populate the status element and connect button
        const footer = this.frameEl.querySelector('.modal-footer');
        if (footer) {
            const statusElement = document.createElement('span');
            statusElement.classList.add('status-text');
            this.statusElement = statusElement;
            footer.appendChild(statusElement);

            const connectButton = (this.connectButton = document.createElement('button'));
            connectButton.classList.add('connect-btn');
            connectButton.textContent = 'connect';
            connectButton.disabled = true;
            connectButton.addEventListener('click', this.openStream);
            footer.appendChild(connectButton);
        }

        // Fill the video fields now that they all exist, not only when the probe
        // answers: a dialog whose probe fails still shows what was saved.
        this.updateVideoSettingsForPlayer();
    }

    /** The codec and source dropdowns can be used only while audio is enabled. */
    private onAudioEnabledChange(): void {
        const enabled = !!this.audioEnabledCheckbox?.checked;
        if (this.audioCodecSelect) this.audioCodecSelect.disabled = !enabled;
        if (this.audioSourceSelect) this.audioSourceSelect.disabled = !enabled;
    }

    /**
     * Show the audio group for what is known of the device now: what the user
     * chose here, else what is saved, else the default. A value the device
     * cannot use (its SDK, its encoders) shows as the default; save still keeps
     * a saved one (saveSettings). While the SDK is unknown nothing is ruled out.
     */
    private showAudio(): void {
        const { audioEnabledCheckbox: box, audioSourceSelect: source, audioCodecSelect: codec } = this;
        if (!box || !source || !codec) return;
        const wanted = { ...this.savedAudio, ...this.chosenAudio };

        // SDK<30 → off, checkbox disabled entirely (scrcpy can't capture)
        const captureOk = this.sdkInt === undefined || audioCaptureSupported(this.sdkInt);
        box.checked = captureOk && (wanted.enabled ?? audioEnabledDefault(this.deviceKind));
        box.disabled = !captureOk;
        box.title = captureOk ? '' : 'Android 11+ required for audio capture (device SDK too old)';
        if (this.audioEnabledLabel) this.audioEnabledLabel.title = box.title;

        // `playback` requires Android 13+ (SDK 33) because the `--audio-dup`
        // flag (which keeps device audio) is Android-13-only; below that,
        // playback would just silence the device like `output` does, so it's not
        // worth offering separately.
        const sources: Array<{ value: AudioSource; label: string }> = [
            { value: 'output', label: 'output — silences device during session (default)' },
        ];
        if (this.sdkInt === undefined || audioDupSupported(this.sdkInt)) {
            sources.push({ value: 'playback', label: 'playback — keeps device audio (Android 13+)' });
        }
        sources.push({ value: 'mic', label: 'mic — captures device microphone' });
        source.replaceChildren(
            ...sources.map(({ value, label }) => {
                const opt = document.createElement('option');
                opt.value = value;
                opt.textContent = label;
                return opt;
            }),
        );
        const offered = sources.some((s) => s.value === wanted.source);
        source.value = offered ? wanted.source! : defaultAudioSourceForSdk(this.sdkInt);

        // The first codec offered is opus on most devices; none is until the probe answers
        const options = Array.from(codec.options);
        const option = options.find((o) => o.value === wanted.codec) ?? options[0];
        if (option) codec.selectedIndex = option.index;
        this.onAudioEnabledChange();
    }

    private toggleAdvanced = (): void => {
        if (!this.advancedSection || !this.advancedChevron) return;
        const isExpanded = this.advancedSection.classList.toggle('expanded');
        this.advancedChevron.classList.toggle('expanded', isExpanded);
    };

    private resetSettings = (): void => {
        // As if nothing were saved, whether or not a player is registered
        this.showsSaved = false;
        const preferred = this.getPlayer()?.getPreferredVideoSetting() ?? WEBCODECS_PREFERRED_SETTINGS;
        this.fillInputsFromVideoSettings(preferred, false);
        this.selectDefaultVideoCodec();
        this.savedAudio = null;
        this.chosenAudio = {};
        this.showAudio();
        if (this.stayAwakeCheckbox) this.stayAwakeCheckbox.checked = false;
    };

    private loadSettings = (): void => {
        if (settingsService.bindingOf(this.udid) !== this.binding) {
            this.followBinding().then(
                () => {
                    if (!this.gone) this.loadSettings();
                },
                (err: Error) => {
                    if (!this.gone) this.setStatus(`Load failed: ${err.message}`, 'error');
                },
            );
            return;
        }
        this.showsSaved = true;
        this.updateVideoSettingsForPlayer();
        // With no saved codec to restore, the chosen one stays, with its best encoder
        if (!this.restoreSavedCodec()) this.onVideoCodecChange();
        this.savedAudio = AudioSettingsStore.load(this.udid);
        // With no saved audio to restore, the chosen values stay
        if (this.savedAudio) this.chosenAudio = {};
        this.showAudio();
        // The second try for a dialog whose settings or device were out of
        // reach: without a finished probe, save and connect stay disabled.
        if (!this.probeDone) void this.runProbe();
    };

    private saveSettings = (): void => {
        const videoSettings = this.buildVideoSettings();
        if (videoSettings) {
            // Persist through SettingsService directly. The old path delegated
            // to player.saveVideoSettings(), which silently did nothing when no
            // player class was registered and had no place to store the codec.
            // One merged write keeps settings, fit, codec and stay-awake together.
            const codec = this.videoCodecSelect?.value || undefined;
            settingsService.setDeviceVideo(this.udid, {
                settings: JSON.parse(JSON.stringify(videoSettings)) as Record<string, unknown>,
                fit: this.getFitToScreenValue(),
                ...(codec ? { codec } : {}),
                stayAwake: this.stayAwakeCheckbox?.checked ?? false,
            });
        }
        // Persist the audio group (enable / source / codec) alongside video.
        // ConnectModal.connect-button flow loads these on click via AudioSettingsStore.
        // A saved value the user did not change stays, also where this device or
        // this moment shows another one in its place. With nothing saved or
        // chosen, a default shown before the SDK is known is not worth keeping.
        const nothingChosen = this.showsSaved && !this.savedAudio && Object.keys(this.chosenAudio).length === 0;
        if (
            this.audioEnabledCheckbox &&
            this.audioSourceSelect &&
            this.audioCodecSelect &&
            !(nothingChosen && this.sdkInt === undefined)
        ) {
            AudioSettingsStore.save(this.udid, {
                enabled: this.audioEnabledCheckbox.checked,
                source: this.audioSourceSelect.value as AudioSource,
                codec: this.audioCodecSelect.value,
                ...this.savedAudio,
                ...this.chosenAudio,
            });
        }
        if (this.saveSettingsButton) {
            const original = this.saveSettingsButton.textContent;
            this.saveSettingsButton.textContent = 'saved';
            setTimeout(() => {
                if (this.saveSettingsButton) {
                    this.saveSettingsButton.textContent = original;
                }
            }, 1500);
        }
    };

    private openStream = async (): Promise<void> => {
        // CRITICAL: Read all form values BEFORE close() removes the dialog from DOM
        const videoSettings = this.buildVideoSettings();
        if (!videoSettings || !this.playerName) {
            // A missing player name here is almost always the insecure-origin
            // case; returning silently is what made the connect button look
            // broken rather than blocked.
            if (!this.playerName) {
                const notice = insecureOriginNotice(window) ?? 'Connect failed: the video player is not loaded';
                this.setStatus(notice, 'error');
            }
            return;
        }
        const fitToScreen = this.getFitToScreenValue();
        const playerName = this.playerName;
        const udid = this.udid;
        const displayInfo = this.displayInfo;
        const videoCodec = this.videoCodecSelect?.value;
        const audioCodec = this.audioCodecSelect?.value;
        const audioEnabled = this.audioEnabledCheckbox?.checked ?? audioEnabledDefault(this.deviceKind);
        const audioSource =
            (this.audioSourceSelect?.value as AudioSource | undefined) ?? defaultAudioSourceForSdk(this.sdkInt);
        const encoderName = this.encoderSelectElement?.value || undefined;
        const stayAwake = this.stayAwakeCheckbox?.checked ?? false;

        // Get the device label from the modal header before closing (close() removes dialog from DOM)
        const titleEl = this.dialog.querySelector('.modal-title');
        const deviceLabel = titleEl?.textContent || udid;

        this.close(true);

        const player = StreamClientScrcpy.createPlayer(playerName, udid, displayInfo);
        if (!player) {
            return;
        }
        player.setVideoSettings(videoSettings, fitToScreen, false);
        const params: ParamsStreamScrcpy = {
            ...this.params,
            udid,
            fitToScreen,
            videoCodec,
            audioCodec,
            audioEnabled,
            audioSource,
            encoderName,
            stayAwake,
        };
        const { ConnectModal } = await import('./ConnectModal');
        const deviceKind = this.tracker.getDescriptorByUdid(this.udid)?.deviceKind;
        new ConnectModal(params, player, fitToScreen, videoSettings, deviceLabel, deviceKind);
    };
}
