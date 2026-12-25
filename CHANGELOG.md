# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **A note on release history.** Every version below `0.5.0` was a development
> milestone or a beta. The GitHub Releases of the versions below `0.1.30`
> (bring-up builds, before the app worked on both platforms) have been removed
> so they are not mistaken for finished releases. Every git tag is kept, so the
> history stays browsable and the entries below are unchanged. **`0.5.0` is the
> project's first production release.** Betas after it are numbered
> `0.5.1-beta.N`.

## [Unreleased]

### Added
- **Config stream has a "stay awake" option in advanced settings** (#1021, contributed by `antonioag95`). Off by default, like desktop scrcpy's `--stay-awake`. The choice is saved with the device's other stream settings when you click **save**, and the card's **connect** button then honors it too. While such a stream is open and the device is plugged in to any charger, its own screen timeout no longer locks it mid-session: the server turns on Android's `stay_on_while_plugged_in` for the first stream that asks and puts the device's own value back when the last one ends, unless something else has changed the setting meanwhile. A second server on the same device puts the right value back too, in whatever order their streams end; if the server that asked first ends first, the device may use its own screen timeout while the other's stream is still open. The app does this itself instead of passing `stay_awake` to scrcpy-server, whose cleanup would undo it for a second viewer and does not run below Android 9. The old value is saved in the server's database before the setting is changed, under the device's serial, so one phone on USB and Wi-Fi counts as one. A device that reports no usable serial (none, or a placeholder many devices share, as Android emulators do) is left alone: its stream runs without this, and the server log says so. If the server is killed or the device drops off before the value is back, the server keeps trying every few seconds while the device is connected, over USB or Wi-Fi, until it is (`src/server/stayAwake.ts`). `startStream` takes it as `stayAwake`. Requested in #1020.
- **The stream toolbar can send text as key presses** (#1025, contributed by `antonioag95`). A new **send text as key presses** button (two letter Ts) opens a paste box; **send** (or Ctrl/Cmd+Enter) types the text on the device, one key press after another, so the target app must have a focused text field, and new lines and tabs arrive as Enter and Tab. Neither clipboard is touched. A short text, up to 50 to 100 characters, fewer with accents, goes to scrcpy as one message, as in scrcpy's own app. A longer one cannot: Android drops, without a word, every key event that has waited ten seconds in its queue. So the server types it with Android's own `input text`, which waits until the app is through with each key, and the browser hands over the next piece only when the device is through with the last, in pieces sized by the speed of the field. That takes as long as the field needs: in our tests, some 8 to 60 seconds for 2,000 characters; the dialog takes up to 100,000. Meanwhile it stays open and counts the characters sent, which means handed to the device: Android does not say whether a window took them. If the window closes while text is being typed, the rest is lost. **stop**, Escape and × end the typing, with the rest left in the box; the piece that is on its way, at most 300 characters, is still typed, and the dialog says how many characters that is and that they may be on the device already. It also says so if a field is so slow that characters may be missing, or if the connection is lost in the middle. On Android 9 and older, longer texts are written to the device's own log. Keep passwords under 50 characters there, fewer with accents. A page that meets an older server, or a device whose Android version cannot be read, sends short texts only, says so and points at the clipboard button. A short text sent while a longer one is still being typed on the device is not sent: the dialog says to try again in a few seconds, with the text still in the box. Another viewer who starts at the same moment can still mix in. A tap or a key from another viewer, or on the device itself, is not held up by a long text and not dropped, but lands in the middle of it, and one that moves the focus away sends the rest elsewhere; the dialog says to leave the device alone. Characters Android's virtual key map has no key for (`€`, `£`, curly quotes, long dashes, Cyrillic, emoji) are left out, and the dialog names the ones in the text before it is sent (a letter pasted as a base letter and a combining accent, as in macOS file names, is sent as the one letter) and points at **push host clipboard to device**, which carries them. The dialog belongs to its stream (`StreamClientScrcpy.openSendText()`): it closes when the stream stops. The server drops what is sent before its control connection to the device is up, on every start and refresh, so until the device has answered the button is disabled and its tooltip says `not connected`; if the connection is lost while the dialog is open, **send** is disabled and the dialog says to copy the text to keep it, because the toolbar's refresh button can be reached only after closing the dialog, which drops the text. In the app a lost connection also closes the stream window, and the dialog with it. The dialog shows and works on a page whose own stylesheet hides `.modal`, as Bootstrap and Bulma do, and its design tokens are set on the dialog, not on that page. It is readable on `embed.html` in light and dark, where it has no theme button, since that button saves the server-wide theme.
- **CI now fails a pull request whose code names a Docker image `docker-images.json` does not declare.** `build-and-test` runs the shared checker from [bilbospocketses/docker-keeps](https://github.com/bilbospocketses/docker-keeps), pinned to v1.0.0 by commit SHA, right after the spelling gate. It reads the commit under test and fails on an image the code names that the keep file does not list, or a listed one nothing names any more. The new root `docker-images.json` declares the `node` base pin, the three images this repo builds (`ws-scrcpy-web:local`, `:ci` and `:no-node-pty`) and the published `bilbospocketses/ws-scrcpy-web:beta` that smoke row 20.8 pulls, each with its purpose. Two error messages in `tests/e2e/support/dockerStack.ts` that quote `docker pull` take a `docker-keep: ignore` marker, and the checker's checkout is removed before the image build (`.github/workflows/ci.yml`).
- **Right-click the stream's screenshot button for a native-resolution screenshot** (#1026, contributed by `antonioag95`). It calls `POST /api/devices/screenshot?udid=…`, where the server runs `adb exec-out screencap -p` and returns the PNG. This captures the device's full framebuffer instead of the scaled canvas, and leaves no file on the device. The existing left-click canvas screenshot is unchanged. It works on the main display only, and says so for a stream of any other. A device takes one capture at a time; adb is stopped when the browser disconnects, after 20 s without any output, or past 32 MiB. A failure shows its reason in the button's tooltip for 5 s, with the detail in the server log. A locked device or a `FLAG_SECURE` window can still produce a black image, as with the video stream.

### Changed
- **The app's own https accepts TLS 1.3 only.** A browser or device from before about 2020 that knows only TLS 1.2 can no longer connect over https; plain http is unchanged, and so is a reverse proxy in front of the app, which has TLS settings of its own. With **plain http exposure** on **https only** or **redirect to https**, such a device cannot reach the app at all from another machine. It needs a newer browser, or that setting (Settings → Local HTTPS) left on **open**, which lets it reach the app over plain http but not play video from another machine, because that still needs https. This covers the Local HTTPS listener and every secure entry of an advanced `server` array in `config.json`. Such an entry's `minVersion`, `maxVersion`, `secureProtocol` or `secureOptions` can no longer ask for an older version: the request is ignored, the listener starts on TLS 1.3, and the log names what was ignored (`src/server/tls/tls13Only.ts`).
- **Dependency updates.** `ws` 8.23.4 (it fixes four advisories, see Security), `openpgp` 6.3.3 and the `@sigstore` packages in the app; `@biomejs/biome` 2.6.11 (its `biome.json` schema and formatting moved with it), `@playwright/test` 1.66.1 (with `qa-manifest.json`'s `playwrightVersion`), `typescript` 7.1.2, `vitest` 5.1.2, `jsdom` 31.3.0, `webpack` 5.114.1, `webpack-cli` 7.3.3, `@swc/core` 1.16.32 and `tsx` 4.23.16 in the build; and the GitHub Actions the workflows use.
- **The build names its minifier: terser, as before.** `webpack` 5.114 brings one of its own and uses it unless another is named. `terser` and `minimizer-webpack-plugin`, which came with webpack, are now dependencies of the build itself, and a production build fails if any of its JavaScript is not what terser makes of it (`webpack/minifier.ts`).
- **docs: the Docker image has moved.** The old `jchapz30/ws-scrcpy-web` path gets no releases after 2026-12-09, and the README, the technical guide and the release guide now say so.
- **Every adb command the server runs now asks Windows for no console window**, as starting the adb daemon already did, and so do the version checks of Node.js and mkcert. The device shell's adb is the one exception: it runs in a pseudo-terminal, not as a plain child process.
- **docs(smoke): the stream-link sign-in row is 18.24, not 18.23.** 0.5.12 numbered it 18.23, an id the register already gives a finding (in open mode a logout closes that browser's sockets), which future rows must skip. Row, register entries and the `auth.spec.ts` title move to 18.24; the finding keeps 18.23.
- **docs: the technical guide says the device list leaves a service install's stale-token reload to the hand-off.** Its per-instance token paragraph said a stale-token 403 always stops the retry loop and reloads the page; since 0.5.11 (#983) the loop keeps retrying while an install hand-off is in progress (`isInstallHandoffInProgress`), and §19.4's install bullet now says the hand-off owns that reload.
- **docs: the technical guide's environment-variable table (§9.4) lists `WS_SCRCPY_CA_ROOT_RATE_WINDOW_MS`**, 0.5.12's ca-root rate-window seam, beside the other test seams; its row matches the README's.
- **docs(smoke): register row 21.10 no longer says "ten downloads within 60 s".** Since 0.5.12 its spec-owned server runs a one-hour rate window through `WS_SCRCPY_CA_ROOT_RATE_WINDOW_MS`, so the eleven requests share one window however slowly they run.
- **docs: CONTRIBUTING.md says how a test waits.** A unit test uses `waitFor` from `src/testSupport/waitFor.ts` (120 s, failing as `HUNG`), never a short `vi.waitFor` budget; e2e waits follow `tests/e2e/README.md`'s "Waits are hang guards, never speed checks" section.
- **docs: the technical guide's service components table (§19.6) gains `launcher/src/servy_recovery.rs`**, 0.5.11's crash-recovery install flags and the startup repair of a service installed before them.
- **docs: the README's feature list names stream links**: the connect button's link opens that device's stream, can be bookmarked, and opens in a new tab on ctrl/cmd+click or middle-click.
- **docs(smoke): register rows 7.1 and 7.4 say they are quiet-box-only timing rows**, as `device/connect.spec.ts` has marked them since 0.5.12 (#996): their latency bounds are the behavior under test.
- **docs: the README's glibc requirement says 2.34, not 2.31.** The node-pty prebuilts have had a 2.34 floor since 0.5.12 (#992), so RHEL 9, Ubuntu 22.04 and Debian 12 or newer work, and Ubuntu 20.04 or Debian 11 cannot load the terminal binary.
- **docs(e2e): the e2e README says how a spec waits.** A new section, "Waits are hang guards, never speed checks", points at `WAIT_MS` and `TEST_MS` in `support/timeouts.ts` and at the no-progress download waits in `support/downloadWait.ts` (#996), so a new spec does not reintroduce a short timeout.

### Fixed
- **A stream no longer loses what the device sends first.** The server could drop the first packets of the picture and of the sound while it was still reading how the stream is set up, and with them the full picture that a stream begins with. The stream window then stayed black until a new full picture had been asked for, which could take about five seconds. Everything is now passed on from the first packet.
- **The page says so when the browser cannot play any video format the device offers.** Such a stream, for example of a device that offers only H.264 in a browser without H.264, was started all the same, and its window stayed black without a word. Now none is started: the stream window, the embed page and `onError` of `startStream()` say `This browser cannot play any video format this device offers.`, and the config-stream dialog shows it with **connect** grayed out. A format named by an embedding page that the browser cannot play gives way to H.264, as before, or, when the browser cannot play that either, to one that both sides know. And a browser whose decoder keeps refusing a stream no longer has the device restart its video encoder without end: after asking three times in a row without a picture the page waits for the next full one that comes by itself.
- **A write-protected file no longer stops a save or an update on Windows.** When a file that the app replaces, such as its settings file or a program it keeps up to date, had the read-only attribute, Windows refused the replacement, and the save or the update failed. It is now replaced, as on Linux, and a settings file stays write-protected. If the replacement fails for another reason, the old file is left whole and write-protected as it was.
- **One sound packet the browser cannot decode no longer silences the rest of the stream.** The browser closes its audio decoder when it rejects a packet, and the page only logged the error, so a single empty or invalid Opus or AAC packet, or a single empty FLAC one (Chrome played on past an invalid FLAC packet when tested), meant no sound until the stream was reopened. An empty packet is now dropped, and after an error a new decoder takes over with the same codec settings: packets already queued behind the rejected one are lost, then the sound continues. A stream that is rejected throughout does not retry forever: after 10 errors in a row with nothing decoded, the browser console says once that sound is off and why. Closing a stream while its audio is still starting no longer logs `Failed to start audio` (`src/app/audio/AudioPlayer.ts`).
- **The picture no longer stays old after the connection or the browser fell behind.** When a browser cannot keep up, the server drops video and sound until the backlog is gone, then asks the device for a full picture (a keyframe) to continue from. It asked only when a video packet was the first to find the backlog gone. With sound on that is often an audio packet, and then nothing was asked for: the sound came back while the picture stood still until the device sent a keyframe for another reason. With sound off and nothing moving on the device, no packet came at all, and the page kept showing the picture from before the dropped frames until something moved. The server now also checks four times a second while a backlog lasts, and asks once per backlog, whoever finds it gone, and not at all when no video was dropped. The log lines for falling behind and catching up, missing in the same cases, are now always written (`src/server/StreamCongestion.ts`, `src/server/ScrcpyConnection.ts`).
- **Sound no longer stays late after the connection stalled.** The sound held back by a stall arrives all at once, and the browser played all of it at normal speed, so everything after it stayed late, by up to the length of the stall, until the stream was reopened. The player now drops the delay, with one short skip, about 10 seconds after the connection has recovered. On a connection that stalls every few seconds it keeps the delay, because that is what bridges the next stall. A stall now and then may cost one gap and one skip (`src/app/audio/PcmWorklet.ts`).
- **Sound that waits for a click starts with the present, and no longer fills memory.** A browser plays nothing until the first click in the page, and may suspend the sound again later, for example for a tab in the background. All the sound of that time was queued, so memory grew for as long as it lasted, and the sound then came back that much too late. The player now keeps only the newest 0.2 seconds meanwhile and starts with those. A click, a key or a touch also brings the sound back when the browser paused it again, not only the first time. On a touch screen, a tap on the picture now starts the sound as well: until now only a tap elsewhere in the page did, so a stream opened by its link could stay silent (`src/app/audio/AudioPlayer.ts`).
- **The server log now shows whether the device sent any sound.** It named only the audio codec, so "the device sends no sound" and "the browser does not play it" looked the same. It now logs the first audio config packet and the first audio packet, and every session ends with an `audio summary` line (config, packets, bytes) after its `stream summary`, whose format is unchanged. A viewer who leaves before the device has answered no longer makes the summary report the time since 1970; it says `0ms` (`src/server/StreamDiagnostics.ts`).
- **A device that reports no serial can be named (#1003).** Typing a name on the card of a device with no `ro.serialno`, such as a redroid container, saved nothing while the card showed the name until the next refresh, and a name typed when connecting never appeared. Devices that report a placeholder serial many devices share (`unknown`, `0123456789ABCDEF`, the Android emulator's) all got the same name. Both kinds are now named by the address they are connected at (a local emulator by its adb id, such as `emulator-5554`), as their stream settings already are, so two such devices keep two names, on the card and in a rescan, also when they were connected from a scan hit that advertised a made-up serial. The name belongs to the address: if the device's address changes, name it again, and another such device that later gets the old address shows the old name. A device with a serial of its own does not take it. **A name saved earlier for a network device with a placeholder serial, or for an Android emulator, a local one included, is no longer shown,** because nothing records which of the devices it was meant for; name each one again.
- **A name typed on a scan hit no longer renames the wrong device for good.** A hit can advertise a serial that belongs to another device, or that the device made up. The typed name was saved under that serial and stayed there. It still shows there at once, but if the device turns out to be another one, disconnects or is connected again under another serial before it has answered, the advertised one gets its own name back. A connect that fails keeps the typed name too, for good once that device is connected in any way. Until then the name goes when the device leaves adb's list or is disconnected, when another device answers at the address, or, after ten minutes, with the next connect that has a name or comes from such a hit, unless it is your own from a hit of that same device with no new name.
- **Connecting from a scan card no longer renames a device to the name the scan offers.** The card's name box starts with the name on file for that address, and connecting sent it as if it had been typed, so a phone at an address another device had before lost its own name to it. Only a name you type is sent now. A name that an earlier version kept only under a device's network (MAC) address is still offered, but is saved for the device only once you edit it.
- **A name that cannot be saved while connecting is no longer lost without a word.** The device connects as before, the reason goes to the log, and the connect form or the scan card says "connected, but the name could not be saved" and keeps the typed name, so that you can try again. `POST /api/devices/connect` still answers with a success, with `nameSaved: false` added.
- **The name typed last for a device wins.** A name typed when connecting waits until the device can be identified, and could then replace a newer one, given on the device's card or at a second address in the meantime.
- **`POST /api/devices/scan`, the old scan route kept for other programs, no longer records serials that devices make up,** and it finds the name of a device without a serial as the scan dialog does. The fields of its answer are unchanged.
- **A device name that could not be saved says so.** The card showed the new name even when the server refused it or could not be reached. The name box now stays open with what was typed and says "name not saved, try again". Enter and a click on the checkmark together send one save. For other programs: `PUT /api/devices/labels`, which took any serial, now answers `503` while the server has not read the device yet, and `400` for a serial that many devices report, unless that is the device's adb id.
- **The file browser no longer deletes files you cannot see.** While a folder was still loading, the select-all box acted on the folder you had just left. Those files stayed selected, unseen, when the new listing came in, and a later **delete** removed them along with the ones you had picked; the question before it named only a number. The icon size picker did the same: it took the list off the screen and left its selection, and a working **delete**, behind. Now nothing can be selected or deleted unless its list is on screen, every listing starts with nothing selected, and **delete** acts only on selected files you can see. That covers the filter too: a selected file the filter hides is not counted and not deleted, as **download** already left it out. It is selected again when the filter shows it.
- **The file browser no longer mixes two folders.** Two listings that came in at the same time shared one list, so a file of one folder could be shown in the other, and deleting it there removed the other folder's file of the same name. Each listing now has its own, and the answer for a folder you have already moved on from is ignored. When an upload or a delete ends while another folder is opening, the browser goes on to that folder instead of back to the old one.
- **The file browser shows file names exactly.** A name that starts or ends with a space was listed without it, so opening, downloading or deleting that file acted on the file without the space, if there was one.
- **The file browser's footer and select-all box say what is true.** No old count stays while a folder loads, select all is out of use and unticked over an empty list, unticking it leaves the files the filter hides selected, and the reason a delete failed stays for its 10 seconds instead of going when the folder is read again.
- **A folder the file browser cannot open says so.** A folder you may not read, or one that failed to load half way, looked like an empty folder or a short one, and a folder that could not be looked up stayed at `loading...`. The list now says `could not open this folder: <reason>`, shows none of a partial listing, and leaves the breadcrumbs to go on from there. Sorting or filtering while a folder loads no longer shows `empty directory`.
- **Transfers in the file browser survive the icon size picker, and a failed one says so.** Choosing an icon size opened a second connection to the device and kept the first one's upload handler, which got every dropped file; once the first connection was gone, dropped files went nowhere. The file browser now keeps a connection that still works, with the transfers running on it, and replaces one that does not. An upload or download that cannot start, is refused or is cut off says `upload failed: <file>: <reason>` or `download failed: <file>: <reason>` in the footer for 10 seconds, and no longer counts as running.
- **The file browser connects again after a lost connection.** Opening a folder makes a new connection; before, the click did nothing until the window was reopened. If the server does not answer, the list says `could not open this folder: could not reach the server` instead of staying at `loading...`, and the breadcrumbs try again. The browser can also open a connection of its own when the device list has none; before, it closed that connection at once.
- **Links in the file browser open.** `/sdcard` and every other link to a folder did nothing on a click, and a link to a file had no download button. A link now opens, or downloads, what it leads to, under its own name, and keeps the arrow that marks it; a broken link is still listed and does nothing. Deleting a link removes the link, never what it leads to: a path is now deleted without a slash at its end, through which Android's `rm` would follow it. Works on Android 6 too, whose `stat` cannot follow links.
- **A folder with names Android does not let you read shows the others.** One such name, as there can be in `/`, failed the whole folder. The list now shows every name there is, and above them `some of this folder could not be read: <reason>`. When adb itself fails, the folder still does not open. A name the device says nothing about is no longer shown as a file, one deleted meanwhile is left out, and a file over 4 GB is no longer missing from the list.
- **A double click on a folder no longer closes the file browser.** The window shrank to one line while the folder loaded, so the second click landed beside it, which closes it. Its height is now fixed.
- **The file browser gives the device's own reason.** `could not open this folder`, `download failed` and `delete failed` showed the whole adb command, with paths on the server. They now say, for example, `ls: /data: Permission denied`, or `the device did not answer in time`. An upload the device itself refuses is reported too, but can still show a path on the server in place of the reason.
- **An upload no longer lands inside a folder of the same name.** adb put such a file into the folder, or the folder a link of that name leads to, under a temporary name, and the upload counted as done. It is now refused: `upload failed: <file>: a folder has this name`.
- **Two uploads of one name at the same time are counted as two.** They shared one row, and when the first was done the file browser could close without asking `transfers in progress — close anyway?` while the second still ran. Each has its own row now.
- **An upload whose file can no longer be read leaves nothing behind.** The server kept waiting for the rest, with a temporary file, until the file browser was closed, and an upload stopped right at its start could leave its temporary file for good.
- **An upload goes to the folder you drop it on.** A file dropped while a folder was still at `loading...` went to the folder you had just left, and replaced a file of the same name there. It now goes to the folder being opened, and stays with it when you open another before the upload has begun. Its row is shown in that folder only, and when it is done only that folder is read again, so a selection you made elsewhere stays.
- **A full or locked temporary folder no longer ends the server.** The error of the file that an upload is kept in on the server was caught by nothing, so one upload could stop every stream. That upload now fails, with `upload failed: <file>: the server could not store the file: no space left on device`, and nothing else does. A file that was not stored whole is never sent to the device.
- **Every transfer that fails is counted and named.** When several failed, the footer named only the last, as if the others had worked. It now says, for example, `3 downloads failed: a.mp4, b.mp4, c.mp4: files over 50 MB cannot be downloaded yet`: up to five names, then `(+N more)`, with every name in the browser's console. An upload that could not begin names its file too.
- **A long delete is no longer called failed after 30 seconds.** A folder with very many files was given up on with `the device did not answer in time` while the device may still have been deleting. The server now waits for as long as the device takes, and the footer says `deleting N items on the device...` meanwhile, also beside another message. A browser, or a proxy in between, may give up earlier; the footer then says `no answer from the server; the device may still be deleting`, and no longer that the delete failed. When the reason names something inside the folder, it ends in `the rest of it may be deleted`. When the delete ends, the folder it was in is read again, and so is one opened inside a deleted folder; the ticks and the filter of any other stay.
- **Uploads go on after 32,766 of them, and leave no temporary file on Windows.** The number of an upload no longer fitted into the server's answer then, and none began until the server was started again. A file browser closed while the device was storing an upload could leave the whole file in the temporary folder of a Windows server.
- **The folders the file browser never deletes are protected under every name.** Deleting `/data`, `/sdcard` and the like was refused by the path as it was written, so `//data`, or `/data` reached over a link such as `/proc/self/root`, got through. The device now says where the folder that holds the item really is, and deletes from that very folder; `delete failed: <path>: refusing to delete a protected root: /data` names the real one, and a device that does not say deletes nothing. The other places where Android mounts the same storage, such as `/data/media/0` and `/mnt/user/0`, are protected too, for every user of the phone.
- **A whole SD card or USB drive is not deleted in the file browser.** One click and one confirmation on its folder in `/storage` deleted everything on it. The footer now says `delete failed: refusing to delete a whole SD card, USB drive or other storage: /storage/1234-ABCD. Select what is on it instead, or format it in the phone's settings`. Files and folders on it are deleted as before. Not recognized is a drive one level deeper, such as `/storage/external_storage/sda1`, as some TV boxes may have it.
- **A download is the whole file or fails.** A file the device refused to read, or no longer had, was saved as a small file with the error message in it, and one cut off under way as a part of itself. Now `download failed: <file>: <reason>` says so and nothing is saved. Empty files, files that are still being written and files under `/proc` and `/sys` download as before.
- **A file over 50 MB says that it cannot be downloaded yet.** Such a download always failed: without a word in 0.5.13, and now with `download failed: <file>: files over 50 MB cannot be downloaded yet`, before anything is read.
- **The config-stream dialog keeps what you save, and connect uses it.** In 0.5.13 a saved h264 came back as h265 when the dialog was opened again, and saved audio settings could be lost (#1016, #1028; #1018, contributed by `antonioag95`).
  - **Video codec and encoder.** The chosen codec was never stored, only the encoder. It is now stored beside the other video settings, and a later partial write no longer drops it. The dialog brings back the codec and its encoder, and an encoder saved blank (the device's default) stays blank. Settings saved by 0.5.13 open on the codec their encoder belongs to. The dialog also loads and saves video settings when the browser has no usable player.
  - **Audio.** Saving before the device probe had answered, or after it had failed, stored an empty audio codec, and the whole audio row was then ignored: audio turned off came back on. **save** is now grayed out until the probe answers, and stays so when it fails. A row 0.5.13 stored that way is read with the default codec, opus, and its other choices intact.
  - **The card's connect button** streams with the saved codec and encoder. The stream window opens at once, as before, and checks them against its device probe: a codec the device cannot encode any more, or this browser cannot decode, is dropped for automatic selection, an encoder it no longer has is replaced by the best one for that codec, and when the probe fails only the codec is sent, so scrcpy never stops on an unknown encoder.
  - **A stream stopped before it has connected** no longer starts anyway, unseen: closing the stream window while the device is still being probed, or calling `stop()` right after `startStream()`. Pressing **Refresh stream** that early no longer opens a second stream, on the wrong codec.
  - **A device used in the first moments after it appears** gets its saved settings, audio included. When its serial became known while the settings were being fetched, the dialog and **connect** used the defaults, and a save then wrote those over the saved ones. When its Android version was not known yet, the dialog showed audio as off with "Android 11+ required", a save stored that, and **connect** streamed without audio. The dialog now takes the version from its device probe, and until it is known audio is asked for and the server decides. A change saved while the device had no serial is no longer missing from the page once the serial is back.
  - **save keeps the saved audio values you did not change**, also when the device cannot use one of them at that moment (its Android version, or no list of audio encoders). The card's **connect** then asks an Android 11 or 12 device with **playback** saved for its whole audio output, as the dialog does; it would have no sound otherwise.
  - **Saved settings that cannot be read are reported.** The dialog stayed blank and **connect** did nothing. The dialog now says why and keeps **save** and **connect** disabled, and **load** tries again, also after the device itself did not answer; the card's **connect** shows `stream failed: <reason>` in the stream window. For pages that embed the library, `startStream()` now calls `onError` once when it cannot read the device's settings or fails in any other way before the stream connects, and takes its view off the page; it used to leave an unhandled promise rejection, for the settings without calling `onError` at all. That holds too when building the view itself fails.
  - **An embedding page can start a stream again from inside `onError` or `onDisconnect`.** The container of a stream that had ended stayed marked as active until `stop()` was called on its handle, so `startStream()` threw. It is now free before either callback runs, and `stop()` on the old handle does nothing to the new stream.
  - **Opening the dialog again right after closing it** shows the device's own values. While the closed dialog was still fading out, about a quarter of a second, the new one showed 50 fps and a bitrate of 524288, and **save** and **connect** used those.
  - **load and reset cover the whole dialog.** **load** also brings back the saved audio settings. **reset** also resets the codec, the encoder and the audio settings, and works when the browser has no usable player. Both now set max width and height correctly after **fit to screen** was ticked. When the probe fails, the dialog still shows the saved video values.
- **Hardware encoders are listed again, and picked by default** (#1017; #1018, contributed by `antonioag95`). The probe matched names case-sensitively and only with a dot on both sides of the codec, which dropped names such as `OMX.Exynos.AVC.Encoder` and `OMX.qcom.video.encoder.avc` and could leave only Android's software encoders. It now matches a whole part of the name in any case, lists each encoder once, and leaves out `.secure` variants, which scrcpy cannot open. The dialog selects a hardware encoder over a software one, whichever is listed first. A device whose settings were saved in 0.5.13 keeps the encoder saved with them; to switch to a hardware one, choose it in the dialog's **encoder** list (switching **video codec** first if it belongs to another codec) and press **save**. When `dumpsys media.player` lists no video encoder, as can happen on Android 9 and 10, the probe asks scrcpy for the list, as it already did for older devices. Audio encoders are matched the same way, so one whose name ends with its codec, such as `OMX.vendor.audio.encoder.aac`, now counts in the dialog's audio codec list and when the server picks a codec for a device without the requested one.
- **A stream that has ended gives the keyboard back to the page.** On a page that embeds a stream, `embed.html` included, typing, Tab and shortcuts did nothing after the stream had ended, until `stop()` was called. Ticking **Capture keyboard** or **UHID Input** on an ended stream no longer takes the keyboard either. **Refresh stream** on an ended stream brings back the input the toolbar's boxes show, now also touch and mouse, in the mode the toolbar shows. It also marks the container as in use again, so another `startStream()` there throws as documented; if another stream has started there meanwhile, Refresh does nothing.
- **`keyboard: false` works.** `startStream()` and `embed.html` accepted the option and ignored it, so a page that had asked to keep its keys lost them while the stream ran. Capture now starts off, the toolbar's **Capture keyboard** box shows it, and ticking the box turns it on.
- **UHID input works again after Refresh stream.** The virtual keyboard and mouse end with the connection they were created on, and were not created on the new one: with **UHID Input** ticked, a refresh left the keyboard, the mouse and touch dead until the box was unticked and ticked. The same happened when the box was ticked before the stream had connected; closing the stream that early also left the page without its keyboard.
- **Switching UHID input off gives the keyboard back to the stream** when **Capture keyboard** is ticked; it had to be unticked and ticked first. Ticking that box while UHID is on no longer sends every key twice.
- **The install and update buttons in the Dependencies panel are readable in the light theme.** They were dark green on dark green. They now take their colors from the theme.
- **The home page no longer stops at a video player that fails to load.** The device list and the saved settings still work, and the config-stream dialog's **connect** says that the player is not loaded.
- **The server stops quickly again, and leaves no adb behind.** With a browser page open while the server started, a stop by signal (Ctrl+C, `systemctl stop`, `docker stop`, the tray on Linux) took the full 10 s of the exit watchdog (now about 2 seconds on Linux), and the adb it had just stopped was running again. Two starts of the device tracker had each armed a poll timer, and the stop cleared one; the other kept the process alive and its next poll started adb again. The tracker now starts once however many pages ask for it, its stop also ends the retries of its devices, and once a shutdown has stopped adb nothing in the server starts it again. The same holds while an app update or an adb update replaces files, which on Windows also keeps `adb.exe` free for the swap. A shell opened at such a moment does not start, and its window says why (`src/server/AdbDaemonManager.ts`, `src/server/goog-device/services/ControlCenter.ts`).
- **Updating adb from the Dependencies panel ends open streams cleanly.** The update stops the running adb, which killed every open stream under its viewer, who saw `stream failed: scrcpy-server exited`. The streams are now closed first as a deliberate stop, as a server stop or an app update does, a device kept awake by one gets its own setting back before adb stops, and new streams are accepted again as soon as adb is replaced (`src/server/DependencyManager.ts`, `closeStreamsBeforeAdbStops` in `src/server/shutdownHelpers.ts`).
- **The first picture no longer waits for a 5 s watchdog on streams that start without a config packet** (#1021, contributed by `antonioag95`). In some H.264 and H.265 streams, those of an SM-A515F among them, media frames came first and no SPS/PPS until something asked for a keyframe, so the browser could not configure its decoder and showed black. Until now the asking was left to the browser's 5 s decode watchdog and the server's 8 s check. The server now sends `TYPE_RESET_VIDEO` as soon as the first media frame arrives with no config packet before it, and the device answers with both. The contributor measured about two seconds instead of five to seven on that phone. An encoder that has sent nothing yet is still left alone until the 8 s check, because a reset would start it over. The same goes for AV1, which the browser also configures from a config packet. The server no longer asks on VP8 and VP9 streams: they need no config packet, and at the 8 s check one without it had its encoder restarted up to three times for nothing (`src/server/ScrcpyConnection.ts`). Reported in #1019.
- **The connect modal no longer clips the bottom of the mirror or leaves a black strip on its right** (#1024, contributed by `antonioag95`). The canvas height cap now accounts for the modal header (`4rem`, not `2.5rem`), so the Android navigation bar is not cut off. The header no longer counts toward the modal's width (`contain: inline-size`), so a long device name or a short window cannot widen the body and show a black strip beside the mirror; the name is cut short instead, with the whole of it in its tooltip. In a window too short for every toolbar button the toolbar now scrolls, on the embed page too, where the last buttons used to be cut off. A decoded frame whose coded size equals its display size, or exceeds it by at most 128 pixels of alignment padding in each dimension (1080 coded as 1088, or as 1152 with VP9), is now scaled to fill the canvas, also when it is a few pixels smaller than scrcpy's metadata size. A frame with a larger difference is drawn as before (`src/app/player/videoFrameDraw.ts`).
- **Stopping a stream with UHID input on gives the keyboard and mouse back at once.** The UHID handlers were detached only when the socket reported its close, so until then the page still lost its keys to a stream that was gone, and for good if its codec check had failed before there was a socket. The release of a held key and the removal of the virtual keyboard and mouse also came too late to reach the phone; they are now sent before the socket is closed (`src/app/googDevice/client/StreamClientScrcpy.ts`).
- **Selecting text in a dialog with the mouse and letting go outside it no longer closes the dialog.** The browser reports that as a click on the backdrop. A backdrop click now counts only if the press did not begin inside the dialog, in every dialog (`src/app/ui/Modal.ts`).
- **The release of a key held down when keyboard capture ends is sent to the device.** Turning **Capture keyboard** off, turning UHID input on, refreshing or stopping the stream left it down there, since its release was no longer forwarded. The release is now sent when that happens, and only once: what the user does with the key afterwards goes nowhere until it is pressed again. If you close or refresh the stream while you hold a key, the release can still be lost now and then; pressing the key again in a new stream frees it (`src/app/googDevice/KeyInputHandler.ts`).
- **A key held down while the window loses the focus comes up on the device.** Holding Shift and switching to another program, tab or part of the page sent the release elsewhere, and the device went on typing with Shift down until its next press, with the keyboard captured or in UHID mode. Every held key is now released when the window loses the focus or the page is hidden, on every stream on the page. After the return a key still held down does nothing until it is pressed again (`src/app/googDevice/KeyInputHandler.ts`, `src/app/googDevice/UhidKeyboardHandler.ts`).
- **With UHID input on, a right click is a right click.** It arrived on the device as a middle click, and a middle click as a right one.
- **Starting a stream no longer stops the whole server when adb cannot be started for scrcpy-server**, as when file descriptors run out during the start. That stream ends with an error instead.
- **The shell's terminal follows the width of its window** (#1027, contributed by `antonioag95`). Once the shell had started, the server typed every message into the terminal, so resizing the browser window printed the client's own `{"id":1,"type":"shell","data":{"type":"resize",…}}` at the prompt and the device kept the old size. `RemoteShell` now acts on the client's messages, and `stty size` reports the new columns; the height of the shell window is fixed for now, so the rows stay the same. Only a text message with a control message's whole shape counts; other JSON-looking text, and every binary message, is typed as sent. Rows and columns must be whole numbers from 1 to 1000: a `resize` with anything else is ignored, and a `start` falls back to 80x24. A resize that fails is logged and cannot stop the server; one that arrives before the terminal's first output waits for it, because node-pty's Windows code would otherwise run it where its error cannot be caught (read in its source, not reproduced). The browser sends a resize only when the rows or columns changed, and the shell window no longer warns that resizing may cause display issues (`src/server/goog-device/mw/RemoteShell.ts`, `src/app/googDevice/client/ShellModal.ts`).
- **Binary input to the shell can no longer stop the server on Windows.** The terminal sends some input, such as certain mouse reports, as a binary message, which reaches the server as an `ArrayBuffer`. node-pty's Windows code hands it to a Node.js socket, which refuses that type with an error nothing caught, and an uncaught error ends the server. Found in review from node-pty's source, not reproduced on Windows; Linux was not affected. `RemoteShell` now turns every binary message into a `Buffer` of the same bytes first, and logs a write that fails.
- **A large input that is still on its way when a shell is closed can no longer stop the server on Windows.** Its error was not handled; measured on Windows 11 build 26300 with node-pty 1.1.0. It is now logged, and a shell whose terminal fails while it still runs closes and says so in its window. The terminal's output is listened to in the same way, as a precaution.
- **What you type into a shell before its prompt appears is no longer lost.** adb throws away the input it finds when it switches its terminal to raw mode, so `echo early` typed at once could arrive as `ho early`, and the rest could run as another command. `RemoteShell` now holds input until the device's first text and then types it once, in order. Escape sequences and control codes do not count as text, because on Windows the console prints some of its own first, and neither do adb's own lines about its server (`* daemon not running; starting now at …`, and `adb server version (…) doesn't match this client (…); killing...` when another program's adb, such as Android Studio's, has the port). The hold ends after 5 seconds or 64 KiB of input, so a shell that prints nothing still takes input, and what is held is dropped when the shell ends. The loss was seen on Android from a Linux server; on Windows, shells were tested, but not with input typed before the prompt, and adb's lines were read in its program file, not seen in a shell.
- **A connection that sends an unreadable message is closed.** Until now, some such messages were caught by nothing: one of them ended the whole server, and every connection with it. The server now logs it once, with the size of the message and never its content. All other connections go on. The log lines for a device command, a file request or an upload that fails name the kind of failure, no longer the message, the path or the file's name.
- **A device list whose page closed before the server was ready is no longer kept in memory.**
- **A shell that cannot start says why.** Its window stayed blank, for example when the server had no terminal package for its system.
- **The × of a shell window closes it at once when the shell has already ended.** It still asked whether to end the session.
- **A shell session ends its terminal at most once.** That holds whichever of a `stop` message, the closed connection and the process exit comes first. When the device's shell ended by itself, the server still sent a kill signal to the process id that was gone; on Linux it no longer does. On Windows it still tells node-pty to end the terminal then, because only that stops node-pty's output thread. Measured on Windows 11 build 26300 with node-pty 1.1.0: after an exit the kill ends that thread, and a terminal closed the moment it is opened leaves no process or thread behind. As before, a shell that ends by itself leaves its console host process (`conhost.exe`) running until the server stops. A second `start` message on one session is ignored and logged; it used to be typed into the terminal.

### Security
- **Four npm packages with known advisories are updated.** Two of them ship with the app. `ws` 8.23.4, which carries every connection between the page and the server, fixes four ways in which the other side of a connection could stop or stall the server: GHSA-rx28-c24h-x234 and GHSA-25qv-j4h4-x525, and, only where message compression is on, which this app leaves off, GHSA-w7p6-25gg-jppr and GHSA-8862-65x6-997w. `minimatch` 11.0.19 fixes GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. The other two are used only to build and test it: `parse5` 8.1.1 (GHSA-wp8c-jm64-5g84) and `semver` 7.8.6 (GHSA-rfgr-cjwv-66j6). `npm audit` reports none.

## [0.5.13] - 2026-11-04

### Changed
- **Dependency updates, and an update-path check of 0.5.12.** `ws` 8.22.1, `webpack-cli` 7.3.1, `@swc/core` 1.16.21 and `@biomejs/biome` 2.6.4 (its `biome.json` schema moved with it), and `docker/scout-action` 1.29.0 in the image publish workflow. Nothing else changes from 0.5.12: this release is also the first real update an installed 0.5.12 applies, which runs 0.5.12's hardened update extraction (`zip` 9.3 with the header-consistency check) on a real install.

## [0.5.12] - 2026-11-04

### Added
- **A link opens one device's stream (#995).** The connect button's link, `…/#!action=stream&udid=<device>&player=webcodecs`, now opens that device's stream when the page loads from it: paste it into a tab, bookmark it, put it on a dashboard page, or ctrl+click (cmd+click) or middle-click **connect** to stream in a new tab, several devices side by side. The page used to ignore its own hash, so the link showed the home page. `<device>` is the id the device list shows (a USB serial, or `host:port` over Wi-Fi); the device's own serial works too, so a Wi-Fi bookmark survives an address change. The stream opens through the device's own connect button, with its saved settings, once the server has read the device; only the id comes from the link. A device that is listed but offline opens once it connects, and with login on, the login page now returns to the same link after sign-in instead of a bare `/`. Like a connect click, it needs a secure page (localhost, or trusted https). A link clicked on another page opens the stream with no confirmation, the same as a bookmark (decided together, 2026-11-03): nothing leaves the viewer's own tab. Smoke rows 8.33 and 18.23.
- **A test seam lengthens the ca-root rate window: `WS_SCRCPY_CA_ROOT_RATE_WINDOW_MS`.** e2e row 21.10 expects the eleventh `GET /api/tls/ca-root` to be 429, which only holds while all eleven fit in the limiter's real 60 s sliding window. Its spec-owned server now runs a one-hour window. A value that is not a finite number above the 60 s default is ignored, so the seam can make the limit stricter but never turn it off; production behavior is unchanged (`src/server/api/TlsApi.ts`; documented in the README's environment-variable table and the technical guide's Local HTTPS section).

### Security
- **The launcher's zip reader moves to `zip` 9.3 and refuses "cloaked" archives (GHSA-m665-v7pm-7grj, critical).** In `zip` up to 9.0.4 an archive whose central directory names one file while the entry's local header names another reads as the first, so a file a checker never saw can be written under the extraction directory. The launcher reads zip files in one place that runs: the Windows in-app update, which extracts the downloaded update package (after checking its SHA-256) into `current/`. It now uses `zip` 9.3.0 with the header-consistency check switched on (it is off by default in 9.x, so the version bump alone would not have applied it), and it checks every entry before writing any: an inconsistent entry anywhere, or an unsafe name in the app payload (a Windows-reserved name such as `aux.js` included), refuses the whole update before a file is written, instead of extracting part of it or dropping a file in silence. The `--unzip` subcommand, unused since #528, gets the same check. **Velopack's own copy (`zip` 8.6.0, in `velopack` 1.2.161, the latest stable) is still affected:** it requires `zip` 8.x and only velopack 1.3, still a prerelease, allows 9.x. Velopack opens only update packages from this project's GitHub releases, downloaded over https and checked against their SHA-256.

### Changed
- **test: a slow box makes a test slower, never red.** Tests that passed only when the machine kept pace with a real clock now assert the event, and every bound left in the suites is a hang guard of 120 s or more whose failure says `HUNG` and names what it waited on. Unit tests: `vi.waitFor`'s own 1 s default, which `testTimeout` does not extend, is replaced by a shared `waitFor` (`src/testSupport/waitFor.ts`, 120 s) at all 69 calls, and `testTimeout` / `hookTimeout` go from 20 s to 300 s. The closing-watchdog, network-scanner, start-release, elevated-runner, scan-modal and congestion tests stop racing real timers: the watchdog's poll runs on a fake `setInterval`, scanner probes and the post-handshake pause are held open until the test acts, result-file polls count injected ticks, the modal waits for its child dialog to leave, and the congestion flood ends after the gate has shed a run of packets rather than after 3.5 s. Elapsed-time asserts that another assert already proved are gone (`siblingInstance`, `staleTokenReload`, `elevatedRunner`), and the network-gated release-signature downloads are bounded by no progress instead of 90 s / 60 s in total. e2e: `tests/e2e/support/timeouts.ts` holds the suite's bounds (120 s per wait, and 300 s per test, a per-test budget that doubles to 600 s in the docker tier), the short `expect` overrides are deleted, actions and navigations get the same 120 s, and the waits outside `expect` (`load` events, process exits, probe sockets, `docker` / `adb` / PowerShell children) are raised to it. A `test.setTimeout` at or below its tier's default is deleted, since it only lowered the budget, and the few above it are written as multiples of the per-test default. Waits on a download (`waitForDependencies`, the container's first-boot hydrate, the dependency polls in rows 9.4, 1.9, 20.9 and 20.21, `docker pull`, the nodejs.org fixture fetch) are bounded by no progress only (`tests/e2e/support/downloadWait.ts`): they fail when neither the dependency list nor the bytes on disk change for the stall window, because the server's status alone reads `updating` for a whole download. The bytes are the local servers' download scratch directories (leftovers from servers stopped mid-download are skipped, so a box full of them is not re-read every second), or a container's `/tmp` and `/data` through `docker exec`. Where this runner cannot see the server's disk (an external stack under `QA_EXTERNAL_STACK`, the docker tier's own server, a remote URL), only the status is watched, with a 10-minute window, and the failure says so. A test that waits on a download sets no total time limit, so the no-progress watch is its only bound, and a request whose reply only comes after a download (1.9's retry-install, the Node.js and mkcert updates) is made with no timeout and awaited beside that watch. A teardown's cleanup error can no longer replace the test's own failure: it is reported beside it, and still fails a test that passed. A connect that neither connects nor is refused fails as `HUNG` instead of reading as "not listening". The device-label scan's wait is re-armed by every scan message. Rows that measured time now assert the event: 20.12's exit 0 is the proof `docker stop` did not SIGKILL; 18.4's lock deadline is bracketed by the fifth failure and its read-back; 12.10 sends its two signals back to back and judges the backup against its own earlier mtime; 8.8's banner delay is logged, not asserted; 4.5's settle poll no longer answers with a reading still moving after 5 s. Rows 7.1 and 7.4 keep their latency bounds, now marked as quiet-box-only timing rows, because that latency is the behavior under test.

### Fixed
- **Stopping the server takes about 2 seconds, not 10.** In an installed build the updater's hourly check timer kept the server running after its graceful teardown, so every graceful stop waited out the server's 10 s exit watchdog: on Linux, Ctrl+C, the tray's exit and a service stop; on any OS, Settings → **stop server & exit**, and the Windows tray's exit (on Windows the launcher ends the server at once on Ctrl+C or a service stop, so those were never slow there). Measured on Linux. On Linux, Ctrl+C in a terminal then raced the launcher's own 10 s limit, and the launcher sometimes killed the server instead of letting it exit. Found by qa-harness on Ubuntu (row 12.10). The timer no longer keeps the server alive, the launcher now waits 15 s so the server's watchdog always ends a slow stop first, and the watchdog's log line now lists timers too, so the next such hang names its cause.
- **The remote shell loads again on Linux x64 hosts that download a node-pty prebuilt, and in the Docker image.** The weekly prebuild workflow built the linux-x64 glibc binaries on `ubuntu-latest`, which moved to ubuntu-26.04 about 2026-10-20. The 2026-10-26 run linked `GLIBC_2.42` and replaced the `node-pty-prebuilds-v1.1.0` assets, so a host on an older glibc (the image's Debian trixie has 2.41, Ubuntu 24.04 has 2.39) could not load the downloaded `pty.node` and reported `shell: false` with `load-failed-after-download`. Released packages were not affected: 0.5.11's seed came from the 2026-10-19 build. The glibc legs now run on a pinned `ubuntu-24.04`, and a new step fails any glibc leg whose `pty.node` needs more than glibc 2.34 (what the rebuilt binaries need, so RHEL 9, Ubuntu 22.04 and Debian 12 keep loading them), before `publish` can replace the release (`.github/workflows/node-pty-prebuilds.yml`). A host that downloaded the bad binary gets the rebuilt one on its next start.
- **A stream started with "config stream" → connect uses the dialog's fit to screen, max width/height, i-frame interval and codec options.** That button opens the stream through `ConnectModal` → `startStream`, which passed only codec, encoder, bitrate, max fps and max size. `startStream` set fit to screen on regardless, so the browser viewport replaced the dialog's max width/height, and it sent an i-frame interval of 2 and no codec options. #551 fixed the stream-URL path; this path was missed. `ConnectModal` now passes these on (and the display id, though the dialog only offers the main display today), and `startStream`'s options gain `fitToScreen` (default `true`, as before), `iFrameInterval`, `codecOptions` and `displayId`. Fit to screen off takes effect only with a max width/height set: with them blank the stream still follows the viewport, as it always did, so neither a dialog saved with fit off and blank sizes nor the card's **connect** link on a device with no saved settings jumps to the device's native size (`src/app/public/startStream.ts`, `src/app/public/types.ts`, `src/app/googDevice/client/ConnectModal.ts`). Reported in #981 (a Fire TV Stick 4K with a software encoder, where stream size is the main lever on latency).

## [0.5.11] - 2026-10-25

### Changed
- **ci: the e2e suite keeps its data roots on the runner's disk instead of /tmp.** `ubuntu-latest` became `ubuntu-26.04` around 2026-10-20, and its `/tmp` refuses writes with `Disk quota exceeded` (EDQUOT) once the suite's kept data roots reach about 4 GiB. Each spec-owned root installs its own Node.js and adb (about 213 MiB on Linux), so on #976's runs every Node.js install after about the twentieth failed mid-extract, and rows 10.3 and 13.4 failed with it. The last green e2e run, on `ubuntu-24.04`, was 39258634810. `npm run test:e2e` now runs with `TMPDIR` set to `runner.temp`, the `e2e-server-logs` upload reads from there, and a step before the suite prints `df -h /tmp "$RUNNER_TEMP"` and `findmnt -T /tmp` so the next disk question is answered by the log.
- **docs: the technical guide, SECURITY.md and the README cover 0.5.9's restart and 0.5.10's static-file caching.** The guide's operator section now lists nine `requireOperator` handlers (`ServerRestartApi` was missing), and its exit-75 paragraph, `.restart` marker row, container notes, admin-unreachable paragraph and Server-tab action list name **restart server**. The poller paragraph describes the banner's `ws-remote-admin-changed` re-read, and the key-files rows cover `ServerRestartApi.ts` / `restartRequest.ts`, `ServerTab.ts`'s restart and port-note links, `AdminScopeBanner.ts` and `LOCAL_HTTPS_TAB_ID`. A new paragraph under startup's services describes `StaticFileServer.ts`'s `ETag` / `304` handling. SECURITY.md's admin-route list gains `ServerRestartApi`. README's supervisor and Server-tab paragraphs mention the restart. Found by the 2026-10-11 wrap-up's doc sweep, which also found two older errors: SECURITY.md said one route is exempt from the per-instance token and the guide said four, while `requiresToken` exempts five (`/api/updates/status` was added in D15). Both now name all five.
- **docs: `instanceToken.ts`'s comments describe the token exemptions as they work.** The header said each of the three process-probe exemptions is loopback-only, so none reaches off-box. In fact `GET /api/config` answers every machine (it is the readiness probe and the Docker HEALTHCHECK, and holds no secrets), `GET /api/whoami` answers this machine only, and `ServerShutdownApi` asks an off-box caller for the token anyway. `requiresToken`'s own comment said "the two process-to-process probes", and there are five exemptions. Comments only, no behavior change (`src/server/security/instanceToken.ts`). The technical guide's key-files row for the file carried the same "three loopback-only process probes", and now says which of the three answer where.
- **docs(smoke): release asset names follow the channel, and row 8.27's normal end is the modal's ×.** The pre-flight and rows 1.5, 1.13, 11.5 and 2b.1 named the `beta` assets (`WsScrcpyWeb-beta.msi`, `-beta-Portable.zip`, `-linux-beta.AppImage`) for the latest release, which on the 0.5.x line ships `WsScrcpyWeb-stable.msi` and its `stable` siblings. They now say `<channel>`, defined in the pre-flight; the pinned beta.103 update-from downloads are unchanged. Row 8.27's "disconnect one normally" is now "close the modal with ×": the card's disconnect cannot be reached while the stream modal is open, and an `adb disconnect` under a live stream is device loss, which reports `stream failed` by design (#903). Found by qa-harness while planning its 3D-ab rows.
- **test(e2e): the app-logic halves of Windows-guest smoke rows are PR-gated (qa-harness item 24).** Checks that do not depend on Windows kernel, shell or SCM behavior now run in `build-and-test` instead of costing a Windows guest boot. New `service-handoff.spec.ts` runs two real app processes on one data root: the configured port held, the local instance on P+1, the service instance walking to P+2 and persisting it, and the page following it (4.7, the shape of the #643 hand-off bug); the same-port order, the welcome modal's install, the uninstall's return to the local URL (5.5) and the elevated-sibling no-persist rule in open and locked mode (3.7 b). New `service-section.spec.ts` covers the Service section, the progress modal and the service instance's first load (4.3) and the stop button's service gate (12.2). `confirm-dialogs.spec.ts` opens the uninstall modal (15.3); `server-api.spec.ts` drives each HTTP exposure mode from the LAN address (21.3); `lifecycle.spec.ts` drives restart server end to end, on-box and off-box (12.13); `dependencies-restart.spec.ts` checks a tab left open across a restart (6.8); and `local-https-fast.spec.ts` takes a certificate through a restart, off-box use and revoke (21.1, 21.2, 21.5). Tests only: no app code changed and no test seam was added.
- **docs(smoke): the coverage register gains an OS-dependency column and records what qa-harness P4 claims (qa-harness item 24).** Every row now says whether its check depends on Windows kernel, shell or SCM behavior (`windows`, `agnostic` or `mixed`), or never runs on Windows at all (`—`). 15.3, 15.5, 21.3 and 21.5, whose whole checks are OS-agnostic and now PR-gated, move to the fast tier; qa-harness keeps a guest copy of each until it drops it. P4's row set now claims 54 ids naming 50 rows, but no Windows guest has run the 11 no-spec rows among them (1.13, 3.11, 4.7, 4.8, 6.10, 6.11, 11.5, 12.11, 12.13, 15.7 and 21.13) or the guest halves of 8 fast-tier rows; their first live run is qa-harness Wave 4. Those rows stay where they are until then, and their lines say so. Each mixed row's line names its app half and the spec that now holds it. The register counts 153 of 260 rows automated (59 %), up from 152.
- **docs: the e2e README's port list and the smoke doc's automation notes match the specs again.** `tests/e2e/README.md`'s private-server paragraph now names 12.13's 8243–8244, its port table gains a `lifecycle.spec.ts` row (8128, 8129, 8133–8139, 8142, 8243–8244) and a `local-https.spec.ts` row, and it says where two files share a port: `local-https-fast.spec.ts` navigates to 8196 (never binding it), which is also `auth-admin.spec.ts`'s 12.8 off-box server, and `local-https.spec.ts`'s real-mkcert row binds the same 8197–8198 as `mkcert-provenance.spec.ts`. Both pairs are safe only because the fast tier runs one test at a time. In `docs/smoke-tests/smoke-test.md`, rows 3.7, 4.3, 4.7, 5.5, 12.2, 15.3, 21.2, 21.3 and 21.5 gain the `*(automated: …)*` note the register already gave them, and 1.11, 6.8, 12.13, 13.10, 13.11 and 21.1 now name the fast-tier spec that holds their app half (`service-handoff.spec.ts`, `dependencies-restart.spec.ts`, `lifecycle.spec.ts`, `local-https-fast.spec.ts`), each saying what still needs the Windows guest.

### Fixed
- **After a service install, the page tells you it is switching over before it reloads: the welcome modal's "switching you over", Settings → Service's "reconnecting…".** After the install, the service takes the port with a new per-process token, so the device list's next connection probe (`GET /api/auth/me`) is refused as stale, and its stale-token reload (item 174) reloaded the page at once. That beat the install hand-off, which reloads for the same reason but first says `service mode active. switching you over…`, so the user saw "waiting for it to start" and then a reload. The hand-off poll now marks itself in progress (`isInstallHandoffInProgress` in `src/app/client/installHandoffPoll.ts`), and while it is, the device list keeps retrying and leaves the reload to the hand-off; once the poll times out or is stopped, a stale token reloads as before (`src/app/client/BaseDeviceTracker.ts`). Found by qa-harness row 1.11 (item 14 Wave 4, Ubuntu user-service install).
- **The Windows service comes back after its server crashes.** Servy 8.2 restarts a crashed process only when health monitoring is on, and the install never turned it on: it passed `--recoveryAction RestartProcess` without `--enableHealth`, so Servy stored recovery as off, logged `Process exited with code 1 and recovery is disabled.` and stopped the service. The launcher deliberately leaves a service-mode crash to the service manager, so nothing brought it back until a reboot or a manual start. The install now adds `--enableHealth --heartbeatInterval 30 --maxFailedChecks 1`, and Servy restarts the launcher about 25 s after a non-zero exit. A clean exit still stops the service, so updates and **stop server & exit** behave as before. **A service installed by an earlier version is repaired the first time this version starts it**: Servy stores the setting when the service is registered and an update never re-registers it, so the service-mode launcher exports the service's stored config with `servy-cli export`, turns recovery on and imports it back, then, once the server answers, restarts the service one time so Servy reads it. That is one short extra restart a little after the update to this version, once per install. `launcher.log` reads `servy-recovery: crash recovery was off; turned it on` (`launcher/src/servy_recovery.rs`, `elevated_runner.rs`, `supervisor.rs`). Found by qa-harness row 4.8 (item 14 Wave 4, reproduced on a fresh guest 2026-10-24).
- **Settings → Server → uninstall no longer claims an uninstall started when it did not.** The button sent `POST /api/service/uninstall-app` and showed the "uninstall started" overlay without reading the reply, so a 500 (the uninstall helper not found), a 200 with `ok: false` (an unsupported platform) or the container guard's 409 all ended on that overlay, and a request that never reached the server left an unhandled rejection with the button stuck on "uninstalling…". The overlay now shows only when the server says the uninstall started; anything else is reported on the tab's status line, with the server's own reason when it is `unsupported`, and the button comes back (`buildUninstallControl` in `src/app/client/settings/tabs/ServerTab.ts`, which now takes the tab's alert, as "install for all users" does). Found while writing qa-harness item 24's fast-tier uninstall specs.

## [0.5.10] - 2026-10-11

### Changed
- **Static files are revalidated instead of re-downloaded.** Every file the server serves, and the app page it serves for an in-app route, now carries an `ETag` built from the file's modification time and size (the same scheme as Caddy's file server), with `Cache-Control: no-cache`. A browser that already has the file asks with `If-None-Match` and gets an empty `304 Not Modified` instead of the whole bundle again. An update or a rebuild changes the modification time, so the next load downloads the new file. A file with an unusable modification time (1 s or earlier, as some reproducible builds set it) gets no `ETag` and is always served in full. The per-instance token cookie still rides on a 304 for the page, so a reload after a restart picks up the new process's token as before. The existing tests for the SPA fallback and the `/api/*` 404 rule are kept alongside the new ones (`src/server/StaticFileServer.ts`). Contributed by yegle in #964.

## [0.5.9] - 2026-10-11

### Added
- **Settings → Server: restart server.** The first row of the **Application** box restarts the server. After a confirmation, the page shows `restarting the server… this page will reload once it is back.` and reloads once the server answers again. It reloads only when a NEW server process answers (the page's instance token is refused, which only a new process does), so it never reloads onto the old one in the second before it exits. If the server has not come back within a minute, the overlay says so. With unsaved changes staged in Settings, the confirmation says they will be lost. Unlike **stop server & exit**, it stays available under a system service and in a container: the launcher's supervisor and the container's `start.sh` both start the app again on its restart signal (exit 75), the one a port change already uses. It is an admin action like the rest of the box (`POST /api/server/restart`, `src/server/api/ServerRestartApi.ts`, `src/server/api/restartRequest.ts`, `src/app/client/settings/tabs/ServerTab.ts`).

### Fixed
- **The home page's "Admin actions are limited to this machine." banner follows the remote-admin setting without a reload.** Saving **remote admin without sign-in** in Settings → Users left the banner on the page until it was reloaded or its 30 s re-check ran. Now a save that turns it on hides the banner at once, and one that turns it off brings it back, unless it was dismissed (`src/app/client/AdminScopeBanner.ts`, `src/app/client/adminAccess.ts`, `src/app/client/SettingsModal.ts`).

### Changed
- **Settings → Server → Ports: the https port's note links to where its steps happen, and the restart note is a warning.** In `applies to the certificate local https generates; install mkcert and generate one first.`, **mkcert** now opens the Dependencies tab and **generate** the Local HTTPS tab. `changing either port restarts the server; any active streams will drop.` is shown in the orange warning style, which also sets it apart from the https-only note above it (`src/app/client/settings/tabs/ServerTab.ts`).
- **ci: CI runs on pull requests only, and a PR must be up to date with `main` to merge.** `ci.yml` no longer runs again on the push to `main`: that second ~17-minute run tested the same code and gated nothing (Auto Release and the tag's release build never wait on it). In its place, `main`'s ruleset now requires the branch to be up to date (`strict_required_status_checks_policy`), so the PR run tests exactly what lands. CodeQL still runs on `main`, which code scanning needs as its baseline. One cost: PR runs no longer get an npm cache refreshed by `main`, so a lockfile change installs cold once (`.github/workflows/ci.yml`, `docs/RELEASING.md`).
- **test: the settings-cards e2e waits for the app's own theme write before setting its own.** Its dark-theme run set `data-theme` before the boot's `applyStoredTheme()` had landed, so that write could turn the page light again and the run measured the light colors (it failed twice on #961's CI). It now calls `waitForThemeSettled` first, the barrier the other theme specs already use (`tests/e2e/settings-cards.spec.ts`).

## [0.5.8] - 2026-10-10

### Fixed
- **Where admin changes are limited to the machine running the server, the Users and Server tabs show the note alone, like the tabs it replaces.** On another machine (sign-in off, remote admin off), or once the server refuses this page's admin reads, the Updates, Service, Dependencies and Local HTTPS tabs show only the muted note `admin changes are limited to the machine running the server.`, but the Users tab still showed **manage users**, the login toggle and the remote-admin box under it, disabled, and the Server tab its **Ports** and **Application** boxes with their controls disabled. Now the Users tab shows the note and nothing else, and the Server tab keeps its **Settings** box as it was (reset all my settings, and change password and log out when sign-in is on, all still usable) with one box under it holding only the note; the **Ports** and **Application** boxes are hidden, headings and all, and stay hidden whatever order Settings learns the rest in. The hidden controls are still disabled. Embedding's note, and its `only an admin can change these settings.` for a user who is not an admin, now look like the same muted note instead of a setting's label (`src/app/client/settings/tabs/UsersTab.ts`, `src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/app/client/settings/settingsLayout.ts`, `src/style/modal.css`).

## [0.5.7] - 2026-10-10

### Fixed
- **Local HTTPS: choosing redirect to https no longer says plain http will stop answering other machines.** Both narrowed plain-http exposure modes showed the https-only notice, `plain http will stop answering other machines.`, but in redirect mode another machine's plain-http request is answered, with a redirect to the https address. Selecting **redirect to https** now says `other machines that open the plain http address are sent to the https address instead.`; **https only** keeps its sentence, and both still say this machine keeps working over localhost (`src/app/client/settings/tabs/LocalHttpsTab.ts`).

### Changed
- **ci: the American-spelling gate moves to v1.0.3.** `build-and-test` checks out `bilbospocketses/american-spelling` at `4fe6f6e2` (v1.0.3, was v1.0.1 at `cfefb24e`). v1.0.2 added an allow entry for another repository; v1.0.3 adds the British spellings of materialize and its inflections to the word list. The gate still checks only the lines a branch adds, so nothing already on `main` is affected.
- **docs: the technical guide explains how Settings tells a refusal from a failure.** §24.0 gains a paragraph on 0.5.6's refusal handling: a 403 is classified by its body (`refusalFromBody` / `adminRefusal`), the operator refusal holds the whole dialog back (`SettingsModal.onAdminRefused`), a role refusal shows `only an admin can change these settings.` on that tab alone, a stale token keeps its retry, Embedding's own rules, and Local HTTPS's retry for a failed `/api/tls/state` read. The key-files rows for `adminGate.ts`, `settingsLayout.ts` and `remoteAdmin.ts` name the new exports. Found by the 2026-10-10 wrap-up's doc sweep: nothing in the guide was wrong, but 0.5.6 was missing from it.
- **docs: the technical guide names the right test for the certificate-subject explainer.** §14's note on the explainer's theme bootstrap named `tests/unit/certificateSubjectHelp.test.ts`, which never existed; the test is `src/common/__tests__/certificateSubjectHelp.test.ts`. Found by the same sweep's check of every path the docs name.

## [0.5.6] - 2026-10-10

### Fixed
- **A Settings tab the server refuses says why, instead of `couldn't reach server` and a retry that can only be refused again.** Settings decides when it opens whether this device can make admin changes, and assumes it can when that check itself fails. The Updates and Service tabs then showed any failed read as `couldn't reach server` with a **retry**, a refusal included, and Local HTTPS did the same through the Service tab. A refusal now reads as one: where the server answers only the machine it runs on, the tab says `admin changes are limited to the machine running the server.` with nothing to retry, and Settings holds back every admin control the way it does when it knows from the start (Users' controls disabled, the Server tab's ports and **stop server & exit** disabled, Embedding's list held back, and the Updates, Service, Dependencies and Local HTTPS tabs replaced by that note); for a signed-in user who is not an admin it says `only an admin can change these settings.`. Embedding's list, which only the machine itself may read, says the same note when refused instead of `could not read the list — see server logs.`. A network failure or a server error still shows `couldn't reach server` with a **retry** (`src/app/client/adminGate.ts`, `src/app/client/SettingsModal.ts`, `src/app/client/settings/settingsLayout.ts`, `src/app/client/settings/tabs/UpdatesTab.ts`, `src/app/client/settings/tabs/ServiceTab.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/settings/tabs/UsersTab.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/common/remoteAdmin.ts`, `src/server/auth/requireOperator.ts`, `src/server/api/ServerShutdownApi.ts`).
- **Local HTTPS no longer shows an empty certificate when it could not read the certificate.** A failed read of the certificate's state built the tab as if there were no certificate, with **generate** offered. The tab now shows `couldn't reach server` with a **retry** that reads again, or, when the server refuses the read, says why (`src/app/client/settings/tabs/LocalHttpsTab.ts`).

## [0.5.5] - 2026-10-10

### Added
- **Remote admin without sign-in is a checkbox on Settings → Users, and it turns off as well as on.** Until now the only way to turn it on was the home page banner's **Allow remote admin without sign-in**, nothing in the app could turn it off, and once on, the home page showed `Remote admin is enabled without sign-in.` with no button and no way to dismiss it. The Users tab now has a **remote admin without sign-in** setting with a checkbox, and under it the warning: `any device that can reach this server can administer it. set up sign-in, or uncheck this, to close it.` while it is checked, and `admin actions are limited to this machine unless sign-in is set up.` while it is not. While it is in force (or forced on), the setting is boxed like the home page banner was, with a warning border and the bold title `remote admin is enabled without sign-in.` (`remote admin will be enabled without sign-in when you save.` while it is only checked). It is saved like the other settings: checking it shows the same red warning first (**Set up sign-in instead** opens manage users over Settings), the review lists `Remote admin without sign-in: off → on` or `on → off`, and nothing changes until **Save**; unchecking asks nothing, and saving it off removes it from `config.json`. While `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1` is set on the server the box is checked and disabled with `forced on by WS_SCRCPY_ALLOW_REMOTE_ADMIN=1 on the server; remove the variable to turn it off.`, and the server refuses turning it off, from Settings' save and from `PATCH /api/config` alike (409, with that sentence). While sign-in is on the setting is ignored, but a stored `on` comes back if sign-in is turned off, so the box stays usable with `ignored while sign-in is on; it applies again if sign-in is turned off.`. A device on another machine that is an admin only because of the setting can turn it off too, and is told first, under the box and on the review, `you are on another device: saving this ends your admin access from here.`; the page's background checks stop before the save goes out, and after it Settings reopens without the controls it can no longer use. The home page shows no banner while remote admin is on; its banner on this machine, with its **Allow remote admin without sign-in** button, and the read-only one other machines see are unchanged. `GET /api/config` reports `runtime.remoteAdminForced` (`src/app/client/settings/tabs/UsersTab.ts`, `src/app/client/AdminScopeBanner.ts`, `src/app/client/RemoteAdminWarningModal.ts`, `src/app/client/SettingsModal.ts`, `src/app/client/settings/StagedSettingsStore.ts`, `src/app/client/settings/SettingsSummaryModal.ts`, `src/server/api/SettingsBatchApi.ts`, `src/server/api/ConfigApi.ts`, `src/server/auth/requireOperator.ts`, `src/common/remoteAdmin.ts`, `src/common/ConfigEvents.ts`, `src/style/admin-scope-banner.css`).

### Changed
- **Settings no longer offers admin controls a device cannot use.** Where the server will not take admin changes from this page (another machine, with sign-in off and remote admin off), every admin control in Settings is disabled or left out, and each tab it affects says once `admin changes are limited to the machine running the server.`: Users' **manage users**, the login toggle and the remote-admin box, the Server tab's ports and **stop server & exit** (and **reset all my settings** keeps to your own settings), Embedding's list, add and revoke, and the Updates, Service, Dependencies and Local HTTPS tabs, which used to sit at `loading…`. Embedding's list is read only on the machine itself, the only place the server answers it, so another machine sees the note there instead of `could not read the list` (`src/app/client/SettingsModal.ts`, `src/app/client/settings/tabs/UsersTab.ts`, `src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/app/client/settings/settingsLayout.ts`, `src/app/client/adminGate.ts`).
- **The home page and Settings stop asking the server for what it has refused.** The dependency badge, the setup banner, the update pill and Settings → Dependencies each stop their background check for good the first time the server refuses it, rather than asking again every 15 or 30 seconds until the page is reloaded; the update pill then shows nothing instead of an error. They also stop the moment this page gives up its admin access, before the change is saved, and the update pill no longer starts at all where the server will not answer it. The check for another app asking to embed this one runs only on the machine itself, where it can be answered, and stops if refused (`src/app/client/adminAccess.ts`, `src/app/client/DependencyAlertCard.ts`, `src/app/client/FirstRunBanner.ts`, `src/app/client/UpdateButton.ts`, `src/app/client/DependencyPanel.ts`, `src/app/client/EmbedRequestPrompt.ts`, `src/app/index.ts`).
- **Every Settings tab reports what an action did on one line at the bottom of the tab.** Local HTTPS already worked this way; now every tab does. The line sits below the tab's boxes, a success disappears after 5 seconds and an error after 10, a new result replaces the last, and a message for something still running (`saving…`, `removing the system service…`, `restarting → redirecting…`) stays until its result arrives. On it now: the login toggle's failures (Users); change password's `saving…`, `password changed` and its refusals, a log out that failed, and install for all users' failures (Server); a revoke that never reached the server (Embedding, which used to put it in the list as if the list could not be read); a check for updates or an apply that failed (Updates, whose status line keeps showing the update state, such as `up to date: v…`); a service install or uninstall that failed, with the tab left as it was so you can try again (Service, which used to replace the tab with the error and a **retry** button inside it; that in-card **retry** is gone); an install whose hand-off to the service was not seen to finish, or an uninstall after which no fresh instance turned up, says so there too, and the tab reads the service's state again instead of offering to repeat what already ran; and a dependency install or update that failed (Dependencies, which used a browser pop-up), now worded `install failed: <message>` or `update failed: <message>`, and `install failed: could not reach the server.` or `update failed: could not reach the server.` when the request never got there (it used to read `Install failed: …`, `Update failed: …` and `Install request failed`). The line stays in the page for screen readers, empty when there is nothing to say, so a result is announced when it appears. The dialog's own **save** reports there too, on the tab you are looking at: its line in the footer is gone, and the footer keeps the version and **save**. What describes a field stays under it, and the Updates tab's two field messages, `interval must be between 5 and 1440 minutes` and `github owner cannot be empty`, now sit under their own fields instead of on the update status line (`src/app/client/settings/settingsLayout.ts`, `src/app/client/SettingsModal.ts`, `src/app/client/settings/TabStrip.ts`, `src/app/client/settings/tabs/UsersTab.ts`, `src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/app/client/settings/tabs/UpdatesTab.ts`, `src/app/client/settings/tabs/ServiceTab.ts`, `src/app/client/settings/tabs/DependenciesTab.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/DependencyPanel.ts`, `src/style/modal.css`).
- **Every Settings tab now looks like the Dependencies tab.** A tab's settings sit in a box with rounded corners, on the same background as the Dependencies card, in both themes; in light mode that background is a shade darker than the dialog (`#e9edf2`), and the Dependencies card and the Local HTTPS mkcert callout now use it too, so the three match. Inside the box, each setting and the notes under it are separated from the next by the Dependencies table's row line, with no line after the last one showing and none between a setting and its own note; a setting that is hidden takes no room and draws no line. Tab titles are the size of the Dependencies heading, and the box takes the place of the line that used to run under each tab. Help notes are no longer bold (they stay italic); warnings and errors keep the weight. A line of text with no control beside it, such as Embedding's `No other origins may embed this app.`, uses the whole width. Controls still line up across tabs, with a slightly narrower labels column so the Embedding add row still fits on one line at 1280px. The six tabs that each carried their own copy of the layout code now share one module (`src/app/client/settings/settingsLayout.ts`, `src/app/client/settings/tabs/UsersTab.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/app/client/settings/tabs/UpdatesTab.ts`, `src/app/client/settings/tabs/ServiceTab.ts`, `src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/SettingsModal.ts`, `src/style/modal.css`, `src/style/app.css`).
- **The Server and Local HTTPS tabs are split into boxes, each under its own heading.** Server shows **Settings** (reset all my settings, and password and session when login is on), **Ports** (http port, then https port) and **Application** (install for all users, stop the server and close the app, uninstall ws-scrcpy-web); the http port and the https port are separate settings now, with the https port's notes and the restart note both ports share under the https port. Local HTTPS shows **Certificate** (the certificate subject, then the certificate and every notice about it), **Trust** (the root ca download and its help line) and **Exposure** (plain http exposure and its notices). The box headings stand in for the tab title, which is no longer shown on these two tabs; the tab strip already names them. The mkcert callout stays above everything on Local HTTPS, and the one line that reports a generate, revoke, CA download or exposure change stays in one place at the bottom of the tab, now below all three boxes rather than inside the last, so it never reads as part of Exposure; it still disappears after 5 seconds for a success and 10 for an error. The Ports box stays hidden, heading and all, until Settings knows it is not in a container, and in the Docker image (`src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/style/modal.css`).
- **The Local HTTPS certificate subject is on one line, in one box.** The **ip address** / **hostname** choice is followed straight away by a single text box; the second line, with its `this computer's addresses` list and the small labels over each field, is gone. With **ip address**, the box has a **▾** at its right edge that lists every one of this computer's addresses, whatever the box holds, with the current one ticked; clicking one fills the box. Down arrow in the box opens the list too, up and down move through it, Enter picks, and Escape closes it without closing Settings. With **hostname**, it is a plain box asking for a `hostname or domain name`. Each choice still remembers what it held when you switch and back. The line under the subject now follows the choice: `must match the address you type on the other device to reach this server.` or `must match the name you type on the other device to reach this server.`, with the link `how this works ↗`. Under the CA download: `install it on each device that connects (firefox has its own store).` with the link `install guide ↗`. Both links still open a new tab and still say so to a screen reader. The exposure choices read `open`, `https only` and `redirect to https`, and the line under them while they are unavailable now reads `needs a certificate first.` or `restart the server first.`. The certificate line no longer says `no certificate yet.` when there is none (`src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/settings/Combobox.ts`, `src/style/modal.css`).
- **A Local HTTPS certificate can now be made for a one-word hostname, unless that word is a real internet domain ending.** A name like `htpc` or `nas`, the kind of name a hosts file gives a machine, used to be refused for having no dot; it is accepted now, and so are `lan`, `local` and `home`. Every top-level domain that exists on the internet is refused, from `com` and `de` to `dev`, `app` and `media`, along with second-level endings such as `co.uk` and `com.au`. The certificate authority a hostname certificate is made with is limited to that name and every name under it, so one made for `de` can sign a certificate for `bank.de` that checks out, and every device that installed it would accept that certificate from anyone able to present it, a machine in the middle of the connection included; what the device's DNS says has nothing to do with it. A name that is not on the internet can only cover names on your own network. Until now the server refused every one-word name except `localhost`, and of the rest only a short list of 25 endings. In hostname mode the tab says so as you type one (`"de" is an internet domain ending, not a computer's name, so it can't be used. use something like de.lan, or the name your devices use to reach this computer.`) and keeps **generate** disabled until the name changes. The list of domain endings is IANA's, shipped with the app and refreshed with `scripts/refresh-iana-tlds.mjs`, and the server and the tab read it from one place (`src/common/ianaTlds.ts`, `src/common/publicSuffix.ts`, `src/server/tls/CertService.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `scripts/refresh-iana-tlds.mjs`).

### Fixed
- **The help guides now open in the app's light or dark theme, and show the app's icon in the browser tab.** The certificate guide and the subnet cheat sheet always opened dark: they read the theme from a browser setting the app stopped writing when it moved its theme to the server's settings. Every link from the app to a guide now passes the theme the app is showing at the moment the link is clicked, and a guide opened any other way follows the operating system's light or dark setting (`public/help/certificate-subject.html`, `public/help/subnets.html`, `src/app/client/helpLink.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/AddSubnetModal.ts`, `src/app/client/ScanNetworkModal.ts`).
- **A refused hostname certificate is now called a name, not an address.** With **hostname** chosen, a subject the server refuses reads `that name could not be used for a certificate.`; it used to say `address` whichever was chosen, and the server's message and the tab's own fallback differed by the closing period. Both now come from one place and follow the choice (`src/common/refusedSubject.ts`, `src/server/api/TlsApi.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`).

## [0.5.4] - 2026-10-09

### Added
- **CI now fails a pull request that adds British spelling.** `build-and-test` runs the shared gate from [bilbospocketses/american-spelling](https://github.com/bilbospocketses/american-spelling), pinned to v1.0.1 by commit SHA, before any other check. It scans only the lines a branch adds and the branch's commit messages, so existing text is fixed when someone next touches it. A verbatim quote is exempted with `spelling: allow` on its line. Identifiers that must keep their British form, such as a third-party API's own field names, are listed in the gate's central `allow.txt`, not in this repo, and a change there reaches this repo when the pin is bumped. The checkout now fetches full history, because the gate refuses a shallow clone (`.github/workflows/ci.yml`).
- **Settings → Embedding says when an https page can embed the app.** A line under the **add an embedder** row reads `an https page can only embed this app when this app is served over https too; browsers block an http frame inside an https page. set up local https or a reverse proxy first.` In the Docker image, where Local HTTPS is not supported, it ends `serve this app over https from your reverse proxy first.` instead (`src/app/client/settings/tabs/EmbeddingTab.ts`, `src/app/client/SettingsModal.ts`).

### Changed
- **The https port moved from the Local HTTPS tab to the Server tab, right under the http port (until now the web port), and saves with the dialog's save.** It used to have its own **ok** button that saved and restarted the server at once. It is now staged like the http port: the review screen lists it as `HTTPS port: <old> → <new>` with `Changing the HTTPS port will restart the server; any active streams will drop.`, and Save sends it with everything else. The box is grayed out until Local HTTPS has generated a certificate, with `applies to the certificate local https generates; install mkcert and generate one first.` under it; it becomes editable once a certificate exists and mkcert is installed (or its state cannot be read), without reopening Settings after a dependency install or a generate, and a revoke closes it again, dropping anything typed into it. A value outside 1 to 65535 is refused under the row with `port must be between 1 and 65535`, and the advisory for a port below 1024 on Linux and macOS moved with it. One line under the two port rows says `changing either port restarts the server; any active streams will drop.`; saving either port, or both, restarts the server once, and the page follows the port it is served by: a page open over https moves to the new https port, one open over http to the new http port, and one whose own port did not change reloads where it is once the server is back. While Local HTTPS has a certificate the two ports can no longer be set to the same value: either row refuses the other's value with `the http and https ports must differ.` (fixing it from either row saves the other's value too), and the server refuses such a save, and the same change through `PATCH /api/config`, with 409 before applying anything, where until now it booted with Local HTTPS switched off. Without a certificate nothing changes: an http port of 8443 is still accepted. A save that changes both ports now checks both before writing either, so a refused http port no longer leaves a new https port behind. The port rows stay hidden until Settings knows it is not in a container. In the Docker image the https port row is hidden with the http port row, and the server refuses the setting with the same message as every Local HTTPS route. `POST /api/tls/https-port` still works for other callers. The Local HTTPS notice for a port collision now points at the Server tab, and no longer says to restart (saving the port does that) (`src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/settings/SettingsSummaryModal.ts`, `src/app/client/SettingsModal.ts`, `src/server/api/SettingsBatchApi.ts`, `src/server/api/ConfigApi.ts`, `src/server/api/portCollision.ts`, `src/style/modal.css`).
- **The web port is now labeled `http port`.** The Server tab's row, the review screen (`HTTP port: <old> → <new>`, with `Changing the HTTP port will restart the server.`) and a refused save (`couldn't save HTTP port: …`) all use the new name, and so does the refusal a container gives for it (`The http port is always 8000 inside the container`). The setting is still `webPort` in `config.json`, so nothing moves (`src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/SettingsSummaryModal.ts`, `src/server/api/containerGuard.ts`).
- **The Local HTTPS tab is laid out more clearly.** The note shown while mkcert is not installed is now a boxed callout, the first thing on the tab, above the **Local HTTPS** heading, in orange like before, and its words **dependencies tab** are a link (bold and underlined, reachable with Tab) that switches Settings to the Dependencies tab. The certificate subject's text box and address list moved to a line under the **ip address** / **hostname** choice, each with a small label above it: `this computer's addresses` over the list and `ip address` over the box, or `hostname or domain name` over the box (with no list) when **hostname** is chosen. The line under the subject now reads `the certificate name must match the ip address or name that you type from the remote device/computer to reach this server.`, with the link `click here for help on how this works (opens in a new tab)` (`src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/app/client/SettingsModal.ts`, `src/style/modal.css`).
- **On the Embedding tab, `http & https` no longer takes a port.** It always means each scheme on its own default port, 80 for http and 443 for https. Choosing it now empties and grays out the port box, with `uses 80 for http and 443 for https; for other ports, add each scheme separately.` under the row; switching back to http or https gives the box back, empty. Until now a port typed with it was applied to both, so port 80 added `https://<host>:80`, an https address on the http port. The scheme list is now wide enough to read `http & https` in full, the address box gives way so the whole row stays on one line at the dialog's usual size, and the row wraps only on a narrow window (`src/common/embedderOrigin.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`).

## [0.5.3] - 2026-10-09

### Added
- **A help page explains the certificate subject and walks through installing the certificate on each device.** `help/certificate-subject.html` covers what a TLS certificate's subject is and when to choose **ip address** or **hostname**, then gives step-by-step install instructions for Windows, macOS, Linux (Ubuntu / Debian and Fedora / RHEL), Android, iOS / iPadOS and Firefox, with the Linux commands naming the file the app actually downloads. It follows the app's light or dark theme like the subnet cheat sheet and loads nothing from the internet. The Local HTTPS tab links to it twice, each link opening a new tab and saying so: under the certificate-subject radios, where a short line and a link replace the note that read "ip address: other devices reach this computer by its address on your network. hostname: use a name your network or dns resolves to this computer.", and under **download ca certificate**, straight to the install section (`public/help/certificate-subject.html`, `src/app/client/settings/tabs/LocalHttpsTab.ts`).
- **Settings → Embedding can now approve an embedder ahead of time.** Until now an origin could only be allowed by approving the prompt the embedding app raises (or by editing `config.json`). Below the list of allowed origins there is now an **add an embedder** row: an address box that takes an IPv4 address, a hostname or a fully qualified domain name (an IPv6 address is refused, see Security); a separate, optional port box (1 to 65535; left blank it means the scheme's default, 80 for http and 443 for https, and typing 80 with http or 443 with https is stored the same way, with no port, as a browser sends it); a scheme list with **http** (the default), **https** and **http & https**, which adds both; and **add**. A bad address or port shows the reason under the row and keeps **add** disabled, and so does pasting a whole URL or `host:port` into the address box. A name that is not a valid hostname is refused with a note that a hostname uses only letters, digits, hyphens and dots (no underscores) and that an internationalized name must be typed in its punycode form (`xn--…`). An added origin is not saved straight away: it appears in the list marked `pending — saved when you click save`, can be removed again, and is written only when you press the dialog's **save**, where the review screen lists it as `Allowed embedders: none added → add <origin>`. Closing Settings without saving discards it. If a save stops partway, with the embedders written but a later change refused (the web port, say), the tab stops listing them as pending and re-reads the list, which now holds them, and only the refused change stays to be saved. An origin that is already allowed, or already pending, is not added twice; with **http & https**, the new half is added and the line says which one was skipped. Saving writes to the same `frameAncestors` list an approved prompt does and applies to the running server at once, with no restart. Like approving a prompt, it is admin-only and is accepted only from this machine; revoking an origin still happens immediately, after a confirmation (`src/common/embedderOrigin.ts`, `src/app/client/settings/tabs/EmbeddingTab.ts`, `src/server/api/SettingsBatchApi.ts`, `src/server/api/EmbedRequestApi.ts`, `src/server/Config.ts`, `src/style/modal.css`).

### Changed
- **Local HTTPS has its own tab in Settings, right after Server.** It used to be a second section at the bottom of the Server tab, below the uninstall option; the Server tab now ends at uninstall. The tab is shown to admins only, as the section was. When mkcert is not installed, the top of the tab now says, in orange, `install mkcert from the dependencies tab to generate a certificate, which is what turns https on. until then, the certificate controls below are unavailable; the other settings on this tab still work.` This replaces the line that used to sit under the certificate controls. What it disables is unchanged: **generate** and the certificate-subject controls wait for mkcert, and the https port, the plain-http exposure setting, revoke and the CA download still work without it. In the Docker image the tab shows only the note that HTTPS comes from a reverse proxy in front of the container. When Settings cannot read the service status, the tab shows `couldn't reach server` with a **retry** button, as the Service tab does, rather than `loading…` with no end. The notice a device page shows when the address is not a secure origin now says `settings → local https` instead of `settings → server → local https` (`src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/settings/tabs/ServiceTab.ts`, `src/app/client/SettingsModal.ts`, `src/app/secureContext.ts`).
- **The Local HTTPS CA certificate now downloads as `ws-scrcpy-web-local-ca.crt`, and the install steps moved to a help page.** It used to download as `.pem`, and the Linux steps began by renaming it to `.crt`, because `update-ca-certificates` reads nothing else. The content is still the same PEM certificate, and every platform the steps cover (Windows, macOS, Linux, Android, iOS / iPadOS) and Firefox accept it under the new name, so there is nothing to rename and no choice of operating system to make. The server names the file in its `Content-Disposition` header, so a `curl` of `/api/tls/ca-root` gets the same name the panel saves. The per-device steps that used to fold out under **download ca certificate** are gone from the tab; in their place one line names Firefox's own certificate store and links to the step-by-step install guide, which opens in a new tab (`src/common/CaDownload.ts`, `src/server/api/TlsApi.ts`, `src/app/client/settings/tabs/LocalHttpsTab.ts`, `src/style/modal.css`).

### Fixed
- **A failed write to `config.json` no longer leaves an embedder allowed (or revoked) on the running server.** Approving an embed prompt, revoking an origin in Settings → Embedding and saving a pre-approved embedder all apply the change to the running server first and then write `config.json`. When that write failed, the request reported the failure but the running server kept the change until the next restart, which then quietly undid it. A failed write now puts the running server's framing policy and its list back as they were before reporting the error. Approving an embed prompt also marked the request approved before writing, so when the write failed the app that asked read `approved` while the server still refused to be framed by it; the request is now marked approved only once the origin is saved, and a failed write leaves it pending, still on screen to approve again, with the approval answered by an error (`src/server/Config.ts`, `src/server/api/EmbedRequestApi.ts`, `src/server/security/embedRequests.ts`).

### Security
- **An allowed embedder's origin is now checked strictly enough that it cannot widen or rewrite the framing policy.** Each origin is written into the `Content-Security-Policy: frame-ancestors` header, and the check every path shares (`config.json`, an approved embed prompt, a Settings pre-approval) accepted anything the URL parser did, including `http://*`, `https://*.example.com`, `http://a;sandbox`, which added a directive to the header, and `http://a,b`. An origin's host must now be letters, digits, dots and hyphens (an internationalized name in its `xn--` punycode form), and the value may not contain `*`, `;`, `,`, whitespace or quotes anywhere. An entry already in `config.json` that fails the check is skipped at startup with a warning in the log rather than stopping the server (`src/server/security/frameGuard.ts`, `src/server/Config.ts`, `SECURITY.md`).
- **An IPv6 address can no longer be allowed to embed the app, because no browser would honor it.** The rules for a `frame-ancestors` source have no form for an IPv6 address, so a browser discards one such as `http://[::1]:47812` and the embedder stays blocked while Settings → Embedding lists it as allowed (checked in Chromium). The Settings → Embedding add row now refuses an IPv6 address, bare or in brackets, with *browsers don't accept ipv6 addresses for embedding; use a hostname (such as localhost) or an ipv4 address.* An embed prompt asked for from an IPv6 origin is refused when it is asked for, with the same reason, so it never reaches an admin to approve, and a settings save that carries one is refused too. An IPv6 entry already in `config.json` from an earlier version is skipped at startup with a warning that says it never worked; it is not listed in Settings → Embedding, and it is removed from `config.json` the next time the list of allowed embedders changes (`src/common/embedderOrigin.ts`, `src/server/security/frameGuard.ts`, `src/server/Config.ts`, `src/server/api/EmbedRequestApi.ts`, `src/server/api/SettingsBatchApi.ts`, `SECURITY.md`).

## [0.5.2] - 2026-10-09

### Changed
- **Spelling in the app and its documentation is American English throughout.** Messages the app shows or logs now read "canceled", "recognize", "initialized" and "behavior": the scan chip's `Scan canceled · N devices found`, the pairing status `Pairing canceled.`, the embed-request prompt, the install, uninstall and machine-wide update refusals after a declined admin prompt, the refusal of a remote embed-request cancel, the stream diagnostics line and the launcher log. The README, SECURITY, PRIVACY, this changelog (past entries included, spelling only) and the developer guides follow the same spelling. Values other programs read are unchanged: the `scan.cancelled` WebSocket message, and the embed-request `cancelled` status and JSON field (`src/app/client/ScanProgressChip.ts`, `src/app/client/NetworkDiscoveryPanel.ts`, `src/app/client/EmbedRequestModal.ts`, `src/app/player/WebCodecsPlayer.ts`, `src/server/api/EmbedRequestApi.ts`, `src/server/api/ServiceApi.ts`, `src/server/service/SystemdClient.ts`, `src/server/pairing/PairingSession.ts`, `src/server/pairing/PairingService.ts`, `src/server/StreamDiagnostics.ts`, `launcher/src/main.rs`).

## [0.5.1] - 2026-10-09

### Added
- **The Settings dialog now shows which version of the app is running.** It sits at the bottom left of the dialog, on the same line as the save button, for example `v0.5.1`. Before this, the version appeared only on the Updates tab, and only while no update was on offer, so once an update was found the running version showed nowhere. It is shown on every install, including the Docker image, a development build and an admin signed in from another machine; nothing is shown until the server has said which version it is (`src/app/client/SettingsModal.ts`, `src/server/api/ConfigApi.ts`, `src/common/ConfigEvents.ts`).

### Changed
- **Settings → Server → Local HTTPS no longer talks about `allowedHosts`, and the note under the certificate subject now explains the two choices.** The note used to read "allowedHosts takes domain names only…", naming a `config.json` key that no setting in the app is labeled with. It now says what each option means: with **ip address**, other devices reach this computer by its address on your network; with **hostname**, you use a name your network or DNS resolves to this computer. The two other places that named the key now say what it does for you: under a hostname certificate the panel reads `this server accepts connections addressed to <name>.` (it used to say the name "is registered in allowedHosts"), and the alert after generating one ends `this server now also accepts connections addressed to <name>.` (it used to say it "added <name> to allowedHosts") (`src/app/client/settings/tabs/ServerTab.ts`).
- **mkcert now has its own install button in Settings → Dependencies, and Local HTTPS waits for it.** mkcert, which Local HTTPS uses to make its certificate, is not downloaded until someone needs it. Until now the Dependencies tab showed it with an "Unknown" badge and nothing to press, and the only way to install it was to click **generate** in Settings → Server → Local HTTPS, which downloaded it without saying so. The Dependencies tab now shows mkcert as **Not installed** with an **install** button, which downloads it the same way the **update** button updates any dependency, with the same progress and error reporting; if the install fails, the button stays as the retry. Until mkcert is installed, Local HTTPS disables **generate** and the certificate-subject controls and says `install mkcert in the dependencies tab to generate a certificate.`; once it is installed, they enable without reopening Settings. Right after the app starts, before it has checked mkcert, **generate** stays enabled rather than pointing at an install button the Dependencies tab does not show yet. The https port, the plain-http exposure setting, revoke and the CA download do not need mkcert and work as before. While mkcert is not installed, a version check that GitHub refuses (its rate limit, for example) no longer marks it as an error; a release the app refuses to trust, such as one with an unexpected tag, is still shown as an error with the reason (`src/common/DependencyTypes.ts`, `src/server/DependencyManager.ts`, `src/server/DependencyDefinitions.ts`, `src/server/tls/createCertService.ts`, `src/app/client/DependencyPanel.ts`, `src/app/client/settings/tabs/ServerTab.ts`, `src/app/client/SettingsModal.ts`, `src/style/dependencies.css`).

### Fixed
- **A beta installed over a data folder kept from an earlier install now starts on the beta channel.** Settings → Updates showed `stable` instead, because the `stable` channel left by that earlier install, in its database or in its `config.json`, was read as if someone had chosen it, and the beta build never offered a beta update. The app now records, beside the channel, that the channel was saved on purpose: when you save it on the Updates tab, when it is set through the settings API, or when the app keeps it itself while installing an update. A `stable` without that record is ignored, and the channel follows the build: beta on a beta build, stable on a stable one. A channel you save on the Updates tab is still kept across restarts, reinstalls and updates, and a stored `beta` is still honored. One case changes once: an install where someone chose `stable` on a beta build before this release has no record of that choice, so it moves to `beta` after updating. Choose `stable` on the Updates tab again and save, and it is kept from then on (`src/server/Config.ts`, `src/server/UpdateService.ts`, `src/server/db/constants.ts`, `src/common/ConfigEvents.ts`).
- **Retrying the first-run setup no longer reports a failure because mkcert is not installed.** mkcert is installed on first use, from Settings → Dependencies, so a host without it is in its normal state. The Retry behind the "Setup incomplete" banner (`POST /api/dependencies/retry-install`) still listed it as missing, so on every such host its reply said the retry failed even when everything it retries had installed. It now leaves a not-yet-installed mkcert out; an error the retry's checks find for it is still reported (`src/server/api/DependencyApi.ts`).
- **After an update on Windows, the helper that runs the next update or uninstall is now the new build, and the launcher no longer logs an error about it.** The helper is a copy of the launcher kept outside the install folder, and each launcher start refreshes it. After an update, the previous update's copy is still running for a few seconds when the new launcher starts, so the refresh failed with `os error 32` and `launcher.log` showed `[ERROR] supervisor: could not refresh operation-server helper`. The helper then stayed the previous version, and the next update or uninstall ran it, until the app was restarted. The launcher now moves the running copy aside and puts the new one in its place before the app starts, logs that at info level, and deletes the moved copy on a later start. The new copy is written beside the helper first and renamed into place, so nothing can start a half-written helper. If even that fails, it retries for up to two minutes and only then logs an error (`launcher/src/operation_server.rs`, `launcher/src/supervisor.rs`).
- **In service mode, a reboot no longer logs an error while Windows is still signing the user in.** Right after the computer starts, the service tries to put its tray icon in the user's session before that session is ready, and Windows answers that there is no user token yet (`0x800703F0`). The launcher logged that as `[ERROR] tray-supervisor: tray spawn failed for session 1: WTSQueryUserToken failed …`, although the tray appeared a few seconds later on its own. It now logs one warning that the sign-in is still in progress and keeps trying every 10 seconds. It logs an error only if that session still has no token after five minutes, or for any other failure, as before (`launcher/src/tray_supervisor.rs`, `launcher/src/user_session_spawn.rs`).
- **A browser tab left open across an update or restart now reloads itself, instead of filling the log.** Each start of the server gives the page a new access token, so a tab opened before the restart is refused until it reloads. Its device list did not know that and retried its connection every 2 seconds for as long as the tab stayed open, and each refusal added a `rejected WS connection … missing or invalid token` line to `ws-scrcpy-web.log`, about 25 a minute. Before each retry the page now checks whether its token is out of date; if it is, it stops retrying and reloads to get the new one. If the page already reloaded for this in the last minute and has not reconnected since, it stops retrying and shows a notice with a **reload** button instead of reloading again. A second restart soon after a reload that worked still reloads the page. The server also logs the first refusal from an address and then at most one line a minute, with a count of the ones it left out (`src/app/client/BaseDeviceTracker.ts`, `src/app/client/staleTokenReload.ts`, `src/server/services/WebSocketServer.ts`, `src/server/security/rejectionLogLimiter.ts`).

## [0.5.0] - 2026-10-08

### Changed
- **This is ws-scrcpy-web's first production release.** It contains everything listed under the `0.1.30-beta` versions in `CHANGELOG.md`. That covers the Windows installers (MSI and portable zip) and the Linux AppImage, which update themselves, and the Docker image (`bilbospocketses/ws-scrcpy-web` on Docker Hub, mirrored on GHCR), which is now tagged `latest` and `stable` for the first time. A beta-channel install on `0.1.30-beta.200` or later is offered this release and stays on the beta channel, so its next update is the first `0.5.1-beta`. An older beta install updates to the newest beta first.

## [0.1.30-beta.205] - 2026-10-08

### Fixed
- **On Windows, installing an update works with "automatically download updates" turned off.** With that setting off, an update check only reports a new version, and clicking install never downloaded it: running as a service, the install closed every open stream, stopped adb and then failed with an error; running as a normal app, the app shut down and did not come back. The install now downloads the update first, with its progress shown on the update button and in Settings → Updates, and only then closes the streams and hands over to the installer. If the download fails, nothing is stopped, the update stays ready to install again, and both places say why the install failed (still shown after a page reload, until the next install or a newer version is offered); the updater then looks the release up again, so the retry does not repeat the download that just failed. A download that makes no progress for two minutes is given up on with "update download stalled (no progress for 120 s)", where before it held the updater until the app was restarted: every later check was skipped and every install refused. When a proxy in front of the app, or the browser, gives up on the long install request, the page keeps following the install instead of reporting a failure, and once the app stops answering it shows "restarting…" and reloads, as after an install request that was answered. With automatic download on, nothing changes, because the update is already downloaded (`src/server/UpdateService.ts`, `src/app/client/UpdateButton.ts`, `src/app/client/settings/tabs/UpdatesTab.ts`).

## [0.1.30-beta.204] - 2026-10-08

### Fixed
- **An update check that overlaps another one no longer makes the Windows update download fail with a 404.** The startup check, the periodic check and a check started from Settings → Updates could run at the same moment, and each one looked up the newest release and switched the updater over to it. When the two found different releases (one published in between, or on the beta channel a stable release overtaking the newest beta), the update offered could come from one release while the updater asked the other release's folder for its package, and the download failed with a 404. A check asked for while another is running now waits for that one and shares its answer, and the download and the install always use the release the offered update came from. So that one stuck check cannot hold up every check after it, a check whose answer never arrives (after the computer wakes from sleep, or on a connection that dropped silently) now gives up after 60 seconds and reports "update check timed out after 60 s"; the next check runs normally. Changing the channel or the GitHub owner still starts a fresh check of the new one straight away (`src/server/UpdateService.ts`).
- **An update check no longer runs while an update is being installed.** The periodic check could fire while an install was still downloading the new version (Linux) or waiting for the Windows installer to start, switch the Updates page back to "checking", replace the update being installed, or start a second download beside it. Checks now wait until the install is over; if the install fails, they resume as before, and a channel or GitHub owner changed meanwhile is checked as soon as the failed install ends (`src/server/UpdateService.ts`).

## [0.1.30-beta.203] - 2026-10-08

### Fixed
- **The toolbar's clipboard button now copies the device's selection to this computer's clipboard.** It did nothing before: it asked the device for its clipboard in a way the device only answers when clipboard syncing is off, and the app keeps syncing on. The button, now labeled "copy device selection to host clipboard", does what the copy shortcut (MOD+c) does in scrcpy's own app: the device copies whatever is selected on its screen, and that text arrives on this computer's clipboard. It needs Android 7 or later and something selected; on Android 5 and 6, or with nothing selected, it still does nothing. Text you copy on the device yourself still arrives on its own, as before.
- **Long clipboard text from the device is no longer cut off, and back-to-back messages from the device are no longer lost.** The device's messages reached the browser in the pieces the network happened to deliver, and the browser read each piece as one whole message, so a clipboard text longer than one piece was cut short and a second message that shared a piece with the first was dropped. The browser now puts the pieces back together and reads each message whole. If the device ever sends a kind of message the browser does not recognize, it stops reading the device's messages for the rest of that stream rather than guess where the next one starts, as scrcpy's own app does.
- **A "click to copy" prompt appears when the browser blocks the automatic copy, as Safari and Firefox may.** These browsers may only let a page write the clipboard from a click, and text copied on the device arrives without one, so it never reached this computer's clipboard. When the browser refuses, a small "Device clipboard ready — click to copy" prompt appears at the top of the stream, clear of the device's navigation bar and keyboard, and clicking it copies the text. A newer copy on the device replaces the waiting text, the prompt can be dismissed, and it hides itself after 30 seconds. The click uses the browser's older copy command first and the newer clipboard API only if that fails, so it also works in a stream embedded in another site's page (an iframe), where the host page has not granted clipboard access and the newer API is refused even from a click.

## [0.1.30-beta.202] - 2026-10-08

### Changed
- **The bundled scrcpy-server is now v5.0.** Streaming works as before, since the server speaks the same protocol as v4.1; the difference you may notice is that capturing a device's playback audio now picks up more kinds of sound. Settings → Dependencies offers v5.0 to any install still on v4.1. In Docker, where Settings cannot update dependencies, pulling the new image replaces the v4.1 server on the `/data` volume with v5.0 at startup.
- **docs: smoke row 8.32 checks audio by ear on a real Android 13+ device.** Rows 8.3 and 8.29 prove that audio connects and that the controls follow the Android version, but no automated run can hear: headless Chromium cannot assert sound, and redroid has no real audio hardware. The new manual row walks each audio source and codec on a real phone, including the notification sounds that scrcpy-server 5.0's playback capture now picks up, and the audio-off connect.

### Fixed
- **An install whose scrcpy-server was set up on first run now records its version, so an app update that ships a newer server replaces it instead of starting it with the wrong version.** The copy made on first run never noted which version it was, and the app assumed it was whatever version the app itself ships. After an update that ships a newer scrcpy-server, that would have started the old server with the new version number, which the server refuses, so no device would stream. On startup the app now identifies such a copy by its checksum and records its version (Settings → Dependencies then offers the update; in Docker the image's own server replaces it instead), and replaces a copy it cannot identify with the server it ships.
- **In Docker, the scrcpy-server on the `/data` volume now follows the image.** A container cannot update dependencies from Settings, and the server copied onto the volume on first run was never replaced afterwards, so pulling a newer image kept the volume's older server. At startup the image's server now replaces the volume's whenever the two are different versions.
- **A scrcpy-server update now reaches a device even when the new server file is the same size as the old one.** Before starting a stream the app sends the server to the device only when the copy already there differs, and it judged that by size alone. It now compares checksums, and falls back to the size on a device that cannot compute one.
- **The app no longer installs an out-of-date bundled scrcpy-server as the current version.** The server copied in on first run was assumed to be the version the app ships, but a run from source that skips the staging step can leave an older one in place. The app now checks the bundled server's checksum before copying it, records the version it really is (so Settings → Dependencies offers the update), and refuses one it does not recognize.
- **A scrcpy-server whose version could not be recorded, or an update interrupted partway, no longer starts with the wrong version number.** Either could leave the app starting the server with a version it is not, which the server refuses, so no device would stream. When no version is recorded the app now works it out from the server's checksum, and an update removes the old record before it replaces the file.

## [0.1.30-beta.201] - 2026-10-08

### Fixed
- **The home page has side margins again, and fills wide windows.** In any window narrower than 1800 pixels, the Connected Devices and Available Network Devices sections ran flush against the left and right edges of the window, and on wider windows the page stopped at 1800 pixels and left empty bands at the sides. The page now spans the whole window at every width, with a 24-pixel margin on each side.

## [0.1.30-beta.200] - 2026-10-08

### Changed
- **The beta update channel now also offers stable releases.** A beta install only ever looked for betas, so once the first stable release ships it would not have been offered it. Each update check on the beta channel now looks at the newest beta and the newest stable release and offers whichever is the higher version; a stable `X.Y.Z` counts as newer than its own `X.Y.Z-beta.N` builds. The install stays on the beta channel after installing the stable release, so the next beta after that is offered as usual: a beta install whose channel was never changed in Settings was on beta only because its version was a beta, and the stable version would have started on stable, so the app now records the beta channel before it applies the update. The stable channel is unchanged and is never offered a beta. On Linux, the update downloads the AppImage of the release it was offered (`WsScrcpyWeb-linux-stable.AppImage` for a stable one).

## [0.1.30-beta.199] - 2026-10-08

### Fixed
- **A device's stream settings now follow it across USB, Wi-Fi and a new IP address.** Video and audio settings were saved against the connection a device was reached on, not the device itself, so the same phone kept one set over USB and another over Wi-Fi, and lost its Wi-Fi set whenever the network gave it a new address. They are now saved against the device's serial number, so changing them on one connection changes them on all. Settings saved before this version are kept: the first time the server sees a device on the connection they were saved under, it takes them over for that device, unless the device already has settings of its own, which then win and the older ones are left untouched.
- **A network scan now shows the model of a device the app has seen before.** The model the app remembers from an earlier connection was saved under the device's network address, while the scan looks devices up under their serial number, so a scan hit for a Wi-Fi device never showed it. The server now keeps one record per device under its serial number, folds the older address-keyed record into it the next time it sees the device, and also records the address a Wi-Fi device answers at, so the next scan finds the model.
- **A stream setting changed right after a device connects, or right after the server restarts, is no longer lost.** Until the server had read which device was on a connection, a change made from the config modal or an open stream was saved against the connection, and once the device had settings of its own that change was never applied, with no error. The server now waits briefly for the device to report its serial and saves the change under it; if the device takes too long, the browser retries a few times and logs each retry, and says so if the change still could not be saved.
- **Devices that report the same placeholder serial number are no longer treated as one device.** Many TV boxes and boards report `0123456789ABCDEF` or `unknown`, and every Android emulator of one version reports the same `EMULATOR…` serial. Such devices are no longer merged into one card or one set of stream settings; each keeps its own, under the connection it is reached on.
- **Settings saved for a device at an address are no longer given to a different device that gets that address later.** Older settings saved against a network address are taken over only when the device the server remembers at that address is the same model, and a connection that drops and comes back as another device no longer carries the first device's serial, address or settings over to it, even when the server was still reading the first device's details as the connection dropped.

## [0.1.30-beta.198] - 2026-10-08

### Fixed
- **Settings → Dependencies no longer offers a scrcpy-server the app has not been tested with.** scrcpy v5.0 came out on 2026-10-05 and was offered as an update, although this build's stream handling is written and tested for scrcpy-server 4.1, and the app runs whichever server is installed. The panel now offers scrcpy-server only up to the version the app ships with; a newer scrcpy arrives through an app update once it has been tested. If you already installed v5.0, the panel offers 4.1 back as an update.

### Security
- **Node.js and scrcpy-server downloads are now installed only when their publisher's signature checks out.** Each download was already checked against the checksum list its publisher puts beside it, but the list itself came from the same server as the download, so whoever could change one could change both. The app now also fetches the list's OpenPGP signature (`SHASUMS256.txt.sig` from nodejs.org, `SHA256SUMS.txt.asc` from the scrcpy release) and checks it against the publishers' public keys, which are built into the app: every Node.js release key, current and retired, and scrcpy maintainer Romain Vimont's key. A list with no signature, a signature that does not match, or a signature by any other key refuses the install and nothing is installed; the error names the key the signature claims to be from. A key that has expired since still counts for releases it signed while it was valid, and so, as with GnuPG, does a key its owner has renewed since: OpenPGP.js on its own refused 53 of the 163 Node.js releases from v20.0.0 on for that reason, and all 163 now verify. A key that had already expired or been revoked, or did not yet exist, when the signature was made is still refused, and so is a key revoked as compromised, whenever that happened. No key is ever fetched while the app runs, and the OpenPGP library is loaded only when a signature is checked, so if it is missing or broken the update is refused and the server still starts. `WS_SCRCPY_NODE_DIST_BASE` still moves where Node.js comes from, but the list there must still be signed by Node's own keys. Uses OpenPGP.js (`openpgp` 6.3.2, LGPL-3.0+).
- **On Windows, a downloaded adb must be signed by Google before it replaces the installed one.** Google publishes no signature over its platform-tools listing, so the zip is still checked by its size and SHA-1 from that listing; after that, every `.exe` and `.dll` inside it (adb.exe, the AdbWinApi.dll it loads from beside itself, fastboot.exe and the rest) must now carry a valid Authenticode signature from Google LLC, all checked before the running adb is stopped. An archive with no adb.exe is refused as such. On Linux there is no equivalent signature, so adb is checked by size and SHA-1 alone.

## [0.1.30-beta.197] - 2026-10-07

### Fixed
- **A stream opened just as the server is stopping now ends cleanly, and a stream closed while it was still starting no longer leaves scrcpy-server running or logs a false error.** In the moment between the server closing its open streams and actually going down, a newly opened stream still started, and the viewer saw "stream failed" when adb was stopped under it; it is now closed at once as a normal end, before anything starts. A stream closed while still starting (the viewer left, or the server is stopping) used to carry on launching scrcpy-server and opening connections that nothing closed until the app exited, and on a stop it logged "Failed to start session" as an error although nothing had failed. It now stops at its next step, closes what it had opened, and notes the abandoned start in the log as information (`src/server/liveStreams.ts`, `src/server/ScrcpyConnection.ts`).
- **An update that does not go ahead no longer stops adb and closes every open stream, and Settings → Updates keeps showing why an apply failed.** Before any update could fail, the apply closed every open stream and stopped adb. That included canceling the password prompt for a machine-wide update on Linux, an update download that failed, and one that did not match its checksum. In each case nothing was updated and the server kept running, with the devices' streams gone. A Linux apply that failed this way also left the launcher's hand-off markers behind, telling the next start that an update was under way. The cleanup and the markers now wait for the point of no return on every path: after the download, the checksum check and any password prompt have succeeded, immediately before the update is handed over. In Settings → Updates, "apply failed (N)" used to be replaced by the plain update status the moment the follow-up refresh answered, so nobody could read it. It now stays until the next action on the tab, and so does "couldn't reach server". The update tests also stop writing hand-off markers into the real `%ProgramData%\WsScrcpyWeb` on Windows: they now use a data root of their own.
- **Canceling the password prompt after "yes, all users" on first run now says why nothing was installed.** On Linux the first-run "install for all users?" offer went straight on to the welcome screen when the polkit prompt was canceled, with no word about it. It still goes on to the welcome screen, which now shows "Administrative privileges were declined. Try again and approve the prompt.", the line every other declined prompt uses. When the welcome screen does not open (first-run setup already done, or a service instance), the line appears in a banner at the bottom of the page instead, with a "try again" button. Any other failure goes on to the welcome screen as before. A canceled prompt does not record a decline, so the offer comes back on the next launch; only "no, me only" stops it.
- **Canceling the password prompt when uninstalling a Linux system-scope service no longer leaves the app believing the service is gone.** From an instance not running as root, the uninstall switched the saved install mode back to local and told the page the service was shutting down, and only then started the teardown behind its polkit prompt. A canceled prompt left the service installed under a config that said local, while Settings → Service waited for a removal that never came. The server now waits for the prompt: the install mode changes and the page hears "shutting down" only once the teardown has been authorized and started. A canceled prompt leaves everything as it was and Settings → Service says "Administrative privileges were declined. Try again and approve the prompt."; any other failure to start the teardown is reported with its error. An uninstall served by the root system service itself raises no prompt and is unchanged.

## [0.1.30-beta.196] - 2026-10-07

### Fixed
- **Clearing or renaming a device on its card now sticks on the next scan.** When a device was connected with a name, the name was also saved under its network hardware address (MAC), but clearing or renaming it on the card changed only the copy under its serial. A later scan that found the device by MAC alone, for example after its IP address changed, showed the old name again. The server now remembers which MAC belongs to which device and clears or renames that copy too. A device connected by an IPv6 address now has its MAC looked up at that address, not at a malformed one. Names saved before this version get their MAC link the next time the server sees the device, so clearing or renaming one removes the old copy without reconnecting. Follow-up to smoke row 19.5.
- **A name typed when connecting a device that is not yet authorized is no longer lost.** If the device had not yet accepted the connection, or was slow to answer, right after connecting, the server could not read its serial number. The name was then saved only under the device's MAC on a host, and nowhere in a container, so the card never showed it. The server now holds the name for up to 10 minutes and saves it under the serial as soon as the device is seen properly, so it appears on the card and on the next scan. The name is kept even if the server reads the device's details before it has finished storing the name. A disconnect, or the 10 minutes running out, drops the held name, so it never lands on a different device that later uses the same address. Follow-up to smoke row 19.5.
- **An upgrade that changes the database now keeps a copy you can go back to, and a database from a newer version is no longer treated as corrupt.** Before it changes the database, an upgrade now saves a copy of it beside `wsscrcpy.db` as `wsscrcpy.db.v<N>.bak`, N being the database version you upgraded from; only the latest copy is kept. Going back to an older version therefore has a database it can open: stop the app, install the older version, put the copy in place of `wsscrcpy.db` (deleting any `wsscrcpy.db-wal` and `wsscrcpy.db-shm`) and start it. This version's upgrade saves `wsscrcpy.db.v2.bak`. If the copy cannot be written, the upgrade does not run and the server stops with a message saying why, the database left as it was; a database change that fails stops it the same way. From this version on, a version that meets a database written by a newer one stops with a message saying how to recover (install that version again, or restore the saved copy) instead of treating the database as corrupt and replacing it with an older backup or an empty one, which could reset all users, settings and device names.
- **A device's card no longer stops updating after the computer's clock steps backwards.** The server spaces a device's updates at least 300 ms apart, and it measured that gap against the wall clock. When the clock stepped backwards (an NTP correction or a manual change), the gap came out negative and the server waited out the whole step before sending the next update, so a one-hour step froze that device's card for an hour; a step of more than about 24.8 days stopped its updates for good and logged a `TimeoutOverflowWarning` every time it rescheduled. A backwards step now sends the update at once (`Device.emitUpdate`).

## [0.1.30-beta.195] - 2026-10-07

### Fixed
- **A long or non-English error message no longer stops the server closing a connection cleanly.** A WebSocket close reason can be at most 123 bytes, and the server library refuses a longer one outright, so the close never happened. A device probe that failed with a non-English message (cut by character count, not bytes), or a connection whose service failed to start with a long error, could leave the socket open, and the failed-start case surfaced as an unhandled error. Every close reason built from variable text is now trimmed to the 123-byte limit, never splitting a character. The connection multiplexer shared by the browser and the server trims a long reason the same way, and a failed-start close that throws is now logged instead of escaping. A finished file-browser directory listing now closes its channel with the normal code 1000 instead of the invalid code 0.

## [0.1.30-beta.194] - 2026-10-07

### Fixed
- **A stream that fails the moment it starts is reported once, not twice.** When the stream client threw while starting, `startStream` called `onError` and then threw the same error again. In the app, the connect modal already showed `stream failed: <reason>` and closed itself after 4 s, but the rethrow also escaped the modal's constructor, so opening a device from the device list or from the configure dialog ended in an unhandled promise rejection. `startStream` now reports a start failure through `onError` only and returns a handle, as the technical guide's public API section already described (`isConnected` stays `false`, `stop()` does nothing). Misuse still throws: a missing `deviceId`, or a container that already has a stream. The modal's text and timing are unchanged.

## [0.1.30-beta.193] - 2026-10-07

### Changed
- **tests: the unit suite runs against a throwaway data root and fails if anything reaches the machine's real one.** It used to read and write the installed app's `wsscrcpy.db` and control markers. `vitest.setup.ts` points `PROGRAMDATA` and `XDG_DATA_HOME` at a fresh temp directory for every test file and asks the server's own `resolveDataRoot` (moved into `src/server/dataRoot.ts` so the setup can load it alone) whether the data root landed there, and again around every test whether it now points at the real one. Harness only; the app is unchanged.

### Security
- **Node.js, adb and scrcpy-server downloads are now checked against their publishers' checksums before install, and a mismatch is refused.** Until now only mkcert was checked; the other three were installed as downloaded. Node.js is checked against the release's `SHASUMS256.txt` from nodejs.org (or from `WS_SCRCPY_NODE_DIST_BASE` when set, beside the archive). scrcpy-server is checked against the release's `SHA256SUMS.txt`, and for a version this repo pins in `SERVER_JAR_SHA256` the list must also agree with the pin. adb now downloads the versioned `platform-tools_r<version>-<os>.zip` instead of the floating `platform-tools-latest-<os>.zip`, and is checked against the size and SHA-1 Google lists for that archive in `repository2-3.xml`; a bad archive is refused before the running adb server is stopped. A checksum list that cannot be fetched, does not name the file, or does not match ends the update in Error with a message saying which, and nothing is installed. There is no setting that skips a check.

## [0.1.30-beta.192] - 2026-10-07

### Fixed
- **Canceling the password prompt for "install for all users" or a machine-wide update now says privileges were declined instead of reporting a failure (smoke row 14.10, qa-harness).** The server already knew a canceled or unauthorized polkit prompt from a failure, but the pages did not use it. Settings → Server showed "install failed — see the server logs", and the machine-wide update answered a plain 500, so Settings → Updates showed "apply failed" and the update chip said nothing. Both endpoints now answer `403 reason: 'uac-declined'` for a declined prompt, and every page that starts one shows "Administrative privileges were declined. Try again and approve the prompt.", the line Settings → Service already used. That covers Settings → Server, Settings → Updates, the update chip, the system-wide update banner and the first-run welcome modal, which showed the server's raw error. `runPkexec` throws a typed `PkexecDeclinedError` for a declined prompt, and both handlers check for that type rather than matching the word "dismissed" in the message. A declined or failed machine-wide update also removes what the attempt wrote: the hand-off markers and the staged download. The update stays ready for another try. The leftover `apply-update-pending` marker made the launcher's next exit skip the tray reap.

### Changed
- **docs: smoke rows 14.8, 14.9 and 2b.5 say what each desktop logs (qa-harness, 2026-10-06).** Row 14.9 said a system-scope service "on either desktop" logs the tray stand-down, but no KDE step read it. 14.8 (KDE) and 14.9 (GNOME) now each run a system-scope service as a third run and read `linux-tray: not spawning (installMode="system-service", ...)` in its `launcher.log`. Row 2b.5 keeps GNOME's "exit-126 path" and notes that KDE's agent exits 127 on a cancel (14.10). The 2026-04-17 stream API design spec and the technical guide (§6.4) now say a missing `deviceId` throws synchronously rather than firing `onError`, which is what the code does.

## [0.1.30-beta.191] - 2026-10-07

### Fixed
- **A failed first-run service install no longer leaves the "installing service" spinner stuck on screen.** When the welcome modal's "yes, install service" failed (an error from the server, a declined admin prompt, or a server that could not be reached), the spinner stayed over the welcome modal's error message and could not be dismissed, since Escape, the backdrop and × deliberately do nothing on it. The spinner now closes on every outcome except a successful install, where it stays up until the service takes over, the same way Settings → Service already behaved (`src/app/client/WelcomeModal.ts`).

### Changed
- **docs: smoke row 7.12 says a closed scan hit stays gone for that scan (qa-harness, 2026-10-06).** It said "for the session", but both the client (`scanSessionHits`) and the server (`emittedAddresses`) reset at every scan start, so the next scan offers the hit again. The register notes that the "may need pairing" hint is set only on mDNS hits advertising `tls-connect`.

## [0.1.30-beta.190] - 2026-10-06

### Fixed
- **The "close the shell?" prompt could stay on screen after its shell window had already closed.** Once a shell session has started, the shell window's × asks before ending it. If the shell window closed some other way while that prompt was up, the prompt stayed behind, still asking about a window that was gone, and answering "close" closed that window a second time. The same could happen to the prompts other dialogs open over themselves: Settings' "Unsaved changes" and "Review changes" (where answering could send the settings batch for a closed dialog), the confirms raised from the Settings tabs (reset, uninstall, stop server & exit, revoking the local https certificate or an embedding origin, and the administrator prompt before a service install or uninstall, where answering could run that action after Settings had closed) and the Users dialog, and the network scan's "Add Subnet" and "Large Scan" (adding a subnet or starting a scan for a closed dialog). The service install/uninstall progress dialog is deliberately left as it was: it reports an operation already running rather than asking anything. A dialog now takes its open prompts with it when it closes, whichever way it closes, and an answer that lands after it has gone does nothing. Answering a prompt normally works as before. The rule lives in the shared dialog base (`Modal.openChild` / `askChild` in `src/app/ui/Modal.ts`), so a new prompt opened through it gets the same behavior.

### Changed
- **tests: on Windows the e2e data roots and the servers' temp folders live under `%TEMP%\claude`.** The suite writes and runs executables on every run (each spec root's adb, the unit stand-ins, the app's Node.js update extraction), and real-time antivirus scanning a freshly written image holds it open, so removing a root could fail EPERM. Every root now sits under `E2E_TEMP_ROOT` (`tests/e2e/support/paths.ts`), `<tmpdir>\claude` on Windows, which the maintainer's antivirus excludes, and the shared and spec-owned servers get `TEMP`/`TMP` pointed there. Linux and CI keep the plain temp folder. `auth.spec.ts` 18.12's cleanup uses the harness's `removeTree` in place of `rmSync`'s `maxRetries`, which does not retry EPERM. Harness only; the app is unchanged.

## [0.1.30-beta.189] - 2026-10-06

### Fixed
- **Closing a modal while its error message was showing no longer makes it close a second time a few seconds later.** The shell and file-browser modals (`connection failed: …`, for a device host the app refuses to connect to) and the stream modal (`stream failed: …`) close themselves 4 s after showing the error. Closing one with × inside those 4 s left the timer armed, so it closed the modal again when it fired, running the modal's teardown and close callback twice. The stream modal could also close twice without an error: closing it with × stops the stream, and the stream's disconnect arrived afterwards and closed it again. A modal now closes only once (`Modal.close()` ignores every call after the first), and the timed close goes through a new `Modal.closeAfter()`, which any earlier close cancels. The text, the 4 s delay and the ways each modal can be closed are unchanged.

## [0.1.30-beta.188] - 2026-10-06

### Fixed
- **Stopping the server no longer tells an open stream it failed.** Stopping the server while a stream was open ("stop server & exit", the tray's exit, Ctrl+C, a restart after a port or dependency change, or applying an update) showed `stream failed: scrcpy-server exited (...)` for a few seconds, because stopping adb killed the stream's scrcpy-server before the stream was closed. The server now closes every open stream cleanly first, so the stream ends the way it does when you close it yourself. A stream that really fails while the server keeps running still says why.

## [0.1.30-beta.187] - 2026-10-06

### Fixed
- **A name typed when connecting a device from the scan list sticks, on the card and on the next scan.** A name typed when connecting a subnet-scan hit showed "Unnamed Device" on the device card, and in a container a rescan lost the name of a device added by hand; both are fixed. A subnet-scan hit sends its address (`<ip>:5555`) where the serial goes, so the server skipped looking up the real serial and filed the name under the address, which the card never reads. It now looks the serial up whenever the "serial" is really an address. Every successful connect, named or not, also records the address the device answered at against its real serial (`DeviceStore.claimAddress`), and a scan hit is resolved through that address to the serial's current name. That works in a container, where there is no MAC to fall back on, and a rename made later on the card now shows on the next scan instead of the name typed at connect time. Before this, nothing on the scan UI's path recorded that address, so the finding-19.4 fix could never fire for a subnet-scan hit. Names already filed under an address are still read, as the last resort. Found by qa-harness, smoke row 19.5.

## [0.1.30-beta.186] - 2026-10-06

### Fixed
- **A stream that fails says why before its modal closes.** When a stream failed, the connect modal just vanished with no reason, exactly as if you had closed it yourself; the `stream failed: <reason>` message it was built to show had never once appeared. The client ran its disconnect handling first, that closed the modal and stopped the stream, and by the time it looked at the close code the stop had marked the end as user-initiated. And a mid-stream failure (the device's Wi-Fi dropping, scrcpy-server exiting, the device's video ending) closed the WebSocket exactly like a normal end, so the browser could not have told them apart anyway. Now the server closes a failed session with code 4005 and a short reason, the same code a failed start already used, and the browser decides failure-or-normal before anything else runs. A failure shows `stream failed: <reason>` (for example `stream failed: scrcpy-server exited (code 1)` or `stream failed: the device stopped sending video`) and the modal closes about 4 s later; closing the modal yourself, or a normal end, still closes it at once with no message. Smoke row 8.27.

## [0.1.30-beta.185] - 2026-10-06

### Fixed
- **The shell modal says `connection failed:` and closes when the device host does not answer.** Opening a shell to a host that refused or never answered left the modal open and blank: the only error path covered a malformed hostname or port, and nothing listened for the socket failing before it opened. The modal now shows `connection failed: could not reach <host>:<port> (code <N>)` and closes after 4 s, the same message and timing the malformed-address case already used. A failure is reported once even when the socket's error is followed by its close, a session that opened and later ended behaves as before, and closing the modal yourself before the socket opens shows nothing. Found by qa-harness on smoke row 9.10.

## [0.1.30-beta.184] - 2026-10-06

### Added
- **`WS_SCRCPY_NODE_DIST_BASE`, a test / mirror seam for every URL Node.js's update path reads from nodejs.org.** The release index and the archive were literal `https://nodejs.org/dist` URLs, and Node is the only dependency whose update needs a restart, so nothing could offer a fast-tier server an update to drive smoke row 9.12 (Restart Now). With the variable set, the base replaces `https://nodejs.org/dist` and nodejs.org's layout stays under it: `<base>/index.json` and `<base>/v<version>/<archive>`. The release's `SHASUMS256.txt` moves with them (see Security below), and the node-pty prebuilt manifest the lookup also reads is this repo's own release asset and stays on GitHub. The server logs the base at start when it is set (host installs only; a container never manages Node). Unset or blank, every URL is unchanged. Documented in the technical guide's environment table, the README and `PRIVACY.md`.

### Fixed
- **Restart Now no longer sits on "Restarting..." forever once the server is back.** After a dependency update that needs a restart, the panel polls `/api/dependencies` and reloaded only on a 2xx. The restarted process mints a new instance token, so it answered the page's old cookie with `403 {"reason":"missing or invalid token"}` on every tick, and the page never reloaded. That refusal is itself the proof that a new process is up, so the poll now reloads on it too (`isStaleTokenRefusal`, as the service hand-off and update polls already do). Any other 403, a 5xx or no answer still means "keep polling". Found by smoke row 9.12's new spec.

### Changed
- **tests: smoke row 9.12 (Dependencies: Restart Now) moves to the fast tier.** The new `tests/e2e/dependencies-restart.spec.ts` points `WS_SCRCPY_NODE_DIST_BASE` at a fixture on loopback that offers the runner's own Node major with its patch raised. It drives Settings → Dependencies through check for updates, the Node update, the **Restart Now** prompt (the panel's only restart control) and `Restarting...`, asserts exit 75 and the `.restart` marker, boots the same root again in the launcher's place, and waits for the page to reload onto that process. The fake `node` binaries are shell scripts, so it runs on Linux and skips on Windows. It found the stale-token reload bug above. The coverage register counts 145 of 251 rows automated.
## [0.1.30-beta.183] - 2026-10-06

### Fixed
- **One Ctrl+C on Linux no longer forces the exit before the database backup (smoke row 12.10, qa-harness).** A terminal Ctrl+C reaches the server twice: the terminal sends SIGINT to the whole process group, and the launcher forwards SIGTERM. The server force-exited on any second signal, so that pair could cut the graceful stop short before its last step, the SQLite backup (`wsscrcpy.db.bak`). A repeat signal within 2 s of the first is now logged and ignored; a signal after that still forces the exit (`src/server/util/signalExit.ts`).
## [0.1.30-beta.182] - 2026-10-06

### Fixed
- **Exiting the app, or applying an update, on Windows no longer kills every adb on the machine.** Both ran `taskkill /F /IM adb.exe /T` after `adb kill-server`, which matches by image name, so quitting ws-scrcpy-web ("stop server & exit", the tray's exit, a stop signal) or applying an update also killed Android Studio's adb and any other install's adb daemon, dropping every device those tools had connected. Both now stop only the app's own adb, matched by executable path against the configured adb binary (`config.adbPath`; the bundled `dependencies\adb\adb.exe` unless overridden), each match with its process tree. Another tool's adb survives. The one shared helper (`src/server/util/reapOwnAdb.ts`) lists `adb` processes through Windows PowerShell 5.1 at its literal System32 path and logs and swallows every failure, so neither exit nor an update can fail because of it. The unit suite now mocks `execFile` in `UpdateService.test.ts` too: its apply tests used to run a real `adb kill-server` and the old blanket `taskkill` on the developer's machine.
- **A dependency update no longer leaves a `ws-scrcpy-web-update-*` folder behind in the temp directory when a file is still briefly locked.** The folder holds the downloaded and extracted adb and Node trees, and it was removed with a single `rmSync`. That failed `EPERM` when the adb killed a moment earlier still had its image locked (Windows holds it about 10 ms past exit) or a scanner was reading a new executable, and the failure was swallowed without a word. Node 24's own `maxRetries` option does not retry `EPERM` on Windows, so the cleanup now goes through `rmTreeSyncWithRetry` (`src/server/util/atomicFile.ts`, next to the existing rename retry). It retries `EPERM`, `EACCES`, `EBUSY` and `ENOTEMPTY` for up to about 2.6 s and fails immediately on any other error. A cleanup that still fails is logged as a warning and never fails the update.

### Changed
- **docs: smoke rows 4.2-system-cli, 4.2-system-gui, 6.6 and 12.10 name the log the app writes and what `systemctl stop` can show (qa-harness, 2026-10-06).** Rows 4.2-system-cli and 6.6 said the system service's `service.log` reads `ignoring WS_SCRCPY_WEB_PORT=<N> on the system service`, and row 4.2-system-gui said it reads `webPort <N> is busy; the system service does not walk forward`. Both lines come from the app's `Logger` (`src/server/reconcileWebPort.ts`) and go only to the app's own `ws-scrcpy-web.log`; `service.log` is systemd's capture of the launcher's stdout/stderr. All three rows now name `ws-scrcpy-web.log`. Row 12.10 expected every stop path to exit 0, but the launcher has no SIGTERM handler, so `systemctl stop` ends it by signal while the app shuts down gracefully in the same cgroup. For the two `systemctl stop` paths the row now checks `ActiveState=inactive` and `Result=success` (ActiveState first, since a running unit also reads `Result=success`), no SIGKILL in the journal, and the app's log; "exits 0" stays for Ctrl+C in a terminal, where the log may show SIGINT, SIGTERM or both. The row's backup clause is unchanged: the Ctrl+C case where a second signal could skip the backup is being fixed in the app separately.
- **tests: a spec's data root is removed even when its adb daemon outlived the server (item 170).** On Windows, removing a spec-owned server's data root failed EPERM, in teardown (settings-dialog 13.9's afterAll) and again at the next run's setup, when `seedPrivateDataRoot` tried to wipe the leftover. The harness stops those servers with `child.kill()`, which on Windows is TerminateProcess, so the server's own shutdown never ran its `adb kill-server`; the adb daemon it pre-warmed at boot, detached, from the root's `dependencies/adb`, kept running and held `adb.exe` open. `removePrivateRoot` and `seedPrivateDataRoot` now stop every process whose executable lives inside the root first (`tests/e2e/support/rootProcesses.ts`; scoped by path, so a developer's own adb is never touched), then remove it with a bounded retry of their own, because `rmSync`'s `maxRetries` does not retry EPERM on Node 24 and a stopped image stays locked for a few milliseconds. `lockedServer` drops its own `kill-server` step for its isolated daemon, which the shared stop now covers. Harness only; the app is unchanged.

## [0.1.30-beta.181] - 2026-10-06

### Fixed
- **A refused delete in the file browser names the path and the reason.** When `rm` refused a path (say, anything under `/system`), the server answers 207 with `{ path, error }` per failure, and the footer interpolated that object as `delete failed: [object Object]`. When the server refused the request itself (a protected root such as `/` or `/system`, a `..` segment, too many paths), it answers 400 `{ error }`, which the modal never looked at, so the footer said nothing and the list just reloaded. The footer now reads `delete failed: /system/app: Read-only file system`, adds `(+N more)` when several paths failed, says `delete failed: refusing to delete a protected root: /system` for a refused request, and falls back to `delete failed: HTTP <status>` when a refusal has no readable body; every failure is logged to the console as a `<path>: <error>` line. The wording moved to `src/app/googDevice/client/deleteResult.ts` so it is unit-tested. Found by qa-harness planning smoke row 9.11.

### Changed
- **docs: smoke rows 8.24 and 9.9 now say what the app does and what a tester can observe (qa-harness, 2026-10-06).** Row 8.24 said Ctrl+Shift-drag makes the two touch points "move together", which is desktop scrcpy's tilt; this app's Ctrl+Shift-drag is a pinch mirrored around the point you pressed (technical guide §5.1, unchanged since ws-scrcpy). The user chose to fix the row, not the app. Row 9.9 had the tester run `env` in the shell modal, but that prints the DEVICE's environment: only `TERM` crosses from the host, so `COLORTERM` could never appear and a host secret could never show either way. It now checks `echo $TERM` on the device and the adb process's own environment on a Linux host, and names `RemoteShell.test.ts` as the Windows proof of `buildShellEnv`'s scrub.
- **docs: the technical guide's updater section names the step every config writer now shares.** §22.1 gains a bullet on `applyUpdaterConfigChange` (`src/server/updaterConfigSync.ts`, beta.179): which three routes call it, what a channel, owner or interval change does to the running `UpdateService`, and why `autoUpdate` needs nothing. §22.6's key-files table lists the module. Found by the 2026-10-06 wrap-up's doc sweep: nothing in the guide was wrong, but the step was missing.

## [0.1.30-beta.180] - 2026-10-06

### Fixed
- **The first-run welcome modal's yes, install service survives the hand-off to the service.** The local server answers the install and exits about 1.5 s later, and the service then holds the same origin with a new token. The modal ran its own poll, which broke on both halves of that: the first tick usually landed in the dead window after the exit, and a thrown fetch there ended the install with "lost connection during handoff. reload at the service port."; and once the service was up, its `403 missing or invalid token` read as "not ready yet" until the poll gave up with "port discovery timed out". Settings → Service has handled both since beta.141 (D4), so its loop moves to `src/app/client/installHandoffPoll.ts` and both buttons now use it: a thrown tick is the dead window, the stale-token refusal reloads after the same 2.5 s grace, and a port shift navigates to the same host on the new port. The modal shows `service mode active. switching you over…` on either outcome, and its timeout line now matches the Settings tab's ("reload the page at your usual address"). Settings → Service behaves exactly as before. Found by qa-harness planning smoke row 1.11 (c).

## [0.1.30-beta.179] - 2026-10-06

### Fixed
- **A change to the update check interval, channel or GitHub owner now reaches the running update service, whichever route writes it.** Three routes write those settings: the Settings dialog's Save (`POST /api/settings/batch`), `PATCH /api/config` and `PATCH /api/updates/config`. The first two wrote the new values to `config.json` and stopped there, so after a Save the old timer kept its old interval and checks stayed on the old channel and owner until the app was restarted. The third told the service, but when the channel or owner and the interval changed together it only switched the channel, so the old interval kept running there too. The qa-harness session found it while planning smoke row 6.11. The decision now lives in one function, `applyUpdaterConfigChange` (`src/server/updaterConfigSync.ts`), which compares the config before and after the write and is called by all three routes: a changed channel or owner reconfigures the service and checks at once, and a changed interval restarts the timer, both when both changed. The Save and `PATCH /api/config` do this in the background, so they never wait on the check (which on Windows with automatic updates on includes the download). The Save also does it when it fails partway, since a setting applied before the failure is already written. Neither does it when the write moves the web port, because the process restarts and the new one reads the new values. `autoUpdate` needed no change: the service reads it at every check. In a container both routes still refuse every updater setting before anything is applied.

## [0.1.30-beta.178] - 2026-10-06

### Added
- **GET /api/dependencies now says how each dependency's last latest-version lookup ended (`latestLookup`), and Settings → Dependencies shows a refused one as "refused (HTTP …)".** A null `latestVersion` could not say why it was null, so a lookup api.github.com refused with its rate limit looked the same as a failure of the app: a bare dash in the Latest column, and nothing for a test to tell the two apart by. Each dependency now carries `{ seq, at, outcome, httpStatus? }`, where `seq` counts every lookup this server process makes (boot, check for updates, the lookup inside an update) and `outcome` is `ok`, `refused` (with the HTTP status) or `failed`. Every lookup goes through one helper in `DependencyManager`, so none is missed. The Latest cell reads `refused (HTTP 403)` for a refused lookup, with a tooltip saying the version lookup was refused (GitHub's rate limit, for example) and the installed version still works. Smoke row 9.4's e2e and qa-harness Arc 5 read it.
- **`WS_SCRCPY_SKIP_BOOT_LATEST`, a test seam that spares GitHub's rate limit at startup.** Set to exactly `1`, the boot dependency pass skips the latest-version lookup for every dependency that is already installed, and logs `boot latest-version lookups skipped for installed dependencies (WS_SCRCPY_SKIP_BOOT_LATEST=1)` once. A dependency that is not installed is still looked up, because its install needs the answer, and check for updates, retry-install and updates are never affected. Every e2e server boot spent 2-3 of api.github.com's 60 unauthenticated calls an hour on lookups nothing read. Unset or any other value is the old behavior exactly.

### Changed
- **tests: row 9.4 excuses an empty Latest only on a refusal of its own check, and the fast tier's servers set `WS_SCRCPY_SKIP_BOOT_LATEST=1`.** 9.4 used to excuse a GitHub-backed dependency's null Latest only when a separate `/rate_limit` query, made after the check, read 0 remaining. That raced the hourly reset: on 2026-10-06 the app's own lookup was refused with HTTP 403 while the re-query read 60, then 1, and the row failed falsely twice. It now reads each dependency's `latestLookup.seq` before pressing check for updates and excuses a null only when that dependency's lookup was refused with 403 or 429 by a lookup newer than the one it read, asserting the cell shows `refused (HTTP <status>)`. A failed lookup, a 500 or an older refusal still fails. The `/rate_limit` helper (`githubQuota.ts`) had no other user and is deleted. The fast tier's shared server and every `spawnServer` server set the new variable; the docker and device tiers do not.
## [0.1.30-beta.177] - 2026-10-06

### Fixed
- **On an insecure origin the config modal's status line keeps the secure-context notice after a probe.** At `http://<lan-ip>:<port>` no player registers, and the modal set the notice as an error while applying the probe, then ended with an unconditional "Ready" that overwrote it. So a LAN user read "ready" over a connect button that could not stream, and saw the notice only after clicking connect. The status after a probe now comes from `statusAfterProbe` (`src/app/secureContext.ts`): the notice, in the error style, when no player is registered on an insecure origin, and "Ready" otherwise. On a secure origin nothing changes, and the connect button behaves as before.

### Changed
- **tests: smoke row 8.19 (the insecure-origin notice) moves to the fast tier.** The new `tests/e2e/insecure-origin.spec.ts` loads the app from this machine's own LAN address, which Chromium treats as a real insecure context (no `VideoDecoder`), and stubs the device and its probe with `routeWebSocket`. It asserts the device card shows the whole notice and no connect link, and that after the probe the config modal's status line equals the notice. It found the status-line bug above. The coverage register counts 144 of 251 rows automated.
- **tests: the off-box halves of smoke rows 12.8, 18.16 and 18.22 now run in the fast tier (item 168).** They need a caller the server sees as another machine, and the register had sent them to the container tier. `auth-admin.spec.ts` now reaches its spec-owned servers through this machine's own LAN address (`support/rawHttp.ts`'s `lanAddress()`, as `server-api.spec.ts` 3.9 and `embed-trust.spec.ts` 10.15 already did): a request sent there arrives from that address, so the server's loopback check fails exactly as it would for another machine. 12.8: a new test proves (c) and (d), both refused 403 in open mode, and (a), refused 401 signed out once login is on, with the server up throughout and the three `refusing shutdown from …` lines logged in order. 18.16: every admin write is refused 403 `admin actions are limited to this machine` from off-box with `callerIsLocal: false` and nothing changed, passes under `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1`, and passes for a signed-in admin with the variable gone. 18.22: a browser on the LAN address sees the read-only banner with **Dismiss** only, the dismissal and the reset follow the one open-mode user there too, and remote admin on reads as the warning. The tests fail rather than skip when the host has no LAN address. Only 18.16's container default stays with the container tier.

## [0.1.30-beta.176] - 2026-10-06

### Added
- **`WS_SCRCPY_MKCERT_URL_BASE`, a test / mirror seam for every URL the mkcert path reads (item 167).** The mkcert latest-release lookup, the `SHA256SUMS` manifest, the binary and the build-provenance attestation lookup were all literal GitHub URLs, so nothing could point them at a fixture, and smoke row 21.12 (the provenance refusals) had no spec. With the variable set, one base replaces both of the fork's GitHub prefixes and keeps GitHub's layout under it: `<base>/releases/latest`, `<base>/releases/download/<tag>/<asset>` and `<base>/attestations/sha256:<digest>`. It moves where the files come from, never what vouches for them: the attestation must still verify against the Sigstore public-good root and name the fork's release workflow on github.com at that exact tag, and the binary must still match the manifest. So a base can serve a genuine release or be refused, and there is deliberately no seam for the trust root. The server logs the base at start when it is set. Unset, every URL is unchanged. A new fast-tier spec, `tests/e2e/mkcert-provenance.spec.ts`, now covers 21.12 against a fixture release server: an unattested release, an unverifiable attestation, `-bt.N` and leading-zero tags, and an installed `1.4.4-bt.2` shown "Update available" (Linux only). The coverage register counts 143 of 251 rows automated. Documented in the technical guide's environment table, the README and `PRIVACY.md`.

### Changed
- **tests: every e2e dialog locator now matches only an OPEN dialog (item 166).** `Modal.close()` calls `dialog.close()` at once but leaves the element in the page for up to 250 ms while it animates out, so a spec that reopened a dialog inside that window matched two elements and failed Playwright's strict mode. It failed twice while item 164's specs were written (13.5, 12.1). The remaining 60 `dialog.<class>` selectors across 14 files under `tests/e2e/`, `support/auth.ts`'s `openSettings` among them, now read `dialog.<class>[open]`. The `toHaveCount(0)` and `toBeHidden()` checks among them now assert that no such dialog is open, which is what they meant.

## [0.1.30-beta.175] - 2026-10-05

### Added
- **`WS_SCRCPY_RELEASE_URL_BASE`, a test / mirror seam for the Linux in-app update (item 169).** The Linux apply downloads the release's AppImage and its `SHA256SUMS` itself, always from github.com, and `VELOPACK_FEED_URL` never moved those two requests. So no test could serve a tampered `SHA256SUMS`, and the apply's two aborts could not be reached outside a unit test: no entry for the asset, and a digest mismatch. With the variable set, both files come from `<base>/v<version>/<asset>`, the same layout as GitHub's `releases/download`, so its default IS that prefix. The SHA-256 check runs exactly as before against whatever the base serves, and the apply logs the base it used. Unset, the URLs are unchanged. The download-and-verify step moved into `downloadVerifiedAsset` (`src/server/linuxUpdateAssets.ts`), whose tests now cover the match, the mismatch and the missing entry, and that a failed check removes the staged file. Asked for by qa-harness for smoke row 6.2's clause G69, whose step now names the variable; documented in the technical guide's environment table, the README and `PRIVACY.md`.

### Changed
- **tests: fast-tier Playwright specs for 41 more smoke rows (#846, item 164).** The coverage register now counts 142 of 251 rows automated (57 %), up from 101. Eight new spec files run in `build-and-test` on every PR, each on its own private ports (8151-8195). They found the four bugs fixed in beta.171-174 (findings 12.12, 7.8, 10.21 and 18.23). The e2e harness also changed: every e2e server now runs with `LOCALAPPDATA` pointed into the run's own folder, so a developer's real Local HTTPS certificate is never read, and with `WS_SCRCPY_NO_BROWSER=1`, so a first-run test no longer opens tabs in the desktop browser. `WSSW_E2E_PORT` moves the shared test server's port and data root, which lets two runs share a machine. `spawnServer` gained `env` and `portOverride` options. Two rows stay without a spec: 8.30 needs a device, and 21.12 needs a way to point the mkcert release lookup at a test server.
- **docs:** the smoke target is now beta.174 (#856). The technical guide's supervisor section, its key-files table and the README's launcher list now describe the local-mode crash-restart limit and name `launcher/src/supervisor.rs` as the supervisor loop's home; `spawn.rs` only spawns the child. The e2e README accounts for ports 8141-8150.

## [0.1.30-beta.174] - 2026-10-05

### Fixed
- **In open mode a logout no longer closes that browser's live sockets.** After login is turned off (smoke 18.11), the browser that turned it off still holds its session cookie, and the WebSocket handshake registered every socket under the cookie's session token whatever the mode, so a logout from that browser closed its open-mode streams and shells with 4401 `session ended` (finding 18.23). That contradicted finding 18.14's decision that open-mode sockets are never revoked by logout. The handshake now registers a socket under a session only when login is on and the session is valid (`wsSession`, `src/server/services/WebSocketServer.ts`); an open-mode socket carries none, so no logout touches it. In locked mode nothing changes: a logout still closes that session's sockets, and disabling or deleting a user still closes all of theirs.

## [0.1.30-beta.173] - 2026-10-05

### Fixed
- **A graceful stop now closes the database, so its data is in `wsscrcpy.db` and not left in the `-wal` sidecar.** The stop took the `wsscrcpy.db.bak` snapshot and never closed the store, so in WAL mode every exit left `wsscrcpy.db` as a 4 KB header beside a ~119 KB `wsscrcpy.db-wal` (finding 10.21). Corruption over the main file alone was then masked by the WAL, and the recovery that restores the `.bak` (smoke row 10.17) never ran. The shared teardown now closes the store after the backup, as its last step, which makes SQLite checkpoint the WAL into the main file and delete it (`src/server/db/shutdownStore.ts`, `Db.close()`). It runs on every graceful stop: Ctrl+C or SIGTERM, Settings → stop server & exit, and the tray's Exit. The restart for an update (exit 75) does not run this teardown and is unchanged.

## [0.1.30-beta.172] - 2026-10-05

### Fixed
- **Disconnecting an address that was never connected answers 200 `not connected` again, against real adb.** The 2026-09-04 fix taught `classifyDisconnectResult` that adb's `error: no such device '<addr>'` means the disconnect is already true, but adb 37.0.1 prints that line AND exits 1, so `AdbClient`'s command runner threw on the exit code before the classifier ever saw the text, and `POST /api/devices/disconnect` still answered 500 `internal error` (finding 7.8, reopened by item 164's row 7.9). `AdbClient.disconnect` now hands adb's own output on when adb exits non-zero having printed something, as `pair` already treats the text and not the exit code as the signal (`src/server/AdbClient.ts`). A cleanup step that disconnects an address in either state gets 200 either way; a timeout, a missing binary or an exit with no output still fails as before.

## [0.1.30-beta.171] - 2026-10-05

### Security
- **A signed-in non-admin can no longer stop the server from this machine.** With login on, a `user`-role account's `POST /api/server/shutdown` from loopback answered 200 and the server exited (finding 12.12). The route is allow-listed in `AuthGate` so the tray's cookieless Exit can reach it, and the gate returned on that list before it read the session, so `req.user` was never set there and `requireAdmin` took every caller for the implicit admin. The gate now resolves the session on allow-listed paths too and attaches the user when it is valid and enabled, while still never blocking those paths (`src/server/auth/AuthGate.ts`). A non-admin is refused 403 `forbidden` and the server stays up; the tray, which has no session, can still stop it from loopback, as decided for item 114. The same cause refused a signed-in admin's shutdown from another machine with 401, because the handler saw no signed-in user; that now succeeds. No other allow-listed route's handler reads `req.user`.

## [0.1.30-beta.170] - 2026-10-05

### Fixed
- **A device card's direct connect link streams behind an HTTPS reverse proxy.** Clicking a card's connect link (rather than "config stream" → "connect") built `ws://<host>:80` when the page was served over HTTPS, so the browser refused the insecure WebSocket and nothing streamed. The link's hash carries only the device and the player, and the click handler passed that to the connect modal without the page's own host, port, scheme and path. It now takes them from the device tracker, as the configure dialog already did (`src/app/googDevice/client/DeviceTracker.ts`). Contributed by yegle in #836.

## [0.1.30-beta.169] - 2026-10-05

### Changed
- **The launcher restarts a crashed server in local mode, up to three times.** Until now any server exit other than 0 or the restart sentinel 75 ended the launcher, so a crash in local mode left the app down until someone started it again. The supervisor (`launcher/src/supervisor.rs`) now restarts a crashed server after its usual 2 s delay, logging `server crashed after <N>s up; restarting (attempt <k> of 3)`. After three restarts in a row it gives up, logs `3 restart attempts, won't retry, review error logging`, and stays down. A server that stayed up 60 s or more before crashing starts the count again, so an occasional crash is always restarted and a crash loop is not. Restarts open no new browser tab. The installed service is unchanged: there the launcher still exits on a crash, logging `running as the service; leaving the restart to the service manager`, so systemd's `Restart=on-failure` and the Windows service's recovery decide, as before. Smoke row 12.11 now has this as its Expected instead of asking the tester to record what happens (user decision 2026-10-04).

## [0.1.30-beta.168] - 2026-10-04

### Fixed
- **The update check finds the selected channel's newest release, however many releases of the other channel came after it.** The rule: with Settings → Updates → Channel on `stable` or `beta`, any release on that channel with a higher version than the running one is offered and installs, whichever channel the running build came from. Nothing in the app or in Velopack gated the channel; what broke it was the feed. The updater was handed the bare repo URL, which Velopack reads as a GitHub source that lists only the **10 newest releases** (velopack 1.2.161 `sources/github.rs:77-89`) and merges the `releases.<channel>.json` it finds among them. Betas are full releases and ship many a day, so about ten betas after a stable release, a stable-channel install stopped seeing it and the check came back "no update". The app now reads the releases API itself (`per_page=100`, every page to the end of the list, each page cached with its own ETag and revalidated conditionally, since a release further back can change while page 1 does not), picks the **highest version** among the published releases that carry the channel's feed — GitHub's list is ordered neither by version nor by publication (beta.92 was listed above beta.102) — and points Velopack at that one release's download folder as an HTTP source (`src/server/updateFeedResolver.ts`). Releases marked **prerelease are skipped**, as drafts are, so `docs/RELEASING.md`'s rollback step 1 (`gh release edit vX.Y.Z --prerelease`) retracts a bad release again; `release.yml` never sets the flag. A channel with no release at all, which is stable today, reports no update, not an error. A refused lookup (403/429) for an owner and channel answered before keeps that earlier answer and logs it, instead of failing the check; with no earlier answer, and on a 5xx, it is the error it always was. `VELOPACK_FEED_URL` still bypasses all of it, so the update-flow sandbox and the qa-harness pinned feed are unchanged. The `404` qa-harness recorded on a fresh beta.103 install set to `stable` (2026-09-09) came from that pinned feed, which serves only `releases.beta.json`, not from GitHub; the new path never asks for a feed file a release does not list.
- **A channel switch during an update download no longer leaks the old channel's result.** On Windows with automatic updates on, a download still running when the channel or owner changed went on to set the status to `ready` (or `error`) for the new channel, and the new channel's check could start a second Velopack download while the first still held its packages-folder lock (velopack 1.2.161 `manager.rs:406`). A download now carries the generation it started in: an overtaken one writes no progress or status, and the new channel's download waits for it to finish before starting, so only one runs at a time and the new channel's package is still downloaded ahead of time.

### Changed
- **The update check now sends Velopack's feed parameters to GitHub.** Reading a single release's folder goes through Velopack's HTTP source, which appends `?localVersion=<installed version>&id=WsScrcpyWeb&stagingId=<random id>` to the `releases.<channel>.json` request (velopack 1.2.161 `sources/http.rs:38-46`); the GitHub source used before sent none of them. The `stagingId` is a random UUID, linked to nothing, that Velopack keeps in `.betaId` in its packages folder — the same on every check from a Windows install, and usually new on every check on Linux, where that folder normally does not exist. `PRIVACY.md` now lists every request the update check makes, its query parameters, the User-Agent each one carries (`ws-scrcpy-web` for the release list, Velopack's `ureq/3.4.2` for the feed and the Windows package, `node` for the Linux AppImage download), and what `VELOPACK_FEED_URL` changes.
- **docs: the README states the real channel rule.** It said update channels were "baked into the installation" and that a beta install could not apply a stable update without a reinstall — a 2026-05-25 misdiagnosis of the ten-release window above. Smoke row 6.11 now carries the rule as its Expected instead of asking the tester to write down what happens, and `release.yml`'s comments no longer say Velopack reads `/releases/latest`; it never did.

## [0.1.30-beta.167] - 2026-10-04

### Changed
- **The Linux system service's web port can be changed from Settings.** Its systemd unit no longer sets `WS_SCRCPY_WEB_PORT=<install port>`. With it, a Settings port change wrote the new port to `config.json` and restarted, but the restart came back on the install port, wrote that back over the change, and sent the browser to the new port where nothing listened. The port now lives only in `/var/lib/ws-scrcpy-web/config.json`, and a Linux system service treats it as exact: no walk forward. That keeps the one job the pin did. During the page's install the user's own copy still holds the port for a moment, so the service fails its bind and systemd restarts it every 2 s (up to 10 starts in 60 s) until the port is free, instead of moving to port+1 and saving that. The Windows service and the Linux user service are unchanged. Because an exact port that something else holds would keep the service down, Settings refuses one before writing anything: on the Linux system service, `PATCH /api/config` and the settings batch answer **409** `port N is in use; the system service binds its port exactly, so pick a free one`, and the dialog shows that message (the holder may be another program or another copy of this app). The headless `sudo ./WsScrcpyWeb --install-system-service` refuses a port an unrelated program holds the same way: it exits 1 with `port N is in use by another program; pick a free one with --port` before writing `config.json` or the unit, where it used to take any held port for the page's install hand-off, exit 0 after its 6 s settle, and leave a unit restarting until systemd gave up. A port held by this app's own copy (checked with the loopback whoami probe) is still the hand-off. Other install modes still accept a busy port and walk forward on the restart. A unit installed before this still carries the pin, and the system service now **ignores** `WS_SCRCPY_WEB_PORT` (logged once at info), so such an install heals on its first update to this build. The line itself is removed by a later self-update (`linux_apply.rs` rewrites the stopped unit without it, restores its SELinux label with `restorecon` where SELinux is active, and runs `daemon-reload`; the update helper is the outgoing build's) or by a reinstall. Smoke rows 4.2-system-cli, 4.2-system-gui, 6.6 and 12.9 say so.

### Removed
- **The `PORT` environment variable.** It came from upstream ws-scrcpy and nothing of ours ever set it: not the launcher, the service units, the Dockerfile, the start scripts or the e2e harness. It moved the first listener without moving the port the app reported or persisted, so a server started with it listened on one port while `/api/config` named another. `WS_SCRCPY_WEB_PORT` is now the one port override (user decision 2026-10-04); with an advanced `server` array in `config.json` it applies to the array's first entry, as `PORT` did. The technical guide's environment table and smoke row 12.9 say so.

### Fixed
- **`WS_SCRCPY_WEB_PORT` now sets the port the server listens on, even when `config.json` disagrees.** With the override free and different from `config.json`'s `webPort`, the app persisted and reported the override but this boot still listened on the config port, because only an auto-shift ever moved the listener. The override now moves it too, and still forces the exact port with no walk forward when it is busy. The one shipped caller is the Docker image (`WS_SCRCPY_WEB_PORT=8000` against a `/data/config.json` naming another port); the Linux system unit set it too until the change above. The e2e harness seeds `webPort` equal to the override, which hid it; `reconcileWebPort.test.ts` pins both cases and the busy one.
- **A `WS_SCRCPY_WEB_PORT` port is no longer reported as auto-shifted.** One that differed from `config.json` made `/api/config` say `portWasAutoShifted: true`, though nothing was busy and the caller chose it. It is still written to `config.json`, so the file names the port this boot serves. A real busy-port shift (smoke row 1.12) still reports `true`.
- **A busy `WS_SCRCPY_WEB_PORT` fails on that port instead of serving `config.json`'s.** The log claimed `No free port available in range X..X+99` for an override that never walks, and the HTTP listener then bound `config.json`'s port, so the app could come up on a port nobody asked for. The log now reads `WS_SCRCPY_WEB_PORT <X> is busy; not walking forward (the override is exact)` and the HTTP bind is attempted on X and fails; with nothing else listening the server exits non-zero, as when no listener can bind (smoke row 12.6).
- **An HTTP port that settles on the Local HTTPS port disables HTTPS for that boot.** The collision was caught only for `config.json`'s `webPort`. A `WS_SCRCPY_WEB_PORT` override, or an auto-shift, landing on `httpsPort` sent both listeners at one port, so one of them failed to bind. Both cases now get the same rule and warning: HTTP takes the port and HTTPS is off until restart.
- **docs: the technical guide's environment table names the real variables.** It listed `ADB_PATH`, which nothing reads (the `adbPath` key in `config.json` is the override), and `CONFIG_PATH`, whose real name is `WS_SCRCPY_CONFIG`.

## [0.1.30-beta.166] - 2026-10-04

### Fixed
- **Disabling or deleting a user now closes their open streams and shells.** Since 2026-09-04 logging out has closed the sockets that login opened (4401), but disabling or deleting an account only ended its sessions: that refused the user's next connection while a stream or adb shell they already had open kept running until its next HTTP request. `SocketRegistry.revokeUser` was written for exactly this case and nothing called it. `PATCH /api/users/<id>` with `disabled: true` and `DELETE /api/users/<id>` now close every live socket the user holds, from any browser, with 4401; other users' sockets are untouched, and a refused disable (the last enabled admin) closes nothing. Found by the 2026-10-03 coverage audit's row review (register finding 18.14, reopened; smoke row 18.17).

## [0.1.30-beta.165] - 2026-10-04

### Added
- **docs(smoke): 83 rows for what the app does that no row checked.** A coverage audit (2026-10-03) read the CHANGELOG back to beta.83 and inventoried the client, the server API, config and environment, the launcher, tray and service, packaging and Docker, and found 85 behaviors with no row or only part of one. Each is now a row or a clause, tagged with its gap number: the Windows Portable ZIP, the stream toolbar (screenshot, clipboard, UHID, the stats overlay, D-pad ↔ Touch, Refresh), quick scan and the scan progress chip, the file browser's sort, filter, delete and drop zone, `embed.html` and `startStream`, Local HTTPS revoke, https port and hostname mode, remote-admin refusal on every route, cross-origin rejection, sockets closing on logout, and the September robustness fixes. Twelve stale rows were corrected (7.1's controls, 7.5's long-fixed defect, 8.15's log viewer that does not exist, the dependency alert that moved to the top bar, 9.4's restart control, 3.4's tray timing and others), and the coverage register's contradictions were fixed: tray-per-session is implemented (#658), row 18.13 shares its id with a finding, and the Linux desktop guests now exist. Row 15.2 now says plainly that a "remove my data" wipe keeps the Local HTTPS CA in `%LOCALAPPDATA%\WsScrcpyWeb-tls`, and how to delete it. The register now reads 101 of 251 rows automated (40 %), down from 100 of 168 (60 %): the denominator grew, coverage did not shrink.

### Changed
- **docs: the betas 162–164 changes, everywhere they are described.** The coverage register's rows 1.9 and 20.9 still described the spent-quota excuse and a container that lists mkcert; rows 20.18, the technical guide's §26.5 and its key-files row still said only the `/api/tls` writes refuse in a container. The D14b paragraph and smoke rows 2.1 and 4.2-system-gui said every `/opt` install has a `VERSION`, though a system-service-only install has none. `PRIVACY.md` said the mkcert lookup runs on every start, now true of a host install only. §28.2 no longer says the cert layout makes "the container case work", and §14.3 and three code comments no longer name Node.js as the container's only missing dependency or the operation-server copy as the root helper's only path. Found by the wrap-up's doc sweep and a second pass set to refute it.
- **On Windows, the uninstall dialog says the certificate authority stays.** Unchecking "keep my settings & logs" in Settings → Server → **uninstall…** reads as "remove everything", but the uninstaller deliberately leaves the Local HTTPS certificate authority behind (user decision 2026-10-03). With keep unchecked, the dialog now adds: "the local https certificate authority is kept, in %LOCALAPPDATA%\WsScrcpyWeb-tls, so devices that already trust it keep trusting a reinstall. delete that folder to remove it." Windows only, using the platform `/api/service/status` already reports; Linux and an unknown platform show nothing new.
- **The smoke-coverage gate watches every tree that ships.** It watched `src/server/`, `src/app/` and `launcher/src/`, so a PR could change the tray, the shared Rust crate, the image or the release build without being asked about smoke rows. It now also watches `tray/src/`, `common/src/`, `Dockerfile`, `docker/`, `docker-compose.yml`, `start.sh`, `start.cmd`, `.github/workflows/release.yml` and `.github/workflows/docker-publish.yml` (which pushes the image). Test files under them stay exempt, as under `src/`, and the other workflows stay unwatched.

### Removed
- **The resume-uninstall token.** `?resume=uninstall-service&token=…` on the home page, the `X-Resume-Token` check in `POST /api/service/uninstall`, `src/server/service/resumeToken.ts`, the `resumeToken` response field and the `invalid-token` failure reason (with its Settings message). The token was issued only by the v0.1.8 service-to-user uninstall handoff, and that issuer was deleted in the Phase 5 sweep (0.1.25-beta.52, 2026-05-25); since then nothing could produce a valid token, and only its own unit test called `issueToken`. A Windows service uninstall from the LocalSystem instance takes the operation-server path exactly as before.
- **The full-page shell and file-listing views, and their `#!action=shell` / `#!action=list-files` links.** The device card's shell and list-files entries have opened `ShellModal` and `ListFilesModal` since the modals replaced the pages (1.0.0, 2026-04-17): the click handler cancels the navigation, so nothing in the app followed those links. `ShellClient` and `FileListingClient` are now just the device-card entries, and the page-only CSS went with them. Opening one of those links directly, or in a new tab, now loads the home page.
- **The `proxy-adb` / `proxy-ws` URLs and the `useProxy` plumbing.** The connect link carried a `ws=` URL, built from the device's best network interface or, for a USB-only device, an `action=proxy-adb` URL; the stream never used it, because it always goes to this server (`buildStreamUrl()`). The server-side proxy handlers were deleted in the fork cleanup (2026-04-10), so the URLs had no handler for six months. The interface picker that only fed `ws=` went too. A USB-only device still gets a connect link.
- **Remote hosts in the host tracker.** The `remote` list the HSTS channel announced came from `Config.getHostList()`, which has returned `[]` since the config was simplified (2026-04-10). The local tracker announcement is unchanged.
- **docs: the README's Local HTTPS notice for betas 130–137.** It told users of those betas, which pinned mkcert `v1.4.4-bt.2` and can no longer install it, to update to beta.138 or later. It was due to come down after 2026-10-11 and is retired early (user decision 2026-10-01); with mkcert gone from containers in beta.164, its "in Docker, pull the newer image" was also the last line of user docs tying Docker to mkcert.

### Fixed
- **docs: the README no longer lists an `ADB_PATH` environment variable.** Nothing reads it (`config.adbPath.test.ts` asserts as much), so a user who set it got the managed adb with no sign anything was ignored. The working override, the `adbPath` key in `config.json`, is now in the README's configuration table. Found by the 2026-10-03 coverage audit.

## [0.1.30-beta.164] - 2026-10-01

### Changed
- **A container has no trace of mkcert.** mkcert only issues the Local HTTPS certificate, and a container has no Local HTTPS: a reverse proxy is its only HTTPS. Yet every container boot still listed mkcert in `/api/dependencies` and looked up its latest release on api.github.com. When that lookup failed, the container reported mkcert in Error and logged a warning naming it. On the beta.162 bump PR this failed smoke row 20.9 with the GitHub quota not spent, for a reason nothing recorded. mkcert is now host-only, like Node.js. A container lists only adb and scrcpy-server, makes no mkcert lookup, and no log line names it. Hosts are unchanged.
- **In a container, the Local HTTPS reads refuse too.** `GET /api/tls/state` and `GET /api/tls/ca-root` now answer 409 with the reverse-proxy remedy, like every `/api/tls/*` write already did. The container's page never asks for them, and `ca-root`'s "no certificate has been generated yet" was the last hint of a local CA.
- **test: rows 20.9 and 1.9 excuse nothing.** Both used to excuse an mkcert lookup error once `/rate_limit` proved the quota spent. With mkcert gone from the container, they now fail on any dependency error. A 20.9 failure now names each dependency's status and error message and prints the container's log; the #819 failure stopped at "status error" and never showed why. The excuse helpers (`partitionDependencyStates`, `partitionRetryErrors`, `isDeferredGithubLookupRefusal`) and their unit tests are removed; row 9.4's host-side rule stays.
- **docs(smoke): target `v0.1.30-beta.163`.** The target line had stayed at beta.160 through three releases.

## [0.1.30-beta.163] - 2026-10-01

### Fixed
- **`/opt/ws-scrcpy-web/VERSION` no longer goes stale after a system service updates itself.** The in-app update of a system service replaced the `/opt` binary but left VERSION naming the version installed before. On a machine that had a machine-wide install first, a home AppImage newer than that old version, but older than what `/opt` really held, was offered as an `/opt` update, which would have downgraded it. The root launcher now rewrites a stale VERSION to its own version whenever it starts from `/opt`, so the restart after the update corrects it. A missing VERSION is left missing; a headless system install has none, as before, and that is expected (smoke row 4.2-system-cli now says so; qa-harness asked).

## [0.1.30-beta.162] - 2026-10-01

### Added
- **test: smoke row 20.22, a certificate on the volume does not turn on HTTPS in a container** (`container-https.spec.ts`, `@docker-host`, CI only). It writes a valid certificate into `/data/tls/`, recreates the container on that volume, and asserts that 8000 answers, 8443 refuses, and the log names the reverse proxy. It fails on beta.160 and passes on beta.161, which carries the D8 fix. The coverage register reads 168 rows, 100 automated (60 %), and there are eight `@docker-host` rows.

### Fixed
- **The system-service uninstall runs on SELinux** (FD1). On stock Fedora 44 (enforcing) the in-app uninstall of a system-scope service never started: its helper unit died with `status=203/EXEC` and the AVC `{ execute } scontext=init_t tcontext=var_lib_t`, so the unit, `/opt/ws-scrcpy-web` and `/var/lib/ws-scrcpy-web` all stayed (smoke row 14.5, measured by qa-harness on beta.152).
- **The in-app update of a system service no longer leaves it stopped on Fedora** (FD2). The root self-update's apply helper failed the same way. The server had already exited for the helper to restart it, and `Restart=on-failure` does not restart an exit 0, so the service stayed down on the old version (rows 6.6 and 11.3).
- Both came from where the helper ran. A system unit runs as `init_t`, which may not execute the `var_lib_t` copy the launcher keeps in `/var/lib/ws-scrcpy-web/control/operation-server/`. A root helper is now copied to `/opt/ws-scrcpy-web/control/ws-scrcpy-web-launcher` first, which the app's own `/opt` rule labels `bin_t` (`stageSystemHelper`). Where the copy fails, the helper runs from the old path with a warning.

## [0.1.30-beta.161] - 2026-09-30

### Changed
- **docs: the container audit's behavior in the docs** (betas 156-160). The technical guide now describes the 409 refusals (`containerGuard.ts`), the service-status short-circuit, the updater that never starts in a container, the page's container decisions (`containerGate.ts`, `applyServerContainerMode`), Node.js leaving the container's dependency set (`hostOnly`), the scan's `{ container: true }` answer, and the `--user` branch of the entrypoint, which the guide still said "bypasses the shim entirely". Local HTTPS is marked host-only in the README and the guide: a reverse proxy is the only supported HTTPS for the image. The e2e README, the coverage register and the guide count seven `@docker-host` rows (20.21 joined).
- **docs(security): the container sign-in recipe did not work.** `SECURITY.md` told container users to `docker exec <c> curl -X POST …/api/auth/enable`. The image has no `curl`, the call needs the per-launch token, and sign-in refuses to turn on until an admin with a password exists. It now says to start once with `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1`, create the admin, turn sign-in on, and drop the variable.
- **docs: smaller corrections.** scrcpy-server lives in `<deps>/scrcpy-server/` (seeded from `seed/scrcpy-server/`), not `dist/assets/` (README). The README's Docker section no longer ends with "for now, use the MSI, AppImage, or portable ZIP". The guide's networking note no longer says the default bridge "cannot reach the device's LAN"; it matches the README and row 20.20. The coverage register's residual count reads 58 and its Windows guest count 29, 20.4 and 20.5 leave the "no spec yet" list, and row 20.19 is back in order. `docker-compose.yml` no longer cites a `docs/traps.md` that does not exist.
- **docs(smoke): target `v0.1.30-beta.160`.**

### Fixed
- **No HTTPS listener in a container, even with a certificate on the volume** (D8). Local HTTPS is not supported in a container; a reverse proxy in front of it is the only HTTPS. The `/api/tls` writes already refused there, but a certificate that reached `/data` another way (carried over from a host install, or placed by hand) still bound an HTTPS listener at boot. In a container the server now serves HTTP only and logs a warning naming the certificate and the reverse proxy.
- **First run no longer downloads scrcpy-server over the copy it just installed** (D5). The app copies the scrcpy-server it ships into the dependencies folder, then read a status taken before the copy and downloaded the same version again (measured on beta.160 in a container: `promoted seed scrcpy-server`, then `Updating scrcpy-server: not installed → 4.1`). Host installs took the same path, so an offline first run no longer depends on that download. A newer scrcpy-server is still offered as an update. Offline, the copied seed now reads as installed with no error, where it used to read "not installed, fetch failed" beside the file on disk; the first-run banner names only what really failed. Smoke rows 20.9 and 1.9 say scrcpy-server and node-pty come from the seed.

### Removed
- The webpack rule that emitted `dist/assets/scrcpy-server`. Nothing has imported it since v0.1.10, when scrcpy-server moved to `<deps>/scrcpy-server/`.

## [0.1.30-beta.160] - 2026-09-30

### Changed
- **Scan Network in a container asks for your LAN subnet** (container audit item 11, row 20.20). On Docker's default bridge network the container sees only Docker's own subnet, and the dialog used to propose it as the "detected gateway subnet": `172.17.0.0/16`, 65,534 hosts, none of them your phones. In a container the server now says so instead (`GET /api/devices/scan/subnet` answers `{ "container": true }`), and the dialog asks you to add your LAN subnet, noting that the port-5555 probe reaches the LAN through Docker while mDNS discovery needs `network_mode: host`. The MAC lookup is skipped there too: the image has no `ip`, and a LAN device's MAC is not visible through Docker's NAT.

### Fixed
- **The image now runs as another user** (`docker run --user`, compose `user:`; container audit item 12, row 20.21). Measured before the fix: on a fresh volume the server died at boot with exit 1 and no cause named, and on a volume that uid owned it started with `HOME=/`, where adb aborted on every call (`Cannot mkdir '//.android'`) and no device could connect. The entrypoint now checks that `/data` is writable by that uid, and if it is not, stops with the one-line `chown` that fixes it (or: drop `--user`); otherwise it puts `HOME` on the volume as it already did for the default uid. The README covers both, and the container's HTTPS story.

## [0.1.30-beta.159] - 2026-09-30

### Fixed
- **The Linux tray's stand-down line now matches smoke row 14.9.** A system-scope service logged `installMode=Some("system-service")`, which is Rust's debug form of an optional value, where the row (and qa-harness) read `installMode="system-service"`. The line is now built by `tray_stand_down_line` in `common::tray_policy`, with a test on every platform, and reads `installMode=none` when no mode is set. Behavior is unchanged: a system-scope service still spawns no tray. Reported by qa-harness.

## [0.1.30-beta.158] - 2026-09-30

### Changed
- **The container no longer downloads its own copy of Node.js.** The image runs its own Node, the one it was built with, and the copy the first boot fetched onto the volume (about 50 MB) was never run: the Linux archive unpacks to `node/bin/node` and `start.sh` looks for `node/node`. In a container, the server now leaves Node.js out of its dependency set entirely (a `hostOnly` flag on the definition), so it is not listed, checked, downloaded or offered as an update. Host installs are unchanged. A volume that already holds the copy keeps it; nothing uses it, and deleting `/data/dependencies/node` frees the space.

## [0.1.30-beta.157] - 2026-09-30

### Changed
- **In a container, the page stops offering what the image owns** (the container audit's UI half, row 20.19). Each is an explicit container decision rather than something the server's replies happened to keep quiet:
  - the update pill is never mounted, so the page no longer polls `/api/updates/status` every 30 s;
  - Settings → Server hides the **web port** row: the port inside the image is always 8000, and docker's port mapping picks the one people reach;
  - **Local HTTPS** is replaced by a note: serve HTTPS from a reverse proxy in front of the container, the only supported way to add HTTPS to the image;
  - **reset all my settings** clears your settings but no longer asks to reset first run, which a container does not have;
  - the first-run wizard and the "update the system-wide install?" banner check container mode themselves;
  - the server never tries to open a browser at startup.

### Fixed
- **Opening a browser at startup could crash the server.** A missing opener (`xdg-open` on a machine without one) is reported by `spawn` as an `error` event after the call returns, outside the code's try/catch, and nothing listened for it. Every platform's opener now has an error listener, so a failed open is logged and the server carries on, as the code always said it would.

## [0.1.30-beta.156] - 2026-09-30

### Fixed
- **Save in the Settings dialog was answered 404 on every install.** Save sends the staged changes (web port, update channel, auto-update, check interval, GitHub owner) to `POST /api/settings/batch`. The per-user settings handler is registered first and claimed every `/api/settings…` URL, answering 404 for a path it did not know, so the batch writer was never reached. It had been this way since the tabbed Settings dialog (#692, 2026-09-14): the batch tests called its handler directly, and no end-to-end test drove Save. The settings handler now leaves that path to the batch writer, with a test that runs the two handlers in the server's own order. Found by the container tier while testing row 20.18.

### Security
- **In a container, the server refuses every action that belongs to a host install** (the container audit, row 20.18). Each answers 409 `reason: unsupported` with copy naming the container and the real remedy:
  - service install, uninstall and "decline install for all users" → `docker rm`;
  - the updater's check, apply and settings → pull a newer image, and the updater is no longer started at boot;
  - dependency check and update → pull a newer image;
  - every Local HTTPS write → a reverse proxy in front of the container, which is the only supported way to add HTTPS to the image;
  - `webPort`, `installMode`, `firstRunComplete` and the updater keys through `PATCH /api/config` or the settings batch → docker's port mapping.

  Before this, a direct call could write a systemd unit and a copy of Node onto the volume, restart the server onto a port nothing publishes, or turn on HTTPS-only and lock out every client. `GET /api/service/status` now answers `supported: false, docker: true` in a container without probing the host. Reading dependencies and retry-install stay open, because the first-run banner needs them. The guard lives in `src/server/api/containerGuard.ts`, with a unit test per route that includes its host control, and a container spec that calls every route against a built image.

## [0.1.30-beta.155] - 2026-09-30

### Fixed
- **In a container, the Server tab's "install for all users" and "uninstall ws-scrcpy-web" rows are hidden by a decision, not by accident** (findings 20.4, 20.5). They are built hidden and were only ever revealed or hidden from the service-status response, which a container never fetches, so they stayed hidden because nothing touched them. The container branch of Settings now calls `applyServerContainerMode`, which runs the same `appSectionButtonsState` decision with `docker: true` and marks the section `data-app-rows-decided="container"`. The container spec waits for that mark. Mutation-tested against a locally built image: removing the container check makes that test fail while the other 8 pass.

## [0.1.30-beta.154] - 2026-09-30

### Changed
- **Container tier: rows 20.4 and 20.5 now have a spec, and every container test names its register row.** Two new `@docker` tests in `docker-gating.spec.ts`:
  - Settings → Server shows no "install for all users" or "uninstall ws-scrcpy-web" row in a container, with "stop server & exit" visible as the positive control.
  - `POST /api/service/install-system-wide` and `POST /api/service/uninstall-app` both answer 409 `reason: unsupported` naming `docker rm`, and the server is still up afterwards. These two run last in the file, so a missing guard can only take down the stack after every other test.

  Every `@docker` title now starts with its row ids (`20.1 20.2 20.17`, `20.9`, …), or says it is a precondition with no register row, so qa-harness's container tier can record a verdict per row. The coverage register moves 20.4 and 20.5 to the container tier (automated 95 of 163 = 58 %), and notes that 13.7's container half is fully covered by 20.17. Passed 9/9 against a locally built image.

## [0.1.30-beta.153] - 2026-09-30

### Fixed
- **Canceling the password prompt on KDE no longer reports an error** (item 160). GNOME's polkit agent exits 126 when you cancel; KDE's (polkit-kde 6.6.4, Fedora 44) exits 127 with "Not authorized", which the app only knew as a failure: installing the system service answered 500 instead of "privileges were declined", and install-for-all-users and the machine-wide update showed a failure. New `pkexecDeclined` treats 126, and any 127 except a real error (no authentication agent, the app's own elevation refusal, a command or program not found), as declined, so it keeps working if the "Not authorized" text is translated. On KDE a real denial also exits 127 "Not authorized", so the two read the same: "canceled or not authorized". Measured by qa-harness on stock Fedora 44 KDE; the translated-text and non-admin-denial cases are confirmed later in its Fedora KDE round.

## [0.1.30-beta.152] - 2026-09-30

### Fixed
- **Updating the Linux system service no longer logs a `chcon` error on hosts without SELinux.** After swapping the binary, the self-update re-applies its SELinux label. On Ubuntu there is no SELinux, so the `chcon` fallback failed ("Applying partial security context to unlabeled file failed") even though the update itself succeeded. The relabel now runs only when SELinux is active, and otherwise logs that there is no label to apply. Found by qa-harness on Ubuntu 26.04 (row 6.6, update from beta.147).

## [0.1.30-beta.151] - 2026-09-30

### Fixed
- **A complete uninstall on Linux no longer leaves the app's folder behind right after a first launch** (D17). When the app was still running on its bundled Node (every first launch, and every relaunch after a "keep my settings" uninstall), the uninstall helper did not recognize that process: it matches app processes by name, and the AppImage's mount point shortens the name to `WsScrc`. The server then wrote its last log line after the folder had been deleted, re-creating `~/.local/share/WsScrcpyWeb`, or wrote its dependencies into it while the delete ran. The page now tells the helper its process id, and the helper waits for that process to exit (up to 10 s, then stops it) before deleting anything. Found by qa-harness on Ubuntu 26.04 (row 14.3), and reproduced on beta.143 and beta.148.

### Changed
- **The technical guide explains why no in-app repair was built for a user-owned `/opt` binary** (item 161). Only machines that took a machine-wide in-app update before beta.146 and have no system service still carry one. Their next machine-wide update or install-for-all-users replaces it with a fresh root-owned file from a clean download. A repair from the running app could only change the owner, not show the file is unmodified. TECHNICAL_GUIDE §19.5, D14b.

## [0.1.30-beta.150] - 2026-09-30

### Fixed
- **Installing the Linux system service no longer reports success for a service that never starts** (item 159). `--install-system-service` exited 0 as soon as systemd accepted the start, so D9's unit, which failed every start before the app ran, installed "successfully". The install now watches the unit. If systemd cannot start the process, or the unit gives up, it exits 1 with the reason and the last lines of the unit's journal and `service.log`, and the page shows that instead of switching over. From a terminal it also waits for the service to answer on its port, for up to 2 minutes. From the page, the app's own copy is still using the port, so the page keeps waiting for the service as before. qa-harness row 4.2-system-cli caught D9 only because it never trusted the exit code.

## [0.1.30-beta.149] - 2026-09-30

### Changed
- **The smoke test targets beta.148, and the docs no longer say the system install copies your dependencies.** The technical guide's system-scope section and smoke row 4.2-system-cli still described the install staging the desktop user's `dependencies/` into `/opt`, which beta.146 removed (the service provisions its own, as root). The smoke doc's target line moves from beta.143 to beta.148, the build qa-harness's Linux runs are now pinned to.
- **Velopack upgraded 1.2.158 → 1.2.161**: the npm SDK in `package.json`, the Rust crate in `Cargo.lock`, and the `vpk` CLI, which `scripts/vpk-path.mjs` derives from the npm SDK's resolved version. The one upstream change is Windows-only: the OS architecture check no longer fails on systems that lack `IsWow64Process2` (velopack#1072). Nothing in the MSI or packaging changed.

## [0.1.30-beta.148] - 2026-09-30

### Security
- **The system service's own copy of Node is owned by root.** When the service downloaded Node for itself, it unpacked nodejs.org's archive as root, and the archive records its files as owned by user 1001, which is a real account on many machines. That user could replace the `node` program the root service runs. Archives are now unpacked with the owner and permissions of whoever unpacks them, and a service running as root checks the unpacked files before using them, fixing any that aren't root's and refusing to continue if that fails. The same applies to the terminal component (node-pty). Beta.146's startup check already removed such a folder, but the service then downloaded it again the same way; now it comes out right the first time. Found by qa-harness on Ubuntu 26.04 (row 4.2-system-gui).

## [0.1.30-beta.147] - 2026-09-29

### Fixed
- **After a Linux in-app update, the page comes back on its own.** The updated app starts with a new access token, and the old page's check kept being refused with "missing or invalid token" until it gave up after a minute and asked you to reopen the page. The page now takes that refusal as the sign that the new version is running, and reloads. Pages from builds before this one don't have that fix, so the updated server also answers their check without a token, but with nothing except the version number; everything else still needs the token. So updating from an older build reconnects too. Found by qa-harness on Ubuntu 26.04 (rows 6.2, 6.3 and 6.5).
- **Uninstalling the system service shows "service removed" instead of a red error.** The page waited for its server to confirm the uninstall. The service was that server, and nothing restarts after a system-service uninstall, so the confirmation never came and every successful uninstall ended in "the system service is still running". The page now treats its server going quiet as the uninstall finishing. A service that is genuinely still running keeps answering, so it still shows the error. Found by qa-harness on Ubuntu 26.04 (row 5.9).
- **Reinstalling the system service after "keep state" reuses your port.** Without `--port`, the reinstall used 8000 and overwrote the saved `config.json`. It now reads the port you had and keeps your other saved settings. Found by qa-harness on Ubuntu 26.04 (row 5.3a).
- **A complete uninstall started from the system service removes the app.** The helper it starts ran without knowing where the app's data lives, crashed on its first line and removed nothing. The system service's own self-update helper had the same gap. Both now get their data folder when they start. Found by qa-harness on Ubuntu 26.04 (row 14.5).
- **The "update the system-wide install?" banner no longer covers the Settings button.** It now sits at the bottom of the window. Found by qa-harness on Ubuntu 26.04.

## [0.1.30-beta.146] - 2026-09-29
### Security
- **beta.145's system service could run code the desktop user controls. Update to this release.** When you installed the system service from Settings on beta.145, the install copied your own `dependencies` folder into `/opt/ws-scrcpy-web/dependencies` and kept you as its owner. The service runs as root and starts `node` from that folder, so anyone who could write as your user could replace it and have it run as root the next time the service started. The install no longer copies dependencies at all; the service downloads its own, as root, as it did before beta.145. On a machine that already has the beta.145 folder, the service now checks its dependencies whenever it starts. If anything there is not owned by root, is writable by other users, or links outside the folder, it deletes the folder and downloads fresh copies. Updating a beta.145 system service to this release repairs it on its first start. Only system services installed from Settings on beta.145 were affected. Found by qa-harness on Ubuntu 26.04.
- **An "install for all users" copy could end up owned by one user.** Updating the app from `/opt` moved the update you downloaded into `/opt/ws-scrcpy-web` as it was, still owned by you. Every other user then started a file you could change, and so did a system service running as root. Installing a system service didn't fix the owner, and the `VERSION` file beside it was writable by your group. This has been possible since in-app updates of `/opt` were added. Every step that places the app in `/opt` now writes a new file owned by root, readable and runnable by everyone, and writable by nobody else. A system service also checks its own `/opt` copy each time it starts and replaces it with a root-owned copy if needed, so updating one to this release repairs it. A `/opt` install without a system service is repaired the next time you install for all users or update from `/opt`. Found by qa-harness on Ubuntu 26.04.

## [0.1.30-beta.145] - 2026-09-29

### Fixed
- **Installing the system service from Settings works on Ubuntu.** Ubuntu gives desktop users a file-permission default (umask 0002) that makes new folders group-writable, and the password prompt passes it on to the install. The install then refused `/opt/ws-scrcpy-web` and `/var/lib/ws-scrcpy-web` as unsafe, although it had just created them itself. It now creates them as 755 whatever that default is. It also tightens a 775 `/opt/ws-scrcpy-web` that "Install for all users" left on earlier builds; anything else unsafe is still refused. When the install does fail, the page now shows the actual reason instead of only "system-service install failed". Found by qa-harness on Ubuntu 26.04 (row 4.2-system-gui).
- **A newly installed system service starts.** Its log file lives in `/var/lib/ws-scrcpy-web/logs`, which nothing created, and systemd will not create it either, so on a fresh machine the service failed before the app even ran while the install reported success. The install now creates the folder. Found by qa-harness on Ubuntu 26.04 (row 4.2-system-cli).
- **Installing the system service no longer leaves a database in root's home.** The root step opened the app's settings store in `/root/.local/share/WsScrcpyWeb`. It no longer touches settings at all. Settings passes it the location of your dependencies directly, since the root step cannot find them from its stripped environment. A dependency copy that fails is now reported instead of silently ignored.
- **Uninstalling the system service leaves `/var/lib/ws-scrcpy-web` gone.** The teardown kept its log inside that folder, deleted the folder, and then kept logging, which put `logs/launcher.log` straight back. A system-service teardown now logs to the system journal instead, readable with `journalctl -u 'wsscrcpy-teardown-*'`. Found by qa-harness reading the source for row 5.1.

## [0.1.30-beta.144] - 2026-09-29

### Fixed
- **Steps that ask for the root password on Linux no longer leave a folder in root's home.** pkexec starts those steps with a stripped environment in which the app's data folder resolves to `/root/.local/share/WsScrcpyWeb`, so every one of them wrote a root-owned `logs/launcher.log` there that nothing ever removed. A step started through pkexec now logs to its error output instead of a file. For the complete uninstall, those lines are copied into the uninstall's own log, marked `elevated:`. Elsewhere, such as "install as a system service", only warnings and errors are written, since that output becomes the error message you see if the step fails. A complete uninstall that needs the root password also removes the folder earlier builds left behind. Found by qa-harness on Ubuntu 26.04 (row 14.4); row 14.4 now checks for it.

### Changed
- **The smoke test names beta.143 as its target.** It still said beta.92, 51 releases behind the build qa-harness's Linux desktop runs are pinned to.

## [0.1.30-beta.143] - 2026-09-29

### Fixed
- **A Linux complete uninstall that deletes your data no longer leaves a `logs` folder behind.** The uninstall deleted the data folder, then wrote two more lines to its own log, and writing a log line re-creates the folder it lives in, so `WsScrcpyWeb/logs/launcher.log` came back straight away. Deleting the data folder is now the uninstall's last step, and the uninstall stops logging just before it. If the delete does not fully succeed, a short report is written next to the data folder (`WsScrcpyWeb-uninstall-report.txt`), never inside it. The same change covers a system service's data in `/var/lib/ws-scrcpy-web`. "Keep my settings" is unchanged. Found by qa-harness on Ubuntu 26.04 (row 14.3).

### Changed
- **The technical guide, README and smoke register describe how beta.141 and beta.142 behave.** §19.4 explains why a Settings page reloads after a service hand-off (the per-instance token belongs to one process); §24's token layer points there; the complete-uninstall paragraph and key-files row name the in-process stray kill that replaced `pkill -f`; the `install-system-wide` route and a new §20.8 row describe the relaunch-only `--linux-apply` helper and why it runs in its own `systemd-run --user` unit. The README's list of what lives in `config.json` now includes `allowRemoteAdmin`. Smoke row 4.2-user credits #772 alongside beta.48, and the register's 14.1 line records its new clause.

## [0.1.30-beta.142] - 2026-09-29

### Fixed
- **After Settings hands the app over to a service or back, the page reconnects instead of timing out.** Each server process issues its own access token, and a page only receives one when it loads. Once the new process held the port, every check the old page made was refused as "missing or invalid token", which the page read as "not ready yet". The install then gave up with "port discovery timed out" and the uninstall with "fresh instance not detected". The page now treats that specific refusal as proof a new process is answering and reloads to pick up its token. Found by qa-harness on Ubuntu 26.04 (rows 4.2-user, 4.6, 2b.6 and 5.8).
- **"Install for all users" brings the app back from `/opt` even when the app had restarted itself earlier**, for example after a user-scope service uninstall. The helper that relaunches from `/opt` was started as a plain background process. An instance the app had relaunched runs inside its own systemd unit, and systemd stops everything in that unit when the app exits, so the helper died before relaunching. It now runs in a systemd unit of its own, as the updater's helper already did. Found by qa-harness on Ubuntu 26.04; row 14.1 now covers it.

### Added
- **Smoke coverage for two of beta.141's fixes.** Row 3.1 (a second Linux user's launch) now also expects that user's first launch to finish installing its dependencies into its own data root, with no `EACCES` in its log. New row 18.13 checks that "allow remote admin" survives a server restart and an unrelated settings save, and that turning it off removes it from `config.json`. Both rows were drafted by qa-harness, which found the bugs.

## [0.1.30-beta.141] - 2026-09-29

### Fixed
- **The in-app uninstall on Linux removes what it says it removes.** The uninstall helper's first step was `pkill -KILL -f` over the app's process names, and the helper's own command line contains two of them. `pkill` spares only itself, so it killed the helper, and nothing after that step ran. A local uninstall left the whole data root (or, with "keep my settings & logs", `dependencies/`, `bin/` and `control/`), the instance lock and the tray autostart entry behind. A machine-wide uninstall removed `/opt`, the menu entry and the icon, then left the user's data root and lock. The helper now finds and kills the app's processes itself, skipping its own process and the processes that started it. Found by qa-harness on Ubuntu 26.04 (smoke rows 14.3, 14.6 and 2b.7).
- **A second user on the same Linux machine gets their dependencies installed.** Every download was staged under one shared `/tmp/ws-scrcpy-web` folder, created by whichever user ran the app first and writable only by them. Every later user's first-run install of Node.js, adb and scrcpy-server failed with `EACCES`. Each download now gets its own private folder directly in the temp directory. Found by qa-harness during smoke row 3.1.
- **"Allow remote admin" survives a restart.** Accepting the banner's warning turned the setting on in the running server only. `config.json` never recorded it, so it was off again after a restart or a service hand-off, and saving any other setting deleted a value written into `config.json` by hand. It is now written to `config.json` whenever it is on.
- **The Linux smoke rows start from an executable AppImage.** Row 1.2 and both Linux VM setup lines had the tester double-click the download without `chmod +x`. On GNOME (Ubuntu 26.04) that never runs the app: Files opens the file in Disk Image Mounter instead. Every Linux row now makes the AppImage executable first, as the README already tells users to. The service-mode bug that the old path once caught, a unit pointing at the raw download, is still covered by row 4.2-user's stable-`ExecStart` check and by `SystemdClient.test.ts`.
- **The Ubuntu note no longer says the AppImage may not launch there.** It claimed Ubuntu's restriction on unprivileged user namespaces (24.04 / 26.04) could block the AppImage from mounting itself, and promised a built-in extract-and-run fallback. Measured on stock Ubuntu 26.04 with the restriction on and no `libfuse2`, the AppImage mounts through the `fusermount3` helper and launches from a terminal and from Files. The fallback is no longer planned. The note now says to mark the file executable first, since GNOME opens a non-executable AppImage in Disk Image Mounter. Smoke row 2b.1 becomes a regression check, and Ubuntu's baseline `fusermount3` AppArmor denials no longer count against the AppArmor criterion.
- **The README's list of admin actions that need proof of operator is complete.** It named users, configuration, service control, updates and shutdown. Dependencies have been operator-gated since the list was written, and Local HTTPS changes since beta.140 (#762); both are now named, along with the fact that another machine can still download the CA.

## [0.1.30-beta.140] - 2026-09-27

### Security
- **Local HTTPS changes now need proof that the caller is the machine's operator, like every other admin action.** The `/api/tls` routes checked only for an admin, and in open mode (no sign-in) everyone is the implicit admin. So any device on the LAN that had loaded a page could regenerate the CA every other device trusts, revoke it, change the plain-HTTP exposure, or change the HTTPS port, which restarts the server. Generate, revoke, exposure and https-port now go through `requireOperator`: the machine itself, a signed-in admin, or `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1`. Anyone else gets `403 {"error":"admin actions are limited to this machine"}`. The gate is keyed on the request method, so a write route added later is covered too. The two reads, the panel's state and the CA download, stay reachable from another device, because installing the CA there is the point of them (smoke 21.2). The panel shows the refusal's own message for revoke as well, instead of a bare "(403)". SECURITY.md and TECHNICAL_GUIDE §24.0 and §28 list the covered routes.

### Fixed
- **On Windows, moving the Local HTTPS folder no longer leaves an empty `%LOCALAPPDATA%\WsScrcpyWeb` behind.** On a Program Files install the TLS files were the only thing in it, so every upgraded install kept an empty folder with the per-user install's name. After a successful move, that folder is now removed if, and only if, it is a real directory that is empty. The removal is non-recursive, so a per-user install living there is refused rather than touched. A junction or symlink in that place is never removed, since Windows would delete the link whatever it points at. A removal that fails never turns a successful move into an error.
- **`PRIVACY.md` now lists every host the dependency manager contacts.** Since beta.138, installing or updating mkcert also fetches the release's build-provenance attestation from `api.github.com` and the Sigstore trust root from `tuf-repo-cdn.sigstore.dev`. Neither was listed, and Sigstore was missing from the operators table. The page also said a deployment that never uses Local HTTPS never contacts the mkcert fork, but the version lookup for it (`api.github.com/repos/bilbospocketses/mkcert/releases/latest`) has run on every start since mkcert was added, as scrcpy-server's lookup has; neither lookup was listed. The Effective date moves to 2026-09-27, as the file's own change rule requires. The local-dependencies audit's mkcert note described the checksum pin that beta.138 replaced and now describes the attestation check.
- **`SECURITY.md` names the one route the per-instance token does not gate.** It said the token cookie refuses any non-browser client that never loaded the page; since beta.139 `GET /api/tls/ca-root` is exempt, with sign-in and the admin gate still in front of it.
- **The dependency tables in TECHNICAL_GUIDE §12 list what now ships.** mkcert has a row (unpinned, installed only on a valid attestation), and so do the three `@sigstore/*` packages and `velopack`, which was never listed. `ws` was described as bundled into the webpack output; the server bundle keeps every package external, so it ships as an installed package.
- **The Dependencies panel is described where it is.** README, TECHNICAL_GUIDE §13.1 and smoke row 9.4 still placed it on the home page, which since the tabbed-settings work keeps only an alert card; it is Settings → Dependencies.
- **The coverage register says when 1.9, 9.4 and 20.9 pass as `partial`.** Each passes with a `partial` annotation instead of failing when `/rate_limit` proves the runner's GitHub quota spent (#753 and item 149), and the register's rule is that every row names what a pass does not prove.
- **The remaining docs catch up with the session.** `dependencies/README.md` lists mkcert and its `.sigstore/` trust-root cache; CONTRIBUTING says where `tests/unit/` sits and which commands cover it; TECHNICAL_GUIDE marks the 2026-09-18 Local HTTPS design spec as dated, since its mkcert pin, Windows TLS path and token-gated CA download have all changed.

## [0.1.30-beta.139] - 2026-09-27

### Changed
- **The local CA certificate now downloads without loading the page first.** `GET /api/tls/ca-root` no longer needs the per-instance token. A device installing the CA, such as a phone following a link or a QR code, or `curl` from another machine, has never loaded the page, so it had no token cookie and got `403 missing or invalid token`. In open mode it now downloads `ws-scrcpy-web-local-ca.pem` directly. It does not bypass sign-in: in locked mode a caller with no session still gets 401, and a signed-in non-admin still gets 403 from the admin gate in front of every `/api/tls` route. The certificate is public; the CA's private key never leaves the machine. The exemption covers exactly `GET` on that path, and the rate limit and per-download log line are unchanged. TECHNICAL_GUIDE §28.
- **On Windows the Local HTTPS files move to their own folder, so a reinstall no longer destroys the CA.** They lived in `%LOCALAPPDATA%\WsScrcpyWeb\tls`, inside the folder a per-user install owns, which that install's uninstall removes, along with the CA every device had been told to trust. They now live in `%LOCALAPPDATA%\WsScrcpyWeb-tls`. An existing folder is moved automatically on the first start, so existing HTTPS setups keep working with nothing to reinstall. The move is one folder rename, retried briefly if antivirus is holding a file. It only moves into a destination that does not exist yet or holds no files; if the new folder already has files in it, both are left alone and the new one is used. If the move fails, the old folder stays where it was and the failure is logged. Linux is unchanged. TECHNICAL_GUIDE §28.
- **mkcert verification ships 36 fewer packages.** The `sigstore` umbrella is replaced by the three packages that do the verifying, `@sigstore/bundle`, `@sigstore/tuf` and `@sigstore/verify`, wired exactly as the umbrella's own `verify` wires them. The umbrella also brought a signing stack and its HTTP client (`make-fetch-happen` and its dependencies) that the app never calls. Measured on `npm ci --omit=dev` trees built from the before and after lockfiles: the production dependency tree goes from 55 packages to 19 (36 removed, none added), and from 94.4 MB to 87.0 MB, the same saving in the Docker image. Verified live: a fresh install resolves `v0.1.0`, refreshes the Sigstore trust root and passes the attestation gate, and a production-only (`npm ci --omit=dev`) tree verifies the real attestation with no `sigstore` package present. `THIRD-PARTY-NOTICES.md` lists the new set.
- **A mkcert release tag must now be plain `vX.Y.Z`.** The retired `-bt.N` numbering is refused as well: the fork deleted every such tag on 2026-09-27 and its release workflow no longer publishes one, so a `-bt` "latest" could only be a mistake. Leading zeros are refused too, matching the fork's own rule. An installed `v1.4.4-bt.2` binary is still recognized, which is what lets the Dependencies tab offer it the update to `v0.1.0`.

### Fixed
- **Tests for the mkcert provenance gate now say which layer refused.** Each real-crypto test records what the production verifier concluded, then asserts it. A manifest edited under the genuine attestation is refused while the signature layer PASSED, so the digest-coverage check is proven to be the only thing that refused it. The wrong-tag case is proven to be refused by the signer policy (`UNTRUSTED_SIGNER_ERROR`), and an edited signed payload by the transparency-log check (`TLOG_BODY_ERROR`). The fixtures are now the genuine `v0.1.0` manifest and attestation; the `v1.4.4-bt.2` ones went with that release. Stale "is being deleted" comments are corrected.
- **The e2e rule for a spent GitHub quota is now tested on every build.** Its decision (items 149 and #753: smoke rows 9.4, 20.9 and 1.9) moved into pure functions in `tests/e2e/support/githubRefusal.ts`. `tests/unit/githubRefusal.test.ts` runs every branch of it, including the spent-quota branch, which otherwise executes only on a rate-limited CI runner. That branch is tested against the exact error #752's failed runs produced. The specs call the same functions, so what is unit-tested is what runs.

## [0.1.30-beta.138] - 2026-09-27

### Changed
- **Local HTTPS now installs the latest release of our mkcert fork, and checks its build provenance on every install.** Before, the app could only ever install `v1.4.4-bt.2`: the checksum manifest had to match a digest compiled into the app (`MKCERT_SHA256SUMS_PIN`), so any newer fork release was refused. The fork is restarting its numbering at `v0.1.0` (same code as `v1.4.4-bt.2`) and will then delete `bt.2`. From v0.1.0's publication, releases beta.130 to beta.137 therefore cannot install mkcert on first HTTPS use; a copy they already downloaded keeps working. The app now resolves the fork's latest release and, before downloading the binary, requires the release's `SHA256SUMS` file to carry a Sigstore build-provenance attestation. That attestation must be signed by the fork's own `release.yml` at that exact tag, and its statement must name the file's digest. Verification uses the `sigstore` npm package (Apache-2.0, new runtime dependency, loaded only when mkcert is installed). New `src/server/mkcertProvenance.ts`; the pin and the `v1.4.4-bt.2` fallback are gone. An install now also contacts `tuf-repo-cdn.sigstore.dev` for the Sigstore trust root, cached in `<dependencies>/.sigstore`. An installed `1.4.4-bt.2` now shows *update available* against `v0.1.0`, instead of reading as newer than it. Tests run the real Sigstore chain offline against the genuine `bt.2` manifest and attestation. They refuse an edited manifest under the genuine attestation, the genuine attestation presented for another tag, and an attestation whose signed payload was edited. TECHNICAL_GUIDE §28.4.

## [0.1.30-beta.137] - 2026-09-27

### Fixed
- **On a phone, the Network Discovery header ran off the screen** (#747, contributed by `yegle`). Its title and its three buttons (`quick scan`, `scan network`, `manually add`) were held on one row, so below about 480px the title broke onto three lines and `manually add` hung past the card's edge, which made the whole page scroll sideways. The header and its button group now wrap (`flex-wrap` in `src/style/home.css`): on a narrow screen the title keeps one line and the buttons move under it. From 768px up the page renders pixel-identically to before.
- **The device list and the scan results still forced sideways scrolling on phones narrower than about 383px.** Both card grids had a fixed minimum column, `minmax(340px, 1fr)` for devices and `minmax(280px, 1fr)` for scan hits, and a column never shrinks below its floor, so it stuck out past the screen even with no device attached. The floors are now clamped to the container (`minmax(min(340px, 100%), 1fr)`), so a narrow screen gets one full-width column. A new unit check fails any auto-fill grid in `src/style/` whose floor is a bare length, and a new fast-tier e2e spec, `tests/e2e/responsive-reflow.spec.ts`, checks WCAG 1.4.10 Reflow on the home page: nothing may extend past the right edge at 320 or 375 CSS px.

## [0.1.30-beta.136] - 2026-09-25

### Fixed
- **A browser that fell behind made the server buffer video without limit.** `ScrcpyConnection.sendChannel` sent every video and audio packet and never looked at `ws.bufferedAmount`, so a stalled connection or a frozen tab grew the server's memory for as long as the socket stayed open. Measured with a raw client that stopped reading: about 12.5 MB after 3 s. New `src/server/StreamCongestion.ts` sheds media once more than 4 MiB is unsent. It keeps config packets, device messages and session packets. Once the backlog drains below 1 MiB it asks the device for a fresh keyframe (`TYPE_RESET_VIDEO`, as #703 does) and resumes video only at a keyframe, because a delta frame after a gap decodes as garbage. Audio resumes as soon as the backlog drains. On a real `ws` socket whose client stopped reading, the unsent buffer now stays within one frame of the 4 MiB mark. The server logs one line when shedding starts, one when the backlog drains, and one when video resumes; the `stream summary` format is unchanged. TECHNICAL_GUIDE §25.12.

## [0.1.30-beta.135] - 2026-09-25

### Fixed
- **A closed viewer could keep the device busy for minutes, so the next stream could not start** (item 151). A stream session is released when its websocket emits `'close'`, and `ws` has one closing path with no time limit: a peer that half-closes TCP without sending a close frame, while our send buffer cannot drain, leaves the socket CLOSING indefinitely. Measured on `ws` 8.21.3, it was still CLOSING at 75 s with 12.7 MB unsent, where the same peer sending a close frame is released at 30 s. qa-harness saw a session held about 4 minutes after its viewer closed. New `src/server/util/closingWatchdog.ts` terminates a stream socket that stays CLOSING for more than 5 s, which fires `'close'` and the normal release, and logs `websocket stuck in CLOSING …` so a recurrence names itself. The browser-side trigger of qa-harness's occurrence is not established: Chromium's own close completes in milliseconds. TECHNICAL_GUIDE §25.11.

## [0.1.30-beta.134] - 2026-09-25

### Changed
- **Velopack upgraded 1.2.0 → 1.2.158 across all touchpoints**: the npm SDK in `package.json`, the Rust crate in `Cargo.lock`, and the `vpk` CLI, which `scripts/vpk-path.mjs` derives from the npm SDK's resolved version. Two upstream changes reach this app's installs:
  - **The MSI's own default install folder now matches ours.** 1.2.158 adds an execute-sequence default for quiet installs (velopack#970) and sets `INSTALLFOLDER` to `[ProgramFiles64Folder][ApplicationFolderName]`, with `ApplicationFolderName = WsScrcpyWeb`. That is the folder `scripts/msi-default-programfiles.ps1` already reparents to, so both paths land on `C:\Program Files\WsScrcpyWeb`. The patch still applies and verifies cleanly against a locally built 1.2.158 MSI, and it stays: it is the Directory-table default, and it is what a double-click install falls back on.
  - **Updates no longer leave a second launcher in the install root.** Our `--packTitle` (`ws-scrcpy-web`) differs from `--mainExe` (`ws-scrcpy-web-launcher.exe`). Under 1.2.0 that made each update write `ws-scrcpy-web-launcher.exe` beside the `ws-scrcpy-web.exe` the MSI installed. The package's stub is now `ws-scrcpy-web_ExecutionStub.exe`, so an update overwrites the one root launcher (velopack#985). Nothing in the app referenced the root launcher, since every internal path goes through `current\`, so no behavior changes. A duplicate an earlier update already left behind stays on disk and is harmless.

## [0.1.30-beta.133] - 2026-09-25

### Changed

- **A pull request that changes user-visible code must now update the smoke test doc, or say in its body why it doesn't need to.** Several releases shipped behavior changes with no manual smoke row: the whole beta.131 server batch, and beta.132's service-install changes. The rows were only written afterwards, working back from the diffs. The new required `smoke-coverage` check fails a PR that touches `src/server/`, `src/app/` or `launcher/src/` (test files excluded) unless `docs/smoke-tests/smoke-test.md` also changes, or the PR body carries `<!-- smoke: none -- <reason> -->`. A marker with an empty reason fails. Editing the PR body re-runs the check in seconds. Replayed against the previous 30 merged PRs, it would have stopped every one of those misses.
- **The two smoke documents are now checked against each other on every PR.** `smoke-test.md` and the automation register list the same rows, and the register restates their counts in several places, all kept up by hand. A new test checks that the row ids match exactly, including the module index, and rebuilds the register's bucket counts and headline from the rows. Its first run found a real miscount: rows 20.4 and 20.5 had no spec but were counted as automated container rows (11, not 13).
- **Smoke row 4.3 now covers the beta.132 service-install changes:** the new dialog text, the order of the three `launcher.log` lines with no start retry and no SCM 7009/7000, and checking that Defender is running before any timing is trusted.
- **Smoke row 12.6 is automated.** New fast-tier cases in `tests/e2e/lifecycle.spec.ts` start real servers with their ports held by another process:
  - HTTP only: the server exits 1 and says why;
  - both listeners refused, in both orders: the log order is asserted, so each case provably takes the path it names;
  - the negative: HTTP refused while HTTPS serves, and the server stays up.

  The HTTPS listener uses a throwaway certificate generated in-process, so nothing is fetched and no key is committed. Row 8.15 is automated too, on qa-harness's virtual-device tier. The register now counts 60 of 155 rows as automated (39 %).
- **Smoke row 8.15 now quotes the stream summary line the app actually writes:** `stream summary after <ms>ms: codec=… config=N keyframe=N frame=N total=… (first config …, first keyframe …, first frame …)`. The short form it quoted before matched nothing on a working build.

### Fixed

- **With Local HTTPS on, a busy HTTPS port no longer takes the whole app down.** When one of two listeners fails to bind, the app is meant to keep serving on the other (HTTP survives an HTTPS failure, and the reverse). Instead it crashed with `Uncaught exception: Error: listen EADDRINUSE`. The WebSocket layer re-raised a bind failure the HTTP server had already handled, because the `ws` library forwards the server's error events and nothing was listening for them. It only ever showed with two listeners configured: with one, the app exits on the failure before the WebSocket layer sees it, which is why nothing caught it until row 12.6's new spec ran both listeners for real.

## [0.1.30-beta.132] - 2026-09-24

### Fixed

- **Installing the Windows service no longer rolls back just because its first start was slow.** The first start of a freshly written `Servy.Service.CLI.exe` is cold (the next entry says exactly why), and that can take longer than SCM's default 30 s start timeout, and SCM then gives up (System log 7009/7000). The install made one start attempt, so `verifyServiceActive` found the service stopped and rolled the whole install back, although nothing was wrong with it. qa-harness caught this once in four runs on `v0.1.30-beta.124`, six minutes after a Defender platform update. `launcher/src/elevated_runner.rs` now retries the start once, 10 s after a failure, inside the same elevated run, so there's no second UAC prompt. A warm second start is typically fast. A service that is genuinely broken fails twice and rolls back as before. Both attempts' output is kept in the install log.

- **The first service start after an install is now fast, instead of racing SCM's 30 s timeout.** Measured on fresh Windows 11 guests, the slow part was never our app. Servy's service host is a single-file .NET program. The first time it runs, it unpacks about ninety files into LocalSystem's temp folder, and Microsoft Defender then does a cloud lookup for each DLL as it loads, taking 1.4 to 3 seconds each, one after another. About a dozen of them happen before the host can check in with SCM. On an idle guest that took 20 s. On a busy one it hit the 30 s limit and the install rolled back. No Defender update is needed for this to happen; a fresh machine is enough. After installing the service, the elevated helper now runs the host once on its own, pointed at the same folder the service will unpack into, and only then starts the service. That moves Defender's checks out of SCM's window. On a fresh guest the first start went from a 30.5 s timeout to 0.8 s. The warm-up is capped at 90 s and is best-effort. If it fails, the start retry above still stands behind it.

### Changed

- **The service install now waits up to 8 minutes for the elevated step, up from 5.** That budget covers both answering the UAC prompt and the install itself. On a fresh machine `servy-cli install` alone can take two minutes, for the same Defender reason as above. With the host warm-up and a worst-case failed start and retry, 5 minutes left almost no time to answer the prompt. When the budget runs out, the app reports failure even though the install may still finish in the background.
- **The "installing service" dialog now says a first install can take a couple of minutes.** On a fresh Windows machine the whole install measured 75 to 104 seconds, most of it Defender checking Servy's files for the first time. Until now that was a silent spinner, which looked like a hang.
- **The launcher log now records how long each install step took:** `servy-cli install`, the host warm-up, and the service start. A slow install can finally be told apart from a slow start.

## [0.1.30-beta.131] - 2026-09-23

### Fixed

- **A stream that starts without the information needed to show a picture now asks the device to send it again, instead of staying black.** Some devices — redroid containers in particular — occasionally begin sending video without first describing the format, and a browser cannot start decoding without that description. Frames arrive, data flows, and the picture never appears. There was already a recovery path for this, but it lived in the browser and only ran when decoding went wrong; with no format description nothing ever started decoding, so nothing ever went wrong and it never ran. The server now notices that no format description has arrived after eight seconds and asks the device for a fresh keyframe, which brings the description with it. Measured on redroid 13: **five of eight sessions previously stayed black forever; all eight now recover**, with the picture arriving one to three seconds after the request. It asks at most three times — a device that will not answer by then is not going to — and it only asks when the description is genuinely missing, never when the stream simply has a lull.

- **A device that cannot record the chosen audio format no longer loses its picture too.** Streaming asks the device for Opus audio by default, and on a device with no Opus recorder that request did not simply produce silence — it stopped the whole stream before the first frame, so the screen stayed black with nothing on screen to say why. The cause was entirely on the audio side, which is the last place anyone would look for a missing picture. The server now asks the device which audio formats it can actually record and picks one it has, falling back to AAC where Opus is missing, and only turning audio off when the device offers nothing usable at all — the picture is never given up for the sake of sound. Devices that do support Opus are unaffected and keep using it. A device that does not answer the question at all is left exactly as configured rather than being assumed to have no audio, so a quiet diagnostic cannot cost you working sound.

### Added

- **When streaming fails, the log now says where it failed.** A black screen had several possible causes that looked identical from outside — the device never described the video it was about to send, it described one and then sent nothing, it sent frames the server threw away because the browser had already gone, or the browser got everything and could not decode it. All four produced the same thing: a session that connects, a picture that never appears, and nothing written down. Anyone reporting it was asked for logs that could not have contained the answer. The server now records the exact settings it hands the device (so they can be compared against a working desktop `scrcpy` run), the video format and size the device replied with, when the first decodable data arrived, and — if nothing decodable arrives within eight seconds — a line naming which of those cases actually happened. Every session ends with a one-line summary whether or not anything went wrong, because a normal reading is what makes an abnormal one legible. Frames discarded because the browser had disconnected are now counted and reported instead of vanishing silently.

- **A start-up where both listeners fail in the less common order is now reported.** The "nothing is serving" condition was only ever checked when the plain-HTTP listener failed, so it was detected when HTTPS failed first and HTTP second — and silently missed in the other order, where HTTP failed while HTTPS had not yet been marked and nothing looked again afterwards. Both orders are now handled the same way.

### Changed

- **If no listener can be bound at all, the server now stops instead of sitting there unreachable.** The previous release made a bind failure survivable in both directions, so one busy port can no longer take down a listener that came up fine — that is unchanged and is still the right behavior whenever *something* is still serving. What it also meant, though, is that a start-up where *every* configured port was refused left the process running and answering nothing: alive to any supervisor watching it, healthy to anything checking whether it is up, and reachable by nobody. That is worse than stopping, because a process that stops is noticed immediately and this one is not noticed at all. So that single case now logs what happened, names the ports and the remedy, and exits. Nothing else changed: a failure while another listener is still serving still degrades quietly and keeps running.

## [0.1.30-beta.130] - 2026-09-22

### Added

- **Local HTTPS (Settings → Server → Local HTTPS).** Streaming needs a secure browsing context, which plain `http://<lan-ip>:8000` never is — this is the wall issue #691 ran into. The new panel generates a certificate for this machine's LAN IP or a hostname you choose, using a vendored, locally-run `mkcert` fork with no elevation and nothing sent anywhere, and starts an HTTPS listener alongside the existing plain-HTTP one once that certificate exists. That fork is fetched on first use rather than at every boot, and it is verified before it is ever placed on disk: the release's checksum manifest is itself checked against a digest pinned in this repo's source, and the binary is then checked against that manifest — so a tampered release is caught by a value an attacker would also have to change here, in a diff. A failure at either step refuses the install outright rather than warning and continuing, and the two are reported differently, because a manifest that no longer matches its pin means the pin needs updating after a version bump, while a binary that no longer matches the manifest means a bad download. Installing the CA it hands you removes the browser's certificate warning; even without installing it, clicking through that warning is still a secure context, so streaming works from another machine either way. Plain HTTP can then be narrowed — refused or redirected for anything off this machine — with loopback always exempt from both, so Settings stays reachable even if a certificate goes bad. Changing that exposure mode takes effect immediately; enabling HTTPS for the first time, regenerating the certificate, or changing its port all need a restart, and the panel says which is which. This does not replace a real reverse proxy for anything beyond a home LAN — there is no ACME, no publicly trusted certificate, and the CA has to be installed by hand on every device that should stop warning. Revoking the certificate deletes the CA every device on the network has already been told to trust, and regenerating for a different address mints an entirely new one — both are one click away in the panel, and both mean re-installing the CA everywhere again.

### Changed

- **The README now says outright that `allowedHosts` takes domain names only, and that access and streaming are two different gates.** Both came out of issue #691, where someone trying to use the app from another machine put that machine's network address into `allowedHosts` and still could not stream. Neither half of that was their mistake to make: raw IP addresses already pass the host check, so the edit did nothing and nothing said so — the page still loaded, which looks like confirmation the setting worked. And the Access-control section explained thoroughly who the server will answer, without ever mentioning that whether the *browser* will play video is decided separately, by the browser, from the address bar alone. So signing in — which genuinely does grant full admin from another machine over plain HTTP — produces a working device list, working settings, working pairing, and no video, with nothing in that section hinting the two might come apart. Both points are now stated where each mistake gets made, and the access section points at the secure-context requirement and the reverse-proxy setup.

### Fixed

- **A plain-HTTP port that cannot be bound no longer takes a working HTTPS listener down with it.** The server already degraded in one direction: if the HTTPS listener failed to bind, it said so and carried on serving plain HTTP. The reverse was still fatal, so a busy port 8000 — or an `EACCES` on any port below 1024, which the port field explicitly lets you choose — killed the whole process, including an HTTPS listener that had bound perfectly well a moment earlier. Both directions now behave the same way: the failure is logged with the port and the reason, and whatever else came up keeps serving. The one case worth a distinct message is when *neither* listener binds, because the app is then running and reachable on nothing at all, which is easy to mistake for healthy — that now says so in as many words, and names the remedy.
- **Two requests that start installing the same dependency at once now share a single install.** Double-clicking "generate" before mkcert is on disk could send two installs after the same destination file. They no longer collide over the same download and the same final rename; the second request waits for the first and gets its result. A failed install is not remembered, so retrying after a network error does real work again rather than handing back the earlier failure.
- **Writing a file the app manages no longer fails when a virus scanner happens to be holding it.** Config saves, the dependency installer and the first-run file copy all write to a temp file and then rename it over the destination, which is what makes them atomic and what lets them replace a hidden or read-only file. On Windows that rename is refused outright — reported as `EPERM` — for as long as any other process has the file open, and a real-time scanner opening the temp file a microsecond after it appears is the common way that happens. The rename is now retried, briefly and a bounded number of times, which is the only thing that helps: the operation being refused *is* the rename, so there is nothing to route around. A genuine permission error still fails, and still fails promptly. This was surfaced by three tests that had been failing unpredictably for weeks and had been put down to test-suite pollution; the cause was this, in code every install runs.

## [0.1.30-beta.129] - 2026-09-18

### Changed

- **Dependency updates are announced in the top bar now, next to app updates.** The notice used to be a card appended below the device list and the discovery panel, so it sat at the bottom of the page while app updates announced themselves at the top — someone watching the top bar for "something needs updating" never saw a dependency update at all. It is now a small icon button in the same cluster as the theme toggle, the settings gear and the app-update pill, and it is deliberately shaped unlike that pill: an icon circle rather than a text badge, so the two kinds of update are told apart without opening either. Hovering it, or reading it with a screen reader, names the dependency that needs updating; clicking still opens Settings → Dependencies on the right tab. It stays hidden until something actually needs updating, and it remains invisible in a container and to anyone who could not act on it anyway.

## [0.1.30-beta.128] - 2026-09-18

### Fixed

- **Connecting and disconnecting a device now check the address before handing it to adb.** Both routes accepted any non-empty string and passed it straight through as a command-line argument, where adb reads a leading `-` as an option — `-H` points it at an entirely different adb server. Neither is reachable without getting a request past the app in the first place, so this is a hardening fix rather than a reported break, and nothing about the addresses people actually type changes: a bare host, a `host:port`, and an IPv6 literal all still work, because `adb connect` documents all three. The pairing routes added in beta.127 already validated their input; these were the neighbors that did not. A rejected address is never echoed back in the error.
- **A pairing attempt you replace by starting another one now says so.** Starting a second pairing attempt drops the first, and the first attempt's page was left polling an id the server no longer recognized — so it reported "That pairing session is no longer available.", which describes a failed lookup rather than what happened. It now reports that it was replaced, and points at the attempt that replaced it. Canceling is unchanged and still ends an attempt outright.

## [0.1.30-beta.127] - 2026-09-16

### Added

- **Wireless pairing, by QR code or by typed pairing code.** Android 11+ devices could not be connected over the network at all without it — wireless debugging on those devices listens on a TLS-secured port that refuses an unpaired client outright, so a scan or a manual `ip:port` add found the device and then failed to connect, every time. The natural next question — "why didn't the phone show a pairing prompt?" — has no answer to find, because Android 11+ never shows one: pairing is not something the *device* offers a connecting client, it is something the client has to initiate, using the pairing screen under Settings → Developer options → Wireless debugging. The failure surfaces as a plain `failed to connect`, indistinguishable from an unreachable host unless you already know the device needs pairing first. Home's **Available Network Devices** panel now offers a **"Pair a new device"** section, beside **scan network** and **manually add**: **scan QR code** puts a QR *on the app's own screen*, for the phone's wireless-debugging pairing scanner to read (advertising over `_adb-tls-pairing._tcp`) — the phone scans the app, never the other way round — and **pairing code** takes the `ip:port` and six-digit code the phone displays instead. Either path pairs the device and then auto-connects it — the QR flow discovers the device by polling for the service name it embedded in the code; the typed-code flow already has the address. A device that paired but could not be auto-connected is reported as such rather than as a failure — the trust relationship is durable even when the last step needs finishing by hand, and the app offers a direct **connect** button when it knows the address; when it never found one at all it opens **manually add** for you — empty, including the port, because there is nothing to fill it from and the usual `5555` default is the one port a TLS device is known not to listen on — and tells you to type the `ip:port` from the phone's own Wireless debugging screen, not the different, one-shot port on the pairing dialog. Pairing is **admin-only**, deliberately stricter than connecting: it establishes a persistent trust relationship with a new device on behalf of the whole server, so a signed-in non-admin still sees the section but is told to ask an administrator. Smoke rows **7.6** (QR) and **7.7** (typed code — the only path that can pair a device with no camera) cover it.

### Fixed

- **Rotating a connected device no longer distorts the picture or misplaces your taps.** scrcpy v4 announces a rotation or resize with a "session packet" on the video socket, and the server was detecting those packets only to throw them away — so the browser never learned the new geometry and kept rendering, and mapping touches, against the size the capture had at connect time. The picture stretched, and because the touch mapping is built from the same numbers, taps landed at the wrong coordinates on a screen that otherwise looked fine. Disconnecting and reconnecting was the only cure. Session packets now travel to the browser on their own channel, which resizes the canvas and rebuilds the touch mapping in place. Smoke rows **8.10** (the picture re-fits) and **8.11** (taps still land) cover it — two rows rather than one, because the picture and the touch mapping fail independently and a screen that looks correct while misplacing every tap is the half nobody would think to check.

## [0.1.30-beta.126] - 2026-09-15

### Fixed

- **The container Updates note no longer names a tag that does not exist.** It read *"update via `docker pull …:latest`"*, and `:latest` 404s: a beta is deliberately never promoted to `:latest`, so no such tag has been published and none will be until the first stable release. Naming `:beta` instead would have been wrong the other way round from that release onward. Both notes now say what is true in either era — in a container the app is updated by pulling a newer image, whichever tag you track.

### Changed

- **Dependencies is unavailable in a container, and now says so.** The image ships the dependency set it was built with, and fetching a new binary into a container layer is undone by the next `docker run` — but Settings → Dependencies still offered the full panel, and the home page still raised "an update is available" alerts for it. The tab is now replaced by a note explaining that pulling a newer image is the way to move the set forward, and the home-page alert card stays silent, matching how Service and Updates have always behaved in a container. The tab deliberately stays in the strip rather than disappearing, so the reason is visible rather than merely the tab being gone.

## [0.1.30-beta.125] - 2026-09-15

### Changed

- **CI now runs the Rust test suite on Windows.** `main.rs` gates `windows_app_uninstall` behind `#[cfg(windows)]`, so on the ubuntu runner that module is not compiled at all — its 54 tests did not fail there, they did not exist there, and the same was true of every other Windows-only path. Nothing else covered them either: CodeQL's Windows job compiles the tree but runs no tests. They had only ever executed when someone typed `cargo test` on a Windows machine by hand. A new `windows-rust-checks` job runs `cargo test` and `clippy` on `windows-latest`.
- **Settings is now a tabbed dialog, and changes are staged until you press Save.** Users, Embedding, Updates, Service, Dependencies and Server, each shown according to your role. Editing a value stages it rather than writing it, and one **save** button at the bottom of the dialog applies the whole set. Save always shows a review screen first, listing every pending change as `setting: old → new`, so nothing is applied that was not named. Switching tabs keeps your edits and never prompts; closing with unsaved changes asks whether to save, discard or go back, and going back returns you to the dialog with everything still staged. A change the server refuses leaves the dialog open with your edits intact and says which one it refused.
- **Updates settings no longer save on the spot.** The update channel, automatic updates and the check interval each used to fire their own write the moment you touched them, so flipping one and closing the dialog saved it. They are now staged like the web port and applied by Save — closing without saving changes nothing. The GitHub-owner field is the exception and still writes as soon as you leave it. Buttons were never settings and are unchanged: installing the service, adding a user, installing a dependency and the rest all act immediately when clicked and never appear on the review screen.
- **Dependencies moved into Settings.** The full panel is now a tab of its own. The home page keeps a small alert card that stays hidden unless something actually needs updating, and its button opens the dialog on the Dependencies tab.

### Added

- **A settings batch is recorded in the database before any of it is applied**, so a save interrupted halfway leaves a durable record instead of a half-applied guess. The web port is always applied last, because it is the only change that restarts the server and anything applied after it could be lost. A batch that never finished is reported at the next start and deliberately **not** re-applied — silently applying settings you may not remember confirming is worse than losing them, and the record still explains what happened.

## [0.1.30-beta.124] - 2026-09-13

### Fixed

- **The container image is published again.** beta.123's container publish was blocked by the Docker Scout gate on 14 fixable CVEs (5 critical) in four Debian base packages — `perl`, `glibc`, `sqlite3`, `pcre2` — so no beta.123 image was ever pushed and `:beta` stayed on beta.122. The base is digest-pinned, which is deliberate, but a pinned base also freezes the CVEs its packages had the day it was built. Bumping the digest would not have helped: upstream `node:24-trixie-slim` still shipped every one of the vulnerable versions. The runtime stage now applies Debian security updates at build time, which the gate re-verifies on every publish.

## [0.1.30-beta.123] - 2026-09-13

### Fixed

- **A Windows "remove my data" uninstall no longer leaves the data root behind whenever adb is running.** The recursive delete reached `dependencies\adb\adb.exe`, and Windows will not delete a running executable's image — but because the delete aborted on its first failure, that one locked file cost the entire tree: **2315 files survived**, `logs\` and `wsscrcpy.db*` among them, held by nothing. The condition is simply "adb is running", which is true for anyone who has connected a device that session, so a clean result was a coin-flip on whether the daemon happened to be alive. The cleaner now stops its own bundled adb server first (the Linux teardown has always done this), deletes what it can instead of stopping at the first refusal, and registers anything still locked for removal at the next reboot.
- **An uninstall that cannot finish now says so.** Whatever survives is listed in `ProgramData\WsScrcpyWeb-uninstall-report.txt` — written beside the data root, never inside it, since writing into the tree would re-create what was just deleted. No file means nothing survived. The report exists because there is nowhere else for the answer to go: the HTTP response is sent before the cleaner starts, and the app has exited by the time the outcome is known.
- **The browser no longer claims the app is uninstalled before it is.** The overlay said *"ws-scrcpy-web uninstalled"* the moment the request was accepted — which only meant the helper had been spawned. It now reports that the uninstall has started.

### Changed

- **The staged uninstall cleaner removes itself.** It is copied to `%TEMP%` precisely so the original's image lock releases, which leaves it as the last process running and unable to delete itself; it was described in the code as "self-managing", but nothing managed it, so a full copy of the launcher accumulated per uninstall on any machine that never runs Disk Cleanup. It now registers its own path for deletion at the next reboot.
- **`packages: write` is granted on the publishing job rather than on the whole container-publish workflow.** A workflow-level write extends to every job in the file — including the Docker Scout gate step, which pushes nothing — and Scorecard's Token-Permissions rule scores a top-level write as 0. The grant was correct in substance and wrong in placement. One gotcha is recorded inline because it is how the change breaks if copied: a job-level `permissions` block *replaces* the workflow default rather than merging with it, so `contents: read` has to be restated on the job or `actions/checkout` loses its read grant.

## [0.1.30-beta.122] - 2026-09-11

### Changed

- **Container image moved to `bilbospocketses/ws-scrcpy-web`**, mirrored at `ghcr.io/bilbospocketses/ws-scrcpy-web`. The full tag history was copied to both, digests unchanged. `jchapz30/ws-scrcpy-web` keeps receiving releases until **2026-12-09** and is deleted after that.

## [0.1.30-beta.121] - 2026-09-10

### Fixed

- **The in-app uninstall now works on Windows.** It never did: removing a per-machine MSI requires an
  elevated token, and the staged cleaner was spawned with plain `CreateProcess`, so it inherited the
  launcher's medium integrity and Windows Installer refused with *"Error 1730. You must be an
  Administrator to remove this application."* The uninstall reported that it had failed — correctly,
  and without deleting anything — but it could not succeed on any normally-launched install. The
  cleaner is now elevated via the same `ShellExecuteExW(verb="runas")` hand-off the service
  install/uninstall flow already uses.
- **You will now see a UAC prompt when uninstalling from inside the app.** That is expected for
  removing a per-machine MSI. Declining it leaves the app installed and the data root untouched, and
  says so in the log rather than exiting silently. The prompt is raised while the app is still open,
  not afterwards by a detached helper.
- No prompt is raised where none is needed: a non-MSI (per-user) install and an
  already-elevated process both spawn the cleaner exactly as before.

## [0.1.30-beta.120] - 2026-09-10

### Security

- Admin actions now require proof that the caller is the operator — loopback, or a signed-in admin
  session. Previously, running without sign-in (the default) meant any host on the LAN could fetch a
  page, be handed the per-instance token, and reach the admin API: users, configuration, updates,
  service control and shutdown. The token was never an authenticator; parts of the app treated it as
  one.
- A banner now states which posture the server is in and offers the two ways out — set up sign-in
  (recommended) or allow remote admin explicitly. It is shown to every client but actionable only
  from the machine itself, so it cannot be used to widen access from off-box.
- New opt-out for trusted networks and automation: `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1`, or
  `allowRemoteAdmin` in `config.json`. **In a container nobody is ever on loopback**, so one of these
  — or enabling sign-in — is required to administer a Dockerized deployment remotely.
  `docker-compose.yml` forwards the variable from your shell, so
  `WS_SCRCPY_ALLOW_REMOTE_ADMIN=1 docker compose up` is enough; leave it unset and the container keeps
  the refusing default.

### Fixed

- **A first-run install is no longer hostage to a version lookup.** `autoInstallMissing` installs only
  where `latestVersion !== null`; scrcpy-server's `latestVersion` comes from `api.github.com`, which
  rate-limits **per IP at 60/hour unauthenticated**. On a rate-limited host that loop installed nothing
  and said nothing. CI does not run `stage-seed` before the fast tier either, so there was no seed to
  promote: the network download was the only path, and a refused API call closed it. Smoke 9.4's 120s
  poll went red on it 2026-09-09.
  - **`DependencyDefinition` gains an optional `fallbackVersion`**, set to `SERVER_VERSION` for
    scrcpy-server — the version this build ships in `assets/scrcpy-server`, with a pinned hash in
    `src/common/Constants.ts`. Installing the version we already vouch for beats installing none. The release
    **asset** download is not the API and is not rate-limited the same way, so it genuinely works while
    the lookup is refused.
  - **Gated on REFUSED, not merely absent.** A new `HttpStatusError` separates *the server answered and
    said no* from *there was no answer*. Only a refused lookup earns a fallback: offline, the download
    would fail too, and attempting it would only hold the status at `Updating` — which is precisely what
    smoke 1.9 asserts is `error`. The gate is load-bearing, and removing it fails five tests.
  - **The fallback is a download target, not a claim.** `latestVersion` stays `null`, because we still do
    not know what the newest release is; writing `SERVER_VERSION` there would render a false *"up to
    date"* in the panel.
  - Only scrcpy-server carries one. Node and adb have no shipped version to fall back to.

## [0.1.30-beta.119] - 2026-09-09

### Fixed

- **A failed version check no longer silently skips a dependency for the whole boot** (todo items 124 and
  125). Every `checkLatest` in `DependencyDefinitions.ts` called bare `fetch` and **never looked at
  `res.ok`**. On a non-OK response it parsed the *error body* as if it were the payload, found no version
  field, and returned `null` — and `autoInstallMissing` deliberately skips a dependency whose latest
  version is unknown. So the install was never attempted, `installedVersion` stayed `null` for the rest of
  that boot, and `DependencyManager.checkLatest`'s own try/catch — which records
  `DependencyStatus.Error` *with the message* — never fired, because nothing threw.
  - **This is what smoke 20.11's 300-second flake actually was.** Not a slow hydrate: a dead one. No
    timeout could ever have helped, because nothing was retrying and nothing would.
  - **`scrcpy-server` is resolved through `api.github.com`, which rate-limits per IP at 60/hour
    unauthenticated — and CI runners share IPs.** `nodejs` (nodejs.org) and `adb` (dl.google.com) are on
    endpoints that do not, which is exactly why those two hydrated in the same run where `scrcpy-server`
    reported `unknown` for five minutes. It is not CI-only: a user behind corporate NAT hits the same cap
    and silently gets no scrcpy-server.
  - **New shared `src/server/util/fetchWithRetry.ts`**, the TypeScript sibling of the helper item 121 added
    to `scripts/fetch-prebuilts.mjs` (the script must keep its own copy — it runs on a fresh clone before
    `npm run build`). Same narrow policy: **`429` and `5xx` plus network/abort errors, never a `404`**, 3
    attempts backing off 2s then 4s. `403` is deliberately *not* retried — GitHub's rate-limit `403` is
    indistinguishable here from a genuine auth failure, and `429` is the status that means "try again".
  - **`fetchOkWithRetry` throws on a non-OK final response**, and every `checkLatest` now uses it. A throw
    is a state the manager, the API and the UI can all report; a `null` is indistinguishable from "this
    dependency legitimately has no known latest version".
  - **`NodePtyResolver`'s three fetches and `DependencyManager.download` now retry too** (that half is item
    125). The pty resolver's `return false` → `shell:false` degradation is right for *"no prebuilt exists
    for this host"* and wrong for *"GitHub had a bad two seconds"*; a 404 still fails on the first attempt,
    so the honest degradation survives.
  - **The large-download case is handled explicitly.** `AbortSignal.timeout` aborts body streaming as well
    as the request, so a per-attempt deadline would kill the ~110 MB Node archive mid-transfer.
    `DependencyManager.download` passes `timeoutMs: null` and relies on retry alone; the small JSON/XML
    version checks keep the 30s deadline they never had.
  - 25 new tests. The four regression tests were verified in the failing direction by disabling the
    `res.ok` guard — all four fail without it.
  - **A failed *update* check no longer condemns an *installed* dependency.** The first cut of this fix
    threw on any non-OK response, which is right when nothing is installed (that is the case item 124 is
    about — `autoInstallMissing` skips it and the user must be told) and wrong when the dependency is
    already there. The Docker image **seeds** scrcpy-server, so in a container it is present and usable
    while `api.github.com` still rate-limits the *"is there a newer one"* lookup. Marking that `Error`
    told smoke 20.9 and 20.12 a healthy container was faulty. Now: not installed → `Error`, as intended;
    installed → keep it, report the update status as unknown, log at info.
  - **The version-check phase no longer gates the whole hydrate.** Boot is
    `checkAll().then(() => autoInstallMissing())`, and the seed promote plus every install lives inside
    `autoInstallMissing` — so time spent checking versions is time before anything is installed at all.
    Two changes: `checkAll` now runs the three latest-checks **concurrently** (worst case becomes the
    slowest one rather than the sum), and version checks get their own **`VERSION_CHECK_POLICY`** — 2
    attempts, 1s backoff, 10s timeout — instead of the download budget. With the download policy in that
    position, one unreachable endpoint could hold the gate ~96s and three serially ~288s, which is what
    blew 20.9's 180s hydrate poll and 20.12's 300s wait and left 1.9 reading `checking` where it expected
    `error`. Downloads keep the generous budget; they are not in front of anything.
  - 6 further tests pin all of it, including a concurrency test that counts **peak in-flight requests**
    rather than elapsed time, so it cannot flake on a slow box. Both halves verified in the failing
    direction by mutation: forcing the `Error` branch fails the installed-dependency test, and restoring
    the serial loop fails the concurrency test.

- **`fetch-prebuilts` retries the transient half of a failed download instead of exiting 1** (todo item
  121). All three downloads in `scripts/fetch-prebuilts.mjs` — the manifest, `SHA256SUMS`, and the
  tarball — were one shot: any non-OK status went straight to `process.exit(1)`. The script runs inside
  the **required** `build-and-test` check (`vitest.globalSetup.ts` invokes it), so on 2026-09-09, when
  GitHub answered `500` for one of our own release assets, `main` went red over a blip that had already
  cleared by the time anyone opened the log.
  - **Three attempts, backing off 2s then 4s**, via a new exported `fetchWithRetry`.
  - **The retry list is deliberately narrow: `429` and `5xx` only**, plus network/abort errors (DNS,
    reset, the 30s `AbortSignal` timeout). A `404` is a real answer — the asset does not exist — and
    retrying it only converts a fast, clear failure into a slow, identical one. `401`/`403` are the same:
    no amount of waiting grows a permission.
  - **The last attempt's response is returned as-is**, so the existing `console.error` still reports the
    real status and the script still exits 1 on a genuine failure. Each retry prints the attempt, the
    reason and the wait to stderr, so a green run that rode over a blip still says so in the log.
  - 21 unit tests cover the status predicate, the backoff sequence, the 404 no-retry path, exhausting the
    budget on both a status and a thrown error, and the `onRetry` reporting. `fetchImpl` and `sleep` are
    injectable, so none of them touch the network or actually wait.

### Changed

- **Biome is clean: 0 warnings, 0 infos across 566 files** (todo item 122). The lint step exits 0 on
  warnings, so 11 warnings and 2 infos had been accumulating in plain sight for weeks.
  - **`biome.json` migrated** via `biome migrate`: the `$schema` declared 2.5.11 against a pinned 2.5.12
    CLI, and `linter.rules.recommended` is deprecated in favor of `preset: "recommended"` (slated for
    removal in Biome's next major).
  - **That drift can no longer recur.** A new test asserts the declared `$schema` equals the *installed*
    CLI version, and that `preset` is used rather than `recommended`. The gap opened on its own every
    time Dependabot bumped the devDependency, because nothing in that bump touches the `$schema` string;
    now the bump that forgets `biome migrate` fails `npm test` instead of whispering at info level.
  - **All 11 `noDescendingSpecificity` warnings in `src/style/modal.css` were audited by hand and every
    one is a false positive**, for one of three reasons, now written down at the top of that file:
    disjoint properties (6 sites — the rules they collide with set only `background`, the flagged ones
    never do); mutually exclusive dialog classes (3 sites — `shell-modal` versus `connect-modal` /
    `list-files-modal` / `service-operation-modal`); and sibling containers (2 sites — `.modal-controls`
    and `.modal-advanced` are siblings appended by `ConfigureScrcpy.buildBody()`, never nested).
  - **The rule stays ON.** The file is ordered by component section, not by specificity, and no
    reordering can satisfy the rule (moving a block just re-points the complaint at the next rule above
    it). So each site carries a suppression naming its reason, and Biome's own `suppressions/unused`
    check turns a suppression red the moment it stops applying.
  - **`modal.css` gained 50 lines and lost zero** — the change is comments only, with every selector and
    declaration byte-identical. The tempting "proper" fix, rewriting the `.modal-advanced` selector list
    as `:is(select, input:not([type="checkbox"]))`, was tried and reverted: it is the same match set but
    raises specificity from (0,2,2) to (0,3,2), which levels it with the `:disabled` rule above and — by
    being later — takes the faded background off disabled advanced selects. That is recorded in the file
    so the next person does not rediscover it the hard way.

## [0.1.30-beta.118] - 2026-09-09

### Changed

- **One `resolveSystemTool`, and it no longer reads `%SystemRoot%`** (todo item 123). #653 added a second
  exported `resolveSystemTool` to `src/server/openBrowser.ts` while `src/server/service/systemTools.ts`
  already exported one for exactly that purpose — its own doc comment says it exists because it is
  *"required by the Local-Dependencies-Only rule"*, the very rule #653 was fixing. Nothing caught the
  duplicate: it compiles, TypeScript is happy because they are different modules, and no test noticed. The
  twin is deleted and `openBrowser` imports the shared resolver.
  - **The shared resolver is also the better behavior here.** It probes `/usr/bin`, `/bin`, `/usr/sbin`
    and `/sbin`, then falls back to the bare name — which is what still finds `xdg-open` on a **non-FHS
    distribution** (NixOS, Guix), where none of those directories hold it and the tools live under
    `/run/current-system/sw/bin`. The deleted copy returned `/usr/bin/<tool>` unconditionally and would
    simply have failed there.
  - **`%SystemRoot%` is gone**, replaced by the literal `C:\Windows`. An env var is a forbidden resolution
    path under the same Local-Dependencies-Only rule, being caller-controlled in the way `$PATH` is, and
    the repo already pins the literal elsewhere for that reason (`launcher/src/elevated_runner.rs`, and
    `openBrowser.ts` since #653). A new test hijacks `SystemRoot` and `windir` and asserts neither is
    consulted.
  - **The bare-name fallback stays, and its comment is corrected.** It claimed to surface "a clear ENOENT
    rather than a silent miss", which is false — a bare name resolves through `PATH` and may well succeed.
    The real justification is the non-FHS case above, which is now what the comment says. Removing the
    fallback would settle a hardening argument by breaking those distributions outright, so it was not
    removed.



### Fixed

- **Smoke row 10.3 could only ever fail uninformatively.** `test.setTimeout(180_000)` and the
  `waitForDependencies` default were both `180_000`, so the inner wait was allowed to consume the whole
  outer budget: Playwright killed the test first and reported a bare `Test timeout of 180000ms exceeded`,
  while the helper's own message — the one that names which dependency stalled (`node=…, adb=…`) — was
  unreachable by construction. A slow-but-successful first-run install and a genuine hang produced
  identical output. It went red twice on `main` on 2026-09-09; the same commit passed as a PR run, and
  another run of the same code passed in 1m48s in a window that overlapped one of the failures, so it was
  runner speed rather than anything in the app. The test budget is now 360 s, the call passes an explicit
  240 s, and the helper's default drops to 120 s with the invariant written down where the next caller
  will read it. The download itself stays: `seedPrivateDataRoot` wipes ProgramData and seeds config only,
  on purpose, because 10.3 is asserting on a representative first run.

## [0.1.30-beta.117] - 2026-09-09

### Fixed

- **A service install put a tray in the first logged-on user's session only** (todo item 119). The
  supervisor resolved one session via `active_interactive_session()` and spawned there, which the module's
  own header recorded as an accepted trade-off — *"SINGLE active session only … multi-session support can
  be added later if needed."* Under Fast User Switching or RDP, Windows can have several sessions `Active`
  with a user in each, so the second and third users got **no tray at all**. That is not cosmetic in
  service mode: since beta.112 the tray's Exit is the only stop affordance the product has there
  (Settings' "stop server & exit" is disabled by design), so those users had no way to stop the server
  from the UI whatsoever.
  - `common::session` gains `active_interactive_sessions()` — the plural of the existing resolver, same
    filter (`WTSActive` **and** a non-empty username), same `WTSGetActiveConsoleSessionId` fallback when
    the enumeration finds nothing. `active_interactive_session()` is now defined as its first element, so
    the two cannot drift and a single-user box behaves exactly as before.
  - `spawn_in_session(session_id, args)` splits the session choice out of `spawn_in_active_user_session`,
    which keeps its name and its callers (the uninstall handoff and the local-takeover relaunch each
    target the one user driving the operation). Everything else — the privilege enable,
    `WTSQueryUserToken`, the environment block, `CreateProcessAsUserW` — is unchanged and shared.
  - The supervisor now walks every active session. **Only the enumeration needed widening:** the tray's
    per-session single-instance mutex already made a duplicate spawn a no-op, and `tray_present_in` was
    already session-scoped, so a tray in session 1 never satisfied session 2.
  - A success anywhere beats a failure anywhere: one user's session failing to spawn (locked mid-attempt,
    a token that could not be queried) must not be reported as "no tray" when another user's tray did
    appear. 5 tests on that rule; the enumeration and the cross-session spawn need a second logged-on
    user and are not unit-testable.
  - **Local mode is untouched** — the launcher is already inside the user's session there, and each user
    running the app has their own launcher and their own tray. This was only ever a service-mode gap.

## [0.1.30-beta.116] - 2026-09-09

### Fixed

- **`/embed.html` could never authenticate from another site, so the one feature that exists to be
  embedded was the one that could not be.** Reported in #641 against `0.1.30-beta.112` behind an HTTPS
  reverse proxy: the iframe painted, the chrome rendered, and the video area showed
  `WebSocket closed with code 1006` while the server logged `rejected WS connection … missing or invalid
  token`. The per-instance token cookie was `SameSite=Strict`, and a browser sends no site-scoped cookie
  on a request a cross-site iframe makes — the WebSocket handshake included — so the transport the embed
  page depends on was the one transport that could never carry the token. Both cookies now relax to
  `SameSite=None; Secure; Partitioned` **when, and only when, an operator has allow-listed an embedder**
  in `frameAncestors` (`security/cookiePolicy.ts`, shared by the token and the login session). `Partitioned`
  (CHIPS) keys each cookie to the embedding top-level site, so this survives the third-party-cookie
  phase-out and an embedded session stays separate from the one in your own tab. **Not a CSRF widening:**
  `SameSite` was never the layer holding that line here — `originGuard`'s Origin/Host match is, on the whole
  sensitive surface and on every handshake, and it is untouched.
  - **The login session cookie was broken the same way, independently**, and nothing had reported it yet
    because it only bites in locked mode: `SameSite=Lax` is not sent from an iframe either, so a
    locked-mode embed authenticated the document and then closed the socket with `4401`. Fixing only the
    token would have moved the failure, not removed it. Set and clear now share one code path, because a
    `Partitioned` cookie is keyed by partition and an unpartitioned delete would leave the framed copy alive.
  - **`SameSite=None` requires `Secure`, and the app could not previously tell whether it was on https.**
    `secure` came from whether *Node* terminated TLS, but the deployment we document — and the reporter's —
    puts Node on plain http at `127.0.0.1:8000` behind a TLS-terminating proxy. Emitting `None` without
    `Secure` makes browsers drop the cookie outright, which would have broken the ordinary tab as well.
    `security/forwardedProto.ts` now derives the browser's scheme, honoring `X-Forwarded-Proto` **only from
    a peer on loopback** — precisely the documented topology, and forgeable by nobody else, with no
    configuration to get wrong. Where framing is configured but the request is not https, the cookies stay
    site-scoped and the server says so once in the log rather than failing silently.
  - Docs: README's Embedding section states the https requirement and that same-site framing never needed
    it (SameSite is registrable domain **plus scheme**, ignoring port); the reverse-proxy recipe gains the
    `X-Forwarded-Proto` rule; Access control, SECURITY.md and TECHNICAL_GUIDE §24 describe the relaxation
    and why it is not a widening. 22 tests, three of them pinning the default cookie strings byte-for-byte.
- **The Windows tray icon never came back after explorer restarted, and nothing said so.** Two findings
  from the qa-harness row-3.4 investigation (items 117 and 118), fixed together because the second is why
  the first took a day to find.
  - Win32 requires every tray app to register `TaskbarCreated` and re-issue `NIM_ADD` when the shell
    recreates `Shell_TrayWnd` — which it does on any explorer restart, from a crash, an update, or a user
    restarting it deliberately. `grep -rn "TaskbarCreated" --include=*.rs .` returned nothing across the
    whole tree. The icon was added once and never again, so an explorer restart left a perfectly alive,
    still-polling tray process with **no icon, permanently**, and the launcher could not rescue it either:
    `tray_present_in` checks that the tray PROCESS exists, which it does. In service mode the tray is the
    only stop affordance the product has, so this is not a cosmetic loss.
  - **The window had to change first.** The host window was created with `HWND_MESSAGE` as parent, and
    message-only windows are excluded from `HWND_BROADCAST` delivery — which is how the shell sends
    `TaskbarCreated`. A handler alone would never have fired. It is now a hidden top-level window
    (`WS_EX_TOOLWINDOW`, never shown, so still invisible and still absent from the taskbar and Alt-Tab).
  - **The whole Windows tray path logged nothing** — every `log::` call in `tray.rs` sat inside
    `#[cfg(target_os = "linux")]`. An `NIM_ADD` failure was therefore invisible: `tray.log` showed
    `tray: starting`, then nothing, whatever happened next, so "icon added", "add failed",
    "added-then-lost" and "added under a different name" produced byte-identical logs and the real cause
    was only found by enumerating the shell from outside. The Windows path now logs the `NIM_ADD` result
    with `GetLastError()` on failure, the re-add after a restart, and **the resolved tooltip** — the
    highest-value line, since the tooltip is the icon's shell-visible identity and changes with the
    install mode, which is exactly what the row-3.4 mismatch turned on. (`is_service_mode_at_start` was
    already logged by the tray binary.)
  - One `build_tray_nid` builder now feeds both the initial add and the re-add, so the icon that comes
    back is the icon that went away — same uID and callback message, or the shell routes clicks nowhere
    and the recovered icon is inert. 2 tests.
  - **`TaskbarCreated` alone is not enough, and the sibling `minimize-to-tray` project already knew it.**
    Two more mechanisms ported from there rather than rediscovered:
    - **The broadcast never arrives at an elevated process.** UIPI drops messages sent from a lower
      integrity level to a higher one, and explorer runs at medium IL — so in an elevated tray the
      handler above is dead code. `minimize-to-tray` names this "the prime suspect" for an icon that
      vanishes on a rebuild and never returns. `ChangeWindowMessageFilterEx(…, MSGFLT_ALLOW)` now lets
      that one message through, unconditionally (it is harmless unelevated, and gating it on an
      integrity check we would have to keep correct is the worse trade).
    - **Several events drop the icon without broadcasting anything at all** — a display or resolution
      change, a session lock/unlock, an RDP reconnect, a resume from sleep. The window now takes
      `WM_DISPLAYCHANGE`, `WM_POWERBROADCAST` and `WM_WTSSESSION_CHANGE` (via
      `WTSRegisterSessionNotification`), plus a 30-second `WM_TIMER` heartbeat as the backstop for
      whatever those miss. Every one is **probe-gated**: `Shell_NotifyIconW(NIM_MODIFY)` with
      `uFlags = 0` is a read-only "is this icon registered?" question, so a healthy icon costs one API
      call and never flickers. Only an absent icon is re-added, and the log line names the trigger that
      caught it. These messages reach us only because the window became top-level — a message-only
      window receives none of them, for the same reason it never received `TaskbarCreated`.
- **The Windows in-app uninstall never removed the app, and deleted your data anyway.** MEASURED
  2026-09-09 by qa-harness Arc 4 on two fresh Windows 11 guests (smoke rows 15.1 and 15.2, both red).
  Velopack 1.2.0 **refuses** `Update.exe --uninstall` on an MSI install — *"Uninstall error: MSI
  installation detected. Uninstall should be performed via msiexec, not Update.exe"* — and every Windows
  install of this app is the MSI, so that step has never removed anything. The cleaner treated it as
  best-effort and deleted the data root regardless, on the premise that the app was being removed either
  way. That premise was false on every Windows install since the MSI-only artifact landed. The user saw
  *"uninstalled — you can close this tab"*, lost the tray, and kept an installed app whose dependencies
  (keep) or entire configuration (wipe) were gone, with both Add/Remove Programs entries and a working
  desktop shortcut still in place.
  - **Uninstall now goes through msiexec** when the app is an MSI product:
    `msiexec.exe /x {ProductCode} /qn /norestart`, by absolute path. The ProductCode is **discovered, not
    hardcoded** — the Add/Remove Programs entries are searched across all three views (HKLM 64-bit, HKLM
    32-bit, HKCU) for one whose DisplayName is ours and which is a Windows Installer product, and the GUID
    is read out of its `UninstallString`. It is not read from the key name: Velopack names the key
    `MSI:WsScrcpyWeb`, and assuming a shape the artifact is free to change is the same mistake that let the
    MSI silently move to the drive root in #610. A non-MSI install finds no entry and still uses
    `Update.exe --uninstall`, which is correct for that case.
  - **A failed uninstall now deletes nothing.** `run_update_exe` reports its result, msiexec's is judged by
    Windows Installer's own success codes (**0, 3010 and 1641** — the last two are "success, reboot
    required/initiated", and calling them failure would strand the data root on a machine where the app is
    already gone), and the cleaner returns without touching the data root when the app is still installed.
    Logging is re-enabled on that path — it is disabled only so a `--wipe` cannot be undone by the logger
    re-creating `<dataRoot>\logs`, and when nothing is being wiped there is nothing to protect and every
    reason to record why it stopped. That silence is what let a refused uninstall look like a successful one.
  - **A `--wipe` no longer leaves the data root resurrected.** The cleaner waits on the Phase-1 helper's
    pid, but the launcher is a different process whose exit line lands about a second later and re-created
    the root as a 74-byte `launcher.log`. A settle pass two seconds after the wipe sweeps it, and catches
    any late writer rather than only the one we knew about.
  - 6 tests on the product-code parsing, the success-code classification, the msiexec argv and the
    DisplayName match. **Not verifiable off-guest:** the msiexec run and the registry discovery need a real
    MSI install, so Arc 4 re-run is the proof. Smoke row 15.1's "one UAC raised by `Update.exe` itself"
    needs re-wording — msiexec raises the prompt itself, so the requester becomes `msiexec.exe` — but
    `docs/smoke-tests/` is owned by the qa-harness session right now and is deliberately untouched here.
- **An unanswered UAC prompt hung the service install forever.** #646, measured on a Windows guest three
  separate ways (150 s, 342 s and 600 s windows). `runElevated` awaited the `--request-uac` helper with no
  timeout, and that helper blocks until the consent dialog is answered — so when it never was, the await
  never returned. `ELEVATION_TIMEOUT_MS` bounded only `pollForResultFile`, which is reached *after* that
  await, so the 300 s deadline never started and the function had no upper bound at all. The user was left
  at `installMode: 'system-service'` with no service until the app restarted, and two `--request-uac`
  processes still alive fifteen minutes later. **The prompt does not need to be dismissed for this**:
  Windows auto-dismisses it after about two minutes and the await still never returned, so any user who
  ignores the prompt long enough gets there. The wait is now bounded by the same 300 s, and the two phases
  share one deadline rather than one each. Expiry reports the "did not complete within 300s" message that
  was already written for this case and could not previously be reached — not "you declined", which the
  user did not do — and reverts `installMode` the way a decline already did. Declines are unchanged: they
  exit 1223, which is not a timeout. 4 tests.

### Changed

- **Removed `handoff-timeout` from `ServiceFailureReason`.** #647, reported by a QA suite that wrote a test
  row from the type's doc comment and found the row could never pass. The variant was emitted by the
  LocalSystem uninstall path from `1507c36` (2026-04-30), which relayed the uninstall to a user-session
  launcher and answered 503 when it could not reach one. Phase 4 (#108, 2026-05-25) replaced that relay with
  the `uninstall-pending` marker + operation-server sequence, which needs no user session and cannot time out
  waiting for one — so the producer was removed with it, while the variant, its doc and its `SettingsModal`
  message stayed behind, promising an error the server had no way to send. **The doc was stale, not the
  code**, and the git history says so rather than us inferring it. Removed rather than marked reserved:
  there is no handoff left to time out. `handoff-no-target` is untouched — its doc already says it is
  reserved, which is accurate. The stale paragraph in `isLikelyLocalSystem`, which still described the
  removed WTS handoff and its fall-through, is corrected too; it was part of what made the variant look live.
- **`openBrowser.ts` names every binary by absolute path** (todo item 115). All three platform branches
  spawned a bare name — `cmd.exe`, `xdg-open`, `open` — so each resolved off the process `PATH`, which
  Local-Dependencies-Only forbids. This was the last URL-opener in the repo doing so: the Rust half of the
  same application had already decided the other way and says why in its own comments
  (`common/src/tray.rs` opens through `/usr/bin/xdg-open`, "absolute path on purpose"), so the two halves
  disagreed about the same binary. Windows now uses the literal `C:\Windows\System32\cmd.exe` — the string
  `launcher/src/elevated_runner.rs` already uses, and deliberately not `%SystemRoot%`, since an env var is
  a forbidden resolution path under the same rule. Linux and macOS go through `resolveSystemTool`, the
  TypeScript twin of the launcher's `linux_service::tool_dir`: probe `/usr/bin`, then `/bin`, fall back to
  `/usr/bin` — so a missing tool fails with ENOENT on a known path instead of quietly finding something
  else on `PATH`. The resolved path is now logged rather than a generic "via xdg-open". 4 tests.

## [0.1.30-beta.115] - 2026-09-09

### Fixed

- **An in-app update left `control\apply-update-pending` behind in local mode, and the NEXT graceful
  stop-exit then left the tray running.** MEASURED 2026-09-09 by qa-harness Arc 3 (beta.103 → beta.114 on a
  fresh Windows guest): `UpdateService.applyUpdate` writes the marker so the *old* launcher's exit-time reap
  leaves the tray alone during the hand-off; in service mode the post-stop bat deletes it afterwards, but in
  local mode nothing did. It survived the swap, and a plain **stop server & exit** on the updated app then
  exited launcher and node and left the tray — `launcher.log`: *terminal exit with update/uninstall handoff
  pending; leaving tray for relaunch*, on an exit that was no hand-off at all. That is the §27 orphan the reap
  exists to prevent, one update later and on every graceful exit after it. The launcher that comes up after
  the swap now **consumes the marker at startup** (`supervisor::run`, beside the `.restart` cleanup — by then
  every reader has had it: the old launcher's reap ran at its exit, the operation server chose its page when
  spawned, the bat has fired), the marker's path has one definition on the launcher side
  (`supervisor::apply_update_pending_marker`, used by the reap too), and `UpdateService` removes both hand-off
  markers (`apply-update-pending`, `suppress-browser-open`) when the operation-server cannot be spawned, so an
  aborted apply leaves nothing armed. Two launcher unit tests.

### Changed

- **A beta build defaults its update channel to `beta`; a release build to `stable`.** MEASURED 2026-09-09
  (qa-harness Arc 3): the MSI install hook's skeleton `config.json` and the backend's `APP_CONFIG_DEFAULTS`
  both said `stable` for every build, so a fresh beta.103 install asked the feed for `releases.stable.json`
  and sat at `status: 'error' — Network error: Http error: http status: 404` until the Updates radio was
  flipped — a beta user saw no beta updates by default. `defaultChannelForVersion` (src/common) and its Rust
  twin `default_channel_for_version` (launcher hooks) derive the channel from the build's own version (`-beta`
  prereleases → `beta`; `-rc`/`-alpha` and releases → `stable`); the install hook now reads the version Velopack
  hands `--veloapp-install` and writes the matching skeleton, and `Config` substitutes the build's channel for
  a `config.json` that does not name one. **New installs only** (user decision): a written `stable` cannot be
  told apart from a user's choice, so existing configs are not migrated — flip the radio. README's config
  table says so; `APP_CONFIG_DEFAULTS.channel` stays `stable` as the schema default. 8 + 5 tests.
- **Smoke doc:** the update-from build is **beta.103** (the first Program Files MSI — every earlier vpk MSI
  installed to the drive root, #610); row 6.8 says what actually happens across the swap (the old launcher's
  reap is gated off by the marker, Velopack ends the old tray with everything under `current\`, the new
  launcher re-spawns one — "exactly one after settling" is the claim, not pid persistence) and records that
  Add/Remove Programs keeps the MSI's original version beside Velopack's entry after an in-app update, which is
  expected; rows 6.1/6.8 carry their `(automated: qa-harness Arc 3)` markers.

## [0.1.30-beta.114] - 2026-09-08

### Fixed

- **Installing the service on a shifted port stranded the browser on the dying local instance.** MEASURED
  2026-09-07 (qa-harness Arc 1b row 4.3): the service could not bind 8000 because the exiting local
  instance still held it, so it took 8001. The install poll in `SettingsModal` is **same-origin** — it
  keeps asking the port the browser is already on — and its success gate required `servedByService`, which
  is `process.env['WS_SCRCPY_SERVICE'] === '1'` and therefore only ever true *inside the service process*.
  When the service moves to a different port the browser never talks to it, so the signal that would say
  "follow me" can never arrive: the `navigate` branch, written precisely for "a different bound port", was
  unreachable in exactly the case it exists for. The poll ran to its cap and timed out, leaving the user on
  an instance that then exited, showing a Service section that still read "not installed — install?" beside
  a card saying the app is running as a service.

  The exiting local instance can answer both halves of the question, so it is now asked: `readDiskConfig`
  reports `diskWebPort` from config.json, and `status` comes from an `sc.exe`/`systemctl` query about the
  **service**, not about the answering process. `classifyInstallPoll` now navigates when a port shift is
  known and the service has been seen running, whoever is answering — and still navigates once the origin
  dies, because the last-known disk port is remembered across ticks (the tick after the local instance
  exits carries no body). Guards kept: no navigation before the service has ever been seen running, and
  none when the disk port equals the port the browser is already on.

  Worth recording why this survived its own tests: the existing unit test asserted `servedByService: true`
  together with a *different* `diskWebPort` — a state the system cannot produce, since a service answering
  the browser means the browser is already on the service's port. The test encoded an impossible world, so
  it passed while the real path never ran.

## [0.1.30-beta.113] - 2026-09-08

### Fixed

- **In service mode the launcher spawned a new tray process every 10 seconds, forever.** The
  tray-supervisor runs as LocalSystem in session 0 and asks `is_tray_running_in_session()` whether the
  user session already has a tray before spawning one. That check used
  `WTSEnumerateProcessesExW(WTS_CURRENT_SERVER_HANDLE, level 0, WTS_ANY_SESSION, …)`, which — **measured
  on a Windows 11 guest from a session-0 context, 2026-09-07** — returns `ok=true` with 102 entries,
  **every one of them session 0**, not a single session-1 process. So the check answered "no tray in
  session 1" for as long as the service ran: `ensure_tray_in_active_session` never returned
  `AlreadyRunning`, and the supervisor spawned a fresh tray on every `TRAY_POLL_INTERVAL_SECS` tick. The
  tray's per-session single-instance mutex meant each new process exited immediately, so nothing
  duplicated on screen and the loop stayed invisible — it was found only because qa-harness row 3.4 could
  not get a stable tray icon out of the shell (`launcher.log` showed `tray-supervisor: spawned tray in
  session 1` at 10-second intervals with one tray alive and unchanged for 20 minutes).

  The check now takes a Toolhelp32 snapshot and maps each pid through `ProcessIdToSessionId`. Verified on
  the same guest from session 0: 152 processes, **99 in session 0 and 53 in session 1**, finding
  `ws-scrcpy-web-tray.exe` (pid 9800, session 1) — the exact process the WTS call could not see. The
  session-scoped matching rule is split into a pure `tray_present_in()` with unit tests (a tray in
  *another* session must still count as absent, or a user session would be left trayless).

## [0.1.30-beta.112] - 2026-09-07

### Fixed

- **The Windows tray's "Exit" works again.** The tray helper POSTs `/api/server/shutdown` cookielessly —
  it is a process, not a browser — and the per-instance token gate has answered it `403 {"reason":"missing
  or invalid token"}` since that gate shipped, so clicking Exit → Yes killed only the tray icon (the
  launcher's supervisor put it back within ten seconds) and left the server running. In service mode that
  Exit is the only stop affordance the product has. The endpoint is now exempt from the token gate and
  from AuthGate, and `ServerShutdownApi` authorizes callers itself: **on loopback it is allowed** — the
  operator's own machine, an explicit decision whose trade is that any local process can stop the server,
  including a system-scope service — while an **off-box caller is treated exactly as before**, needing the
  instance token (403 without it) and, in locked mode, a signed-in session (401). `requireAdmin` still runs
  last, so a signed-in non-admin cannot stop the server from anywhere. A unit test had encoded the broken
  behavior as correct (`requiresToken('POST', '/api/server/shutdown') === true`); it now pins the fix.
  New smoke row **15.6**. All five paths measured against a real server, open and locked.

## [0.1.30-beta.111] - 2026-09-06

### Added

- **Linux system tray.** The launcher shows a StatusNotifierItem icon on desktops with a StatusNotifier
  host (KDE Plasma; GNOME with the AppIndicator extension): mode-aware tooltip, left-click / **Open
  ws-scrcpy-web**, and **Exit… → stop the server and quit**, which stops the server cleanly. Pure Rust
  (`ksni`), a thread inside the launcher for local and user-scope-service runs — nothing to supervise,
  no second binary in the AppImage. Where there is no host (stock GNOME, Fedora Workstation) it stands
  down silently with one line in `launcher.log`, and Settings → Server remains the exit path. System-scope
  services never show one. README's "Windows only" qualifiers are gone.

### Changed

- **A stop request on Linux sends Node SIGTERM before killing it.** Ctrl+C and the tray exit now run the
  same graceful teardown as the Settings button (adb kill-server, service release, SQLite backup);
  the supervisor kills only after 10 s.
- The dead Linux tray-autostart writer in `SystemdClient` is gone (no Linux tray binary will ever exist);
  uninstall still removes the `.desktop` file older installs wrote.

## [0.1.30-beta.110] - 2026-09-06

### Changed

- **The bookmark reminder is a card, not a dialog.** "bookmark this URL" (on a port the browser has
  not acknowledged) and the service instance's first-load notice ("running as a service…") were two
  `<dialog>`s opened with `showModal()`: every click on the page went to them until they were
  dismissed, and both came back on every page load until a checkbox had been ticked — the service
  one ignored the global dismissal entirely and carried no class anything could target. Both are now
  one in-flow card at the top of the page (`BookmarkReminder`): the app stays usable beneath it,
  **got it** acknowledges the current port in one click, **never again** keeps its confirmation and
  persists the global dismissal, **×** hides it for this page view. The service wording also records
  `serviceFirstRunSeen`, and a user who has already said "never again" never sees it. Smoke rows 13.1
  and 4.5 reworded; found by qa-harness Arc 1b (finding 2, smoke row 12.2). `PortChangeModal` and
  `ServiceFirstRunModal` are gone.

## [0.1.30-beta.109] - 2026-09-06

### Fixed

- **Port hand-offs no longer send off-box browsers to their own `localhost`.** A service install
  (shifting to the service's port), a service uninstall (discovering the fresh local instance), a
  web-port save and the first-run "install as a service" path all navigated to a literal
  `http://localhost:<port>/`, which is only right for a browser on the serving machine — a LAN
  client, a hostname, a reverse proxy or a container runner lost the app. They now keep the origin
  the browser is already on and change only the port (`sameOriginUrl`); `PATCH /api/config` returns
  `redirectPort` instead of a server-built `redirectTo` URL, since the server cannot know the
  client's host. The "this app lives at:" links in the welcome, bookmark and service-first-run
  reminders show the browser's own address for the same reason. Found by qa-harness Arc 1b
  (smoke rows 4.3 / 12.2).

## [0.1.30-beta.108] - 2026-09-06

### Added

- **Six more smoke rows are automated — the register's "automatable, no spec yet" set is empty.**
  4.5 (`confirm-dialogs.spec.ts`, fast: the revoke and service-install confirms carry the shared
  `modal-button` class and resolve to one computed style — outline in the text color, transparent
  ground — identical across dialogs); 20.6, 20.11 and 20.12 (`container-lifecycle.spec.ts`,
  `@docker-host`: "stop server & exit" from inside a container exits 0 and stays exited, `docker stop`
  returns inside the 10 s grace with exit 0 and the adb-teardown line on the volume's log, and `docker
  rm` + a second `compose up` on the same volume keeps the store, the hydrated dependencies and the
  log without a second hydrate or a prompt); 20.8 (`container-publish.spec.ts`, `@docker-host`:
  `:beta` on Docker Hub carries the newest `0.1.30-beta.N` tag's digest, pulls, and the pulled image's
  RepoDigests agree); 20.10 (`device/container-connect.spec.ts`, device tier: the subject is the
  container and a wireless connect lists the device — authored without a run, the emulator being
  qa-harness-only). New spec-owned stack `tests/docker/compose.lifecycle.yml` on port 8132 with no
  restart policy, and `support/dockerStack.ts` gains stop / inspect / recreate-keeping-volume /
  read-off-the-volume / pull helpers. The coverage register moves to **58 of 140 = 41 %** (59 % after
  P4); `smoke-test.md` rows 4.5, 12.1, 20.6, 20.8, 20.10, 20.11 and 20.12 carry the automated markers.
  Found on the way: `ResetConfirmModal`'s buttons use `settings-btn`, not the shared `modal-button` —
  recorded as a finding, not fixed here.

### Changed

- **The "reset prompts" confirm dialog uses the shared confirm-dialog button style.** Its buttons were
  the Settings-row family (`settings-btn`, with an accent-blue outline on "confirm reset" chosen to read
  as non-destructive); every other confirm dialog — revoke, service install/uninstall, shell close —
  uses `modal-button`, the text-color outline on a transparent ground that smoke row 4.5 describes.
  Uniformity won (todo item 111, user decision): both buttons are `modal-button` now, the dialog is
  asserted by `confirm-dialogs.spec.ts` beside the others, and the danger red stays reserved for the
  uninstall modal.
- **Docs: the container is now a documented deployment path, end to end.** README's deployment-paths
  table and Downloads list gain the Docker image beside the MSI and the AppImage, and the Docker
  section gains *Serving the container over HTTPS* — the reverse-proxy recipe (Caddy in two lines,
  nginx with the headers spelled out) and the three rules behind it: `allowedHosts` lists the name,
  `Host` is forwarded unchanged, WebSocket upgrades pass. TECHNICAL_GUIDE gains **§26 Container Image
  (Docker)**: what ships and when (tag-push trigger, Scout gate, channel-tag rule), the two-stage
  digest-pinned image and why it is trixie, the `tini -g` → entrypoint → `start.sh` → node process
  model, the `/data` volume contract, docker awareness, networking, verification, key files — the
  design's §16 amendments included. RELEASING.md's runbook now names `docker-publish.yml` in the
  watch step, adds an image-verification step (the channel tag's digest must equal the immutable
  tag's), and extends the rollback rule to tags: never delete, move the channel or retag. Closes the
  SP5 documentation item (todo 3); no App-vs-Server placement decision remained — the stop button has
  lived in Settings → Server since the June redesign.
- **Intel-Mac (`darwin x64`) node-pty prebuilts are closed as won't-fix**, by decision rather than by
  omission. TECHNICAL_GUIDE §18.2 now says so beside the existing explanation (Apple-silicon-only
  runners; Intel Macs no longer sold since 2023). Nothing changes for users: an Intel Mac runs the app
  with the shell modal reporting `no-prebuilt-for-abi-…`, exactly as before.

## [0.1.30-beta.107] - 2026-09-06

### Fixed

### Fixed

- **The server now has an explicit open-files budget, and the scan can no longer spend it.** On Linux
  the process ran on whatever `RLIMIT_NOFILE` it inherited — systemd's 1024-soft default as a service,
  the shell's `ulimit -n` (also 1024) on a desktop launch — and that budget was shared by the HTTP
  listener, every browser WebSocket, adb's sockets, the SQLite store, the log and a subnet scan whose
  `scanConcurrency` accepted any number at all. The budget is now written down in one place
  (`src/server/fdBudget.ts`, with the arithmetic: a worst case of 768 descriptors against a limit of
  4096): the systemd unit carries `LimitNOFILE=4096` in both scopes, the Linux launcher raises its own
  soft limit to the same number before spawning Node so a desktop run inherits it, and
  `scanConcurrency` is capped at 512 wherever it is set, with a log line when it is brought down. The
  Rust constant is pinned to the TypeScript one by a test that reads the source, so the two cannot
  drift. Windows has no per-process descriptor limit and is unchanged; so is the container, whose
  engine default is 1048576.
- **`config.json`'s four `scan*` keys did nothing.** `scanConcurrency`, `scanTcpTimeoutMs`,
  `scanAdbConnectTimeoutMs` and `scanProgressInterval` were documented as `config.json` keys, parsed
  from the file, and then never consulted — only the env var and the per-user store were. They are now
  read in the documented order: env var, then the store, then the file, then the default.

## [0.1.30-beta.106] - 2026-09-06

### Fixed

- **The sibling port-shift guard now works with users configured.** beta.104 stopped an elevated second
  instance (smoke row 3.7, case b) from writing its auto-shifted port into the shared `config.json` by
  asking the busy port `GET /api/config` and recognizing a ws-scrcpy-web answer — but in locked mode
  `AuthGate` answers that probe 401, the guard read "not a sibling", and the shift was persisted exactly
  as before; the entry said so. The guard now also asks `GET /api/whoami`, which is exempt from both the
  instance token and `AuthGate` and answers `app: "ws-scrcpy-web"` to a caller on this machine, so the
  identification comes through with no session. The two probes are sent together and either one is
  enough; the config probe stays so a sibling running an older build — during an update, the process
  holding the port is exactly that — is still recognized. Nothing else changes: another program holding
  the port persists the shift, and so does the service instance.
- **`/api/whoami` is loopback-only and names the product.** It had no consumer since the service-install
  port sweep was replaced by mtime discovery, and answered `pid` / `installMode` / `version` to any
  browser holding the token. It now adds `app: "ws-scrcpy-web"` — the positive identification the
  guard keys on, which three generic fields could not provide — and refuses any caller that is not on
  loopback with a 403 that carries nothing. Being ungated is why it is loopback-only; the LAN learns
  nothing from it, not even the version. The `isLoopback` check moved out of `EmbedRequestApi` into
  `security/loopback.ts` so both surfaces use the same one.

## [0.1.30-beta.105] - 2026-09-06

### Fixed

- **The first-run dependency install no longer freezes the server.** While it installed Node.js and adb
  the server extracted and copied them on its only thread — `inflateRawSync` for every ZIP entry
  (node.exe alone is ~90 MB uncompressed) and a synchronous file-by-file copy of the ~2,500-file Node
  tree into place — so every request in flight waited behind it: a page load, a settings read, a live
  device stream. Measured at a 4-second `GET /api/config` on a fast NVMe box, and past 10 seconds on a
  loaded CI runner, where it was the whole of the auth suite's "flaky" row 18.11: the page reloaded
  into open mode, asked for `/api/settings`, and the answer arrived after the assertion's 10-second
  budget. Both runs the item blamed were re-read from their traces — the other failure (18.1) was a
  test that had not yet learned the new `needsLockdown` field, and 18.11's failure was reproduced only
  by re-running at the same commit, never by a code change. The inflate now goes through zlib's async
  API (the libuv threadpool) and the copy through `fs.promises` step by step, so the event loop turns
  between files; two tests pin each. Nothing about what gets installed, where, or the rollback on a
  failed copy changes. `tests/e2e/auth.spec.ts` is untouched: its wait was right, the server was wrong.
- **CI never ran the linter.** `build-and-test` ran `tsc`, the unit tests, the Rust gates, the build and
  both Playwright tiers, but never `npm run lint` — so biome was enforced only by whoever remembered to
  run it locally, and the recent fix that brought `webpack/**` into the linted set held by that same
  convention. `build-and-test` now runs `npm run lint` immediately after `npm ci`, ahead of the slower
  gates, so a style-only failure costs seconds rather than a full build. `npm run lint` is `biome check`,
  which covers formatting as well, and biome is a lockfile-pinned devDependency, so a biome release
  cannot turn the step red on its own. The step is not repeated in `macos-node-checks`: lint findings do
  not vary by platform.
- **`biome.json` pointed at the schema for a biome it no longer runs.** The `$schema` URL still named
  2.4.12 while the pinned CLI is 2.5.11, so biome reported a version mismatch on every run and editors
  validated the config against the wrong schema. Now 2.5.11.

## [0.1.30-beta.104] - 2026-09-06

### Fixed

- **A web-port change no longer opens a second browser tab while first run is incomplete.** Under the
  native launcher, the supervisor's first spawn is now the only thing that opens a tab; a supervisor
  RESTART (port change, crash) opens none, whatever `firstRunComplete` says. Before, a port change made
  while the WelcomeModal's "don't show again" box had never been ticked — the state every fresh install
  is in — popped a second tab next to the one the page redirects. Measured by qa-harness Arc 1a
  (2026-09-06): 2 tabs after 8000→8010 with the flag false, exactly 1 with it true. The launcher now
  marks its spawns with `WS_SCRCPY_LAUNCHER=1`; `npm start`, the `start.sh` / `start.cmd` scripts and a
  hand-run dist carry no such mark and keep the first-run open. (smoke row 1.8)
- **An auto-shifted port is no longer persisted when a sibling instance of the app holds the configured
  one.** An elevated second instance ("Run as administrator", smoke row 3.7 case b) found 8000 busy,
  shifted to 8001 and wrote that into the shared `config.json` while the user-level server kept serving
  8000 — so the next launch read a port nothing served. The resolver now asks the busy port
  `GET /api/config` (the launcher's own token-exempt probe); when a ws-scrcpy-web answers, this instance
  binds the shifted port for its own lifetime and leaves the file and its in-memory `webPort` alone.
  Another program holding the port still persists the shift, as before, and so does the **service**
  instance (`WS_SCRCPY_SERVICE=1`): on the Windows service-install handoff the port it finds busy is the
  local node it is replacing, and the tray and the install poll read the service's port from
  `config.json`. Known limit: with users configured, the probe is answered 401 and the guard is inert.

### Changed

- **Smoke row 1.10 now describes what a fresh install does: no one-time UAC.** The row, and the
  comments in `install_acl.rs` and `main.rs`, said the MSI strips the install hook's ACL grant so the
  first launch has to elevate `icacls` once. It does not: the shipped MSI has no permission table, the
  hook's `Authenticated Users:(OI)(CI)(M)` grant survives, `ensure_writable` early-returns, and zero
  prompts fire on first launch or relaunch (measured on three clean guests with UAC on). The launch-time
  grant stays as a fallback for installs that predate the hook or a future MSI that resets DACLs.

## [0.1.30-beta.103] - 2026-09-05

### Fixed

- **The MSI installs to `C:\Program Files\WsScrcpyWeb` again — it had silently regressed to the drive
  root `C:\ws-scrcpy-web`.** `vpk`'s `--msi` artifact defaults `INSTALLFOLDER` to `[TARGETDIR]\<packTitle>`,
  i.e. the **drive root**, in every vpk version (verified against 0.0.1589, 1.0.1, 1.1.1, 1.2.0);
  `--instLocation PerMachine` only sets the install **scope** (all-users, elevated), never the directory.
  The Program-Files install this project shipped for weeks came from the Velopack **Setup.exe**
  bootstrapper (it resolves `ProgramFilesX64` at runtime), and dropping Setup.exe for an MSI-only Windows
  artifact (v0.1.22) silently left the raw MSI's drive-root default as the shipped behavior. Nothing
  tested the *actual* install location, so it went unnoticed until a from-scratch install was measured.
  A new release step (`scripts/msi-default-programfiles.ps1`) reparents `INSTALLFOLDER` under
  `ProgramFiles64Folder` after `vpk pack` (before signing), so the shipped MSI installs to
  `C:\Program Files\WsScrcpyWeb` by default in **every** mode — double-click and silent (`/qn`) alike —
  and the script self-verifies and fails the release if the reparent does not take. Velopack's
  `VELOPACK_INSTALLDIR` property still overrides the location for anyone who needs a custom directory.
  This also restores the install-root ACL / one-time-UAC grant behavior that the two-root design
  (`C:\Program Files\WsScrcpyWeb` binaries + `C:\ProgramData\WsScrcpyWeb` writable state) was built
  around. **Existing drive-root installs must be uninstalled and reinstalled** — Velopack cannot migrate
  an install across locations. Verified 2026-09-05: a patched MSI installs `/qn` to
  `C:\Program Files\WsScrcpyWeb` (ARP `InstallLocation` correct) where the unpatched MSI lands at
  `C:\ws-scrcpy-web`.

### Changed

- **The docs describe the security model the code actually has.** The README still said the app has no
  login, listed three defenses with no framing layer, never mentioned `frameAncestors`, and documented
  the iframe protocol without saying cross-origin framing is refused by default — follow it as written
  and you got "localhost refused to connect". `SECURITY.md` and the technical guide now also state
  plainly what open mode is: the LAN is trusted, the per-instance token is handed to anything that can
  fetch a page so it is not an authenticator, and enabling login is what makes a boundary. No behavior
  changed; the documentation was describing an older app.

## [0.1.30-beta.102] - 2026-09-04

### Fixed

- **A build no longer leaves last build's chunks behind.** `dist/` was never cleared, so webpack chunks
  from earlier builds survived whenever a chunk id changed — a stale `767.bundle.js` sitting beside the
  live `181.bundle.js`, carrying the *old* code. That makes "did my change land?" answerable
  incorrectly in both directions: grepping `dist/` for a new string can miss, and grepping for an old
  one can hit. A build now clears `dist/` first; on this tree that removed 28 orphaned files.
- **`npm start` stages the node-pty seed again.** The repo sets `ignore-scripts=true` in `.npmrc`,
  deliberately, so that installing never triggers node-gyp — but that also disables npm's `pre`/`post`
  lifecycle hooks for *every* script. A `prestart` hook meant to run `stage-seed` therefore never ran,
  which is why a fresh checkout could start with no seed and report node-pty missing on every boot. The
  step is chained explicitly now, and the consequence is written down next to the setting that causes it.
- **The theme-embed listener no longer accepts messages from any origin.** It installs before
  `/api/config` answers, so it defaulted to `'*'` and any site framing the app could push it a theme.
  It now starts at same-origin and widens to the deployment's configured `frameAncestors` — the same
  list the CSP header already advertises — once the config arrives.

### Changed

- **`webpack/` is actually linted.** `biome.json` has listed it for a long time, but the lint and format
  scripts passed explicit paths, and an explicit path overrides the config — so the directory was
  configured for linting and never checked, locally or in CI. The scripts now honor the config, and the
  findings that surfaced in those three files are fixed.

### Removed

- **`HostTracker`'s `error` event.** Nothing ever listened for it. The server sends that message from
  exactly one place — "unsupported message", when the client sends something the host tracker does not
  understand — which is a protocol fault with nothing a user could act on. Before beta.81 emitting it
  threw, and after the guard it was a silent no-op; either way the event map advertised a listener that
  did not exist. The condition is still logged.

## [0.1.30-beta.101] - 2026-09-04

### Fixed

- **Logging out now ends the streams that login opened.** Deleting a session refused the *next* connection, but
  did nothing to the WebSockets the page already had open — so a stream begun before logout carried on after it,
  and the security boundary behaved differently from the way the UI describes it. Sockets are tracked against
  the session that authorized them and closed when it ends. Another browser's session is unaffected, and a
  session-less install has nothing to revoke.
- **The "secure the admin account" prompt now agrees with the server about when it applies.** The client showed
  it whenever login was disabled; the server takes that branch only while no enabled admin has a password. With
  login off and the admin still passworded the two disagreed, so the app offered "Secure & add user", the server
  performed an ordinary create, and the app announced "Login is now required" into an install that was still
  wide open. The server now reports the fact and the client reads it.

## [0.1.30-beta.100] - 2026-09-04

### Fixed

- **A non-admin no longer sees a Dependencies panel that cannot load.** The panel rendered for every role while
  its API answered 403, so a user-role account got the panel with "Failed to load dependencies" in it — an
  authorization boundary showing up as an error message. It is gated on the same role the server enforces now.
  Installs with login disabled are unaffected.
- **Install and uninstall are no longer offered, or accepted, inside a container.** "Install for all users" runs
  pkexec, relocates the app to /opt and re-execs; "uninstall" tears down a service and an install that do not
  exist there. Both rows are hidden in container mode, and — more to the point — both endpoints refuse with a
  409 naming the container and pointing at `docker rm`, so posting the route directly no longer starts either.
- **Retrying a dependency install says why nothing happened.** A dependency whose latest version could not be
  determined is skipped rather than installed, deliberately, so an offline first run does not thrash. But the
  reply reported that skip as a plain failure with an empty error map, for an install that was never attempted
  and which the first-run banner's own poll completed moments later.
- **Removed a dead unauthenticated exemption.** `/login-assets/` was allow-listed past the auth gate; nothing
  ever served that prefix and there is no `/login` route, so it was a hole reserved for a directory that did not
  exist.

## [0.1.30-beta.99] - 2026-09-04

### Fixed

- **Naming a device now survives disconnecting and scanning for it again.** The device row keys labels on the
  device's own serial, while a network scan identifies a hit by the address it probed — and the only thing
  joining the two was a MAC alias written solely when a label happened to be supplied at connect time. So the
  round trip a user is most likely to take (name a device from the list, disconnect it, scan) came back
  unnamed, because the label was filed under a key the scan never asked for. A hit's label is now resolved
  through the real serial of the device last observed at that address, using a record the app already kept.
- **A device connected by hostname is no longer offered as a fresh scan hit.** `adb devices` reports whatever
  string it was connected with, so a device reached as `qa-android:5555` never matched a hit at `<ip>:5555`
  and appeared as connected and undiscovered at the same time. Both forms are now compared.
- **A scan card shows what the app remembers about a device.** The remembered model was added only by the mDNS
  REST route, which no client calls; the scan UI takes the WebSocket path and saw nothing, so a device that
  answered the probe without a banner rendered a blank top line even when the app knew exactly what it was.

## [0.1.30-beta.98] - 2026-09-04

### Fixed

- **A stream that arrives but never decodes now says so.** A session could carry megabytes of video that
  the browser never decoded, and nothing reported it: `VideoDecoder.configure` never ran, and because the
  decode watchdog was armed only *after* configure, the one mechanism meant to catch a mute stream never
  started. The user saw a `Connected:` line, then silence, then a black rectangle. The watchdog is armed at
  session start now, and distinguishes the two failures — a decoder that was configured and stays mute
  (which points at codec support) from one that was never configured at all (which does not). Separately,
  the config parser's four silent give-up paths now name what they rejected and why, including the packet
  length and its first bytes. The underlying trigger — why the config packet is not applied on some
  sessions — is still unknown; this is what makes the next occurrence diagnosable instead of invisible.

## [0.1.30-beta.97] - 2026-09-04

### Fixed

- **On an insecure origin the app now says why it cannot stream.** The browser exposes WebCodecs only
  in a secure context, so at `http://<lan-ip>:8000` — the documented way to reach the Docker image —
  no player registers, and the device card rendered no connect link, the config modal's connect button
  did nothing, and its video inputs were never filled. Nothing anywhere said why. The card now carries
  a notice naming the cause and both remedies (open the loopback URL on the serving machine, or serve
  the app over HTTPS), the config modal reports the same in its status line, and the README states the
  secure context as a requirement rather than a Docker footnote. The underlying chain is unchanged —
  the browser genuinely withholds the decoder, and Chromium's
  `--unsafely-treat-insecure-origin-as-secure` was measured not to restore it.

## [0.1.30-beta.96] - 2026-09-04

### Fixed

- **The container writes a server log again — and `DATA_ROOT` now means one thing everywhere.** The
  log file, the dependencies tree and the restart marker keyed on `DEPS_PATH` while `config.json` and
  the SQLite store keyed on `DATA_ROOT`, and the two only agreed because the Rust launcher happens to
  set both. In Docker they did not: `start.sh` exported `DEPS_PATH=/app/dependencies`, so the log path
  resolved to `/app/logs` — root-owned, with the app running as uid 1000 — and every write silently
  no-opped, leaving the shipped image with no server log at all. `DATA_ROOT` is now honored on every
  platform including Windows, the dependencies default derives from it, the log path prefers it (still
  falling back to `dirname(DEPS_PATH)`, so an installed desktop app's log does not move), `start.sh`
  respects an inherited `DEPS_PATH` instead of clobbering it, and the restart marker is keyed on the
  same root at both ends — it used to be written where the launcher never looked, and restart worked
  only because it also keys on exit code 75.

## [0.1.30-beta.95] - 2026-09-04

### Fixed

- **Clearing "enable audio" no longer stops the stream from starting.** On the reverse tunnel — the
  path the app prefers — the server waited for three TCP connections from scrcpy-server regardless of
  the audio setting. With `audio=false` scrcpy-server skips the audio connect, so only two arrived and
  the WebSocket closed with `4005 Timeout waiting for 3 TCP connections (got 2)`: a documented setting
  made the stream fail to start. The socket count is derived from the audio option now, and the
  synthetic `AUDIO_DISABLED` status socket is spliced into slot 1 so the positional
  `[video, audio, control]` triple holds either way. Both tunnel paths share one sentinel factory.
- **`POST /api/devices/disconnect` is idempotent.** Disconnecting an address that was not connected
  asks for a state that is already true, but adb prints "no such device" and the route mapped that to
  500 — callers could not tell a real failure from a cleanup step running twice. It answers
  `200 {success: true, message: 'not connected'}` now, mirroring how connect treats "already
  connected"; a genuine adb failure still answers 500.
- **An unknown `/api/*` path 404s whatever the `Accept` header says.** The SPA fallback keyed on
  `Accept: text/html` plus an extensionless path, and an unknown API path is extensionless — so a
  JSON caller got its 404 while a browser address bar got 200 and the application shell, making a
  mistyped route look like a working page.
- **Every response carries the security headers, not just the static ones.** `X-Content-Type-Options`
  and `X-Frame-Options` were absent from API JSON responses and from the request gate's own 403,
  because only the paths routed through the shared helper ever set them. They are applied once at the
  request-handler choke point now.

### Changed

- **A missing node-pty seed is logged at WARN, not ERROR.** A checkout that has not run
  `npm run stage-seed` legitimately has no seed, and the app already reports that as a capability
  (`/api/capabilities` answers `shellReason: 'no-seed-package'`) rather than a fault. Logging it as an
  error forced the "logs clean" smoke row to carry a permanent allow-list exception for a non-error;
  that allow-list is empty again.

## [0.1.30-beta.94] - 2026-09-04

### Fixed

- **The Docker image no longer ships the dev toolchain or the base image's npm.** The runtime stage
  now installs its production tree from the lockfile (`npm ci --omit=dev --ignore-scripts`) instead of
  copying the build stage's pruned `node_modules`, because that prune had never taken effect: beta.91's
  image carried Playwright, vitest, webpack, swc, biome and TypeScript 7's native compiler — 372 MB —
  and the compiler's Go standard library is where the Docker Scout gate's one critical CVE lived. The
  base image's bundled npm, npx, corepack and yarn are removed in the same layer; the app runs
  `node dist/index.js` and never invokes any of them, and npm's own `tar`, `brace-expansion` and
  `ip-address` were the gate's other four highs. Dependabot gains a `docker` ecosystem so the base
  image's digest pin moves on its own.

## [0.1.30-beta.93] - 2026-09-04

### Added

- **The automation coverage register is complete: every smoke row, one line each.**
  `docs/smoke-tests/automation-coverage.md` now carries all **140** rows of `smoke-test.md`,
  each with the bucket it falls in and either the spec that covers it or the reason nothing
  does. The count is 140, not the 127 this work was planned against — that figure was correct
  for beta.82, and module 20's thirteen container rows landed after it. **52 rows are automated
  today: 29 fast, 7 container, 16 device — 37 %**, not the "~60 %" the E2E harness item
  estimated by counting partial rows as covered and assuming the Linux installer rows were
  reachable. 25 more belong to P4's Windows guest, and two rows split their halves between P4
  and the residual set. **Six rows are automatable with the tiers already built and have no
  spec yet** (4.5 fast; 20.6, 20.8, 20.11, 20.12 container; 20.10 device); they get their own
  bucket so the cheapest coverage left is not filed away as manual work. That leaves **55
  residual**: 48 Linux installer and desktop-integration rows, and 7 nothing reaches — USB, a
  vendor encoder the emulator has not got, an H.265 decode no browser in the Linux runner
  performs, a route the UI never calls, two container rows waiting on a product decision, and
  one whose subject no longer exists. Seven automated rows also carry a manual half, each
  stating both halves on its line. The register names the structural gap rather than rounding
  past it: the container is a *third* distribution channel, so testing it does not test the
  AppImage, and nothing builds a Linux desktop the way P1 builds a Windows one. It recommends
  a Linux desktop guest phase, explicitly out of scope here, as what would take those 48.

### Changed

- **Smoke target bumped to `v0.1.30-beta.92`.** One line in `smoke-test.md`, per that
  document's own rule; nothing else in it changed.

## [0.1.30-beta.92] - 2026-09-04

### Added

- **A Docker Scout gate in front of the image publish.** `docker-publish.yml` now builds the image
  into the runner's engine first and runs `docker scout cves` on it; a fixable critical or high CVE
  fails the workflow and nothing is pushed. Only fixable advisories count, because an unfixed one
  cannot be acted on and would hold every release hostage to upstream. The Docker Hub repository has
  Scout analysis enabled as well, so images that already shipped are re-evaluated as advisories land.
  Measured against beta.90's image before the gate was armed: 1 critical and 9 high fixable CVEs, so
  the next image publish fails until they are bumped — that is the gate working, not a regression.

## [0.1.30-beta.91] - 2026-09-03

### Added

- **The device tier: sixteen smoke rows automated against a real Android emulator** (`tests/e2e/device/`,
  P3 task 15). Connect and scan (7.1, 7.2, 7.4), streaming (8.1–8.6 for H.264 and the codecs the
  emulator encodes; 8.8 as a partial, since this emulator composes its keyguard instead of blanking
  it), the shell, file and device-action modals (9.1–9.3), and per-user labels with the negative
  (19.1–19.3). They run only under qa-harness, which brings the emulator onto the run network and
  hands the runner its address; a device spec whose emulator is absent fails with a named reason and
  never skips. Every row is judged on the device through the runner's own adb or the app's device
  routes, never on the UI's claim alone. 7.2's public-range refusal joins the fast tier untagged
  (44 → 45). The coverage register records the findings the rows surfaced without fixing them, three of
  them defects: on an insecure origin the app registers no player and says nothing, which is the
  Docker image's plain-HTTP LAN use (8.10); clearing "enable audio" stops the stream from starting
  on the reverse tunnel (8.13, red by name until fixed); and a session can deliver megabytes of video
  the browser never decodes while no watchdog reports it (8.14, intermittent, red by name when it
  happens); a label
  set on the device row never reaches that device's scan hits (19.4); the remembered model of 7.5
  lives on a route the UI does not call (7.6); and four smaller ones (7.7, 7.8, 8.11, 8.12).

### Changed

- **Rows 1.9 and 9.5 carry `@docker-host`.** They drive compose stacks of their own through the docker
  CLI, which the harness runner lacks by design; `playwright.docker.config.ts` filters the tag out when
  the harness owns the stack (`QA_EXTERNAL_STACK=1`). A partition by tag, not a skip: every harness run
  had reported the two as `spawnSync docker ENOENT`.

## [0.1.30-beta.90] - 2026-09-03

### Changed

- **The Docker image is `jchapz30/ws-scrcpy-web`.** Every tag since beta.86 failed to publish at Docker
  Hub login, and once the credentials were right the reason moved: Docker Hub has no `bilbospocketses`
  namespace (an organization there is a paid plan) and the account that exists, `jchapz30`, already owns
  a `ws-scrcpy-web` repository. The tag script, `qa-manifest.json`, the container's Settings copy
  (`update via \`docker pull jchapz30/ws-scrcpy-web:latest\`.`) and the SP4 design record the new name;
  `github.com/bilbospocketses/ws-scrcpy-web` is unchanged.

## [0.1.30-beta.89] - 2026-09-03

### Added

- **The QA suite bundle.** Every release now attaches `wssw-suite-<version>.tar.gz` (and its
  sha256): `tests/`, both Playwright configs, `qa-manifest.json`, `tsconfig.json`, `package.json`
  and `package-lock.json` — the Playwright suite as an artifact the qa-harness Linux runner
  mounts and runs against the published image, with no app source and no build output inside.
  `qa-manifest.json` declares the subject, the image, the three suites and the exact Playwright
  version the runner must carry; `scripts/build-suite-bundle.mjs` refuses to build if that
  version drifts from the lockfile, and CI extracts every bundle and typechecks the suite from
  inside the copy.

## [0.1.30-beta.88] - 2026-09-03

### Added

- **The server surface, dependencies and lifecycle rows are covered end to end (`npm run test:e2e`, 36 → 44 specs; `npm run test:e2e:docker`, 5 → 7).** Smoke rows 10.1, 10.3–10.6, 12.1, 12.4 and 9.4: the service-status API's shape; a clean stop leaving the teardown lines and no error lines in the server's own log; a restart rotating the per-instance token so the open tab must reload and a cookie-less caller is refused; a missing asset and an unknown API route answering 404 while a deep route still falls back to the shell, every static response carrying the security headers; `allowedHosts` serving the listed host and refusing an unlisted one; "stop server & exit" through its confirmation to a clean exit 0 with no restart requested; the data-root override honored; and the Dependencies panel's table, check-for-updates and admin gate. Anything that stops or restarts a server runs on one the spec owns. Two rows need a host the fast tier cannot be and run in the container tier on their own compose stacks under `tests/docker/`: the first-run bootstrap banner (1.9), booted with no working resolver and recovered by Retry, and the shell-unavailable reason (9.5) on an image built without the node-pty prebuilt. Smoke module 20, the Docker path, is written up in `docs/smoke-tests/smoke-test.md`, and the coverage register records eight findings the rows surfaced without fixing them — among them that the server's log and dependencies folder follow `DEPS_PATH` rather than `DATA_ROOT`, so in a container the log lives outside the volume.

### Fixed

- **adb was unusable inside the container image.** The entrypoint's step-down to the app user kept the root shim's `HOME=/root`; adb creates `$HOME/.android` on every invocation, `adb --version` included, and aborted with a core dump when it could not. The server's version probe swallowed the abort into "not installed", so every boot of the image showed the first-run banner naming adb as failed to download, the Dependencies panel listed it as not installed, and no device could have connected — while the container reported healthy, because the health probe only touches loopback. The app's `HOME` is now `/data/home` on the volume, owned by the app user on every boot (a volume created by an earlier image would otherwise keep the bug), which also keeps the adb key pair (the device-authorization identity) across `docker rm`. Found by automating the first-run banner row; the container tier now asserts every dependency, adb's real version included, is installed on a fresh volume.

- **The end-to-end suite's server no longer logs into the repository root.** The fast tier's server was started without `DEPS_PATH`, so its log file landed at `<repo>/ws-scrcpy-web.log` and, on Linux, its dependencies under `<repo>/dependencies`, outside the throwaway data root the suite exists to stay inside. Both configs now set it.

## [0.1.30-beta.87] - 2026-09-03

### Added

- **The opt-in login subsystem is covered end to end (`npm run test:e2e`, 24 → 36 specs).** Smoke module 18, all twelve rows, as one serial state machine: the fresh-install open mode; securing the admin account (one request renames user 1, sets its password, creates the first user and turns login on, and the client reloads to the inline sign-in page); signing in; the brute-force lockout, with identical responses for an unknown user and a wrong password and the correct password refused while locked; the admin unlock; role, disable, password-reset and delete from the Users modal with the last-admin guard; a regular user's admin requests refused by the server and the admin sections absent from its Settings; changing one's own password; logout deleting the session server-side; live WebSockets closed with 4401 without a session and served with one; the return to open mode; and a session surviving a server restart, proven on a server the spec starts and restarts itself. The e2e database is now wiped before every run, because securing the admin account is a one-way door no API call reopens. Each row is marked *(automated: …)* in `docs/smoke-tests/smoke-test.md`, and `docs/smoke-tests/automation-coverage.md` records the three findings the rows surfaced without fixing them.

## [0.1.30-beta.86] - 2026-09-03

### Added

- **Nine more smoke rows are automated (`npm run test:e2e`, 14 → 23 specs).** Accessibility and theming, rows 16.1–16.6: the theme toggle persists across a reload; the keyboard focus ring appears on Tab and not on a mouse click; reduced motion collapses transitions to near-instant; light mode resolves the danger/success tints to their light values rather than off-shade dark ones; `embed.html` declares a `lang` matching the app shell; and the first paint matches the OS color scheme with no flash of the wrong theme. The settings prompts, rows 13.1–13.3: the global bookmark dismissal disables the per-port one and persists; "reset all my settings" wipes theme, icon size, scan subnets and per-device settings without re-suppressing the per-port bookmark; and the Server section keeps its row order, its inline port save and an empty status line at rest. Each row is marked *(automated: …)* in `docs/smoke-tests/smoke-test.md` and kept there as the specification of what its spec is for.

### Fixed

- **The Docker Hub publish could never run.** The workflow listened for `release: published`, but the release is created by `release.yml` through `action-gh-release` with the default `GITHUB_TOKEN`, whose events never trigger other workflows — so no image was published for beta.84 or beta.85, and the Docker Hub repository does not exist yet. It now fires on the same `v*` tag push as `release.yml`, which auto-release pushes with an App token.

## [0.1.30-beta.85] - 2026-09-03

### Added

- **The end-to-end suite is now three tiers in one place, selected by tag.** Untagged specs stay the fast tier (`npm run test:e2e`, a bare `node dist/index.js`); `@docker` specs run against the built image via `npm run test:e2e:docker` and a new `playwright.docker.config.ts` that starts the compose stack with `--wait`; `@device` specs are reserved for the Android emulator under qa-harness (`npm run test:e2e:device`). Tags live in the test title, which is what `--grep` matches. Five `@docker` specs land with the tier: the server reports itself as containerized, neither first-run modal opens, Settings shows the locked container copy in place of Service and Updates, and the container flag is never written to the volume. The image is now built on every PR and the `@docker` suite run against it.

### Fixed

- **A container opened the Linux "install for all users" offer on first load, and it swallowed every click beneath it.** The offer keys off a per-data-root decline marker that a fresh volume never has, so every `docker run` against a new volume hit it, and because it is a `<dialog>` the page underneath was unusable. It is now gated on container mode as well. Linux-only and loaded lazily, it passed on a Windows dev box and failed only in CI.

## [0.1.30-beta.84] - 2026-09-03

### Added

- **ws-scrcpy-web ships as a container image.** A two-stage build on `node:24-trixie-slim` pinned by digest, `tini -g` as PID 1, a root shim that fixes `/data` ownership then steps down to uid 1000 with `setpriv`, `/data` as the single state volume (config, SQLite store and the hydrated `dependencies/`), port 8000 inside with the host mapping it, and a `HEALTHCHECK` against `GET /api/config` with a 180 s start period because first boot downloads adb before it listens. `docker-compose.yml` at the repo root is both the quickstart (`docker compose up`) and what the container suite drives. `linux/amd64` only for now: Google publishes no arm64 Linux platform-tools, so an arm64 image would build, report healthy, and fail on the first device connection.

- **A Docker Hub publish workflow, wired to fire on published releases.** It pushes `bilbospocketses/ws-scrcpy-web` with an immutable `:<version>` tag plus `:beta` for pre-releases or `:latest` + `:stable` for stable builds — a beta is never `:latest` — with provenance and SBOM attestations. It had not yet produced a published image at this release: the trigger could not fire from a release created with the workflow token (fixed in beta.86).

### Fixed

- **Stopping the server could cut its shutdown short.** `start.sh` had no signal handling, so a SIGTERM aimed at the process group — `docker stop`, and equally systemd's `stop` on a Linux service install — killed the launcher shell where it stood, and the app's teardown (`adb kill-server`, service release) was abandoned mid-flight. The launcher now forwards TERM/INT to the app and waits for it, and a stop exits 0.

## [0.1.30-beta.83] - 2026-09-03

### Fixed

- **`npm run lint` did not lint the end-to-end suite it was configured to cover.** `biome.json` lists `tests/**` and `playwright.config.ts` in its `includes`, but the `lint` and `format` scripts pass an explicit `src/` path, which overrides the config — so the harness added alongside the e2e suite was configured for biome and then never checked, in CI or locally. Both scripts now name the paths they are meant to cover. (The same mismatch still applies to `webpack/**`, which `biome.json` includes and no script has ever checked; that gap predates this change and is tracked separately rather than fixed here.)

- **`CONTRIBUTING.md` documented a test workflow that no longer matches CI.** Its command block listed `npm test` and nothing else, while `build-and-test` — the check `main`'s ruleset requires — now runs the Playwright suite and its typecheck as well. A contributor following the documented workflow could pass everything locally and still fail the required check, with nothing in the docs explaining why. The block now lists `test:e2e` and `test:e2e:types`, and says plainly that `npm test` does not run the e2e suite.

### Added

- **The app knows when it is running in a container.** With `WS_SCRCPY_DOCKER=1` the server presents as already-configured — no welcome wizard on every boot, since a container has no installer hook to seed that — and reports `docker: true` on the config envelope and the service-status response. The implication is applied when read and never written to `config.json`, so a `/data` volume later mounted elsewhere cannot carry it. Settings replaces the Service section with *"service install not applicable — this instance runs in a container."* and Updates with *"update via `docker pull bilbospocketses/ws-scrcpy-web:latest`."*, and issues neither section's network requests in a container.

- **Playwright end-to-end suite (`npm run test:e2e`).** Fourteen specs covering the embed-consent protocol, the framing headers and Settings → Embedding, running against a real server process rather than mocks. This is the layer the existing vitest suite cannot reach: `frameGuard` and `embedRequests` are already covered as pure functions, but a header that never reaches the wire, or an approval that rewrites `config.json` and drops `webPort` out from under the running server, both look fine to a unit test. Every consent spec asserts the keys it must not have touched.

  The suite is fully isolated — its own port (8123) and its own throwaway data root, via `PROGRAMDATA`/`DATA_ROOT`, `WS_SCRCPY_CONFIG` and `WS_SCRCPY_WEB_PORT` — so it never reads or writes an installed config or `wsscrcpy.db`, and it can run while a normal instance is up on 8000. It runs serially by design: the server holds one pending embed request at a time, so parallel specs would cancel each other's prompts. Wired into `build-and-test` (steps, not a new job, so the ruleset's required check name is unchanged) along with a `test:e2e:types` typecheck, since `tests/` sits outside the root tsconfig's `rootDir` and was otherwise never typechecked. See `tests/e2e/README.md`.

### Fixed

- **`PRIVACY.md` said "No cookies of any kind"; the app sets two.** The published policy asserted in four places that no cookies are used, while the project's own `SECURITY.md` documents a per-launch `HttpOnly; SameSite=Strict` instance token handed to every browser that loads a page, and smoke Module 18 exercises an `HttpOnly` session cookie that survives restart. The policy now describes both — a per-launch instance token that exists only as a CSRF / DNS-rebinding defense and carries no identity, and a session cookie present only when the optional login is enabled — while keeping the claim that actually matters and is true: no tracking cookies, no third-party cookies, nothing that leaves your machine. The stale "no login" line is corrected to "no project-operated account" (the opt-in login shipped in beta.67), the §"Web UI storage (no cookies)" heading is retitled, and the Effective date is bumped per the policy's own §Changes rule.

- **README told contributors to put ADB on `PATH`, which the architecture forbids.** `## Requirements` listed "**ADB** installed and in PATH" and the Quick Start repeated it, while `CONTRIBUTING.md` states in bold that PATH is deliberately never consulted and that a PR introducing a bare-name binary invocation will be sent back. Both README lines now match reality: ADB is downloaded into the app's own `dependencies/` folder on first run and invoked by absolute path.

### Added

- **`frameAncestors` in `config.json` — allow a named origin to embed the app in an iframe.** Static responses have carried `X-Frame-Options: SAMEORIGIN` since the security pass in #377, which also blocks a legitimate case: another local tool framing the app from a different port, since a different port is a different origin. Chrome and Edge render that refusal as *"localhost refused to connect"*, so it reads as a dead server when the app is serving normally.

  ```json
  { "frameAncestors": ["http://localhost:5159"] }
  ```

  adds `Content-Security-Policy: frame-ancestors 'self' http://localhost:5159`. Both headers are sent on purpose — a browser supporting CSP `frame-ancestors` must ignore `X-Frame-Options` when both are present, so the allowlist applies in modern browsers while older ones keep the stricter behavior. Configure nothing and the headers are byte-identical to before.

  Entries must be bare origins (`scheme://host[:port]`, no path, query or fragment) and `*` is rejected outright, since allowing any embedder is what the header exists to prevent. Bad entries are dropped with a warning rather than throwing, so a malformed value cannot stop the server booting. Like `allowedHosts`, the key is server-only and read at boot — never exposed or mutable through `/api/config` — and `saveToDisk` preserves it. The trade-off it makes is documented in `SECURITY.md` §Framing: each listed origin may frame the app, so anything able to serve on that port can attempt clickjacking.

- **Another local app can request embedding permission, instead of you hand-editing `config.json`.** ws-scrcpy-web shows a prompt naming the app and the origin; approving writes the origin to `frameAncestors` and applies it to the running server immediately, with no restart.

  The split between asking and granting is the whole security design. **Asking is unauthenticated but powerless**: `POST /embed-request` only raises a prompt, never touches config, is accepted from **loopback only** (LAN clients may use the app but not raise a consent prompt on your desktop), keeps exactly one request pending at a time, and expires after five minutes. **Granting is admin-gated, same-origin and loopback-only**: only `POST /api/embed-request/decision`, driven by a human clicking Approve in this app's own UI, writes anything. The loopback check on the approval surface is load-bearing rather than defense in depth — in open mode `requireAdmin` resolves to the implicit admin, and the per-instance token that gates `/api` is handed to any unauthenticated GET of an extensionless path, so without it a LAN client could mint a token and approve its own request.

  Both `/embed-request` routes are allow-listed in the auth gate, because they are unauthenticated by design and grant nothing. Without that, locked mode answers them with `200` plus the login page, which a JSON client reads as a malformed success rather than "sign in first". The gate's login page and its `401` now carry the framing headers too — a credential form is the one page that must never be framed, and it previously shipped without `X-Frame-Options` or CSP. A stale prompt cannot grant — a decision naming an id that is not currently pending is refused, so an already-answered, expired or superseded request can never be flipped to approved.

  A web page cannot even ask: browsers always send `Origin` on `fetch()`, and the Origin check rejects a cross-origin one on every non-GET request, so only a non-browser local caller reaches the endpoint at all. The residual risk — a local program asking for an origin it controls and hoping you click through — is why the prompt shows the origin verbatim and deny is the safe answer. `SECURITY.md` §Framing says so plainly.

  **Settings → Embedding lists the approved origins, each with a revoke button.** Granting was otherwise a one-way door: an approval wrote the origin into `config.json` and the only way back was hand-editing the file. Revoking is admin- and loopback-gated like approving, since it is the same class of decision, and applies to the running server immediately — the next response omits that origin and whatever it was displaying stops rendering. It asks for confirmation first, because the breakage appears in the *other* app as "refused to connect", which is easy to misread as the server being down.

  **The asking app can withdraw a request** via `POST /embed-request/{id}/cancel` — loopback-only like the ask, and retract-only: a cancel naming a request that is not currently pending is refused, so it can never undo a decision a human already made. The open prompt learns about it by polling its own status every three seconds, because the background poller is paused while a dialog is up and nothing else would notice. It then becomes a read-and-close notice saying the app withdrew the request. Without this, canceling on the other side left a prompt counting down for an app that had stopped listening, where approving would have granted permission nobody was asking for.

  Expiry and withdrawal end the same way — a close-button acknowledgment that does not vanish on its own, and **no decision is sent**. Only the deny and approve buttons ever produce one.

  **The prompt is a forced choice** (`dismissible: false`): no close button, and Escape or a click on the backdrop is ignored. Granting an origin permission to frame the app has to be deliberate, and dismissing the dialog by mis-clicking beside it previously reported a *denial the user never made* back to the asking app. The only exits are the two buttons and the countdown reaching zero.

## [0.1.30-beta.82] - 2026-08-27

### Fixed

- **Hardware video encoders that name themselves "h264" are no longer overlooked.** Android devices spell the same encoder two ways, and the app only recognized one of them. On the phone this was found with, that meant its hardware H.264 encoder was invisible — it never appeared in the encoder list and every H.264 stream quietly used the slower software encoder instead. Both spellings are now recognized everywhere, and the same table drives the dropdown and automatic selection so the two cannot disagree again.

- **Encoders from chip makers we had not listed are no longer treated as software.** Choosing between a device's encoders relied on a hand-written list of chip vendors, so anything outside it — Amlogic, which is extremely common in Android TV boxes, along with HiSilicon and Rockchip — was passed over in favor of a software encoder, costing performance on the devices this app is most often pointed at. It now recognizes Android's own software encoders instead and prefers anything else, which is correct for chip makers nobody has thought to list yet.

- **A locked phone now says so, instead of showing you a black screen.** Android does not allow anything to capture the lock screen — not this app, not any other, not even the phone's own screenshot tool. It hands over a black image instead. So a phone that locked itself while you were watching, or was locked when you connected, produced a completely black window with no explanation, which is indistinguishable from the app being broken. The stream window now tells you the device is locked and clears the message the moment you unlock it.

- **The app no longer reconnects the stream over and over when the picture is not moving.** It watched for the video "degrading" and reconnected when frames became small — but a still screen legitimately produces small frames, and a locked one produces almost nothing at all. The result was a stream that interrupted itself every thirty seconds, achieved nothing (the picture was still black afterwards), and explained none of it. It now asks the device what is actually going on rather than guessing, and reconnects only when you ask it to.

- **The advanced stream settings now actually reach the device.** The "i-frame interval" and "codec options" boxes were collected, saved with the rest of your settings, and then dropped on the way to the device — so the codec-options box, which exists to pass any encoder setting the device understands, did nothing at all. Both are now sent. **One caveat, because it would be misleading to leave it out:** Android encoders very often ignore a requested keyframe interval, and on the hardware tested here changing it made no observable difference. The setting is delivered faithfully; whether the device honors it is up to the device.

## [0.1.30-beta.81] - 2026-08-27

### Fixed

- **Losing the connection to the server no longer throws errors in the browser console.** If the server stopped while a page was still open — an update, a restart, a crash — every reconnect attempt raised an internal error on top of the ordinary "connection refused" message, filling the console with stack traces. The reconnection itself always worked and nothing was actually broken, but the noise landed in exactly the place someone looks when trying to work out what went wrong. A connection error with nothing waiting on it is now ignored, which is what it should always have been.

- **An error reported by the server no longer interrupts the page.** The same underlying fault had a second, quieter form: when the server sent an error message about the list of hosts, handling it raised an internal error part-way through and abandoned the rest of that update. The message itself was always written to the browser console first, so nothing was lost, but the interruption was needless. Server-reported errors are now delivered without stopping the work around them.

- **A VP8 or VP9 stream that starts black now recovers by itself.** These two codecs send a single keyframe at the very start of a session and then nothing but full-motion updates — measured on a real device at 398 frames with exactly one keyframe over 28 seconds. The player will not start drawing until it has seen that keyframe, because everything after it is described relative to it, so if anything caused the app to miss that one frame the picture never appeared at all and no amount of waiting helped. The app now asks the device to send a fresh keyframe when a stream has gone quiet for five seconds, which it will do up to three times before concluding the browser genuinely cannot play the codec. Recovery takes about a fifth of a second.

  *Correction:* this entry describes the scarce-keyframe behavior as specific to VP8 and VP9. It is not — measuring every codec afterwards found H.264 sending a single keyframe across 307 frames, and H.265, AV1 and VP9 two apiece, over comparable windows. The recovery described above was never codec-specific and applies to all of them, so this release fixes more than the entry claims rather than less.

- **A video decoding error no longer ends the session.** When the browser's decoder reported a fault, the player shut itself down — and nothing could start it again while the stream was still arriving, so the window stayed black until you reconnected by hand. The decoder is now rebuilt in place and a new keyframe requested, so a momentary fault costs a brief interruption instead of the whole session.

- **Phones with mobile data switched on are no longer offered under their cellular address.** A device can report more than one network address, and the app picked between them by asking Android which one was Wi-Fi — a question current versions of Android no longer answer. With no answer it fell back to whichever address came first alphabetically, and on a phone that is the mobile-data one, which nothing on your network can reach. The app now recognizes Wi-Fi and wired connections by name, prefers a genuine home-network address, and pushes cellular, tunnel and USB-tethering addresses to the back. Devices with only one address — most TV boxes — are unaffected, which is why this went unnoticed.

## [0.1.30-beta.80] - 2026-08-27

### Fixed

- **Closing a stream no longer leaves an error in the browser console.** Stopping a stream tore the audio player down twice — once directly, and once more when the closing connection reported itself closed — and the second teardown tried to shut down an audio session that was already shut down. The browser refused, and the refusal surfaced as an unhandled error. Audio stopped correctly either way and nothing was actually broken, but it was noise sitting in exactly the place people look when they are trying to report a problem. Teardown is now safe to run more than once.

- **The stalled-video message no longer recommends the browser you are already using.** When a video decoder starts up cleanly and then produces no picture, the app reports the stall and suggests what to try. That advice was fixed text: it recommended a Chromium-based browser even when you were in Chrome, and it appended an explanation of Firefox's H.264 and H.265 handling to every stall, including ones on codecs where neither is involved. The message now accounts for which browser is running and which codec actually failed — Chromium users get pointed at `chrome://gpu`, where a graphics-driver problem shows up, and the Firefox note only appears when it is relevant.
- **Devices that only support VP8 or VP9 are now picked up automatically.** Those two codecs were added for hardware that ships no H.264, H.265 or AV1 encoder at all — but automatic codec selection never considered them. It checked the other three, found nothing, and settled on H.264 anyway, which is a codec that hardware cannot produce. So the devices the feature exists for could only reach it by choosing the codec by hand, and anyone who didn't know to do that got a stream that could not start. Automatic selection now falls through to VP8 and VP9 after the other three, which changes nothing for any device that offers one of them.

## [0.1.30-beta.79] - 2026-08-27

### Fixed

- **A diagnostic log line no longer builds its message around the device identifier.** The connection identifier a device supplies was being used as the template for one log message rather than as a value inserted into it, which a security scan flagged. A device that reported a deliberately odd identifier could have produced garbled output in the browser console — nothing more than that, since the value never leaves the console — but the message is now built from a fixed template with the identifier filled in, which is the correct shape regardless. This also completes the previous release's attempt at the same finding, which corrected the wrong value.

## [0.1.30-beta.78] - 2026-08-26

### Changed

- **Tidied the codec-support check.** The rewrite in the previous release left behind a fallback branch that could never run, and the codec name reaching the "unsupported" log line was no longer resolved against the table that defines it. Both are now handled at the top of the loop. Nothing behaves differently.

  *Correction:* this entry originally described the change as resolving a static-analysis finding about the codec name. That was a misreading — the scanner was flagging the log message's device identifier, not the codec, and the finding was not resolved by this release. It is fixed in the next one.

## [0.1.30-beta.77] - 2026-08-26

### Fixed

- **Fixed a black screen on machines whose browser cannot actually decode H.264.** The app treated H.264 as supported everywhere and never asked the browser about it — a deliberate workaround, because Firefox sometimes reports that it cannot play a specific H.264 variant that it in fact plays fine. On a machine with no H.264 decoder at all, though, that workaround overrode an accurate refusal: H.264 was selected automatically, handed to a decoder that produced nothing, and the stream appeared as a black rectangle with no error anywhere to explain it. The app now asks about several H.264 variants and only accepts the answer when every one of them is refused, so a machine that genuinely cannot decode H.264 falls through to a codec it can play instead. Firefox on Windows is where this shows up, because it asks the operating system to decode H.264 while carrying its own AV1 decoder — which is why AV1 kept working when nothing else would.

- **A stream that never produces a picture now says so.** A video decoder that starts up cleanly, accepts every frame sent to it and then emits nothing used to leave a black screen and a silent console, indistinguishable from a slow connection. The app now reports the stall, names the codec involved, and points at the things worth trying — a different codec, or a Chromium-based browser.

## [0.1.30-beta.76] - 2026-08-26

### Added

- **VP8 and VP9 can now be requested through the embedding APIs, not just the in-app codec dropdown.** Both codecs shipped a couple of releases ago, but the published type definitions and the `/embed.html` wrapper still only accepted H.264, H.265, and AV1 — so a page embedding the stream had no way to ask for them even though the server and the player both supported it. All five codecs are now accepted everywhere a codec can be named. Nothing changes for streams that don't specify one: automatic selection still picks H.265, H.264, or AV1, since VP8/VP9 exist for devices that offer none of those.

### Changed

- **The version-bump file list and the release workflow can no longer drift apart.** The release pipeline builds its version-bump commit from an explicit list of files, and that list was kept in step with the bump script by nothing but a comment — which is how a release earlier this month shipped a stale lockfile and failed at the final check, retiring a version number. The bump script now publishes the list it writes, and a check compares the two on every pull request, so the mismatch fails a PR instead of a release.

- **Node.js type definitions are pinned to the runtime we actually ship.** They had drifted two major versions ahead of the bundled Node, which lets the type-checker approve APIs that don't exist at runtime. Automatic major upgrades for that package are now held back until the bundled runtime itself moves.

- **The project now builds on TypeScript 7.** This completes the migration begun a release earlier: phase 1 replaced the build tools that reached into the old compiler's programmatic API, and this moves the compiler itself. The one remaining tool that still needs that API — the generator for the bundled type definitions used by embedders — is pinned to TypeScript 6 for that single build step. Nothing about how the app behaves changes; type-checking, the full test suite, and the emitted build were all verified against the new compiler.

### Fixed

- **Fixed a phone appearing twice in the connected devices list.** A device with wireless debugging enabled is reachable over two connections at once — the one the app opens itself, and one Android advertises that ADB picks up automatically — and the app was treating each as a separate device. The result was two identical cards for one phone, and the second of them had no disconnect button, because that connection has no address to disconnect from. Devices are now identified by their hardware serial number rather than by which connection they arrived on, so each phone appears once, on the connection that supports every action. Two different devices of the same model are unaffected — the serial number distinguishes them where the model name would not.

- **Fixed ADB and Node.js never being downloaded when the app is run from source.** Unpacking a downloaded dependency was done by handing the archive to the launcher program that ships inside an installed copy — which does not exist in a source checkout, so on first run the app quietly declined to fetch either one and said so only in a log line. On Windows this was almost invisible, because a source run and an installed copy share the same dependency folder and ADB was usually already sitting there; on Linux and macOS, where a source run starts with an empty folder, it meant no ADB at all and nothing on screen to explain why. Archives are now unpacked by the app itself, so a source run sets itself up exactly like an installed one. The dependency panel's per-dependency update buttons, which were disabled for the same reason, now work there too.

## [0.1.30-beta.75] - 2026-08-26

### Changed

- **The bundled Node.js runtime is now 24.19.0** (from 24.15.0). This is the copy that ships inside the installer to get the app running on first launch; installs past first run already track the newer version through the dependency panel.

### Fixed

- **Fixed H.264 and H.265 streams showing a black screen.** The decoder was handed its start-up configuration in the wrong container format, so it refused to initialize and no picture ever arrived — the connection looked healthy and the device reported nonsense dimensions. AV1 was unaffected, which is why this went unnoticed. The configuration is now built in the format the browser's video decoder actually expects, and each frame is re-framed to match it. A related fault in how the incoming video was split into units — which could silently clip three bytes off a frame — was fixed at the same time.

- **Fixed stream startup in browsers that require `requestAnimationFrame` to be called with a `Window` receiver.** The quality-stats scheduler now invokes `requestAnimationFrame` / `cancelAnimationFrame` with the browser global as their receiver instead of calling detached function references, preventing the `TypeError: 'requestAnimationFrame' called on an object that does not implement interface Window` failure reported in #498.

## [0.1.30-beta.74] - 2026-08-26

Never published — the tag exists but the build failed before the publish step, so there are no assets under this version. Its bump commit shipped a `package-lock.json` still pinned at beta.73, which the tag-time version-sync check correctly rejected. Everything intended for it shipped in beta.75 instead.

## [0.1.30-beta.73] - 2026-08-26

### Added

- **Added VP8 and VP9 to the video codec options.** Some devices — older and lower-end hardware in particular — ship no H.264, H.265, or AV1 encoder but do support VP8 or VP9, and previously had no working codec to fall back on. Both now appear in the codec dropdown when the connected device offers a matching encoder *and* your browser can decode them, so devices and browsers without support are unaffected. Supporting them needed a change to how playback starts: unlike every other codec, VP8 and VP9 send no separate configuration packet, so the decoder is now set up from the stream's session details rather than waiting for a packet that never arrives.

### Changed

- **Swapped the webpack build's TypeScript tooling from `ts-loader`/`ts-node` to `swc-loader`/`tsx`.** These are transpile-only replacements (type-checking is unchanged — it stays with the separate `tsc --noEmit`), and the emitted `dist/` output was verified equivalent to the previous build. This is phase 1 of moving onto the TypeScript 7 native compiler: it removes the build tools that import the old compiler's programmatic API, which TypeScript 7.0 does not ship. `isolatedModules` was enabled to enforce the per-file transpile constraints swc relies on.

### Fixed

- **Fixed mirroring not working on a fresh install until the dependency panel was opened.** The bundled scrcpy-server was still a 3.x build while the streaming code had already moved to the scrcpy v4 wire format, so a new install started a v3 server and then tried to read its output with a v4 parser — the connection was accepted, the device reported nonsense dimensions, and the video never appeared. The bundled server is now scrcpy-server 4.1, matching the protocol the app actually speaks. This only ever affected installs still running the bundled copy; anyone whose in-app dependency updater had already fetched a v4 build was unaffected. The bundled server is now pinned by checksum and checked by the test suite, so the bundled binary and the version the app reports can no longer drift apart unnoticed.
- **Fixed dependency updates, settings saves, and database recovery failing with an "operation not permitted" error on Windows when the target files were marked hidden.** Windows refuses to overwrite an existing file that carries the hidden attribute, and the app was hitting that on real installs: the dependency updater could not replace its own bundled tools, and the node-pty support file quietly failed to refresh on every startup. Files the app manages are now written to a temporary file alongside the target and swapped into place, which Windows permits regardless of the attribute. Two further benefits fall out of the same change: a write can no longer leave a half-written file behind if the app is killed mid-save, and the stale hidden attribute is cleared as the file is replaced, so an affected install repairs itself. The paths covered include the dependency installers, the saved settings file, and the database backup restore.

## [0.1.30-beta.72] - 2026-07-08

### Fixed

- **Fixed a first-run crash where the app failed to start with `unable to open database file` (`SQLITE_ERROR`, errcode 14).** When the data directory did not already exist — a fresh install, a fresh source checkout, or a CI run — the SQLite store was opened before that directory was created, so startup aborted immediately. The database directory is now created before the store is opened. A genuinely unopenable database path (for example a permissions problem) now also surfaces a clear, actionable error instead of a cryptic failure during recovery.

## [0.1.30-beta.71] - 2026-06-24

### Changed

- **Pinned the AppImage's embedded `type2-runtime` to an immutable release tag.** Packaging pinned the rolling `continuous` runtime channel, whose `runtime-x86_64` hash drifts as upstream rebuilds it — that drift broke a release build. It now pins a dated, immutable release (`20251108`), so the build is reproducible and won't break when upstream rebuilds. It is the same kind of static-FUSE type-2 runtime, so the AppImage still launches and self-updates without a host `libfuse2`.

## [0.1.30-beta.70] - 2026-06-24

### Changed

- **The Linux system-service install no longer assumes SELinux tooling is present.** The SELinux relabel steps (`semanage` / `restorecon`) run during a system-scope install are now best-effort, matching the uninstall path — so installing the system service on a distro without SELinux (Debian, Ubuntu, and similar) can't be tripped up by those tools being absent. On Fedora/RHEL the relabel still applies exactly as before.
- **Clearer "pkexec not found" guidance.** When polkit/pkexec isn't installed, the error now names the right package for Debian/Ubuntu (`policykit-1`) alongside Fedora (`polkit`), instead of mentioning only Fedora.
- **Corrected the AppImage / libfuse2 notes for Ubuntu 23.10+ and 24.04.** The README no longer implies the AppImage always launches on a fresh Ubuntu 24 install. Those releases restrict unprivileged user namespaces — the mechanism an AppImage uses to mount itself — which can block launch independently of libfuse2. The workarounds (`APPIMAGE_EXTRACT_AND_RUN=1`, or relaxing the restriction with `sysctl`) are now documented.

### Removed

- **Removed the legacy `config.json` `port` alias.** Old config files could set a top-level `port` to pick the web server port; it was mapped to `webPort` in memory on load. Pre-1.0 there are no installs relying on it, so the alias and its in-memory mapping are gone — set `webPort` instead.

## [0.1.30-beta.69] - 2026-06-23

### Removed

- **Dropped the one-time legacy-upgrade import.** Pre-1.0, every build is a development milestone with no production installs to migrate, so the code that imported a pre-SQLite install's `config.json`, `device-labels.json`, and browser `localStorage` into the SQLite store on first upgrade has been removed (the server-side `importLegacy` / `importConfigJson` / `importDeviceLabels` plus the `device-labels.json` reader, the client-side `migrateLocalStorage`, and the boot/first-load wiring). Fresh installs are unaffected — they start directly on the SQLite store, and the store itself with all per-user settings, device labels, and accounts is unchanged. Settings from a pre-store dev build will not carry across the upgrade, which is acceptable since there are no production installs predating the store.

## [0.1.30-beta.68] - 2026-06-23

### Changed

- Internal maintenance only — no user-facing changes. Stabilized two unit tests that could intermittently time out under full-suite parallel load (hoisted heavy in-test dynamic imports to the top level), removed an unused non-durable settings-clear code path, documented the per-user settings store's deliberately schema-less design, and a small lint cleanup (optional chaining) in the auth password-change handler.

## [0.1.30-beta.67] - 2026-06-23

### Added

- **Optional user accounts and login (opt-in).** The app can now be locked behind a login. It is off by default and stays completely inert until you add the first real user from Settings → Users — at which point the entire app, including the WebSocket device / video / audio streams, requires signing in. Accounts have two roles: a regular **user** (connect to and scan for devices, with their own theme, device names, and per-device settings) and an **admin** (all of that plus managing users, the web port, dependencies, updates, and service install). Setup is airtight — adding the first user makes you set the admin password in the same step, so there is never a password-less window. Admins can add, disable, unlock, reset, and change the role of users; everyone can change their own password. Brute force is throttled: five failed attempts within five minutes locks an account for fifteen minutes, and an admin can clear a lockout immediately. Login is fully reversible — an admin can turn it back off to return to open mode (re-enabling requires at least one admin with a password, so you can't lock everyone out). Passwords are hashed with scrypt; sessions are server-side, opaque, `HttpOnly`-cookie tokens stored only as SHA-256 hashes; admin-only areas are both hidden in the UI and enforced on the server (a regular user's request to an admin endpoint is rejected, not merely hidden). Everything lives in the existing `wsscrcpy.db` with no new bundled binary (Node's built-in crypto and SQLite).
- **Optional `allowedHosts` config for reverse-proxy / domain deployments.** By default the server accepts only `localhost` and IP-literal `Host` headers (a DNS-rebinding defense), which blocks serving it on a domain name behind a TLS-terminating reverse proxy. A new server-only `allowedHosts` array in `config.json` opts specific domains in (e.g. `{ "allowedHosts": ["devices.example.com"] }`). It is read once at startup and is deliberately not exposed or mutable through the `/api/config` surface. See `SECURITY.md` and TECHNICAL_GUIDE §24.

### Changed

- **App settings and device names now persist in a single SQLite database (foundation).** The server previously spread its state across a flat `config.json`, a separate `device-labels.json`, and per-origin browser `localStorage` — the last of which is unreliable on the Linux AppImage, where each launch can look like a new origin and silently lose preferences. This first phase introduces one `wsscrcpy.db` (through Node's built-in `node:sqlite`, so no native module or extra bundled binary) with WAL journaling, an integrity check with last-good-backup recovery on open, and a one-time automatic import of the existing `config.json` and `device-labels.json`. `config.json` is trimmed to the boot fields the launcher reads at startup (`installMode` / `webPort` / `firstRunComplete`, plus any `server` / `allowedHosts` entries); every other setting now lives in the database. The change is behavior-preserving — existing settings carry over and nothing requires a login — and lays the groundwork for per-user settings and optional accounts in later phases.
- **Device names are now per-user, and the app remembers observed device metadata.** Building on the SQLite foundation, device labels move from the shared `device-labels.json` file into a per-user `device_labels` table — each account gets its own names (in today's open mode that's the single built-in admin, so existing labels are unchanged). Separately, a shared `devices` table now records observed facts — manufacturer, model, address, and last-seen — gathered from network scans and from connected devices' properties, so a scanned device can show the model it reported the last time it was connected. No change to how labels work day to day; the old per-file label store has been removed in favor of the database.
- **Browser UI preferences now persist per-user in the SQLite store instead of `localStorage`.** Every setting the browser kept in `localStorage` — theme, file-browser icon size, network-scan subnets, per-device video/stream and audio choices, and the dismissed-prompt flags — now reads and writes through the per-user settings API, so preferences survive the port changes and per-origin quirks that made `localStorage` unreliable on the Linux AppImage. Existing values are imported once, automatically, on first load. Alongside the move: the theme takes its first paint from the OS `prefers-color-scheme` setting (so there's no flash) and then applies your saved choice once the app loads; per-device video settings are now keyed per device (one set of choices per device, rather than a separate set per browser-window size); and the Settings "reset" control now clears all of your settings — theme, device names, per-device stream/audio, icon size, scan subnets, and dismissed prompts — rather than just the welcome and bookmark prompts. Behavior-preserving for existing users, who keep their current preferences through the one-time import.
- **The light theme's accent color now meets WCAG AA contrast.** The accent blue used for focus outlines and accent text was `#5b9aff` in both themes, which only reaches about 3.8:1 against the light theme's white background — below the 4.5:1 minimum. Light mode now uses a darker blue (`#0969da`, ~5.2:1), matching its existing info color; dark mode is unchanged.
- **Network-scan results now show each signed-in user their own device labels.** With accounts enabled, the device scanner had resolved labels against the built-in admin for everyone; scan results now resolve the label **per signed-in user** as each hit streams in, so every account sees its own names. Open mode (the default, with no accounts) is unchanged. This completes the per-user device-label work begun with the SQLite foundation — the labels were already stored per user; now they're delivered per user in live scans too.

### Removed

- **Removed the libfuse2 first-run gate.** The Linux in-app updater previously required host `libfuse2` to mount the downloaded update AppImage and showed an "install libfuse2" prompt in Settings → Updates when it was missing. Velopack 1.2.0's bundled type-2 runtime embeds FUSE, so the update mount no longer needs host libfuse2. Removed the gate end to end: `isLibfuse2Installed` / `ensureLibfuse2` (`SystemdClient.ts`), the `/api/updates/install-libfuse2` endpoint and `libfuse2Installed` status field (`UpdatesApi.ts`, `UpdateEvents.ts`), the Settings prompt (`SettingsModal.ts`), and the README instructions. The AppImage already launches without libfuse2 via the build-time type-2 runtime swap.

### Fixed

- **Opening the file browser or shell against a device with a malformed address no longer aborts with an uncaught error.** Both modals built their WebSocket URL without catching the validation error `buildMultiplexUrl` throws on an invalid hostname or port, so a malformed device address threw past the modal-open path. They now show a brief "connection failed" message and close, matching how the stream modal already handles connection errors.
- **The Users management panel no longer assumes login is enabled when its auth-state request fails.** If the one-time auth-state fetch behind the Users view failed transiently, it fell back to treating login as already enabled — which hid the "secure the admin account" first-user setup until a reload. It now surfaces a brief "couldn't load auth state — reload the page" notice instead of guessing (failing closed rather than open).

### Security

- **The build-time Node-bootstrap extraction resolves `tar` by an absolute system path instead of via `PATH`.** The script that unpacks the bundled Node runtime (used in CI and air-gapped installs) invoked `tar` by bare name on Linux/macOS, which the OS resolves through `$PATH`; it now resolves to a canonical absolute location (`/usr/bin/tar`, falling back to `/bin/tar`) and fails fast if it isn't found — matching the Windows build's absolute `tar.exe` path and closing a PATH-hijack surface during the build. Build-time only; no change to the shipped app.
- **Login no longer reveals whether a username exists through response timing.** With accounts enabled, a sign-in for an unknown or disabled username returned *before* any password hashing ran, so its faster response distinguished "no such user" / "disabled" from "valid user, wrong password" — a username-enumeration timing oracle behind the already-generic error message. Those paths now perform an equivalent dummy scrypt verification, so a failed login costs the same time regardless of whether the account exists.

## [0.1.30-beta.66] - 2026-06-17

### Changed

- **Service-management work no longer blocks the server's event loop.** The Windows and Linux service status checks, install/uninstall, the wait for an elevated helper's result, and the libfuse2 probe used synchronous (blocking) child-process and filesystem calls — which could briefly stall every other in-flight request, including live device-stream WebSockets, while they ran. They are now asynchronous, so a routine status poll or a service install stays out of the way of streaming and the rest of the API.
- **The device list and live streaming are markedly lighter on the browser.** The device table now updates in place — diffing rows by device id — instead of tearing the whole list down and rebuilding every row on each server message, and device labels are fetched once per refresh instead of once per row (which previously produced a request storm that grew with device count). On the video path, the H.264/H.265 decoder is configured once with its parameter sets (dropping a per-keyframe buffer copy), the keyframe-backlog drop now works for H.265/AV1 rather than H.264 only, emulation-prevention stripping avoids a boxed-array allocation, and the stream-degradation heuristic uses a fixed rolling window instead of re-summing every frame. Audio PCM is converted through a typed-array view instead of per-sample reads, and the synthetic multi-touch key handler no longer re-fires on key repeats.
- **Verbose file-browser protocol logging is gated behind a debug flag.** The file-listing client logged per-message and per-chunk traces to the console unconditionally; those are now silenced unless the `ws-scrcpy-web-debug` `localStorage` flag is set, so normal use no longer floods the console.
- **The Linux relaunch/teardown paths were de-duplicated.** The user-scope app relaunch used across service teardown, install-rollback, uninstall, and self-update is now built by one shared helper, and an unreachable system-scope auto-relaunch arm — which could never fire because teardown deletes the binary and config it needed — was removed along with its now-orphaned helpers.

### Removed

- **Removed the dead `resolveActiveSessionId` helper** (`src/server/util/active-session.ts` and its test). It was an orphan from the abandoned "Theory D" uninstall-handoff — its only caller was deleted in `0.1.25-beta.51` — so removing it has no behavioral effect, and it clears a latent `shell: true` process-spawn path the security review flagged. The launcher's `--print-active-session` capability is unaffected.

### Fixed

- **The "kill server" control command rejects an invalid process id instead of silently accepting it.** The pid check used `&&` where it needed `||`, so a non-numeric or non-positive pid passed validation; it's now rejected, and a command that arrives without its `data` object fails with a clear error rather than crashing on an undefined property read.
- **Beta update detection is fixed.** The version comparison split on `.` and ran `Number` over each part, so a tag like `0.1.30-beta.65` became `NaN` and prereleases compared as garbage — a stable `0.1.30` could even look *older* than `0.1.30-beta.1`. It now parses SemVer prerelease tags: the release core compares numerically, a stable release outranks its prerelease, and prerelease identifiers compare per SemVer (so `beta.2 < beta.10`, not string order).
- **Several browser-side leaks are now cleaned up on teardown.** The device-tracker reconnect timer, the dependency-panel and first-run-banner polling intervals (released on page unload), a per-file-browser `hashchange` listener, a keep-alive channel handler, and the player's stats animation-frame loop are all canceled or removed when their owner is destroyed instead of lingering; the shared pointer-id map also releases mouse entries on mouse-up.
- **The in-app-update wait server is more robust.** A failed socket clone now drops that one connection instead of panicking the process, its redirect JSON is properly escaped, and its port probe advances past a permanent bind error instead of retrying a dead port until timeout.
- **Status tints now follow the active theme.** Several red/green tinted backgrounds (file-row selection, delete-hover, the apply-update hover) were hardcoded to their dark-theme channel values and showed a slightly off shade in light mode; they now resolve through the danger/success design tokens and adapt to the theme.
- **Keyboard focus is visible again, and the embed page declares its language.** A global `:focus { outline: none }` had removed the keyboard focus indicator across the whole app; it is replaced by a `:focus-visible` outline (shown on keyboard navigation, not mouse clicks), so keyboard users can see where they are. The embedded stream page (`embed.html`) now sets `<html lang>` for assistive technology.
- **Animations and transitions now honor the OS "reduce motion" setting.** A global `prefers-reduced-motion: reduce` rule collapses the app's animations and transitions to near-instant for users who have asked the system to minimize motion (WCAG 2.3.3).
- **The video config parser no longer misses a NAL unit at the very end of a packet.** The H.264/H.265 Annex B start-code scanner stopped four bytes short of the buffer end, so a parameter-set NAL unit whose start code landed in the final bytes could be missed; the scan bound is corrected (and the three duplicated scanners unified into one).
- **The HTTP server's last-resort error handler can no longer crash on an already-answered request.** If a request handler threw *after* it had begun sending a response, the top-level catch tried to write a second set of headers (a `Cannot set headers after they are sent` throw); it now checks whether the response has already started and skips the duplicate write.
- **Touch pressure is clamped to its valid range before encoding, alongside several latent correctness fixes.** A touch force value outside 0–1 (or `NaN`) was scaled and written into the 16-bit pressure field without bounds, so an out-of-range value wrapped to a wrong number; it is now clamped to `[0, 1]` first. Also hardened: the AV1 sequence-header `uvlc` reader no longer overflows a 32-bit shift (it uses `2**n` and caps the leading-zero count), the player's stats-overlay change detection no longer skipped the first line (a changed first stat now redraws), SVG icon `<title>` removal no longer relies on mutating a live DOM collection, and multi-word toolbox labels now produce valid element ids.

### Security

- **WebSocket connections to a device validate the target host and port.** The file-browser and shell modals build their multiplexer WebSocket URL through a shared helper that now rejects a device hostname carrying URL-injection characters (a scheme, credentials, path, query, or a stray `:`/whitespace) and a non-integer or out-of-range port before opening the socket — closing a request-forgery path where a malformed or malicious device address (manual entry or scan reply) could have pointed the browser's WebSocket at an arbitrary host. Legitimate LAN addresses are unaffected.
- **The node-pty prebuilt download is anchored to the project's own release source and pinned dependency version.** The script that fetches the prebuilt native `node-pty` binary (used in CI and air-gapped installs) no longer honors the `WSSCRCPY_RELEASE_URL_BASE` environment variable unless the explicit opt-in `WSSCRCPY_ALLOW_RELEASE_URL_OVERRIDE=1` is also set — so a stray or injected variable can't silently redirect a native-binary download to another host — and the version it fetches is now taken from the locally-installed, lockfile-pinned `node-pty` rather than a network-fetched manifest (which tracks the latest *upstream* node-pty and can run ahead of what the project ships).
- **The Windows in-app updater verifies an update package before extracting it.** When applying an update in local (non-service) mode, the launcher re-computes the downloaded package's SHA-256 and checks it against the release information the updater already authenticated over HTTPS, refusing to extract if it doesn't match. It selects the package by that exact verified identity rather than the newest-looking file in the folder, reads the new version from the verified information instead of the package's filename, and constrains extraction so a package can't use `../` entries to write outside the app's `current/` folder. Because update packages are staged in a user-writable folder, this closes a path by which a locally-planted or tampered package could have been extracted and launched.
- **The Linux service-teardown and aborted-uninstall flows validate the app path they relaunch.** When the service teardown, an install rollback, or a declined uninstall restarts the local app, the path it relaunches — read from an install-time marker file or passed as an argument — is now required to be an absolute path with no `..`, pointing at a real regular file (a symlink is refused, so it can't redirect the exec); a privileged system-scope relaunch additionally requires the binary to be root-owned. This stops a tampered marker or a redirected symlink from making the relaunch execute an unexpected binary.
- **The HTTP API and WebSocket endpoints now enforce an Origin and Host allowlist.** Requests from another web origin, and requests whose `Host` header is not `localhost` or an IP literal (DNS-rebinding), are rejected — closing a cross-site path by which a malicious page could reach device control, file deletion, and service management.
- **A per-instance token is now required on the sensitive API surface and on every WebSocket connection.** It is handed to the browser as a `SameSite=Strict`, `HttpOnly` cookie when the page loads, so normal use is unchanged; a non-browser caller that never loaded the page is rejected. (A server restart mints a new token, so an already-open page must reload to reconnect.)
- **Values that reach `adb` and the device shell are now escaped and validated.** Device file paths and process names are single-quote-escaped before they reach `adb shell`, device serials are validated (blocking adb option injection), the `videoEncoder` stream option is allowlisted, and file-push destinations are checked — preventing command and argument injection against a connected device.
- **The bundled AppImage runtime is verified against a pinned SHA-256 before it is embedded in the Linux build** (previously only its ELF magic bytes were checked), protecting the build from a tampered or substituted runtime.
- **The binary stream parsers now bounds-check untrusted input.** The control-message reader and the AV1 sequence-header reader reject out-of-range lengths instead of reading past the buffer or fabricating values.
- **Untrusted strings are escaped before being rendered into the page.** Dependency names and messages, device identifiers, and file names are HTML-escaped (or assigned as text), and file rows are tracked internally instead of by an attacker-influenced element id — closing DOM-based XSS and DOM-clobbering vectors.
- **Device file deletion is now bounded and validated.** A delete request must be a size-capped list of absolute paths and refuses the device's storage and system roots (e.g. `/sdcard`, `/data`), so it can't be driven into wiping arbitrary or catastrophic locations.
- **The network device scan is restricted to private (LAN) address ranges.** A scan request for a public/internet range is rejected, so the device scanner can't be repurposed as an internal or external port scanner.
- **Values interpolated into the privileged Linux install/uninstall scripts and the elevated Windows helper scripts are now escaped and validated.** Service names, paths, and the uninstall data-root are single-quoted or allow-listed before they reach a root `sh -c` or a SYSTEM `.bat`, and the system-service install verifies its target directories are real, root-owned, and not world-writable before copying or relabeling them — closing latent privilege-escalation and symlink/TOCTOU surfaces.
- **The configuration endpoint rejects unknown and prototype-polluting keys.** A `PATCH /api/config` may only set known settings; arbitrary keys (and `__proto__` / `constructor` / `prototype`) are refused instead of being persisted.
- **Device API error responses no longer expose internal error text, and a few untrusted inputs are validated before use.** A malformed JSON request body to the device API now returns a generic `400` instead of falling through to a `500` that echoed the JSON parser's message, and the catch-all `500` returns a generic body; `adb getprop` output is parsed into a null-prototype map so a device-supplied property name (e.g. `__proto__`) can't collide with `Object.prototype`; and a WebSocket `scan.start` whose `subnets` field is missing or not an array of strings is rejected with a `scan.error` rather than throwing an uncaught exception in the message handler.
- **Request bodies are size-capped.** Oversized HTTP request bodies and scan messages are dropped instead of buffered without limit, removing an unauthenticated memory-exhaustion path.
- **One-shot `adb shell` commands now run under a timeout.** A device command that never returns can no longer pin the server indefinitely.
- **OS helper tools resolve to absolute system paths instead of via `PATH`.** The system commands the app shells out to — `ip`/`arp`/`route` for LAN and MAC discovery, and the Windows launcher's own `taskkill`/`icacls` service utilities — now resolve under their canonical system directories (`%SystemRoot%\System32` on Windows, `/usr/bin` and friends on POSIX) rather than the executable search path, closing a binary-hijack surface.
- **The web server returns a proper `404` for missing files and sends anti-sniffing and anti-clickjacking headers.** A request for a path that doesn't exist used to return the app's HTML shell with `200 OK`; now only in-app route navigations fall back to the shell, while a missing asset (or an unknown API path) gets a `404`. Every static response also carries `X-Content-Type-Options: nosniff` (preventing MIME-sniffing) and `X-Frame-Options: SAMEORIGIN` (blocking cross-origin framing, while still allowing the documented same-origin embedding).
- **The privileged service installer only elevates absolute, verified binaries.** The elevated command runner now refuses any command that isn't an absolute, existing path — rather than letting the OS resolve a bare name via `PATH` in a root context — and the Linux "install for all users" flow checks the app binary path is absolute before handing it to `pkexec` to run as root, closing a binary-hijack surface in the privileged install path.
- **The device-model parser is hardened against a malicious scan reply.** The model name from a scanned device's ADB banner is now length-capped and de-duplicated with a linear pass instead of a backtracking regular expression, so a crafted banner can't trigger catastrophic regex backtracking (a denial-of-service via a single device-scan response).
- **The elevated-helper result file is bound to the request that created it.** A privileged Windows install/uninstall returns its outcome through a file in a per-user temp dir; that result is now tagged with a per-call random nonce the elevated helper echoes back, and the server ignores any result whose nonce doesn't match — so a spoofed or stale file can't be mistaken for the real elevated operation's result.
- **The device shell no longer inherits the server's full environment.** The interactive device shell (`adb shell`) is now started with a minimal, allowlisted environment — OS, adb, and terminal essentials only — instead of a copy of the entire server `process.env`, so secrets or sensitive configuration in the server's environment are not exposed to the shell process.
- **Resume-handoff tokens are written atomically and restricted to the owner.** The single-use tokens that resume a privileged install/uninstall after a fresh local instance starts are now stored in an owner-only directory (`0700`) as owner-only files (`0600`), written via a temp file + atomic rename — so they aren't readable by other local users and a crash can't leave a half-written token behind.
- **The Linux user-service binary is verified and staged safely.** When a user-scope service needs a stable `ExecStart`, the machine-wide `/opt` binary is reused only after `lstat` confirms it's a root-owned regular file (not an attacker-repointable symlink); otherwise the app stages its own copy via a temp file + atomic rename, so a concurrent service start never sees a partial or briefly-non-executable binary.
- **The Windows service-status check resolves `sc` to its absolute System32 path.** The read-only `sc query` that polls service state ran by bare name (resolved via `%PATH%`); it now resolves under `%SystemRoot%\System32` like the app's other OS tools, closing the same binary-hijack surface (review #20) on the routine status-poll path.
- **The in-app-update "operation server" binds loopback only, not every interface.** During an update the launcher runs a tiny HTTP server that shows the "updating…" wait page and issues the post-update redirect; it bound `0.0.0.0` (all interfaces), briefly exposing that page and redirect to the local network. It now binds `127.0.0.1`, so it is reachable only from the machine itself.
- **The in-app-update wait server caps concurrent connections.** It spawned an unbounded handler thread per accepted connection; it now bounds the number of live handlers and drops connections beyond the ceiling, removing a local thread/memory-exhaustion amplifier (the polling page simply retries).
- **A Windows temp-directory path read is bounds-checked defensively** instead of trusting an undocumented API length cap before slicing the buffer.

## [0.1.30-beta.65] - 2026-06-12

### Added

- **Headless install/uninstall of the Linux system-wide service.** The system service can now be managed from a root shell without the desktop UI: `sudo ./WsScrcpyWeb --install-system-service [--port N]`, `--uninstall-system-service [--keep-state]`, and `--system-service-status`. This is the supported path for a headless server that runs at boot, before anyone logs in.

### Changed

- **The Linux "install for all users" system service was reworked to elevate once and run the install to completion.** From the desktop it now hands the whole privileged operation to a single elevation that is awaited rather than supervised-and-killed (the previous approach ran an elevated shell script and force-terminated it on a timeout, which could leave the install half-finished). After a successful install the app switches over to the system service on its own — Settings briefly shows "switching to the system service…" while it hands off.

## [0.1.30-beta.64] - 2026-06-12

### Fixed

- **Installing the Linux service "for all users" (system-wide) now works on Fedora, RHEL, and other SELinux distributions.** It had been failing at the SELinux labeling step: the service's data folder lived under `/var/opt`, which Fedora's SELinux policy treats as an alias of `/opt`, so the writable-data label was rejected and the folder was mislabeled as a read-only program directory the service couldn't write to. The data now lives in `/var/lib/ws-scrcpy-web` — the standard location SELinux already labels as writable application data, so no custom rule is needed. (Ubuntu/Debian were unaffected; they don't use SELinux.) Existing system-service installs are not migrated, and the old one-click "reinstall to the new layout" prompt has been removed.

## [0.1.30-beta.63] - 2026-06-12

### Fixed

- **Launching the app on Windows now opens a browser tab too — not only on the very first run.** This matches the same fix on Linux: starting the app fresh from its shortcut now opens your browser to the app every time. A duplicate tab is still avoided when the app relaunches itself to apply an update.

## [0.1.30-beta.62] - 2026-06-11

### Changed

- **The Settings panel's "App" section has been merged into "Server".** Settings now has three sections — Updates, Service, and Server — instead of four. The reset-prompts, "install for all users", "stop the server and close the app", and "uninstall" controls moved into a single "Server" section at the bottom, alongside the web-port setting. The web-port **save** button now sits directly beside the port box, and the "saving… / restarting…" status appears just below it only while a save is in progress.

### Fixed

- **Launching the app now opens a browser tab every time — not only on the very first run.** Starting the app fresh from its shortcut booted the server but didn't open a tab (you had to click the shortcut a second time). It now opens your browser to the app on every fresh launch, while still avoiding a duplicate tab on an update relaunch or a port-change restart.
- **Shutdown log lines now appear on the console when you stop the server from Settings.** Using "stop the server and close the app" wrote its teardown lines (e.g. "Stopping adb daemon…") to the log file but, on Windows, dropped them from the console; they now show in both, matching a Ctrl+C shutdown.

## [0.1.30-beta.61] - 2026-06-11

### Fixed

- **Linux system-wide service install now labels its state directory correctly under SELinux.** A flaw in the install script's SELinux labeling could leave `/var/opt/ws-scrcpy-web` mislabeled on enforcing systems like Fedora; the labeling steps are now independent, so one failing step can no longer skip the rest (and the bundled dependencies get relabeled too).
- **Linux system-wide service uninstall now actually removes the service.** The uninstall spawned a helper that crashed on startup — before tearing anything down — so the service kept running while the UI reported it removed. The helper now starts correctly, and the in-app uninstall verifies the service is really gone before reporting success (and tells you if it isn't).

## [0.1.30-beta.60] - 2026-06-11

### Changed

- **The "reset welcome and bookmark prompts" confirmation is now a dialog instead of an inline panel.** Clicking "reset" in Settings → App opens a small overlay that explains what reset does and asks you to confirm — matching the uninstall confirmation in the same section. What reset actually does is unchanged.
- **The Settings panel is taller**, giving the App, Updates, and Service sections more room before an inner scrollbar appears on shorter screens.

## [0.1.30-beta.59] - 2026-06-10

### Changed

- **Production logs no longer duplicate, and every log file is bounded at 10 MB.** Previously each log line was written twice on disk — the app log to both `ws-scrcpy-web.log` and `server.log`, and (under a service) the launcher log to both `launcher.log` and `service.log`. Now each logger writes only its own file when its output is being captured to disk (detected via whether the stream is a real terminal — so `npm start` in a terminal still prints to the console), and `server.log`/`service.log` keep only crash/native output the loggers don't produce. All five logs (`ws-scrcpy-web.log`, `launcher.log`, the Windows `tray.log`, plus the `server.log`/`service.log` crash catchers) now rotate at 10 MB with a single `.1` backup.

## [0.1.30-beta.58] - 2026-06-10

### Fixed

- **Installing the Linux *system-wide* service now labels its data folder correctly under SELinux.** On SELinux systems (e.g. Fedora) the install registers two file-context rules — `bin_t` for the program under `/opt`, `var_lib_t` for the writable data under `/var/opt` — then relabels both. But a system-wide service install requires a machine-wide install first, which had *already* registered the `/opt` rule; re-adding it errored "already defined", and because the steps were chained with `&&`, that error skipped the `/var/opt` rule and both relabel steps — leaving `/var/opt` mislabeled `usr_t`. (The service still ran and served, because the unit is unconfined, so nothing was actually blocked.) Each file-context registration is now idempotent — add, or modify if it already exists — so a pre-existing rule can no longer short-circuit the rest. The machine-wide install and the legacy-layout migration were hardened the same way.

## [0.1.30-beta.57] - 2026-06-10

### Fixed

- **Installing the Linux *system-wide* service now serves the app instead of timing out.** The install started the service with `systemctl enable --now` while the app you triggered it from was still holding the web port — so the freshly-started service saw the port already in use, assumed another instance owned it, opened that URL, and exited immediately. Nothing ended up serving, and the settings screen reported *"service is running but port discovery timed out."* The system-service install now works the same way the per-user service already did: it registers the service without starting it, hands off to a privileged helper that waits for the original app to exit and free the port, then starts and verifies the service. As a safety net, the launcher also no longer mistakes itself for an already-running service to defer to — and if the service still can't start, the app you launched it from is brought back, so a failed install never leaves you with nothing running.
- **The Settings panel no longer shows a scrollbar for long messages.** It's a bit wider now, so lengthy status and error text has room to wrap instead of overflowing the panel's height.

### Changed

- Quieter Linux logs: the file-listing handler no longer logs unrelated channel negotiations on every page load, and the Windows-only "stray adb (taskkill)" shutdown line is no longer printed on Linux/macOS, where it does nothing.

## [0.1.30-beta.56] - 2026-06-09

### Added

- **The browser tab now shows the app's favicon** (derived from the app icon). The page had no favicon before, so the tab showed a generic/blank icon.

### Fixed

- **The Linux app-menu icon now appears immediately after a machine-wide install on KDE.** beta.55 installed the icon correctly, but KDE's launcher keeps a per-user icon cache that doesn't refresh on its own — so the install now rebuilds it (`kbuildsycoca` + clears the stale per-user icon cache) as your user, with no manual cache-clear or re-login needed. (No-op on GNOME/others, where the system icon-cache refresh already covers it.)

## [0.1.30-beta.55] - 2026-06-09

### Fixed

- **The Linux app-menu icon now actually renders** (completing the beta.54 fix). beta.54 bundled the icon correctly, but the machine-wide install runs as root (`pkexec`) and can't read it from the *per-user FUSE-mounted* AppImage — the privileged `cp` failed silently and the menu entry stayed blank. The icon is now staged to a root-readable temp (`os.tmpdir()`) before the install copies it into the hicolor theme.

## [0.1.30-beta.54] - 2026-06-09

### Fixed

- **The Linux app-menu shortcut now shows the app icon** instead of a blank placeholder. The machine-wide install resolved the menu icon from a `$APPDIR/.DirIcon` path that vpk's AppImage doesn't actually provide, so it never installed; the icon now ships bundled (`tray-icon.png`, resolved next to `package.json` like the version file) and installs reliably into the hicolor theme.
- **Clicking the Linux app-menu shortcut while the app is already running now reopens it** — it opens the running instance's URL in the browser instead of doing nothing. Previously only an active *system* service reopened; a user-scope service or a running local instance silently no-op'd.

## [0.1.30-beta.53] - 2026-06-09

### Fixed

- **System-service install no longer fails when the app is already installed for all users.** A system-service install requires a prior install-for-all-users, so the running binary *is* the `/opt` copy — but the install script then copied that binary onto itself (`cp` rejects identical source and destination), aborting every system-service install. It no longer re-stages the binary; the service unit runs the existing `/opt` copy directly.
- **Long error messages on the Settings screen now span the full width** instead of cramping into the narrow label column — matching how status messages already wrapped.
- A benign `reset-failed` step during a Linux service uninstall no longer logs as an `ERROR` (it returns non-zero when the unit isn't in a failed state — the normal case after a clean stop).

### Changed

- **Settings notes and status/error text are now indented and bold-italic** so they read as sub-text of the setting they annotate — white for status, red for errors. The uninstall confirmation dialog's buttons are styled to match the rest of the app (white-outline cancel, red-outline uninstall).
- Internal: the uninstall launcher's best-effort command runner and argument parsing were deduplicated (no behavior change).

## [0.1.30-beta.52] - 2026-06-09

### Fixed

- **The Windows in-app uninstall now fully removes the data root.** When you unchecked "keep my settings & logs", the uninstall could leave `%ProgramData%\WsScrcpyWeb` behind. The helper that does the cleanup ran from *inside* that folder (`…\control\operation-server\`), and Windows can't delete a running program — and even after a successful delete, the helper's own logging immediately recreated the `logs` folder. The helper now copies itself to the system temp folder and that copy — with logging turned off, and after waiting for the original to exit — runs the uninstaller and deletes the data root, so nothing is left behind. Keeping settings still preserves `config.json` and `logs`.

## [0.1.30-beta.51] - 2026-06-08

### Added

- **Uninstall ws-scrcpy-web from inside the app on Windows.** The Settings → App **uninstall** action — previously Linux-only (on Windows you had to use Add/Remove Programs) — now works on Windows too: it runs the Velopack uninstaller (`Update.exe --uninstall`, which removes the install and stops/removes any installed service and the tray), with the same **keep my settings & logs** option (checked by default; unchecking also deletes config, logs, and dependencies).

### Changed

- **Reordered the Settings → App section and moved the uninstall confirmation to an overlay modal.** The rows are now, top to bottom: reset prompts → install for all users (Linux only) → stop server & exit → uninstall, on both Windows and Linux. The uninstall confirmation is now a top-layer modal (instead of an inline panel) with a **keep my settings & logs** checkbox that defaults to checked, a white **cancel** and a red **uninstall** button.

### Fixed

- **"Stop server & exit" now fully cleans up on Windows.** It previously left the tray (`ws-scrcpy-web-tray.exe`) resident and only ran `adb kill-server`, which can leave stray `adb.exe` processes behind. The tray-supervisor poll thread is now stopped before the tray is reaped (so it can't respawn the tray that was just killed), and the shutdown also runs `taskkill /F /IM adb.exe /T` to catch any stray adb — the same belt-and-braces the in-app update path already uses.

## [0.1.30-beta.50] - 2026-06-08

### Changed

- **Shortened the Settings → App "install for all users" button.** It now reads **install for all users** instead of "install ws-scrcpy-web for all users" — the App section already makes the app clear, so the name was redundant. (The **uninstall ws-scrcpy-web** action keeps its name.)

### Fixed

- **Linux service start no longer logs a spurious `ERROR … text file busy`.** On service start the launcher refreshes its bundled operation-server helper by copying the current binary over it — but in service mode that helper *is* the binary already running, so the copy fails with `ETXTBSY` ("text file busy"). The failure is harmless (the running copy is already the current version; the next start refreshes it while it's free), so it is now logged as a warning instead of an alarming error.

## [0.1.30-beta.49] - 2026-06-08

### Added

- **Install for all users — now available any time from Settings (Linux).** Previously a machine-wide `/opt` install could only be chosen at the first-run prompt. The App section of Settings now has an explicit **install for all users** action that relocates the app to `/opt` under a single administrator prompt; once it's installed system-wide the control grays out and shows that it's already installed for all users (`/opt`).
- **The machine-wide app now shows a proper icon in the apps menu (Linux).** Installing for all users also drops the app's icon into the system icon theme, so its launcher entry shows the ws-scrcpy-web icon instead of a generic placeholder.
- **Uninstall ws-scrcpy-web from inside the app (Linux).** The App section adds a complete **uninstall…** action that removes the app — including a machine-wide `/opt` install and any installed user- or system-scope service — in a single pass, with at most one administrator prompt. A **keep my settings & logs** option preserves your `config.json` and logs (so a later reinstall reuses your saved port) while still removing the program and its bundled dependencies.

## [0.1.30-beta.48] - 2026-06-08

### Fixed

- **Installing a service no longer shows a false "port discovery timed out" error.** After a service install handed the web port over to the service, the settings page would occasionally spin and then report that it couldn't determine the service's port — even though the service was running fine and a manual refresh loaded it. The post-install reconnect was inferring that the hand-off had finished from two unreliable signals: a `config.json` change that never happens when the service rebinds the *same* port, and briefly catching the port unbound (a race against the 2-second poll). When the service came back quickly on the same port it caught neither and ran out the clock. The service now reports its own identity, and the page waits for that positive signal before reconnecting — so the hand-off is detected reliably regardless of timing. (Intermittent by nature; most visible on Linux user-scope installs.)

## [0.1.30-beta.47] - 2026-06-08

### Fixed

- **Installing for all users no longer pops a redundant browser tab.** The post-install relaunch from `/opt` (and any in-app update relaunch) now tells the freshly-launched instance to skip opening a browser — your existing tab reconnects on its own, so you no longer end up with a second one.

## [0.1.30-beta.46] - 2026-06-07

### Fixed

- **Linux user-scope service install now starts the service cleanly.** beta.45 fixed the unit's `ExecStart`, which exposed a deeper race: the service and the still-running local app share the same per-user single-instance lock, so the service exited "already running" before it could bind the port — and the app went dark. Installing now performs a proper hand-off — the local instance steps aside so the service can take the lock and the port — and verifies the service actually *stays up and is serving* before committing (not just that systemd forked it). If it doesn't come up, the install rolls back and the local app is relaunched, so you're never left with nothing on the port.
- **Installing for all users no longer leaves the old process running from a deleted file.** After a machine-wide install relocated the binary to `/opt` and deleted the home AppImage, the already-running instance kept serving from the now-deleted file (it showed up as a stale `(deleted)` entry in the process list and still held the single-instance lock). It now relaunches from `/opt` once the install completes, so the deleted-file process is gone and the app runs from the installed location.

## [0.1.30-beta.45] - 2026-06-07

### Fixed

- **Linux user-scope service install now works.** The user-scope systemd unit pointed `ExecStart` at the AppImage's launch path (e.g. your `~/Downloads` copy) — which systemd refuses to run when the file isn't marked executable (a browser download isn't), and which vanishes if that file is later moved or deleted. The unit now targets a stable, guaranteed-executable binary instead: the shared `/opt` binary when the app is installed machine-wide, otherwise a copy staged under `~/.local/share/WsScrcpyWeb/bin/`. (Found during the 0.1.30 Linux smoke — the service failed to start with `203/EXEC` and the app went dark.)
- **A failed service install no longer leaves the app dead.** The install flow now confirms the service actually reaches the running state before it shuts down the local instance. If the service doesn't come up, the install is rolled back — the half-installed unit is removed, the previous mode is restored, and the app keeps running locally with a clear error — instead of exiting on a blind timer and stranding you with nothing on the port.
- **No more stray tray autostart entry on Linux.** Installing a user-scope service wrote `~/.config/autostart/ws-scrcpy-web-tray.desktop` pointing at a `ws-scrcpy-web-tray` command resolved from `PATH`, but Linux has no tray binary, so the entry was orphaned (and wasn't cleaned up on uninstall). The autostart file is now written only when an actual tray binary is found on disk — never as a bare `PATH` name — so Linux installs no longer leave it behind.

## [0.1.30-beta.44] - 2026-06-06

### Changed

- **Velopack upgraded 1.1.1 → 1.2.0 across all touchpoints** (the npm SDK in `package.json`, the Rust crate in `Cargo.lock`, and the `vpk` CLI pin in `release.yml` for both the Windows and Linux build legs). 1.2.0 is a maintenance release — notably a Linux locator root-path fix (velopack#921) on the AppImage update path and stricter semver validation (velopack#923) — with no API or CLI-flag changes (`--msi` / `--instLocation` unchanged), so the upgrade is drop-in.

## [0.1.30-beta.43] - 2026-06-05

### Changed

- **Installing system-wide now removes the original home AppImage.** When you choose "yes, all users", the final step of the machine-wide install deletes the AppImage you launched from (a true relocate), so you don't keep a stale home copy running alongside the `/opt` one. Re-download if you want a fresh local copy.

## [0.1.30-beta.42] - 2026-06-05

### Changed

- **The Linux "install for all users?" first-run prompt has clearer copy and now requires an explicit choice.** The body spells out both paths — clicking "yes, all users" installs the app to `/opt` with one administrator prompt; clicking "no, me only" leaves it running from wherever you launch it — and the two buttons are labeled to match. The dialog can no longer be dismissed without deciding: the close (×) button is removed and Escape / clicking outside the dialog are ignored, so it no longer silently reappears on the next launch after an accidental dismissal.

## [0.1.30-beta.41] - 2026-06-05

### Added

- **Linux machine-wide install (`/opt`) — parity with the Windows PerMachine MSI.** ws-scrcpy-web can now install system-wide for all users. On first launch the home AppImage offers to install system-wide; accepting relocates the binary to `/opt/ws-scrcpy-web/` via a single `pkexec` and drops a system-wide `/usr/share/applications` desktop entry, so every user launches it under their own login with their own per-user data. Declining runs the app in place and is remembered (no re-nag) — you re-opt-in only through an explicit "install system-wide" action. The home AppImage doubles as a bootstrapper: when a machine-wide install is present it execs the shared `/opt` binary.
- **Uninstall now relaunches in the active user's desktop session (Linux).** Mirroring the Windows active-session model, uninstalling the machine-wide app — by any administrator — relaunches it for the active graphical desktop user on the same web port, discovered via `loginctl`. When there is no active session (headless), it falls back to on-screen guidance instead of leaving an orphaned process.
- **Per-user single-instance guard and service-aware launch (Linux).** A per-user `flock` on `$XDG_RUNTIME_DIR` now blocks the same user from double-launching (whether from `/opt` or from home) — the previous Linux single-instance path was a no-op stub. A local launch while an active system service is running defers to the service (opens its URL) instead of starting a second server.

### Changed

- **Linux system-scope state moved to `/var/opt` (FHS), and the system service install is gated on a machine-wide install.** The binary and bundled dependencies live in `/opt/ws-scrcpy-web/` (SELinux `bin_t`); variable state — config, logs, and auto-updated dependencies — now lives in `/var/opt/ws-scrcpy-web/` (`var_lib_t`), replacing the former `/opt/ws-scrcpy-web/data`. The **system**-scope service radio is disabled (with an explanatory note) until the app is installed system-wide; the user-scope service stays available in both modes.
- **In-app updates and migration for machine-wide installs.** In system-service mode the root service updates `/opt` + `/var/opt` directly with no prompt (headless self-update); in machine-wide-but-no-service mode an app-binary update takes a single `pkexec` and swaps the running `/opt` binary by rename (avoiding `ETXTBSY`), relaunching after exit so the single-instance lock releases first. A newer home AppImage over an older `/opt` install is detected and offered as an update. An existing legacy system install under `/opt/ws-scrcpy-web/data` is detected and migrated to `/var/opt` on upgrade in a single `pkexec` (stop/disable the old unit, remove the old tree and its SELinux rule, set up `/var/opt`, reinstall the unit), carrying over your web port and install mode.

### Fixed

- **System-scope uninstall now removes both SELinux `fcontext` rules.** A system install registers two `semanage fcontext` rules (the `/opt` tree and the variable-state path), but uninstall removed only the tree rule, leaving a stale `var_lib_t` entry behind. Uninstall now deletes both.

### Docs

- **README:** corrected the Linux AppImage download name to the channel-suffixed `WsScrcpyWeb-linux-stable.AppImage` / `WsScrcpyWeb-linux-beta.AppImage`, and rewrote the libfuse2 section — the AppImage now bundles the static type-2 runtime, so it launches without host `libfuse2`; the libfuse2 note now scopes to the in-app updater only.
- **TECHNICAL_GUIDE:** documented Linux service mode (systemd; user/system scopes; SELinux `/opt` staging), the Linux launcher subcommands, and the Linux download-and-swap update apply (sections 19/20/22); corrected the reset-prompts field list (23.4) and the dependency version table (12).
- **THIRD-PARTY-NOTICES:** added attribution for the bundled MIT runtime dependencies (`ws`, `@xterm/*`, `node-pty`, `velopack`).
- Misc: self-contained the SignPath disclosure (RELEASING) and removed references to an internal-only file from RELEASING / PROGRAMDATA-MIGRATION; fixed the spec/plan paths in CONTRIBUTING; completed the localStorage inventory in PRIVACY.

## [0.1.30-beta.40] - 2026-06-03

### Fixed

- **Linux system-scope service install now uses persistent, self-contained `/opt` paths instead of `/tmp` + the installing user's home.** A system-scope install left the root service mis-pathed: its `config.json` landed in `/tmp/WsScrcpyWeb` (ephemeral — wiped on reboot) because the unit set no `DATA_ROOT` and a root service has no `HOME`, and it ran `node`/`adb` from the installing user's `~/.local/share/.../dependencies` (fragile, a root-executing-user-writable-binary surface, and a Local-Dependencies-Only violation). The install now points the unit's `DATA_ROOT` + `DEPS_PATH` at `/opt/ws-scrcpy-web/{data,dependencies}`, copies the deps into `/opt` (the tree is `bin_t`-labeled so `init_t` can exec them; the data dir gets a more-specific `var_lib_t` rule so the service can write it under SELinux), and seeds the service's `config.json` (`installMode`, `firstRunComplete`, the user's web port) — so the service reads a correct, persistent config (no stray WelcomeModal), survives reboots, runs the app's own deps, and the post-install browser hand-off lands on the same port. As defense-in-depth, Rust `data_root_for_linux` no longer silently falls back to `/tmp` when nothing is set; it fails loudly so a misconfiguration is caught. (The system-scope uninstall→relaunch hand-off is a separate follow-up.)
- **"Reset welcome and bookmark prompts" now fully clears the per-port bookmark dismissal.** `WelcomeModal` and `ServiceFirstRunModal` eagerly PATCHed `bookmarkDismissedForPort` to the current port in their constructors. Because the reset re-shows the welcome modal (it sets `firstRunComplete: false`), that eager write re-stamped the current port over the reset's `null` — so the bookmark reminder stayed suppressed for that port. The eager stamp was redundant (modal priority is already gated in `index.ts`, and each modal's completion path stamps the port legitimately) and has been removed.
- **README points to the real "stop server & exit" location.** The Linux "no tray icon" note directed users to a nonexistent "Settings → Server → Stop Server"; it now points to "Settings → App → stop server & exit" (where the button shipped in beta.39), and the button is listed in the Configuration section.

## [0.1.30-beta.39] - 2026-06-02

### Added

- **"Stop server & exit" button (Settings → App).** A new button cleanly stops the server and closes the app on every platform. It confirms first, then runs graceful teardown — stopping the adb daemon and releasing active device streams — before exiting, and closes the browser tab (falling back to an "app stopped — you can close this tab" page when the browser blocks self-close). On Windows it also reaps the standalone tray helper, which is spawned detached and would otherwise be left orphaned pointing at a dead launcher (the reap is skipped during an in-app update / uninstall handoff, which relaunch and keep their tray). The button is disabled with an explanatory note in service mode, where the OS service manager owns the lifecycle. It reuses the existing `/api/server/shutdown` endpoint, which now runs the same graceful teardown the `SIGINT`/`SIGTERM` path does — fixing a latent case where a tray- or endpoint-initiated shutdown exited directly and left the adb daemon orphaned.

### Fixed

- **The Linux Rust data-root resolver now honors `DATA_ROOT`.** `data_root_for_linux` followed only `XDG_DATA_HOME > HOME`, while the Node side (`resolveDataRoot`) honors `DATA_ROOT > XDG_DATA_HOME > ~/.local/share`. An explicit `DATA_ROOT` override is now respected on the Rust side too, across **both** of its callers — the launcher spawn path (`Paths::compute`) and the service-teardown / tray-reap path (`data_root_from_env`) — so they cannot diverge from the Node child's data root.
- **The system-scope service uninstall confirmation renders as neutral info, not an error.** The "service removed — relaunch the app manually" follow-up was shown through the error renderer (red text + a "retry" button) though it is an informational success; it now renders as a plain status line.

## [0.1.30-beta.38] - 2026-06-02

### Added

- **In-app updates now apply in Linux service mode (user and system scope).** Previously only local-mode Linux updates applied; service mode silently no-op'd (it routed to Velopack's AppImage-incompatible apply). The same download → SHA-256-verify → swap machinery is now used for service mode: a launcher helper, launched out-of-cgroup via `systemd-run`, stops the unit → swaps the AppImage → (system scope) re-applies the `bin_t` SELinux label → starts the unit. **user-service** updates the home AppImage via the user manager; **system-service** updates the `/opt` staged copy as root via the system manager — no polkit prompt, so a system service can self-update headlessly. Windows and Linux-local apply paths are unchanged.

### Changed

- **Velopack synced to 1.1.1 across all touchpoints.** Dependabot (#279) bumped only the npm SDK to 1.1.1, leaving the Rust crate (`Cargo.lock`) and the `vpk` CLI pin (`release.yml`) at 1.0.1 — a 3-way skew (the SDK and CLI share a serialization protocol). The Rust crate and `vpk` CLI are now 1.1.1 too. 1.1.1 ships the type-2 AppImage runtime (embedded FUSE), which paves the way to drop the `libfuse2` first-run gate in a follow-up, once verified on a no-libfuse2 distro.

### Fixed

- **The auto-release version-bump now commits `Cargo.lock`.** beta.37 taught `npm run version:bump` to sync the workspace crate versions in `Cargo.lock`, but the auto-release bump-PR commit was assembled from a fixed three-file list (`package.json`/`Cargo.toml`/`CHANGELOG.md`) that dropped the lock change — so the lockfile still lagged through CI-cut releases. `Cargo.lock` is now part of the bump commit, and the beta.37 lag has been resynced.

## [0.1.30-beta.37] - 2026-06-02

### Changed

- **Confirmation dialogs now use the white-outline button style.** The "Root/Administrative Privileges Required" (service install and uninstall) and "End Shell Session" confirm dialogs had solid light-fill buttons; their cancel and confirm buttons now use the shared white-outline button style (white outline + white text, transparent) introduced for the welcome, bookmark, and service-mode modals in beta.29, so every modal button matches.

### Fixed

- **The Linux service-scope radios show which scope is active again when a service is installed.** While a service was installed the user/system scope radios used the `disabled` attribute, and Chromium desaturates `accent-color` on disabled controls — so the selected dot rendered as washed-out gray and you couldn't tell which scope was active. The radios are now kept enabled and made read-only via `pointer-events: none` + `tabindex="-1"`, so the blue selected dot stays visible. (Scope detection itself was already correct; it now has unit-test coverage.)
- **`npm run version:bump` now keeps `Cargo.lock` in sync.** The bump script updated `package.json` and `Cargo.toml` but not `Cargo.lock`, so the workspace crates' resolved versions in the lockfile lagged the manifest. The script now also rewrites the `ws-scrcpy-web-{common,launcher,tray}` version entries in `Cargo.lock` by text edit (so it still runs in the toolchain-less auto-release bump job), and the existing lag has been resynced.

## [0.1.30-beta.36] - 2026-06-02

### Changed

- **v0.1.30-beta.36 is a no-op companion to beta.35** — identical code, published as the update *target* to validate the #27 relaunch fix end-to-end. From a beta.35 instance, run the full failing path — install a user-scope service → uninstall it (relaunch via `systemd-run --collect`) → update — and confirm it swaps **and auto-relaunches** onto beta.36 unattended.

## [0.1.30-beta.35] - 2026-06-02

### Fixed

- **Linux local-mode update now auto-relaunches after the swap (#27, follow-up to beta.33).** beta.33 made the apply helper survive and the binary swap succeed, but the *relaunch* still failed in the service-uninstall case: the helper spawned `systemd-run --user --collect <app>` with `.spawn()` and exited immediately — and because the helper itself runs in its own `--collect` transient unit, exiting reaped that unit's cgroup and killed the `systemd-run` child before it could register the relaunch unit, so the swapped new version never started (the update "succeeded" on disk but the app didn't come back). The relaunch now uses `.status()` (waits for `systemd-run` to register the user-manager-owned transient unit before the helper exits), mirroring the service-teardown relaunch; the non-systemd path still detached-spawns directly. The TS spawn side awaits `systemd-run`'s registration the same way. Net: a local update — including right after a user-scope service uninstall — now swaps **and** relaunches onto the new version unattended.

## [0.1.30-beta.34] - 2026-06-02

### Changed

- **v0.1.30-beta.34 is a no-op companion to beta.33** — identical code, published purely as the update *target* to validate the #27 local-apply fix end-to-end. The fix only takes effect once you're running a version that has it, so validation requires updating **from** beta.33: from a beta.33 instance — especially one relaunched after a **user-scope service uninstall** (the `systemd-run --collect` case that was failing) — update to beta.34 and confirm the AppImage swaps and the app relaunches on beta.34.

## [0.1.30-beta.33] - 2026-06-02

### Fixed

- **Linux local-mode in-app update no longer silently fails to swap (#27).** The update downloads and SHA-256-verifies the new AppImage, then hands off to an out-of-mount helper to swap `$APPIMAGE` and relaunch. That helper was spawned with a plain `detached: true`, which keeps it in the *app's* cgroup — so when the app was running inside a `systemd-run --collect` transient unit (e.g. an instance relaunched by the service-uninstall teardown), the unit's cgroup was reaped on the app's exit and the helper was **killed before it swapped**: the update appeared to hang and the app stayed on the old version (a reboot "fixed" it by returning to a normally-launched instance). The helper now runs in its **own** `systemd-run --user --collect` transient unit (separate cgroup), falling back to `setsid` then a bare detached spawn on non-systemd hosts; and it relaunches the swapped AppImage the same way so the new instance survives the helper's exit. The helper also clears the staged file + the apply-update marker on completion. A normally-launched update was unaffected; this fixes the update-after-service-uninstall case. Windows + Linux service mode unchanged.

## [0.1.30-beta.32] - 2026-06-02

> Note: the beta.31 version number was skipped — the auto-release flow cut these changes as beta.32. There was no public beta.31 release.

Fixes for issues found smoke-testing **beta.30**'s Linux service mode on real Fedora 44 (SELinux enforcing), plus a bookmark global-dismiss option. Windows service mode and Linux local mode are byte-for-byte unchanged; there are no launcher/Rust changes.

### Added

- **Global bookmark dismissal.** The bookmark reminder (`PortChangeModal`) gains a second option — "don't show again — ever, even when the port changes" — gated behind a confirmation dialog and persisted as `bookmarkDismissedGlobally` in `config.json`. Checking it supersedes and disables the per-port checkbox. "Reset welcome and bookmark prompts" now clears it as well.

### Fixed

- **Linux system-scope service uninstall now tears down under SELinux.** The teardown handoff exec'd the launcher helper from `~/.local/share/…` (`data_home_t`), which SELinux (Fedora enforcing) denies `init_t` from executing — so a system-scope uninstall silently failed and the service persisted. System install now also stages the helper into `/opt/ws-scrcpy-web/` (labeled `bin_t` by the existing fcontext rule), and uninstall execs that copy via `systemd-run --system`, wrapped in `pkexec` when the triggering process isn't already root. User-scope uninstall is unchanged.
- **systemd `StartLimit*` keys moved to `[Unit]`.** `StartLimitIntervalSec`/`StartLimitBurst` were emitted in `[Service]`, where systemd ignores them — so the restart cap never applied and a failing unit restarted every 5 s indefinitely. They now live in `[Unit]`.
- **No more orphaned/concurrent local instances after a Linux service install.** The post-install local-instance exit was gated to Windows; on Linux the originating local app lingered (up to three concurrent instances were observed) and held the web port. It now exits after a successful install on Linux too.
- **No false "port discovery timed out" after install.** When the service reclaims the same web port — now the common case, since the local instance exits — the install poll detects the local server going away and reconnects to the same URL after a short grace, instead of reporting an error. The port-shift navigate path (used on Windows) is unchanged.
- **Install-scope radio contrast.** When a service is installed the scope radios are disabled and were muted to `opacity:0.5` with no `accent-color`, hiding the selected dot; they now use `accent-color:#5b9aff` and a lifted `0.65` disabled opacity.

### Docs

- **README:** corrected the systemd unit name to `WsScrcpyWeb.service` and scope-qualified the "do not move the AppImage" caveat — a system-scope service runs the staged `/opt/ws-scrcpy-web/` copy, so only a user-scope service is affected by moving the home AppImage.

## [0.1.30-beta.30] - 2026-06-02

### Fixed

- **Linux system-scope service install now starts under SELinux (item 33).** The system unit's `ExecStart` was the user-home `$APPIMAGE`, but systemd runs system units under the `init_t` domain and SELinux-enforcing (Fedora) denies `init_t` exec of a `user_home_t` file — so the service failed to start and restart-looped on a repeating AVC. System-scope install now stages the AppImage to a root-owned `/opt/ws-scrcpy-web/`, labels it `bin_t` (persistent `semanage fcontext` + `restorecon`, with a `chcon` fallback for minimal images — all best-effort and isolated so a label failure on a non-SELinux distro doesn't abort the install), and points the unit's `ExecStart` there. User scope is unchanged (runs as the unconfined user from the home AppImage).
- **Linux service uninstall now tears down cleanly and returns to local mode (item 32).** Uninstall previously ran `systemctl disable --now` from inside the service's own cgroup, killing the calling process mid-operation (leaving stragglers and a non-functional app). It now hands off to an out-of-cgroup helper launched via `systemd-run` (a transient unit that survives stopping the service unit): the helper stops → disables → `reset-failed` → removes the unit (and, for system scope, the `/opt` staging plus the SELinux `fcontext` rule) → reaps the escaped adb daemon → and on user scope relaunches the home AppImage in local mode via its own transient unit. Windows uninstall is byte-for-byte unchanged.

### Changed

- **Linux service-mode OS tools now resolve to absolute paths (Local-Dependencies-Only).** `systemctl`, `pkexec`, `loginctl`, `ldconfig`, `systemd-run`, `cp`, `chmod`, `restorecon`, `chcon`, and `semanage` are invoked by absolute path (resolved across `/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`) instead of by bare name, closing the `$PATH`-hijack surface — mirroring the Windows `System32` hardening.

## [0.1.30-beta.29] - 2026-06-01

### Changed

- **Consistent modal button styling (all platforms).** The welcome modal's install-service buttons use white text (was blue), and the bookmark (`PortChangeModal`) + service-first-run (`ServiceFirstRunModal`) "got it" buttons now get the same white-outline / white-text / mono treatment — they previously fell back to the browser-default button because their `.modal-button` class had no CSS. All three modals now match the app's outline-button motif.

## [0.1.30-beta.28] - 2026-06-01

### Changed

- **v0.1.30-beta.28 is a no-op companion release to beta.27** — identical code, published as the upgrade target for verifying the new download-based Linux in-app update apply: install beta.27 in user mode on Linux, click update, and confirm the "updating…" overlay appears (above Settings), the AppImage is downloaded + SHA-256-verified + swapped, and the app relaunches on beta.28.

## [0.1.30-beta.27] - 2026-06-01

### Fixed

- **Linux in-app updates now actually apply (fourth Linux updater fix — the real one).** beta.25's `waitExitThenApplyUpdate(restart=true)` was inert on Linux: Velopack 1.0.1's `UpdateNix apply`, invoked with only `--root <appimage>`, re-derives its own locator via `FromSpecifiedRootDir` and fails the `UpdateExePath.exists()` check (`locator.rs:114`) — aborting in under a millisecond with "Update.exe does not exist in the expected path", before any file is touched (confirmed on real Fedora via `/tmp/velopack.log`, mode- and restart-independent). Linux local-mode apply no longer uses Velopack's updater: it downloads the published AppImage from the GitHub release, verifies it against the release `SHA256SUMS`, and hands off to an out-of-mount launcher helper (`--linux-apply`) that backs up + swaps `$APPIMAGE` and relaunches it. Velopack 1.1.1 documents no fix for this path, so the dependency is unchanged. Windows + Linux service mode are byte-for-byte unchanged.
- **Upgrading overlay no longer hides behind the Settings dialog.** The `UpgradingOverlay` was a `z-index:99999` div on `document.body`, but the Settings modal is a native `<dialog>` opened with `showModal()` — the browser top layer, which paints above the normal DOM regardless of z-index, so the overlay (and its "reopen the url" timeout fallback) was invisible when apply failed. The overlay is now itself a top-layer `<dialog>`.

### Changed

- **Linux discovery no longer pre-downloads the unused Velopack nupkg.** With apply fetching the AppImage directly, the ~60 MB nupkg is never used on Linux, so `checkForUpdates` skips it there.

## [0.1.30-beta.26] - 2026-06-01

### Changed

- **v0.1.30-beta.26 is a no-op companion release to beta.25** — identical code, published as the update target for verifying the now-fixed Linux in-app update APPLY path (install beta.25, click update, confirm the "updating…" overlay appears and the app reloads on beta.26).

## [0.1.30-beta.25] - 2026-06-01

### Added

- **"Updating…" handoff overlay for Linux in-app updates.** On a `mode:'reconnect'` apply response, the client shows a full-viewport `UpgradingOverlay` and polls the same origin until the relaunched app answers on the new version, then reloads — with a bookmark-URL fallback if it doesn't return within ~60s (so you're never stranded). Windows keeps its operation-server redirect; the reconnect path is gated on the Linux-only `mode` flag. (PR #246.)

### Fixed

- **Linux in-app updates now apply and relaunch (third + final Linux updater fix).** After beta.23 fixed discovery (locator + per-platform feed), *applying* an update on Linux killed the app without updating: local-mode `applyUpdate` spawned the Windows operation-server helper (`ws-scrcpy-web-launcher.exe`), which ENOENTs on Linux, so Velopack's apply never ran and the deferred `process.exit` took the app down (re-running the AppImage came back on the old version). Linux local-mode now calls `waitExitThenApplyUpdate(restart=true)` directly — Velopack applies on exit and relaunches the AppImage, which rebinds the freed web port. Windows is byte-for-byte unchanged. (PR #246.)

## [0.1.30-beta.24] - 2026-06-01

### Changed

- **v0.1.30-beta.24 is a no-op companion release to beta.23** — identical code, published solely as the update target for verifying the now-fixed Linux in-app updater (install beta.23, confirm it auto-updates to beta.24). The no-op-companion practice was retired for the stable Windows updater (see `docs/RELEASING.md`), but is re-used here specifically to verify the Linux updater end-to-end.

## [0.1.30-beta.23] - 2026-06-01

### Fixed

- **Linux in-app updates: `UpdateManager` no longer fails to construct.** beta.21 (#237) passed no locator on Linux, delegating to Velopack's `auto_locate_app_manifest`. But that function (velopack 1.0.1 `lib-rust/src/locator.rs`) locates the install by searching **`std::env::current_exe()`** for `/usr/bin/`, and our server runs under the Node binary in `<dataRoot>/dependencies/node/` (Local-Dependencies-Only) — no `/usr/bin/` segment — so it returned "Could not locate '/usr/bin/'", construction threw, `init()` nulled `mgr`, and every check silently no-oped. The Linux locator is now hand-built and anchored on `__dirname` (the bundle at `<mount>/usr/bin/dist`, reliably under the mount): contents dir = `installRoot/bin` = `<mount>/usr/bin`, mirroring Velopack's own Linux output. (`$APPIMAGE` only sets `RootAppDir`; it does not drive install-root discovery, contrary to the beta.21 assumption.) (PR #242.)
- **Linux in-app updates: the feed now contains an installable Linux package.** Even with the locator fixed, the app queried `releases.{beta,stable}.json` — which list only the Windows package — while the Linux build packed channel `linux` and never uploaded its feed/nupkg. Linux now uses per-platform channels: the app queries `linux-<channel>` (`UpdateService.resolveExplicitChannel`), `package-linux.mjs` packs `--channel linux-<beta|stable>` (+ `-o Releases`), and `release.yml` uploads the `releases.linux-<channel>.json` feed + Linux `.nupkg`. Windows packaging is unchanged. (PR #242.)

### Security

- **`dependabot-auto-merge.yml` no longer grants a workflow-level write token.** The top-level `permissions:` block granted `contents: write` + `pull-requests: write` to the entire workflow; the `auto-merge` job now declares those writes itself and the workflow default drops to `contents: read`. Closes the high-severity `TokenPermissionsID` (OpenSSF Scorecard / CodeQL) code-scanning alert. Mirrors the `release.yml` hardening that closed Scorecard alert #16.

## [0.1.30-beta.22] - 2026-05-28

### Fixed

- **Linux in-app updates now actually work (corrects beta.19's attempted fix).** beta.19 (#230) hand-built `VelopackLocatorConfig` on Linux from `path.resolve(__dirname, '..', '..')`, but that Windows-shaped arithmetic is off by one level on the AppImage: the payload sits at `<mount>/usr/bin/dist` (one deeper than Windows' `<root>/current/dist`), so `installRoot` resolved to `<mount>/usr` and `path.join(installRoot,'usr','bin')` produced a doubled `<mount>/usr/usr/bin`. Velopack couldn't find `UpdateNix`/`sq.version` there, `UpdateManager` construction threw, `init()`'s catch nulled `mgr`, and every update check silently no-oped. Fixed by passing **no** locator on Linux and delegating to Velopack's native `auto_locate_app_manifest` (which derives the correct paths from `$APPIMAGE`); Windows keeps its explicit locator. A `platform` injection seam on `UpdateService` lets both branches be unit-tested on any host — the original bug hid because tests only ran the host-platform branch. (PR #237; shipped in beta.21 + beta.22.)
- **Linux service install now produces a service that actually runs.** The systemd unit's `ExecStart` was `process.execPath`, which in the server process is the Node binary (the server runs as a Node child of the launcher), not the launcher/AppImage. systemd started Node with no script argument; under its `/dev/null` stdin Node read EOF and exited immediately, so the service never bound a port, never auto-shifted on collision, the install-flow redirect timed out ("couldn't find the new port"), and status read "stopped." Fixed by using the stable `$APPIMAGE` entry as `ExecStart` (running it re-mounts and runs the launcher → server binds + auto-shifts the port via PortPicker), falling back to `process.execPath` for from-source runs. Applies to both user and system scope. (PR #237.)
- **Linux service scope radio now reflects the installed scope.** `/api/service/status` now reports the authoritative scope from `SystemdClient.resolveActiveScope()` (which systemd unit file exists on disk) via a new optional `ServiceClient.getInstalledScope()`; the settings modal selects the scope radio from that, falling back to mapping all four `installMode` forms instead of only the two `-service` forms. Pre-fix a drifted or reverted `installMode` left both radios unselected on an installed service. (PR #237.)

### Changed

- **v0.1.30-beta.22 is a no-op companion release to beta.21** — identical code, published solely as the update target for verifying the now-fixed Linux in-app updater (install beta.21, confirm it auto-updates to beta.22). See `docs/RELEASING.md` "no-op companion releases."

## [0.1.30-beta.21] - 2026-05-28

## [0.1.30-beta.20] - 2026-05-28

### Changed

- **Settings modal controls column now flexes to fill remaining width** (`grid-template-columns: [labels] 20rem [controls] 1fr` — was `[labels] 20rem [controls] 16rem [end] 1fr`). The pre-fix fixed 16rem controls column was sized against Windows font rendering ("not installed — install?" ≈ 231px at 13px monospace, fit). On Linux 1920x1080 unscaled the same monospace string renders ~10% wider and wrapped to two lines, along with "system (req. sudo)" radios and other steady-state controls. Flexing controls to `1fr` gives Linux the breathing room without affecting Windows visually (controls hug left via `.settings-control justify-content: flex-start`; extra width on Windows is just empty space to the right of each control).
- **Server section label tightened** from "save restarts & redirects to new port" to "save restarts & redirects" — the "to new port" suffix is implicit (saving the port field obviously redirects to that port) and was the longest steady-state label string, putting pressure on the 20rem labels column on Linux.

## [0.1.30-beta.19] - 2026-05-28

### Changed

- **Settings modal Linux scope chooser now always renders, even when the service is installed.** When the service is installed, the radios are pre-selected from the active install mode (`user-service` → user, `system-service` → system) and disabled — switching scope is still a deliberate uninstall→reinstall operation (systemd user-scope and system-scope unit files can't coexist for the same service name), but now the user can see at a glance which scope they picked. Pre-fix the row was hidden entirely once installed and there was no in-UI way to tell the active scope. Disabled-radio labels render with `opacity: 0.5` + `cursor: not-allowed` via a `:has(input:disabled)` rule. `ServiceStatusResponse` now carries `installMode` so the frontend doesn't need a second endpoint to populate the row.
- **Settings modal Linux scope chooser now lives in a standard 2-column grid row** matching the update channel row. Description on the left ("service scope"), radios on the right ("user" / "system (req. sudo)"). The pre-v0.1.30 implementation rendered the chooser as a `<fieldset>` spanning both columns, which (a) didn't match any other settings row and (b) starved the install-button row below it of horizontal space on narrower modal widths, causing the button text "not installed — install?" to wrap to two lines. Removed the orphaned `.settings-scope-fieldset` CSS as part of the cleanup.

### Fixed

- **Linux system-scope service install now triggers the pkexec password prompt as designed.** A stale guard in `ServiceApi.handleInstall` (predating PR #211) returned 403 with the message *"system scope requires root. Relaunch the AppImage with sudo, or pick user scope."* whenever the API received a `scope: 'system'` request from a non-root process — short-circuiting before `SystemdClient.install()` (which was rewritten in PR #211 to elevate via pkexec) was ever reached. The guard was a holdover from when `SystemdClient` also threw on non-root system-scope, "doing it at the API boundary lets us return a clean HTTP error code." `SystemdClient` no longer throws there. Removed the guard so the request falls through to the pkexec path. Paired updates: `AdminConfirmModal.ts` Linux confirmation text rewritten from *"the appimage must be launched with sudo"* to *"polkit will show a password prompt next."* The 403-asserting test in `ServiceApi.test.ts` was inverted to confirm `installFn` IS called with `scope: 'system'` and the API returns 200; pkexec mechanics remain `SystemdClient`'s responsibility.
- **Linux in-app updates now work.** `UpdateService` built `VelopackLocatorConfig` with Windows-shape paths (`UpdateExePath: <root>/Update.exe`, `CurrentBinaryDir: <root>/current`, etc.) on every platform. Velopack 1.0.1's lib-rust `auto_locate_app_manifest` validates `UpdateNix` existence at the configured path before returning, so `UpdateManager` construction threw on every Linux AppImage launch. Beta.7's PR #216 added an `mgr === null` guard in `reconfigure()` to mask the throw at the cost of silent no-op updates. Now platform-branched: Windows keeps the Squirrel-style `<installRoot>/current/` layout; Linux mirrors the Velopack Linux locator exactly — `RootAppDir = $APPIMAGE`, `UpdateExePath = <mount>/usr/bin/UpdateNix`, `PackagesDir = /var/tmp/velopack/WsScrcpyWeb/packages`, `ManifestPath = <mount>/usr/bin/sq.version`, `CurrentBinaryDir = <mount>/usr/bin`, `IsPortable = true`. The `mgr === null` guard is retained as defensive belt-and-suspenders only.

### Changed

- `release.yml` Publish step: `make_latest: 'legacy'` → `make_latest: true`. The legacy value was intended to fix releases-page sort drift but caused GitHub's Latest badge to stick at `v0.1.30-beta.9` across the entire beta.10–18 push on 2026-05-28, making 9 newer betas invisible to Velopack's `GithubSource` (which queries `/releases/latest` to discover the newest release in the configured channel). Forcing every release to claim Latest restores discovery; sort order will be addressed separately if it regresses.

### Removed

- v0.1.30-beta.3 through v0.1.30-beta.17 GitHub releases. They were iterative UI-polish + Linux-debug intermediates that have no value to anyone outside testing. v0.1.30-beta.18 absorbs all their content and remains the discoverable beta. Tags are preserved in git history; only the GitHub releases (and their attached assets) were deleted.

## [0.1.30-beta.18] - 2026-05-28

### Changed

- Device card button internal padding reduced: modal-launch buttons `0.3rem 0.75rem` → `0.15rem 0.5rem`; disconnect + sleep-wake `4px 10px` → `2px 8px`. Text size unchanged.
- All device card buttons left-aligned within their grid cells (modal-launch + action). Cell padding (`0 8px`) provides offset from the gray cell border.
- Device card grid cells uniform height (`36px` with `box-sizing: border-box`) across both the services grid and the device-actions row, so all three rows are the same height. Previously the modal-launch row 2 was shortest (button content without icon), and the action row was tallest (heavier button styling); now all three render identical.

## [0.1.30-beta.17] - 2026-05-28

### Fixed

- Device card horizontal padding now symmetric (8px 14px); the 3px green/red active-state left border is outside this padding so it doesn't unbalance the content area.
- Device card grid dividers now render crisp (no sub-pixel anti-aliasing). The previous attempt used 1px grid-track dividers (`grid-template-columns: 1fr 1px 1fr`), which position based on neighbor auto-tracks that often land on sub-pixel boundaries — the browser anti-aliased the line across two physical pixels, making it thicker and dimmer than the outer borders. Switched to cell-border drawing: `.desc-block` items stretch to fill their grid cells and get `border-right` / `border-bottom` via `:nth-child` to draw the cross; action buttons are now wrapped in `.action-cell` divs with the same treatment. Borders sit at element edges (always integer pixels) and render at the same crispness as the outer card border.
- Blue button border moved from `.desc-block` (now the cell) to the inner `.action-button` / `<a>` (the actual button shape). Visual unchanged — blue-bordered button sits centered inside a gray-bordered cell.

## [0.1.30-beta.16] - 2026-05-28

### Changed

- "check for updates" button (Dependencies section) now uses green border + text (`var(--success-color)`), matching the "turn on" sleep-wake button.
- Network-discovery scan buttons (quick scan, scan network, manually add) now use orange border + text (`var(--warning-color)`).
- `--warning-color` (dark theme) changed from amber `#fbbf24` to orange `#fb923c` for a clearer "not yellow" orange. Light theme `#b45309` (already orange-700) unchanged. `.dep-warn` status badge follows the new orange.

## [0.1.30-beta.15] - 2026-05-28

> Note: v0.1.30-beta.14 was tagged but its squash-merge silently failed, so the beta.14 release artifacts contain beta.13 content. This release combines everything that was meant for beta.14 plus the table-grid additions below.

### Changed

- `.dep-btn` button border (3 scan-section buttons + "check for updates" button) changed from `var(--text-color)` (white) to `#5b9aff` (matching their blue text).
- Device card modal-launch + action buttons centered within their grid cells (`justify-items: start` → `center`).
- Device card button grids redrawn as full table-style grids with both outer (left/right/top/bottom) and inner (vertical between columns, horizontal between modal-launch rows) borders. Dividers implemented as real 1px grid tracks (`grid-template-columns: 1fr 1px 1fr`, `grid-template-rows: auto 1px auto`) so they land on integer pixel positions regardless of card width — fixes the sub-pixel anti-aliasing artifact where the vertical divider appeared thicker/lighter on cards whose width didn't divide evenly into 2.

## [0.1.30-beta.13] - 2026-05-28

### Changed

- Device card button borders now match their text color: disconnect red, turn on green, turn off red, "checking…" gray, modal-launch buttons (shell/list files/connect/config stream) blue.
- Card inner padding shifted asymmetric (8px / 8px / 8px / 20px — left bumped 8 → 20). Card outer width unchanged; the inner content shifts right to balance the open whitespace on the right of the value column.

## [0.1.30-beta.12] - 2026-05-28

### Changed

- Device card separator spacing equalized: gap above the modal-launch buttons now matches the gap above the action buttons (services `padding-top` 4px → 8px).
- Action button borders unified with the modal-launch button color (`var(--text-color)`); text colors stay red (disconnect), green (turn on), red (turn off), gray (checking…).
- Action buttons aligned to the same 2-column grid as the modal-launch buttons: disconnect under the left column (shell / list files), turn-on/off under the right column (connect / config stream).

## [0.1.30-beta.11] - 2026-05-28

### Changed

- Device card layout: action buttons (disconnect + turn on/off) moved to the bottom of the card. Modal-launch buttons (shell, list files, connect, config stream) shift up accordingly.
- "opens in modal" label removed; the four blue modal-launch buttons are self-explanatory and the label was making cards taller than needed.

## [0.1.30-beta.10] - 2026-05-28

### Changed

- Device card polish: thin border-top separator above the disconnect/turn-on/off action row (matches the "opens in modal" services separator); label-to-value gap widened from 8px to 24px so info reads less cramped; gap between disconnect and turn-on/off buttons widened from 8px to 20px.

## [0.1.30-beta.9] - 2026-05-28

### Fixed

- **Linux device card overflow.** Disconnect + turn-on/off buttons moved out of the device-info table cell (`<td rowSpan=2>`) into a dedicated `<div class="device-actions">` sibling row, centered horizontally. Linux's wider mono-font rendering used to push the table layout past the card border when actions were a rowSpan cell -- clipping the "turn off" button and the Device Name pencil edit icon. Buttons now sit in their own row below the SDK info, centered, with no clipping on either platform.

## [0.1.30-beta.8] - 2026-05-28

### Changed

- **PortChangeModal dismissal moved from localStorage to config.json.** Adds `bookmarkDismissedForPort: number | null` field to `AppConfig`; defaults to `null`. Stores the last-acknowledged web port; modal re-shows whenever the current web port differs from this value. The localStorage version was unreliable on Linux AppImage where the browser may treat each launch as a different origin, causing the modal to appear repeatedly. Deletes `src/app/client/firstRunGate.ts` and its tests; all modal-dismissal state now lives server-side in `config.json` alongside `firstRunComplete` and `serviceFirstRunSeen`.

## [0.1.30-beta.7] - 2026-05-27

### Fixed

- **Linux updates error on channel change.** `reconfigure()` now skips UpdateManager reconstruction when `mgr` is null (init couldn't construct it on Linux AppImage where Velopack SDK has no `Update.exe` equivalent). Prevents "reconfigure failed" error in Settings > Updates.
- **Device card clipping.** Remove `overflow:hidden` from device card container -- it was clipping the pencil edit button and the right edge of the "turn off" button.

## [0.1.30-beta.6] - 2026-05-27

### Fixed

- Device card layout regression: remove `table-layout:fixed` from device info table -- it collapsed the label column to ~3px, causing device info labels to overlay values and "turn off" button text to overflow its border.

## [0.1.30-beta.5] - 2026-05-28

## [0.1.30-beta.4] - 2026-05-28

## [0.1.30-beta.3] - 2026-05-27

## [0.1.30-beta.2] - 2026-05-27

## [0.1.30-beta.1] - 2026-05-27

## [0.1.29] - 2026-05-27

### Changed

- **Velopack upgraded from prerelease 0.0.1589-ga2c5a97 to stable 1.0.1.** Bumped across all four touchpoints: Rust crate (`Cargo.toml`), npm package (`package.json`), and vpk CLI pin (`release.yml`, both build-windows and build-linux jobs). Zero API changes -- all Rust builder patterns, npm exports, and CLI flags are preserved. The `--msi` flag now produces a true Windows Installer MSI (improved per-machine support, proper installer UI) instead of the older Squirrel-style wrapper.
- **Automated release pipeline.** New `auto-release.yml` workflow automates version bump + tag push on labeled PR merges. Add `release:beta` or `release:stable` label to a PR; on merge, the pipeline computes the next version, creates a bump PR, and after CI passes, pushes the tag to trigger the full build + publish.

### Fixed

- **Service uninstall no longer races Servy's recovery timer.** Replaced the fire-and-forget `post-stop.bat` uninstall path with a launcher-driven approach: the launcher spawns a detached process that calls `servy-cli stop` (putting Servy in stopping state, which disables recovery) followed by `servy-cli uninstall` and local-mode launcher spawn. Uses Task Scheduler to escape the Servy job object. The launcher blocks until Servy's stop signal arrives, eliminating the timing dependency that caused the uninstall to hang indefinitely.
- **Shell close confirmation redesigned.** Replaced the raw inline-styled `<dialog>` with a proper `ShellCloseConfirmModal` extending the Modal base class -- same title bar, theme toggle, glassmorphism frame, and right-aligned footer buttons as the service install/uninstall modal.
- **Shell button no longer grayed out in service mode.** Node-pty staging guard now correctly detects the prebuilt binary, preventing the shell feature from being disabled when running as a Windows service.

### Removed

- **Iterative bug-test releases cleaned from GitHub Releases.** Deleted: v0.1.29-beta.1 through beta.10 (service uninstall + shell modal + CI pipeline iterations). Orphaned git tags remain (tag protection ruleset).

## [0.1.28] - 2026-05-27

Stable release rolling up the v0.1.28-beta.17/18 series. Headline: **local-mode in-app updates now work reliably** — the operation-server binds a separate port so it never fights Node for the socket, eliminating the IPv4-dead dual-stack bug that plagued the entire beta chain.

### Fixed

- **Local-mode update redesign (§40).** Operation-server now binds `config_port + 1` (probing upward) instead of competing with Node for `config_port`. Eliminates the IPv4-dead / dual-stack corruption bug where `127.0.0.1:8000` became unreachable after updates while `[::1]:8000` worked. Three stacked bugs fixed: port conflict (separate port), stale helper binary (neutralized — old code fails gracefully), Node resolution (`spawn_server` now resolves from `dependencies/node/` before falling back to `seed/node/`). Browser redirect flow: Node spawns operation-server → poll-reads port file → serves redirect to browser → operation-server probes for new Node → redirects browser back.
- **Welcome modal "No" without checkbox no longer writes to config.** Clicking "No, run on demand" without checking "don't show again" previously PATCHed `installMode: 'user'` to config.json (showing a misleading "saving..." flash). Now only writes when the checkbox is checked. Modal re-fires on next page load as expected.

### Changed

- **`resolve_node_with` relaxed.** When `deps_path` is set but the node binary isn't there yet (first-run bootstrap), resolution now falls through to `seed/node/node.exe` instead of hard-failing. `spawn_server` passes `deps_path` directly instead of reading `DEPS_PATH` from process env.
- **Supervisor §40 path simplified.** `wait_for_port_free` + stop-marker coordination is now service-mode only. Node spawns the operation-server directly (moved from supervisor).
- **Updating page JS rewritten.** Polls `/api/discover` on the operation-server's own port (was `/api/config` on the shared port). 60-second timeout with error message.
- **Releases page sort fix.** `make_latest: 'legacy'` in release.yml so GitHub uses SemVer-aware sorting instead of each beta forcibly stealing the Latest badge.

### Removed

- **Iterative bug-test releases cleaned from GitHub Releases.** This project uses GitHub's CI pipeline as a secondary vetting backstop — each CI-validated iteration IS the test. The Releases page accumulates artifacts not intended as user-facing installs. Periodically pruned to keep the page navigable. Orphaned git tags remain (tag protection ruleset). Deleted: v0.1.28-beta.1-16 (§40 iterations), v0.1.25-beta.* (service rearchitecture, rolled into v0.1.26), v0.1.5-v0.1.23 (rapid iteration chain).

### Migration

v0.1.27 and v0.1.26 users can in-app update to v0.1.28 normally. The separate-port operation-server activates automatically. No fresh install required.

## [0.1.27] - 2026-05-25

### Fixed

- shell-disabled tooltip now shows per-reason wording from `/api/capabilities` instead of hardcoded Node-ABI message
- file browser error overlay (was `console.error` only, now shows visual overlay)
- file browser hashchange navigation (back/forward buttons now drive content load)
- scrubbed 3 private CLAUDE.md citations from public source comments

### Changed

- TECHNICAL_GUIDE refreshed with 5 new architecture sections (§19-23) + README updated for v0.1.26
- removed stale TODO comments (drag-from-outside, HostTracker binary rewrite)

## [0.1.26] - 2026-05-25

Stable release rolling up 67 beta iterations (v0.1.25-beta.1 through beta.67). Headline: **service mode completely rearchitected** — installs and uninstalls are now seamless, no UAC prompt on uninstall, no 30s port-sweep delays, no stuck modals, and the tray helper is unified across both modes.

### Changed

- **Service uninstall rearchitected (operation-server pattern).** Replaces the Theory D cross-session handoff dance. The service-Node writes an uninstall marker, spawns a lightweight Rust operation-server to hold the port, and exits. Servy's post-stop bat completes the uninstall + spawns a fresh user-session launcher. The browser stays on a spinner page throughout — no "this site can't be reached", no UAC prompt, no stuck fetch. Completes in ~5-10s.
- **Service install: mtime-based port discovery (eliminates 30s delay).** Instead of sweeping 100 ports for the new service-Node's `/api/whoami`, the frontend now polls `/api/service/status` until config.json's mtime changes (meaning the new process wrote its port), then navigates. Instantaneous once the service starts.
- **Tray architecture unified.** Both local and service modes now use a standalone `ws-scrcpy-web-tray.exe` supervised by the launcher's 10s poll loop. Eliminates the dual-code-path (in-process thread vs standalone exe) that caused icon-registration collisions and no-recovery states. Mode-aware text updates automatically on install/uninstall.
- **In-app upgrade page.** A Rust-based upgrade-server binds the app port before Node exits, serves a static "updating, please wait..." page for the entire Velopack swap window (~3-8s). Wind-down probe detects when the new Node is ready and navigates the browser there — including across port shifts.
- **All console window flashes eliminated.** Every `Command::new` in the launcher now uses `CREATE_NO_WINDOW` via `silent_command`. No cmd.exe black-rectangle flicker during install, uninstall, or tray operations.
- **TS6 compliance.** Every `try/finally` cleanup site across `src/` converted to `using`/`await using` declarations. Zero `} finally {` blocks remain.

### Fixed

- **Session-ID inconsistency (§33).** Two Win32 APIs were answering "which session?" differently — `WTSGetActiveConsoleSessionId` (unstable on VM/RDP/idle) vs `WTSEnumerateSessionsW` (correct). All callers consolidated on the latter via `common::session::active_interactive_session()`. Fixes the deterministic "uninstall fails after reboot" bug and the non-deterministic "tray 5s-poll kills handoff mid-flight" bug.
- **Service-mode port persistence (§32 Part 5c).** Local Node's in-memory `webPort` now syncs to the actual service port immediately after install, preventing stale writes from clobbering config.json.
- **AdminConfirmModal double-showModal.** Settings → Install/Uninstall Service now works (was silently broken by a redundant `showModal()` call).
- **Dev-mode dep update safety.** In-app Node/ADB updates gated behind launcher presence; `installNodejs` uses extract-then-rename with rollback on failure.
- **First-run modal dismissal survives port shifts.** Moved from localStorage to config.json (port-independent).

### Added

- Operation-server `/api/discover` endpoint (config.json disk-read for uninstall transition)
- Service operation interstitial modals (spinner during install/uninstall)
- Post-stop bat diagnostic logging
- Local-deps compliance audit report (`docs/audits/2026-05-25-local-deps-compliance.md`)

### Removed

- `src/server/service/discoverServicePort.ts` (replaced by mtime-based discovery)
- `src/app/client/ServerReachabilityOverlay.ts` (replaced by upgrade-server)
- Theory D handoff dead code (`handoffUninstallToUserSession` + helpers)
- In-process tray thread (`launcher/src/tray.rs`)
- HKLM\Run tray auto-start (replaced by supervisor-owned spawn)

### Security

- CodeQL advanced setup with Rust scanning (actions + javascript-typescript + rust)
- All GitHub Actions SHA-pinned with `sha_pinning_required: true` enforced
- Sigstore SLSA Provenance attestations on Windows MSI + Linux AppImage
- Dependabot for npm + github-actions ecosystems

### Migration

v0.1.24 and v0.1.25-beta.* users can in-app update to v0.1.26 normally. The operation-server pattern activates automatically; old post-stop bats from earlier betas are regenerated on first service operation. No fresh install required.

## [0.1.25-beta.67] - 2026-05-25

## [0.1.25-beta.66] - 2026-05-25

### Changed

- replaced 30s blocking `discoverServicePort` port sweep with mtime-based config.json discovery for both install and uninstall flows; frontend polls until config.json mtime changes (new process wrote its bound port), then navigates — eliminates the dead-port-spin bug on uninstall (beta.65 repro)
- operation-server gains `/api/discover` endpoint for the uninstall transition window
- `/api/service/status` now returns `diskWebPort` + `configMtime` from disk on every call

### Removed

- `src/server/service/discoverServicePort.ts` — dead code after §39

## [0.1.25-beta.65] - 2026-05-25

## [0.1.25-beta.64] - 2026-05-25

## [0.1.25-beta.63] - 2026-05-25

## [0.1.25-beta.62] - 2026-05-25

## [0.1.25-beta.61] - 2026-05-25

## [0.1.25-beta.60] - 2026-05-25

## [0.1.25-beta.59] - 2026-05-25

## [0.1.25-beta.58] - 2026-05-25

## [0.1.25-beta.57] - 2026-05-25

## [0.1.25-beta.56] - 2026-05-25

## [0.1.25-beta.55] - 2026-05-25

## [0.1.25-beta.54] - 2026-05-25

## [0.1.25-beta.53] - 2026-05-25

## [0.1.25-beta.52] - 2026-05-25

### Fixed

- **All console window flashes eliminated.** Full audit of every `Command::new` in the launcher: `silent_command` (with `CREATE_NO_WINDOW`) now covers icacls (×2 in hooks.rs), taskkill (hooks.rs + tray_supervisor.rs), servy-cli (hooks.rs run_servy), and the tray spawn in elevated_runner. `silent_command` promoted to `pub(crate)` and signature widened to `impl AsRef<OsStr>`.
- **Uninstall modal-to-operation-server transition.** Replaced the blind 8s `window.location.reload()` with a poll loop that detects when the service dies, then waits for the operation-server to bind the port before reloading. Modal stays visible throughout; transition is as fast as the operation-server starts.
- **First-run modal dismissal survives port shifts.** Server-side `firstRunComplete` / `serviceFirstRunSeen` flags synced into localStorage before modal gate checks, so navigating to a new port no longer re-fires dismissed modals.
- **Stale `.old` files cleaned up after successful Node/ADB updates.** `node.exe.old` and `adb.exe.old` (created by the rename-before-copy rollback pattern) are now deleted after `copyDirContents` succeeds.
- **`installAdb` rollback parity.** Applied the same rename-before-copy + rollback pattern from `installNodejs` (PR #98). On Windows, `adb.exe` is now renamed to `adb.exe.old` before `copyDirContents`; if copy fails, `adb.exe` is restored. Prevents a partial-update state where `adb.exe` is missing after a failed ADB update.

### Removed

- **Dead Theory D handoff code (Phase 5 sweep).** Deleted `handoffUninstallToUserSession` method + `issueToken`, `writeUninstallHandoffMarker`, `resolveActiveSessionId`, `resolveLauncherPathForElevation` imports from `ServiceApi.ts` (-99 lines). `consumeToken` retained (still referenced by the resume-token validation block). No behavior change.

## [0.1.25-beta.51] - 2026-05-25

## [0.1.25-beta.50] - 2026-05-25

## [0.1.25-beta.49] - 2026-05-25

## [0.1.25-beta.48] - 2026-05-25

## [0.1.25-beta.47] - 2026-05-25

## [0.1.25-beta.46] - 2026-05-25

## [0.1.25-beta.45] - 2026-05-24

## [0.1.25-beta.44] - 2026-05-24

### Changed

- **Service uninstall now uses operation-server pattern (Phase 4 user-visible flip).** Replaces the Theory D handoff dance. New flow: service-Node writes `uninstall-pending` marker, spawns operation-server (detached), returns `shutting-down` status, exits; post-stop.bat runs `servy-cli uninstall` + spawns fresh user-session launcher; operation-server serves "Uninstalling service, please wait..." page throughout. Frontend `ServiceOperationModal` stays open during transition. **No more UAC prompt during uninstall.** `handoffUninstallToUserSession` function body remains as dead code; deletion in Phase 5.
- **Console window flashes eliminated during service install/uninstall.** `silent_command` helper in `elevated_runner.rs` sets `CREATE_NO_WINDOW` on servy-cli, taskkill, and reg.exe spawns.

## [0.1.25-beta.43] - 2026-05-24

### Fixed

- **Post-stop bat migration on update.** `hook(updated)` now regenerates `post-stop.bat` at the new `<dataRoot>/control/post-stop/` path when it detects the bat only exists at the pre-consolidation `<dataRoot>/post-stop/` path. Also copies the regenerated bat back to the old path so Servy (whose `--postStopPath` config still references the old path) runs current content (new helper paths + diagnostic logging). Cleans up old `<dataRoot>/operation-server/` and `<dataRoot>/upgrade-server/` directories (supervisor already refreshes to `control/` paths on every startup). `write_post_stop_bat` promoted to `pub(crate)` for cross-module access.

## [0.1.25-beta.42] - 2026-05-24

## [0.1.25-beta.41] - 2026-05-24

### Fixed

- **Dev mode no longer crashes on Update Node click.** Per-dep `requiresLauncher` flag gates the in-app dep updater. In dev mode, `nodejs` and `adb` show a disabled "update (dev)" button with a tooltip pointing at `scripts/fetch-node.mjs`. `scrcpy-server` remains updatable in dev (no launcher needed). `POST /api/dependencies/:name/update` returns HTTP 503 with `reason: 'launcher-required'` for the dev-mode refusal. `autoInstallMissing` skips launcher-required deps when launcher unavailable, breaking the restart loop that occurred after a failed manual update left `node.exe` renamed to `node.exe.old`.

- **`installNodejs` no longer leaves Node missing on failed updates.** Reordered to extract to `tmpDir` first (non-destructive); only after extract succeeds does it rename `node.exe` to `node.exe.old` and copy new files. On copy failure, the rename is rolled back so `node.exe` remains the prior version. Applies to production failure modes (network-zip-corrupt, disk-full, AV-quarantine, malformed archive).

Tests: vitest 708/708 (was 695/695 pre-fix; +13 new tests across dependencyDefinitions, dependencyManager, dependencyManager.update, dependencyManager.autoInstallMissing, dependencyApi.update suites).

### Added

- **Service install/uninstall interstitial modals (Phase 3).** New `ServiceOperationModal extends Modal` renders "installing service, please wait..." or "uninstalling service, please wait..." during pending API state. Mounted on click, closed via `using` dispose declaration on every exit path. Three wire-in points: Settings install + Settings uninstall + Welcome install. Non-dismissible (escape / backdrop / close button overridden as no-ops). Visual parity with the launcher-served operation-server page. DOM constructed via createElement + textContent (no innerHTML). (+6 vitest tests in serviceOperationModal.test.ts.)

- **post-stop.bat diagnostic logging.** Each branch of the three-state bat now appends a timestamped log line to `<dataRoot>/logs/post-stop.log`: apply-update, uninstall, or no-op (user-initiated stop). Previously the bat ran in its own `cmd.exe` process with no trace — the "neither marker" branch was invisible. Log directory created defensively; follows the existing `<dataRoot>/logs/` convention alongside `launcher.log` and `tray.log`. (+1 cargo test: `write_post_stop_bat_logs_each_branch_to_post_stop_log`.)

### Changed

- **Consolidated `operation-server/`, `upgrade-server/`, `post-stop/` under `<dataRoot>/control/`.** All service-lifecycle artifacts (markers, helper binary, legacy dual-write, post-stop bat) now live under one directory. Migration is implicit — next service reinstall writes to new paths; old directories become dead artifacts for Phase 5 dead-code sweep.

Tests: cargo 130/130 (was 129/129; +1 post-stop logging test). vitest 708/708 unchanged.

## [0.1.25-beta.40] - 2026-05-23

### Added

- **Launcher uninstall capability via operation-server (dormant)** — Phase 2 of the operation-server rearchitecture per `docs/superpowers/specs/2026-05-23-operation-server-rearchitecture-design.md`. `--spawn-user-launcher` subcommand wraps existing WTS cross-session spawn (`spawn_in_active_user_session`). post-stop.bat broadened from two-state (apply-update / no-op) to three-state (apply-update / uninstall / no-op) using marker discriminators in `<dataRoot>/control/` — `apply-update-pending` (existing) and `uninstall-pending` (new). Operation-server detects variant at spawn time via `detect_operation_variant` and serves per-variant page text via `render_operation_page` (template-token substitution: `__OPERATION_TITLE__` + `__OPERATION_BODY__` in the HTML asset). **No user-visible behavior change** — no Node-side marker writer for uninstall yet (Phase 4 activates the user-visible flip).

## [0.1.25-beta.39] - 2026-05-23

### Changed

- **Renamed `upgrade-server` → `operation-server` internals** (Phase 1 of the operation-server rearchitecture per `docs/superpowers/specs/2026-05-23-operation-server-rearchitecture-design.md`). Pure mechanical rename + dual-write backwards compat:
  - `launcher/src/upgrade_server.rs` → `launcher/src/operation_server.rs`
  - `launcher/assets/upgrade-server-page.html` → `launcher/assets/operation-server-page.html`
  - CLI flag `--upgrade-server` kept as alias for new `--operation-server`
  - Helper binary dual-written to both `<dataRoot>/operation-server/` and `<dataRoot>/upgrade-server/`
  - Stop marker `operation-server-stop` (canonical) with legacy `upgrade-server-stop` honored at read time
  - post-stop.bat (newly-generated) uses the new flag + path
  - No behavior change for users; existing installs continue to work via the alias + dual-write

## [0.1.25-beta.38] - 2026-05-22

### Changed

- **Diagnostic logging cut — no behavior change beyond extra log lines.** Beta.36's §33 fix landed but the user-visible service-uninstall failure shapes were unchanged in VM smoke (Bug A non-deterministic pre-reboot fail and Bug B deterministic post-restart fail). Only the side-effect (every-10s tray-supervisor spawn churn) was resolved. Beta.38 adds targeted logging to pinpoint where the actual handoff flow is breaking — no speculative code fixes, just observability.
  - **`launcher/src/log.rs` → `common/src/log.rs` promotion.** The file logger module moved from launcher-private into the shared `common` crate so the `tray` crate + `common::control_marker::poll_once` can write to disk. `launcher/src/log.rs` is now a thin `pub use common::log::*;` shim — all existing `crate::log::info(...)` call sites in the launcher continue working unchanged. New `common::log::init(name: &str)` lets each binary set its own log file basename via `OnceLock<String>`; default is `"launcher"` for backward compatibility.
  - **`tray/src/main.rs`** — calls `common::log::init("tray")` at process entry. `<dataRoot>/logs/tray.log` is now populated. Pre-§33-beta.38 the tray's `eprintln!` calls vanished into NUL (release builds run `windows_subsystem = "windows"` — no stderr destination). Added startup state log line capturing pid + cwd + argv + resolved `config_dir`, plus `is_service_mode_at_start` + `show_launcher_balloon` log line for the mode determination. Existing `eprintln!` sites for single-instance-acquire failure + HKCU\Run cleanup error + no-active-session-resolvable now use `common::log::{info,error}`.
  - **`common/src/control_marker.rs::poll_once`** — every non-Idle `PollOutcome` is now logged: `WrongSession` (with `target` vs `own_session`), `Spawned` (with launcher path + args + verb), `SpawnFailed` (with error). `Idle` deliberately not logged (750ms cadence = spam). Lets us distinguish "tray never saw the marker" from "tray saw marker but spawn failed" from "tray spawned launcher but launcher never bound a port."
  - **`launcher/src/elevated_runner.rs::uninstall_service`** — step-by-step logging for the elevated uninstall sequence: `servy-cli stop` invocation + result, `servy-cli uninstall` invocation + result, `unregister_tray_run_key` result, `taskkill` result. Critical for the "ONE servy-cli window then Failed to fetch" symptom — pre-fix, the `stop` result was discarded silently and intermediate steps had no log entries, so we couldn't tell where execution actually stopped.
  - **`src/server/service/discoverServicePort.ts`** — per-iteration progress log (throttled to every 4 iterations on the 250ms cadence). Captures elapsed time + iteration count + port range scanned + match-or-not. Lets us tell "discover never started" from "discover ran the full 30s, scanned 100 ports per iteration, found nothing."
  - **`src/server/api/ServiceApi.ts::handoffUninstallToUserSession`** — 5-second heartbeat log during the `discover()` wait. Marker-write log line extended with the marker file path + tray-poll-cadence hint. Success path log line gained elapsed-time metric.

### Diagnostic capture target

- New file: `<dataRoot>/logs/tray.log` (populated by the tray helper)
- Existing files gain new entries: `<dataRoot>/logs/launcher.log` (control_marker + elevated_runner) and `<dataRoot>/logs/ws-scrcpy-web.log` (handoff heartbeat + discover iterations)
- VM smoke: install beta.38, reproduce the failing uninstall flow (pre-reboot non-deterministic OR post-reboot+idle deterministic), grab all four log files

### Verification

`cargo check --workspace` clean. `cargo test --workspace` clean. `tsc --noEmit` clean. `vitest run` — 695/695 across 61 files unchanged (no test changes; pure observation adds).

## [0.1.25-beta.37] - 2026-05-22

## [0.1.25-beta.36] - 2026-05-22

### Changed

- **Service-mode tray balloon title + body corrected.** The service-mode launcher-spawn balloon previously read `title: "ws-scrcpy-web tray"` / `body: "tray started by launcher. to clear the tray, stop the ws-scrcpy-web service via Settings."` — but Settings only exposes uninstall, not stop, so the body directed users to a UI action that doesn't exist. The tray menu's own exit option is the only intended exit path in both modes.
  - **`tray/src/main.rs`** — tuple grew from 4 to 5 elements to carry a mode-aware `balloon_title` (service: `"ws-scrcpy-web (service) tray"` mirroring the tooltip suffix; local: `"ws-scrcpy-web tray"` unchanged). Service-mode body now matches local-mode body verbatim: `"tray started by launcher. to clear the tray, use the exit option from the tray menu."`. Body literal duplicated across both branches intentionally (preserves if/else symmetry; can diverge later if needed). The "tray menu is the only exit" comment moved from inside the local-mode branch to above the if/else, since the rationale now applies to both modes.
  - **`launcher/src/tray_supervisor.rs`** — user-killed-tray comment block rewritten: dropped the verbatim quote of the old body and the "intrinsic to service-mode" framing, replaced with a mode-neutral description of the respawn-on-death contract + the actual Settings-can-uninstall-but-not-stop reality.

- **Welcome modal "change later" hint made specific.** Below the "run as a service?" yes/no buttons, the hint previously read `"you can change this later in settings."` — `"this"` was ambiguous (port? service decision? scope?). Now reads `"you can install/uninstall the service later in settings."`, which names the actual reversible decision and matches the Settings UI vocabulary. The port-config hint at the top of the modal (line 81) is unchanged.

### Fixed

- **Service uninstall — two distinct bugs, single bundled fix (§33 Bug A + Bug B).** Diagnosed via Hyper-V VM beta.34 smoke 2026-05-22. Both bugs surfaced as "uninstall failed - failed to fetch" but via different mechanisms; same fix consolidates the underlying session-resolution architecture.
  - **Bug A (5s-poll race vs handoff polling thread, NEW in beta.34 / PR #82 Part 5i).** The 5s-poll mode-detection thread in `tray/src/main.rs` called `std::process::exit(0)` on `installMode` change — kills ALL threads in the tray process instantly, including the Theory D handoff polling thread mid-uninstall. `ServiceApi.handleUninstall` flips `installMode` after the elevated `servy-cli uninstall` succeeds but before `result.client.status()` completes its response back to the browser; if the 5s-poll observed the change in that window, the tray died and the response never reached the browser. Non-deterministic; produced "BOTH servy-cli windows fire + Failed to fetch" symptom.
  - **Bug B (`WTSGetActiveConsoleSessionId` session-ID inconsistency, pre-existing).** Two Win32 APIs answer "which session is the user in?" — `WTSGetActiveConsoleSessionId()` returns the *physical console* session ID (unstable on VM / RDP / Hyper-V Enhanced Session / idle), while `WTSEnumerateSessionsW` filtering for `WTSActive` + non-empty username returns the actual interactive session. Pre-fix, the Node-side `--print-active-session` handler in `launcher/src/main.rs:39` AND the tray's `own_session` check in `tray/src/main.rs` both used the former; the launcher's spawn-dispatch in `user_session_spawn.rs` used the latter. Result: Node wrote `targetSessionId=N` into the uninstall handoff marker; tray-spawned-via-WTS-cross-session read a different N from the same API and silently skipped the marker every 750ms for 30 seconds. Server timed out, "Failed to fetch." Deterministic post-restart and post-idle; produced "NO servy-cli windows + Failed to fetch" symptom.
  - **Fix:** new `common/src/session.rs::active_interactive_session()` exposes the canonical `WTSEnumerateSessionsW`-based resolver (with `WTSGetActiveConsoleSessionId` fallback only when enumeration finds nothing). All callers consolidated:
    - `launcher/src/main.rs` `--print-active-session` handler swaps from `WTSGetActiveConsoleSessionId` to the canonical resolver. Empty stdout when no session resolvable — Node-side `active-session.ts` treats non-numeric as ok:false → marker written without session filter ("accepts any tray") as graceful fallback.
    - `launcher/src/user_session_spawn.rs::find_active_user_session_id` deleted; `spawn_in_active_user_session` calls the canonical resolver directly.
    - `launcher/src/tray_supervisor.rs::find_active_user_session` deleted (also was the same enumeration logic, explicitly noted as a duplicate in its doc comment); `ensure_tray_in_active_session` calls the canonical resolver directly.
    - `tray/src/main.rs` Theory D poller setup swaps from `WTSGetActiveConsoleSessionId` to the canonical resolver; on `None` (no interactive session resolvable), logs + skips the poller.
    - `launcher/src/tray_supervisor.rs` Bug A fix: mode-change detection moved from inside `tray.exe` (5s-poll thread, removed) to the supervisor poll loop (10s cadence). Persisted spawn-time mode at `<dataRoot>/control/tray-mode.txt`; supervisor reads on each cycle, compares to current `config.json::installMode`, on mismatch `taskkill` the stale tray so the next cycle's `ensure_tray` spawns fresh with mode-aware text. `start_background` signature gained a `data_root` parameter; `supervisor.rs` call site updated.
  - **Side-effect fix:** the every-10s tray-spawn churn observed in beta.34 logs (visible as repeated `tray-supervisor: spawned tray` entries with successive PIDs, all silently dedup'd by the per-session mutex inside `ws-scrcpy-web-tray.exe`) was caused by the same broken API root cause. `is_tray_running_in_session` lookup is unchanged (uses `WTSEnumerateProcessesExW`, correct), but the session ID it was passed previously came from `find_active_user_session()` which had the same fallback-to-broken-API as the deleted duplicates. Now that all session-ID resolution flows through `common::session`, the false-negative is gone — supervisor logs `AlreadyRunning` after the first spawn instead of repeating the spawn cycle.
  - **Won't auto-write the broader memory yet:** per user direction 2026-05-22, `reference_user_service_install_routine.md` (scope expanded from a narrow `lessons_wtsgetactiveconsolesessionid_footgun.md`) is DEFERRED until post-merge smoke confirms the install/uninstall routine is seamless. Forward-looking design pattern for all future apps offering user/system service options. See todo §33 for the full diagnostic trace.
  - **Verification:** `cargo check --workspace` clean. `cargo clippy --workspace --all-targets -- -D warnings` clean. `vitest run` — 695/695 across 61 files unchanged (no frontend changes; pure Rust refactor).

## [0.1.25-beta.35] - 2026-05-21

## [0.1.25-beta.34] - 2026-05-21

### Fixed

- **Tray text now updates when installMode changes mid-session (§32 Part 5i).** Surfaced by beta.32 smoke 2026-05-21: opting into service mode from a fresh local-mode install left the tray text + balloon copy stuck at the local-mode values ("ws-scrcpy-web" / "Stop the server and quit?") even though the launcher and config.json had transitioned to service mode. Root cause was Part 5h reading `installMode` ONCE at `tray/src/main.rs` startup and baking the text into the static `common::tray::run` call. The URL provider was already mode-tracking (re-reads `config.json` per click), but tooltip + exit prompt + balloon text were frozen at spawn-time.
  - **`tray/src/main.rs`** — new 5s-poll thread watches `config.json::installMode` for changes from the spawn-time value. On change, `std::process::exit(0)`; the launcher's tray-supervisor respawns within ~10s with mode-aware text picked up from the (now-current) config. Decision intentionally co-located with the tray process so the supervisor stays stateless.
  - Brief icon-flicker on mode change (tray exits, supervisor respawns ~10s later) — same UX as the validated "kill tray.exe → 10s respawn" path from §32 Part 5h smoke.

- **Local-mode tray balloon: dropped misleading "or Settings" clause.** Pre-2026-05-21 the local-mode launcher-spawn balloon read `"tray started by launcher. to clear the tray, stop the ws-scrcpy-web server via the tray exit or Settings."` — but local-mode Settings has no "stop server" affordance (only the service install/uninstall buttons). The tray menu's own exit option is the only intended path. Balloon now reads `"tray started by launcher. to clear the tray, use the exit option from the tray menu."`. Service-mode balloon unchanged (Settings DOES expose service stop there).

### Known open issue (logging needed)

- **Service uninstall fails after service-mode goes offline and back up** (reboot, in-app upgrade, any restart that recycles the service process). Pre-restart: 4-for-4 install/uninstall cycles succeed. Post-restart: uninstall fails, service stuck stopped-but-installed, tray doesn't respawn. Manual recovery via launching app → Settings → "stopped — uninstall?" works. Likely difference: tray.exe spawned via WTS cross-session post-restart vs Command::new same-session pre-restart — handoff polling thread / marker access / session token may differ. Triage pending logs from a failing flow.

Vitest 695/695 unchanged. `tsc --noEmit` clean. `cargo check --workspace` clean.

## [0.1.25-beta.33] - 2026-05-21

## [0.1.25-beta.32] - 2026-05-21

### Changed

- **Tray architecture unified across local + service modes (§32 Part 5h).** Pre-Part-5h the tray ran differently per mode: service mode used a standalone `ws-scrcpy-web-tray.exe` process supervised by the launcher's `tray_supervisor.rs` poller (every 10s, cross-session WTS spawn from LocalSystem into the active user session); local mode used an in-process thread inside the launcher (`tray.rs::spawn`). The in-process thread had two failure modes with no recovery: (a) after a service install→uninstall handoff the new local launcher fires with `--local-takeover`, spawns its own tray thread, but a competing standalone tray.exe is still in the process of exiting → mutex/icon-registration collision, in-process thread silently dies, no recovery path; (b) double-clicking the desktop shortcut after the launcher exits and restarts can hit Windows Shell timing such that the tray icon never registers → no recovery. User-reported on beta.31 smoke 2026-05-21.
  - **Local mode now uses the same standalone `ws-scrcpy-web-tray.exe` process as service mode**, supervised by the same `tray_supervisor::start_background` poller. Mode-aware spawn dispatch inside the supervisor: service mode keeps the WTS cross-session spawn (`spawn_in_active_user_session`); local mode uses a simple `Command::new(tray).arg("--launcher-spawn").spawn()` with `DETACHED_PROCESS | CREATE_NO_WINDOW` + null stdio (launcher already in the user session, no privilege elevation needed).
  - **`launcher/src/tray_supervisor.rs`** — `start_background(install_root, is_service_mode)` gained the mode parameter. New `ensure_tray_in_current_session` does the local-mode simple-spawn path. New `current_session_id()` resolves THIS process's WTS session via `ProcessIdToSessionId(GetCurrentProcessId())` for the local-mode "is tray already running in MY session?" check.
  - **`launcher/src/supervisor.rs`** — dropped the `if cfg.is_service_mode()` gate on the tray-supervisor block; runs in both modes now. The `--local-takeover` override (previously in `main.rs`) moved here so the tray-supervisor mode decision sees it at the right scope.
  - **`launcher/src/main.rs`** — removed `mod tray;`, removed `let _tray_handle = tray::spawn(is_service_mode);` and the now-unused `is_service_mode` computation. Tray spawn is entirely owned by the supervisor.
  - **`launcher/src/tray.rs`** — **deleted**. In-process thread tray retired.
  - **`tray/src/main.rs`** — tooltip + exit-confirmation copy is now mode-aware. Service mode: `"ws-scrcpy-web (service)"` / `"Stop the service and quit?"`. Local mode: `"ws-scrcpy-web"` / `"Stop the server and quit?"`. Balloon text adjusted similarly. Mode read from `config.json::installMode` at startup; URL provider re-reads on every click so the tray naturally tracks mode swaps mid-session.

- **Welcome modal: dropped the auto-shift port verbosity.** Pre-2026-05-21 the welcome modal showed `default port 8000 was in use; we auto-picked 8002. change anytime in settings.` in the auto-shifted branch — duplicating the URL already shown in the intro line above. Both branches (auto-shifted and not) now render the same brief `you can change the port anytime in settings.` hint. `src/app/client/WelcomeModal.ts:73-85`.

Vitest 695/695 unchanged (no test count delta). `tsc --noEmit` clean. `cargo check --workspace` clean (cross-compile validated in CI).

## [0.1.25-beta.31] - 2026-05-21

## [0.1.25-beta.30] - 2026-05-21

### Fixed

- **Settings → Install Service / Uninstall Service now works.** Pre-existing bug across many recent versions, surfaced by user-report 2026-05-21 while regression-testing §32 Part 5f: clicking "install service" in the Settings modal opened the "Administrative Privileges Required" confirmation dialog UNDERNEATH the Settings modal (couldn't reach without closing Settings), and clicking Continue did nothing. The Welcome modal's install path was unaffected because it bypasses `AdminConfirmModal` and calls `/api/service/install` directly.
  - **Root cause:** `src/app/client/AdminConfirmModal.ts::confirm()` was calling `document.body.appendChild(dialog)` + `dialog.showModal()` **after** `new AdminConfirmModal(...)` — but the `Modal` base-class constructor (`src/app/ui/Modal.ts:84-85`) already appends + showModals during construction. The second `showModal()` on an already-`open` dialog throws `InvalidStateError` per HTML spec. That throw inside the Promise executor rejected the returned Promise; the user-visible dialog (rendered by the FIRST `showModal()`) appeared but Continue/Cancel handlers' `resolveAndClose()` called `resolve()` on an already-rejected Promise → no-op. Layering glitch was a side effect of the throw perturbing top-layer state.
  - **Fix:** removed the redundant `appendChild` + `showModal` from `confirm()`. The base-class constructor handles both.
  - **Why tests didn't catch it:** `src/app/client/__tests__/AdminConfirmModal.test.ts` stubbed `HTMLDialogElement.prototype.showModal` to just set the `open` attribute without throwing on double-call. Stub was too permissive vs the HTML spec. Updated the stub to throw `InvalidStateError` on already-`open` dialogs (spec-realistic) and added a regression test asserting `confirm()` calls `showModal` exactly once.

Vitest 694/694 → 695/695 (+1 regression test: `calls showModal exactly once (no double-show throw)`). `tsc --noEmit` clean.

## [0.1.25-beta.29] - 2026-05-21

## [0.1.25-beta.28] - 2026-05-21

### Added

- **Local-mode in-app upgrade: "updating, please wait…" page now appears during the upgrade window too.** §32 Part 5f — extends the Part 5e upgrade-server architecture to local mode (when `installMode` is `null`/`'user'`/`'system'`, i.e., no Servy supervision). Part 5e fixed the page for service mode by spawning the upgrade-server from Servy's `--postStopPath` bat; local mode had no equivalent and the browser saw "this site can't be reached" for the ~3-8s Velopack-restart window. Part 5f extends the same dataRoot-helper + wind-down mechanism to local mode by spawning the upgrade-server from the launcher's own supervisor on clean Node exit.
  - **`launcher/src/upgrade_server.rs`** — new `spawn_detached_helper(data_root)` function spawns `<dataRoot>/upgrade-server/ws-scrcpy-web-launcher.exe --upgrade-server` as a detached Windows process (DETACHED_PROCESS | CREATE_NO_WINDOW, stdio null'd). New `apply_update_pending_marker(data_root)` returns the canonical marker path so the supervisor and Node-side `Config.applyUpdatePendingMarkerPath` stay in sync.
  - **`launcher/src/supervisor.rs`** — on Node clean exit (`decide_restart` returns None), if `apply_update_pending_marker` exists AND we're in local mode, delete the marker (so subsequent restart doesn't re-spawn on a stale marker) then call `spawn_detached_helper` before returning. Velopack's `restart=true` then relaunches the launcher; the next supervisor invocation writes the stop marker (now unconditional, was service-mode-only) and the upgrade-server's wind-down + port-shift discovery hands off cleanly. Service mode is gated OUT of this spawn path — the post-stop bat handles that, and racing the two would create bind contention.
  - **`launcher/src/supervisor.rs`** — also drops the `is_service_mode()` gate on `refresh_helper_binary` at startup and on the upgrade-server stop-marker-write + `wait_for_port_free` block. Local mode launcher restart-on-apply needs all three to coordinate with the upgrade-server its previous incarnation spawned.
  - **`src/server/UpdateService.ts::applyUpdate`** — moves `writeApplyUpdatePendingMarker()` out of the `if (isServiceMode)` block. Marker is now written in BOTH modes; it's the discriminator both the launcher supervisor (local) and the post-stop bat (service) use to tell apply-update from user-initiated stop (Ctrl+C, services.msc Stop, etc.).
  - **`src/server/__tests__/UpdateService.test.ts`** — the existing Part 5e `applyUpdate (%s): does NOT spawn anything from Node` `it.each` (4 cases) now also asserts marker is written. Spy on `fs.promises.writeFile` + `mkdir` mocked as no-ops to avoid polluting real ProgramData. Renamed to `writes marker + does NOT spawn anything from Node (§32 Part 5f)`.

Vitest 694/694 unchanged (test counts net zero — same `it.each` 4 cases, just gained additional assertions). `tsc --noEmit` clean. `cargo check --workspace` clean locally (now that VS 2026 Community + C++ workload is installed; Rust auto-detected MSVC via registry probing).

## [0.1.25-beta.27] - 2026-05-21

## [0.1.25-beta.26] - 2026-05-21

### Fixed

- **Service-mode in-app upgrade: "updating, please wait…" page now actually appears in the browser during the upgrade window.** §32 Part 5e — caught by v0.1.25-beta.24 → beta.25 smoke 2026-05-21. The fix for §32 Part 5c (config.json port persistence) confirmed Bug A was solved, but the smoke also revealed Bug B was independent: the launcher's `--upgrade-server` correctly bound `0.0.0.0:8001` at `41.260`, logged ZERO `connection from …` lines, and logged no clean-exit message — Velopack's `Update.exe` terminated it within ~1s of bind because the process loaded `<installRoot>/current/ws-scrcpy-web-launcher.exe` as its image, and Velopack's apply phase needs to swap `current/`.
  - **Architecture change: upgrade-server is now spawned from Servy, not from Node.** Velopack only does the file swap; everything else is Servy's domain (matching the post-stop bat + dataRoot pattern already in use). The pre-exit spawn from `UpdateService.applyUpdate` (introduced in Part 5b to close a 180ms dead window) put the upgrade-server inside Velopack's process tree, where the swap killed it. Part 5e moves the spawn back into the post-stop bat (Servy invokes it `FireAndForget`; Servy does not wrap supervised processes in a Job Object — verified by reading the servy fork source) AND sources the spawn from a launcher copy outside `current/`.
  - **`launcher/src/upgrade_server.rs`** — new `refresh_helper_binary(data_root)` function copies the running launcher binary to `<dataRoot>/upgrade-server/ws-scrcpy-web-launcher.exe`. New `helper_path_for(data_root)` returns the same path without performing the copy. Single source of truth for the helper layout.
  - **`launcher/src/supervisor.rs`** — calls `refresh_helper_binary` on every supervisor startup in service mode, so the helper tracks the currently-installed launcher version. Best-effort; log + continue on failure.
  - **`launcher/src/elevated_runner.rs::write_post_stop_bat`** — restores the `start "" /b "<helper>" --upgrade-server` spawn line inside the apply-update-marker-gated block, pointing at the dataRoot helper path (resolved via `upgrade_server::helper_path_for` at install time). Bat sequence on apply-update path: del marker → `start "" /b <helper> --upgrade-server` (fire-and-forget, bat continues immediately) → `timeout /t 12` (Velopack's Update.exe finishes the swap in parallel) → `sc start`.
  - **`src/server/UpdateService.ts`** — removed `spawnUpgradeServer`, the `SpawnFn`/`SpawnedChild` type exports, the `spawnFn` injection point, and the spawn import. `applyUpdate` in service mode now writes the apply-update-pending marker and calls `waitExitThenApplyUpdate` and nothing else; the post-stop bat owns the upgrade-server lifecycle.
  - **`src/server/__tests__/UpdateService.test.ts`** — replaced two `it.each` blocks (service-mode-spawns, local-mode-doesnt-spawn) with one `it.each` block covering all four installModes asserting applyUpdate spawns nothing from Node. Other applyUpdate tests had no-op `spawnFn` injections dropped.
  - **Trade-off:** the ~25ms close of the dead window that Part 5b's pre-exit spawn provided is restored to ~200ms (launcher exit → Servy fires bat → bat spawns helper → helper binds). The upgrade-server now SURVIVES the entire upgrade window instead of dying after ~1s, so even if the browser misses the initial reconnect, any subsequent retry (browser auto-retry, manual refresh) hits the updating page. The wind-down + port-shift discovery mechanism (already in place since Part 5b) handles the handoff to the new Node.

### Surfaced for follow-up

- **`src/server/UpdateService.ts::preApplyHygiene`** uses `execFileAsync('taskkill', ['/F', '/IM', 'adb.exe', '/T'], ...)` — resolves `taskkill` via the system PATH. Per CLAUDE.md's Local-Dependencies-Only rule, this should be `C:\Windows\System32\taskkill.exe` (the same pattern the post-stop bat uses for `cmd.exe`). Pre-existing; flagging here rather than silently fixing.

Vitest 694/694 unchanged (-4 obsolete service/local spawn tests, +4 combined `it.each` no-spawn tests). `tsc --noEmit` clean. `cargo check` validated in CI (local `link.exe` broken on dev box, per the standing repo note).

## [0.1.25-beta.25] - 2026-05-20

## [0.1.25-beta.24] - 2026-05-20

### Fixed

- **Service-mode opt-in: local Node now syncs its in-memory `webPort` to the actual port the service-Node bound, so subsequent local-Node writes can't clobber `config.json` back to the pre-install port.** §32 Part 5c — caught by v0.1.25-beta.22 → beta.23 smoke 2026-05-21. The user's clean-VM smoke installed beta.22 in local mode (port 8000), opted into service mode, and confirmed the browser correctly redirected to the new service-Node port (8001 after the install-time port shift). Two regressions followed from the same root cause:
  - **Tray icon opened the wrong port.** After install, the tray re-read `config.json` on click (per `tray/src/main.rs:68-72` it does this every invocation) and got `webPort:8000`. Clicking opened `http://localhost:8000` — a dead address now that the service-Node was on 8001.
  - **In-app upgrade "updating, please wait…" page never appeared.** During the apply-update window, the launcher's `--upgrade-server` subcommand (spawned pre-exit by §32 Part 5b) read `config.json` for its bind port (`launcher/src/upgrade_server.rs:107-109`) and got `webPort:8000`. It happily bound 8000 — but the browser was on 8001, so the browser's WebSocket-reconnect attempt hit ECONNREFUSED on 8001 for the entire upgrade window and never landed on the launcher's static page. The 25ms retry-bind loop and wind-down port-shift discovery from Part 5b worked correctly; they just couldn't help when the upgrade-server was bound to the wrong port to begin with.
  - **Root cause: race write back to `config.json` from local Node's stale in-memory state.** During the ~5s window between `ServiceApi.handleInstall`'s redirect response and the scheduled `process.exit(0)`, local Node's `Config` singleton still had the pre-install `webPort:8000` in memory. Service-Node's `reconcileWebPort` had correctly written `webPort:8001` to disk, but any local-Node write during that window (browser-driven PATCH on a stale connection, periodic timer, etc.) used local Node's stale in-memory state and clobbered disk back to 8000.
  - **Fix: `src/server/api/ServiceApi.ts:handleInstall`** now calls `cfg.setActualWebPort(parsedPort)` immediately after `discoverServicePort` returns a non-null URL — parses the port from `new URL(found).port`, validates the integer range [1024, 65535], updates local Node's in-memory `webPort` and writes `config.json` atomically via the existing `setActualWebPort` path. Any subsequent local-Node write now carries the correct port. Parse failures (host-only URL, etc.) log + continue without aborting the install response.

Vitest 692/692 → 694/694 across 61 files (+2 from new `POST /install syncs local in-memory webPort to the service-Node port discovered on handoff (§32 Part 5c)` and `POST /install skips webPort sync when discovered URL has no parseable port` cases in `ServiceApi.test.ts`). `tsc --noEmit` clean.

## [0.1.25-beta.23] - 2026-05-20

## [0.1.25-beta.22] - 2026-05-20

### Fixed

- **Service-mode in-app upgrade: "updating, please wait…" page now actually appears in the browser during the upgrade window, and survives the port-shift case where the new Node lands on a different port than the upgrade-server held.** §32 Part 5b — caught by v0.1.25-beta.20 → beta.21 smoke 2026-05-20. Two intertwined fixes:
  - **Pre-exit spawn closes the dead window.** Part 5 (beta.20) wired the upgrade-server through the post-stop bat — spawn happened AFTER Node exited, leaving a ~180ms gap where the port was unbound. The smoke showed `upgrade-server: bound 0.0.0.0:8001` at 23:08:27.164, 180ms after Node exit at 23:08:26.984. Browser's WebSocket-reconnect attempt hit that gap, got TCP `ECONNREFUSED`, and showed "this site can't be reached" for the entire ~13s upgrade window without retrying. Now: **`src/server/UpdateService.ts:applyUpdate`** spawns `<installRoot>/current/ws-scrcpy-web-launcher.exe --upgrade-server` (detached, stdio:ignore, windowsHide, unref'd) BEFORE the Velopack `waitExitThenApplyUpdate` call. **`launcher/src/upgrade_server.rs`** replaces the single `TcpListener::bind` with a retry loop — tries every 25ms for up to 10s, succeeds within ~25ms of Node releasing the port. Browser falls straight onto the updating page.
  - **Post-stop bat dropped the upgrade-server spawn.** `launcher/src/elevated_runner.rs::write_post_stop_bat` no longer interpolates a `start "" /b "<launcher>" --upgrade-server` line — the pre-exit spawn from UpdateService is now the canonical mechanism. The bat retains the marker-gated `sc start` sequence (recovery of the service is still its job). Existing beta.20 installs keep their old bat for one upgrade cycle; the duplicate post-exit spawn loses the bind race to the pre-exit one and exits cleanly with log noise.
  - **Wind-down port-shift handling.** When upgrade-server detects the supervisor's stop marker, instead of immediately exiting it now enters a 15s wind-down phase. A background probe thread sweeps `localhost:config_port..config_port+10` every 100ms looking for the real Node's `/api/config` response (200 OK without the `X-WsScrcpyWeb-Upgrade-Server` sentinel header). When found, the redirect URL (`http://localhost:<new-port>/`) is published to shared state; subsequent `/api/config` requests from the page poll return 200 + `{"redirect":"<url>"}` (still with sentinel to distinguish from real Node) and the page navigates. Handles the case where Node loses the port race with upgrade-server (because Node's bind fires past supervisor's `wait_for_port_free` timeout) and auto-shifts to e.g. `config_port+1` — without this, the user would stay stuck on the updating page served at the old port while the real app is on a different port.
  - **`launcher/assets/upgrade-server-page.html`** inline JS extended: on `/api/config` 200-with-sentinel responses, parses the body for a `redirect` field and navigates if present. Existing "200 without sentinel → reload" path unchanged.

Vitest 688/688 → 692/692 across 61 files (+4 from new `applyUpdate (user-service|system-service): spawns launcher --upgrade-server pre-exit` and `applyUpdate (user|system): does NOT spawn upgrade-server (local mode)` `it.each` blocks; existing service-mode applyUpdate tests gained a no-op `spawnFn` injection to avoid surfacing real spawn against the fake install root). `tsc --noEmit` clean. cargo check on launcher: validated in CI (local `link.exe` broken on dev box, per the standing repo note).

## [0.1.25-beta.21] - 2026-05-20

## [0.1.25-beta.20] - 2026-05-20

### Changed

- **Tray lifecycle moved to launcher-owned polling.** §32 Part 5 — caught by v0.1.25-beta.18 → beta.19 smoke. Replaces the previous architecture (HKLM\Run auto-start at user logon + post-stop bat respawn flag) with a single owner: the launcher's new `tray_supervisor` background thread polls every 10 seconds, locates the active interactive user session via `WTSEnumerateSessionsW`, checks for `ws-scrcpy-web-tray.exe` in that session via `WTSEnumerateProcessesExW`, and spawns it via `user_session_spawn` if missing. The tray's per-session single-instance mutex handles dedup safely. Spawning passes `--launcher-spawn` argv, which signals the tray to surface a balloon notification on start: **"ws-scrcpy-web tray — tray started by launcher. to clear the tray, stop the ws-scrcpy-web service via Settings."** Sets correct expectation that the tray is intrinsic to service-mode operation.
  - **`launcher/src/elevated_runner.rs::install_service`** no longer registers `HKLM\Software\Microsoft\Windows\CurrentVersion\Run\WsScrcpyWebTray`. On (re)install, it now also deletes any existing entry from beta.18-and-earlier installs.
  - **`launcher/src/supervisor.rs`** drops `try_respawn_tray_after_upgrade` (the Part 4 flag-based mechanism). Replaced by `tray_supervisor::start_background()` which handles post-upgrade, post-logon, and user-killed cases uniformly.
  - **Post-stop bat** drops the `respawn-tray-after-upgrade` flag write — no longer needed.
  - **`common/src/tray.rs::run`** gains a `startup_balloon: Option<(&str, &str)>` parameter that, when Some, fires a `Shell_NotifyIconW(NIM_MODIFY, NIF_INFO)` balloon notification right after the tray icon registration. Reused for the launcher-spawn explanation; could be reused for future contexts.
  - **`tray/src/main.rs`** parses `--launcher-spawn` argv, conditionally passes the balloon to `common::tray::run`.

- **In-app upgrade now serves a static "updating, please wait..." page on the same port during the upgrade window.** §32 Part 5 — replaces the in-browser `ServerReachabilityOverlay` approach which couldn't survive browser auto-navigation on graceful socket close.
  - **New `launcher/src/upgrade_server.rs`** + new `launcher/assets/upgrade-server-page.html`. Subcommand `<launcher> --upgrade-server` reads `<dataRoot>/config.json` for the web port, binds it, serves the embedded HTML on root + 503 JSON on `/api/*` paths (sentinel header `X-WsScrcpyWeb-Upgrade-Server: 1`). Self-exits on `<dataRoot>/control/upgrade-server-stop` marker or 30s safety cap.
  - **Post-stop bat** spawns `<launcher> --upgrade-server` via `start "" /b` BEFORE `timeout` + `sc start`, so the port stays covered the entire upgrade window.
  - **`launcher/src/supervisor.rs`** writes the stop marker + waits for the port to free (`wait_for_port_free`, 5s timeout) before spawning Node, so the new Node binds cleanly without racing the upgrade-server.
  - **Static page** has inline JS that polls `/api/config` every 1s and checks for absence of the sentinel header to detect "real app is back" → reloads the page. Survives refreshes, new tabs, fresh visits during the upgrade window — anything that hits the URL is served the updating page until the real Node binds the port.
  - **Dropped: `src/app/client/ServerReachabilityOverlay.ts` + `src/style/server-reachability.css`** + the registration call from `src/app/index.ts`. The launcher upgrade-server is the canonical mechanism going forward; no browser-side machinery needed.

Vitest 688/688 unchanged (no test count delta; new code is launcher Rust + cross-process behaviors not in unit-test coverage). tsc --noEmit clean.

## [0.1.25-beta.19] - 2026-05-20

## [0.1.25-beta.18] - 2026-05-20

### Added

- **Standalone tray helper now respawns automatically after an in-app upgrade.** Previously, Velopack's swap of `current/` killed the running `ws-scrcpy-web-tray.exe` (file lock on `current/ws-scrcpy-web-tray.exe`) and the tray didn't come back until the user's next logon (HKLM\Run auto-start). Now: the post-stop bat writes `<dataRoot>/control/respawn-tray-after-upgrade` before `sc start`; the newly-spawned supervised launcher reads the flag in `supervisor::run` and uses the existing `user_session_spawn::spawn_in_active_user_session` machinery (the same WTSEnumerateSessions + WTSQueryUserToken + CreateProcessAsUserW dance from the v0.1.8 uninstall handoff) to land a fresh tray exe in the active interactive user's session. Best-effort: if no active user session is found (headless boot before any logon), the flag is left in place so a future launcher restart can retry. If spawn succeeds, the flag is deleted.
- **Browser-side server-reachability overlay during in-app upgrades.** Replaces the OS-level "this site can't be reached" page with a branded "ws-scrcpy-web is updating — reconnecting…" overlay. Polls `/api/config` every 5s normally, every 2s when in recovery mode. Overlay appears after 2 consecutive failures (avoids false positives from network jitter). On recovery, reloads the page so the UI re-evaluates against post-restart state. Lives in `src/app/client/ServerReachabilityOverlay.ts` + `src/style/server-reachability.css`. Bootstrapped from `index.ts` at the end of `window.onload`.

## [0.1.25-beta.17] - 2026-05-20

## [0.1.25-beta.16] - 2026-05-20

### Fixed

- **Service-mode in-app upgrade: post-stop handler relocated from launcher binary (in `current/`) to a bat file in `<dataRoot>/post-stop/`, invoked via `cmd.exe`.** §32 Part 4 — caught by v0.1.25-beta.15 smoke 2026-05-20. Part 3 used `current/ws-scrcpy-web-launcher.exe --post-stop-handler` as the post-stop process, but that binary lives in Velopack's swap zone. When Velopack swapped `current/` during the upgrade window, the running post-stop process was stranded mid-sleep (launcher.log showed `sleeping 12s` at 19:28:32 but no follow-up log lines — confirmed killed/stranded). The recovery never fired, the service stayed Stopped until reboot.
  - **`launcher/src/elevated_runner.rs::install_service`** now writes `<dataRoot>/post-stop/post-stop.bat` at install time with the marker path + service name interpolated. The bat does: `timeout 12 → if exist marker (del marker + sc start) → exit`. Servy registration uses `--postStopPath=C:\Windows\System32\cmd.exe` and `--postStopParams=/c "<bat path>"`. **cmd.exe is at the fixed Windows OS location (never moves), bat file is in `<dataRoot>` (Velopack-untouchable).** Verified `sc qc WsScrcpyWeb` on a beta.14 install — Servy itself is registered at `C:\ProgramData\Servy\Servy.Service.CLI.exe` which is also Velopack-untouchable, so the whole recovery chain runs entirely outside `current/`.
  - **`launcher/src/hooks.rs::on_updated`** now checks for the post-stop bat file. If present → no-op (Servy will fire the bat via --postStopPath). If absent → fire the legacy synchronous `servy-cli restart` bridge as fallback (for upgrades from beta.9-era installs that predate post-stop wiring; same one-time-bumpy behavior we already accepted for the beta.9 → beta.12 bridge). This eliminates the race we observed in beta.15 smoke where the synchronous bridge fired CONCURRENTLY with the post-stop handler, racing each other to nothing.
  - **`launcher/src/post_stop_handler.rs` deleted.** No longer needed — the bat file owns the post-stop logic entirely. Module unregistered from `launcher/src/main.rs` dispatch chain.
  - **`launcher/src/elevated_runner.rs::InstallServiceArgs`** adds `data_root: Option<String>` field. Node side (ServiceApi → ServyClient → elevatedRunner) threads `Config.getInstance().dataRoot` through. Optional with `#[serde(default)]` for backward compatibility — legacy callers without dataRoot just skip post-stop wiring and rely on the bridge.
  - **`src/server/service/ServiceClient.ts::ServiceInstallOptions`** + `src/server/service/elevatedRunner.ts::InstallServiceArgs` mirror the Rust-side `data_root` field as `dataRoot?: string | undefined` (exactOptionalPropertyTypes compatible).
  - **Servy's existing `C:\ProgramData\Servy\` install** verified via `sc qc WsScrcpyWeb` on the beta.14 smoke — `BINARY_PATH_NAME` is `"C:\ProgramData\Servy\Servy.Service.CLI.exe" "WsScrcpyWeb"`, confirming Servy's wrapper lives outside `current/`. The Part 4 architecture leverages this stable location: Servy fires `--postStopPath` (cmd.exe) which runs the bat (in dataRoot) which calls `sc.exe start`. Zero touch on `current/` during recovery.
  - Vitest 688/688 unchanged (no test-count delta; Node-side changes are pass-through threading; the new behavior is exercised at install-service time and not in unit-test coverage). cargo check / cargo test on launcher: validated in CI. tsc --noEmit clean (Node side).

## [0.1.25-beta.15] - 2026-05-20

## [0.1.25-beta.14] - 2026-05-20

### Fixed

- **`servy-cli install` no longer fails with `Option 'post-stop-handler' is unknown` on fresh installs.** §32 Part 3 (in beta.12) added `--postStopParams` followed by `--post-stop-handler` as two separate argv tokens, but Servy's CommandLineParser interprets the leading `--` as a new flag declaration rather than the value for `--postStopParams`. Fresh installs of beta.12 / beta.13 failed at the "Install service" step with `servy-cli install exited with code Some(1)`. The fix uses the `--flag=value` equals form (`--postStopParams=--post-stop-handler`) which keeps the value bound to its flag through the parser. Validated locally with the bundled servy-cli.exe before shipping. **This is the first beta where fresh installs can register the service correctly with the post-stop handler wired** — proper Part 3 smoke validation requires beta.14 (or later) installed FRESH on a clean VM, then upgrading to beta.15+ (or any later version).

## [0.1.25-beta.13] - 2026-05-20

### Notes

- **No code changes vs v0.1.25-beta.12.** This release exists solely as the destination version for the proper §32 Part 3 smoke validation. The beta.9 → beta.12 bridge smoke (2026-05-19 LATE+++) confirmed that the bridge upgrade still requires a reboot — expected migration cost, because beta.9's Servy install lacks `--postStopPath` so beta.12's `--veloapp-updated` hook falls back to the synchronous `servy-cli restart` path (same race that beta.10 hit). beta.13's purpose is the FOLLOW-UP smoke: install v0.1.25-beta.12 MSI first (Servy is now installed WITH `--postStopPath` argument wired), then upgrade to v0.1.25-beta.13. Expected behavior: launcher exits clean post-Velopack-swap → Servy's post-stop handler fires (in Servy's process tree, outside Velopack) → handler sees the apply-update-pending marker → sleeps 12s → `sc.exe start WsScrcpyWeb` → service comes back in <15s, no reboot required, no SCM RestartProcess RecoveryAction involvement.

## [0.1.25-beta.12] - 2026-05-19

### Fixed

- **Service-mode in-app upgrade: replaced the Part 2 hook-side detached spawn (beta.11) with a Servy-native `--postStopPath` post-stop handler.** §32 Part 3 — caught by v0.1.25-beta.9 → v0.1.25-beta.11 manual VM smoke. The deferred-spawn helper from Part 2 was killed by Velopack's Job Object cleanup during its 8-second sleep (launcher.log showed "sleeping 8000ms" but never "invoking servy-cli restart" — confirming kill mid-sleep). And worse than Part 1's behavior, the clean-exit + dead-helper combo meant SCM's `RestartProcess` RecoveryAction never fired (clean exits don't trigger recovery), so the service stayed Stopped indefinitely until reboot. Part 3 routes around the entire process-tree problem by using **Servy's `--postStopPath` mechanism**: a fire-and-forget executable that Servy itself spawns after the supervised process and all its children have exited. The post-stop process is in Servy's process tree (descended from SCM), completely independent of Velopack's Update.exe — no Job Object cleanup can touch it.
  - **New module `launcher/src/post_stop_handler.rs`** (~80 lines + 6 unit tests). Handles the `--post-stop-handler` subcommand. Reads the apply-update-pending marker at `<dataRoot>/control/apply-update-pending`. If absent → user-initiated stop (sc stop, services.msc), exit 0 immediately (do NOT restart). If present → delete the marker, sleep 12s (let Update.exe finish), invoke `sc.exe start WsScrcpyWeb`. Exit 0 on success, 3 on sc.exe spawn failure, 4 on non-zero sc.exe exit. Marker-presence check is the user-vs-Velopack discriminator: ONLY in-app updater writes the marker, so user-initiated stops correctly stay stopped.
  - **Wired into `launcher/src/main.rs`** dispatch chain — registered before `elevated_runner::handle`. Module added to mod list; old `deferred_servy_restart` module removed.
  - **`launcher/src/elevated_runner.rs:install_service` adds 3 args** to the `servy-cli install` invocation: `--postStopPath <launcher-bin-path>`, `--postStopParams "--post-stop-handler"`, `--postStopStartupDir <startup-dir>`. Servy fires the launcher with the `--post-stop-handler` flag every time the supervised launcher exits.
  - **`src/server/UpdateService.ts:applyUpdate` writes the marker** before triggering `process.exit(0)` via Velopack's `waitExitThenApplyUpdate(restart=false)`. Only writes the marker in service mode — local-mode upgrades are unchanged. Write failure is logged + tolerated (worst case: post-stop handler sees no marker → service doesn't auto-restart → user manually starts it from services.msc).
  - **`src/server/Config.ts` adds `applyUpdatePendingMarkerPath` getter** as single source of truth for the marker path on the Node side. Matches `launcher/src/post_stop_handler.rs::marker_path` constant.
  - **`launcher/src/hooks.rs:on_updated` reverted to synchronous `run_servy("restart")`** as the migration bridge. The beta.9 → beta.12 upgrade specifically can't use the post-stop path (beta.9's Servy install doesn't have the `--postStopPath` argument). The synchronous restart triggers SCM's `RestartProcess` RecoveryAction after Velopack kills the first launcher attempt — same one-time-bumpy behavior as beta.10. Upgrades FROM beta.12 onward (when Servy was installed with the `--postStopPath` config) use the clean post-stop path.
  - **`launcher/src/deferred_servy_restart.rs` deleted** — superseded by the post-stop handler architecture; would have been dead code otherwise.
  - **Note:** This is the third architecture attempt for §32. Prior attempts were SOURCE-side fixes (in `applyUpdate` and the `--veloapp-updated` hook) that all lived inside Velopack's process tree. Part 3 moves the recovery mechanism OUTSIDE Velopack's process tree entirely, via Servy → SCM. The bridge upgrade (beta.9 → beta.12) accepts a one-time ~60s recovery window via SCM RestartProcess; future beta.12 → beta.N+ upgrades should restart cleanly within ~12 seconds without any SCM recovery involvement.
  - Vitest 688/688 (no test count change; new `Config.applyUpdatePendingMarkerPath` getter + UpdateService marker-write code are best-effort, surface tested via the existing applyUpdate test suite). New `post_stop_handler` Rust module has 6 unit tests covering argv parsing + marker-path stability. `tsc --noEmit` clean. cargo check / cargo test on launcher: validated in CI (local link.exe broken on dev box).

## [0.1.25-beta.11] - 2026-05-19

### Fixed

- **Service-mode in-app upgrade: `--veloapp-updated` hook no longer synchronously calls `servy-cli restart` — instead spawns a detached `--deferred-servy-restart` subcommand that sleeps 8 seconds before invoking servy.** §32 follow-up fix caught by v0.1.25-beta.9 → v0.1.25-beta.10 manual VM smoke. The previous synchronous-hook design had Servy spawn the new SERVICE LAUNCHER while Update.exe was still alive (Update.exe is the parent of the hook process — it waits for the hook to exit before completing its own cleanup + exit). Update.exe's open file handles on `<installRoot>\current\` killed the new Node child via file-sharing-violation before it could reach even the first Logger init line (`[Config] adbPath=...` was missing from `server.log` for the Servy-spawned Node — confirming the kill happened sub-second after spawn). Servy then waited ~60 seconds for its `--recoveryDelay` to time out, then restarted the launcher — by which point Update.exe was gone and Node could initialize cleanly. Net effect: ~75-second window where the service appeared Stopped + app was unreachable, even though Servy/SCM eventually recovered without a reboot.
  - **New module `launcher/src/deferred_servy_restart.rs`** (~110 lines + 6 unit tests). Implements the `--deferred-servy-restart <delay-ms> <service-name>` subcommand. Parses argv, sleeps for the requested duration, then invokes `<installRoot>/current/servy-cli.exe restart --name <service-name>`. Exit codes: **0** success, **2** malformed argv (missing/non-numeric delay, missing service name), **3** servy-cli.exe absent on disk, **4** servy-cli invocation failed.
  - **Wired into `launcher/src/main.rs`** at the dispatch chain immediately after `unzip_handler::handle` and before `elevated_runner::handle`. The four subcommands (`--request-uac`, `--unzip`, `--deferred-servy-restart`, `--elevate-and-run`) are mutually exclusive (one positional flag each).
  - **`launcher/src/hooks.rs:on_updated` rewritten.** No longer calls `run_servy` synchronously. Instead: (a) checks `servy-cli.exe` presence (early-exit 0 if absent — preserves P2 fault tolerance); (b) spawns the launcher self-invocation with `--deferred-servy-restart 8000 WsScrcpyWeb` via `Command::new(current_exe())` with `stdin/stdout/stderr` redirected to null and `creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)` so the child fully detaches from the hook's process tree + console; (c) drops the child handle without `wait()`-ing so Update.exe sees the hook exit immediately; (d) returns 0. Falls back to synchronous `run_servy` if `current_exe()` resolution or the spawn fails (better than not restarting the service at all).
  - **8-second delay** picked as conservative buffer above observed Update.exe lifetime. v0.1.25-beta.10 smoke A.2 logs showed Update.exe still holding file handles on `current/` ~5 seconds into the hook window. 8s gives Update.exe time to exit + release handles, while keeping the user-visible "applying update" window short. Future tuning is trivial — the delay is a compile-time `const` in `hooks.rs`.
  - **The 6 deferred_servy_restart::tests** cover: flag-absent → None; empty argv → None; missing delay → exit 2; missing service name → exit 2; non-numeric delay → exit 2; flag at any position → dispatched (exits 3 or 4 under cargo test since servy-cli.exe isn't staged). Existing hooks.rs tests (`updated_noop_when_not_service_mode`, `updated_tolerates_absent_servy_in_service_mode`, etc.) unchanged — their assertions on return values still hold because the new code path returns 0 with the absent-servy short-circuit at the same place.
  - **Note:** like the §32 fix itself, this lives in the DESTINATION version's hook (the version being swapped to). So the v0.1.25-beta.9 → v0.1.25-beta.10 upgrade still has the regression (beta.10's hook is unchanged); the fix becomes load-bearing for **v0.1.25-beta.9 → v0.1.25-beta.11** (or any later target) upgrades. Vitest 688/688 (no Node code change). cargo check / cargo test on launcher: green in CI (local link.exe is broken).

## [0.1.25-beta.10] - 2026-05-19

### Notes

- **No code changes vs v0.1.25-beta.9.** This release exists solely as the destination half of the §32 service-mode upgrade smoke verification. The §32 fix (`UpdateService.applyUpdate` passes `restart=false` in service mode) lives in the SOURCE version's `applyUpdate` call, so verifying it requires upgrading FROM a fixed version (v0.1.25-beta.9, the first carrier of the fix) TO any later version. v0.1.25-beta.10 is that "any later version" — no functional delta, just a version bump (`package.json` + `Cargo.toml` + `Cargo.lock` + `CHANGELOG.md`) so the upgrade flow has somewhere to go. The load-bearing test: clean VM → install v0.1.25-beta.9 MSI → service mode → Settings → Apply update → confirm service stays RUNNING in `services.msc`, no ghost LocalSystem launcher process, no "stopped — uninstall?" affordance in Settings, app reachable on the same port, no reboot required.

## [0.1.25-beta.9] - 2026-05-19

### Fixed

- **Service-mode in-app upgrade no longer leaves SCM stuck in Stopped state with a parallel LocalSystem ghost launcher.** `src/server/UpdateService.ts:applyUpdate` now passes `restart=false` to Velopack's `waitExitThenApplyUpdate` when `installMode` is a service mode (`'user-service'` or `'system-service'`); local mode (`null`, `'user'`, `'system'`) continues to pass `restart=true`. The launcher's `--veloapp-updated` hook (`launcher/src/hooks.rs:312`) calls `servy-cli restart` which is the proper SCM-mediated restart path; letting Velopack ALSO relaunch spawns a parallel LocalSystem launcher that inherits the LocalSystem token from `Update.exe`'s parent chain, grabs the single-instance mutex, and starves out Servy's `--recoveryAction=RestartProcess` attempts — SCM ends up reporting the service as Stopped until reboot, even though HTTP is still being served by the ghost LocalSystem launcher. Caught by v0.1.25-beta.8 manual VM smoke A.2 (clean v0.1.24 stable → in-app upgrade to v0.1.25-beta.8). Self-heals on next boot because the Windows service is registered with `startupType=Automatic` and SCM starts a fresh Servy-supervised launcher then; the window of brokenness is between apply-complete and next reboot. **Note:** the fix lives in the SOURCE version's `applyUpdate()`, so the v0.1.24 → v0.1.25-beta.9 upgrade itself still has this regression (v0.1.24's pre-fix code makes the apply call); the fix becomes load-bearing starting with the v0.1.25-beta.9 → v0.1.25-beta.10+ upgrade path. Adds `it.each`-driven unit tests covering all four `InstallMode` variants (`'user-service'`/`'system-service'` → `restart=false`; `'user'`/`'system'` → `restart=true`); the existing default-installMode-null test was relabeled "local mode". Vitest 684/684 → 688/688 (+4 new tests; re-measured pre + post per [[test-count-remeasure-before-recording]]). See §32 in `todo_ws_scrcpy_web.md` for the full diagnostic timeline (logs, hypotheses ruled out, root-cause confirmation via `--veloapp-updated` hook firing at 14:02:38 but LauncherA dying silently between 14:02:40.550 and ~14:02:44 while LauncherB started at 14:02:44.710 outside Servy supervision).

### Security

- **`release.yml` — workflow-level `permissions: contents: read` added (closes OpenSSF Scorecard alert #16, `TokenPermissionsID`).** Mirrors the workflow-level default pattern already in place on `ci.yml` (PR #17) and `node-pty-prebuilds.yml` (PR #20). Per-job blocks unchanged — `build-windows` + `build-linux` still get `id-token: write` + `attestations: write` for Sigstore provenance, `publish` still gets `contents: write` for `softprops/action-gh-release` to push the release. The `prepare` leg, which previously had `contents: read` declared per-job, now inherits the workflow-level default; the per-job declaration is left in place (explicit > implicit for forward-reading clarity).
- **OpenSSF Scorecard alert triage (§31) — 12 of 13 open alerts dismissed with documented rationale; 1 fixed in code (above). Net state on `main` after triage: 0 open Scorecard alerts.** Cleared per the `feedback_tech_debt_triage_detail.md` protocol (per-alert decision = fix / dismiss-with-rationale / accept). Dismissed-with-rationale alerts stay dismissed in code-scanning across re-scans (the dismissal sticks unless the underlying state changes); #21 (RUSTSEC-2024-0388 derivative-unmaintained) and #23 (Maintained 90-day) auto-clear when upstream / time resolves them. Dismissal categories:
  - **Won't fix — required write permission** (#14 + #15, `TokenPermissionsID` on `node-pty-prebuilds.yml:177` publish job and `release.yml:234` publish job): `contents: write` is required for `softprops/action-gh-release` to publish releases. Scoping down breaks publish.
  - **Won't fix — workflow currently disabled** (#17, `PinnedDependenciesID` on `Dockerfile:1`): `FROM node:18-slim` is unpinned AND on EOL Node 18; `docker-publish.yml.disabled` is shelved as Group A SP4 backlog. Re-evaluated when SP4 ships.
  - **False positive — `npmCommand` install-by-name is registry-integrity-checked** (#18 + #19, `PinnedDependenciesID` on `node-pty-prebuilds.yml:117/145`): `npm install <pkg>@<exact-version>` is integrity-verified by npm against the registry tarball hash; the `--integrity=` flag doesn't apply to install-by-name. #19's `node-pty@${UPSTREAM_VER}` is dynamic-at-runtime by workflow design (the workflow's purpose is to track upstream node-pty version drift).
  - **Won't fix — out of scope** (#20, `FuzzingID`; #25, `CIIBestPracticesID`): WebSocket-bridge frontend doesn't fit fuzzing infra; OpenSSF Best Practices badge to be evaluated if/when v0.5.0 ships.
  - **Won't fix — upstream-blocked transitive** (#21, `VulnerabilitiesID`, RUSTSEC-2024-0388): The `derivative` v2.2.0 crate is unmaintained (RustSec INFO classification, no patched version exists). Pulled in transitively by `velopack 0.0.1298` → launcher. Dependabot will catch the next velopack release; any velopack swap to `derive_more`/`derive-where`/`educe` auto-clears this.
  - **Won't fix — solo-owned repo** (#22, `BranchProtectionID`; #24, `CodeReviewID`): Scorecard grades on codeowners-review + required-approvers + last-push-approval + up-to-date-branches — none apply to a solo-owned repo (per `feedback_pr_workflow.md`). The `Protect main` ruleset (id 16554336) covers what matters: `non_fast_forward`, `required_linear_history`, `required_signatures`, `required_status_checks`, `pull_request`.
  - **Won't fix — self-heals** (#23, `MaintainedID`): "Repository was created within the last 90 days" — repo went public 2026-04-17; self-heals around 2026-07-16.
  - **Won't fix — Scorecard feature gap** (#26, `SASTID`): CodeQL is configured via `.github/workflows/codeql.yml` (advanced setup, PR #19); Scorecard's SAST detector can't see advanced-setup configs.

## [0.1.25-beta.8] - 2026-05-19

### Security

- **`DependencyManager.extractZip` — system-PATH `powershell` + `unzip` shellouts replaced with launcher `--unzip` subcommand. CLAUDE.md Local-Dependencies-Only compliance.** §30 scrubbed PowerShell from the service-elevation path but missed the dependency-manager's zip-extraction path: `installNodejs` / `installAdb` on Windows shelled out to `execFileAsync('powershell', ['-NoProfile', '-Command', 'Expand-Archive ...'])`; the Linux branch shelled out to `execFileAsync('unzip', [...])`. Both resolved binaries via system PATH — same compliance violation, different code path. This change replaces both with a single cross-platform `execFileAsync(launcherPath, ['--unzip', src, dest], ...)` call. The launcher binary is SHA-pinned-to-release and ships in `current/` alongside the Node process; same compliance posture the §30 `--request-uac` path established.
  - **New module `launcher/src/unzip_handler.rs`** (~145 lines + 4 unit tests). `handle(args)` parses `--unzip <src-zip> <dest-dir>` argv positionally and dispatches to `unzip_impl` which uses the pure-Rust `zip` crate (v2.x, default-features dropped, only `deflate` enabled — keeps the launcher binary lean since Node + ADB platform-tools both ship plain-deflate zips). Cross-platform extraction with zip-slip defense via `enclosed_name()` (entries with `..` traversal or absolute paths are skipped with a log line, not extracted). Unix executable-bit preservation via `unix_mode()` so the extracted `adb` binary stays runnable on Linux. Exit codes: **0** success, **2** malformed argv, **3** filesystem error (source unreadable, dest uncreatable, per-entry write failed), **4** zip parse error (corrupt archive or unsupported compression).
  - **Wired into `launcher/src/main.rs`** at line 71 — handler dispatch after `uac_requester::handle` and before `elevated_runner::handle`. The three subcommands are mutually exclusive (one positional flag each), so the dispatch order is purely cosmetic.
  - **`src/server/DependencyManager.ts:408-426` rewritten.** `extractZip` no longer branches on `platform` — both win32 and linux paths now call the launcher. Adds an `if (!launcherIsAvailable()) throw` guard so dev runs without a packaged launcher get a clear error pointing at `scripts/fetch-node.mjs` instead of a confusing PATH-resolution failure deep inside `execFileAsync`. Imports `resolveLauncherPath` + `launcherIsAvailable` from `./service/elevatedRunner` (the same module that owns the §30 elevation path's launcher binding).
  - **Workspace `Cargo.toml`** declares `zip = { version = "2", default-features = false, features = ["deflate"] }`. Launcher's `Cargo.toml` references `zip.workspace = true`. `Cargo.lock` updated — adds `zip 2.4.2` for the launcher and `crossbeam-utils 0.8.21` as a zip transitive dep. (The repo's velopack stack uses `zip 3.0.0` separately — Cargo handles the two-version coexistence automatically.)
  - **Stale `launcher/src/elevated_runner.rs:7-9` module-comment fixed** — was still narrating the pre-§30 `PowerShell Start-Process -Verb RunAs` spawn path as the way Node invokes elevated mode. Updated to reflect the §30 reality (Node → launcher `--request-uac` → `ShellExecuteExW(verb="runas")` → elevated `--elevate-and-run`).
  - **Tests:** 4 new Rust unit tests in `unzip_handler::tests` — dispatch returns None when flag absent; returns 2 when positional args missing (no args after flag, or only src given); returns 3 when source path doesn't exist. End-to-end extraction is exercised on-device by the existing `DependencyManager` autoInstall path and validated during the v0.1.25-beta.7 service-mode smoke. Vitest **684/684 across 61 files unchanged** (re-measured pre + post per [[test-count-remeasure-before-recording]]; same count as the `4c49245` v0.1.25-beta.7 baseline). `npx tsc --noEmit` clean.
  - **Why CLAUDE.md flagged this:** §30 was scoped to "PowerShell in service elevation" specifically; the dependency-manager's zip-extraction was a separate code path that fell outside the §30 audit. The pre-edit-local-deps-verify hook only fires on diffs that *introduce* a spawn/exec call — it doesn't audit existing ones. §4a "Local-deps audit (HIGH PRIORITY)" would have surfaced it as part of a broader sweep; user spot-checked and asked for the immediate fix instead.

## [0.1.25-beta.7] - 2026-05-19

### Docs

- **README.md + CONTRIBUTING.md — stripped stale scrcpy-server version pin (`v3.3.4`).** Per user direction during the 2026-05-19 LATE session: "remove versions unless they are explicitly needed." Three pins removed: README "Genymobile's vanilla scrcpy-server v3.3.4" → "scrcpy-server"; README "Vanilla scrcpy-server v3.x" → "Vanilla scrcpy-server"; CONTRIBUTING.md "scrcpy-server v3.3.4" → "scrcpy-server". The v3.3.4 pin was stale (post-§17 we're on the v4.0 wire protocol) AND not actionable for users — the in-app dependency manager handles the version automatically, so the explicit pin in user-facing prose only served to mislead. Same rationale dropped "not supported in v0.1" → "not supported" in the glibc requirement section: the in-version qualifier signals "might change in v0.2+" but we have no plans to add musl support; the cleaner absolute statement is more accurate today and tomorrow. **Kept verbatim:** the historical upgrade-path warnings (v0.1.20-and-earlier PROGRAMDATA migration, v0.1.21/v0.1.22/v0.1.23-beta.{1..6} broken-updater chain) — those target users on specific old versions and are concrete migration help; removing would orphan them.

### Changed

- **§25c-2.5 — `tsconfig.json` `noUncheckedIndexedAccess: true`.** Fifth and final flag in the §25c-2 series — the highest-correctness flag, surfaces every `array[i]` / `obj[key]` / regex `match[N]` access where the index could be out of bounds. 197 violations fixed across 45 files via per-site judgment (NOT mechanical widening — the flag's value is forcing acknowledgment of "what if the index isn't there"). **Three resolution patterns:**
  - **`!` non-null assertion** where the access is bounded by a prior length / regex-match / state check that TS doesn't track: byte parsers walking after `data.length < 4` guards (`av1-utils.ts`, `h264-utils.ts`, `h265-utils.ts`, `WebCodecsPlayer.findNaluOffset`, `AdbHandshakeProbe.adbChecksum`, `BasePlayer.isIFrame`, `BaseCanvasBasedPlayer` validContextNames probe + videoStats/inputBytes shifts gated by `.length`); regex `match[N]` after `if (match)` (`SubnetDetector`'s `defaultRouteRe` walk + linux gateway detector + `cidrM`/`metricMatch`, `DependencyDefinitions.parseNodeMajor`, `MacResolver.parseLinuxIpNeigh`, `wmParsers.parseWmSize/Density`, `Device.listProc`/`updateInterfaces`/`pidsOf` parent-detection, `scrcpyEncoderList` video+audio regex walks, `DependencyApi` update endpoint URL match, `DeviceProbe` encoder regex); test-file mock destructuring after `toHaveLength`/`toHaveBeenCalledTimes` assertions (`SystemdClient.test.ts` ~14 sites — `unitWrites[0]`, `sysCalls[0]`, `loginctlCalls[0]`, `desktopWrites[0]`, `execFileSyncMock.mock.calls[0]`; `startStream.test.ts` 13 sites; `UpdatesApi.test.ts` 2 sites; `UpdateService.test.ts` 4 sites; `ServerShutdownApi.test.ts` 1 site; `adbClient.test.ts` 2 sites; `adbHandshakeProbe.test.ts` 1 site; `networkScanner.test.ts` 6 sites; `ServyClient.test.ts` 5 sites; `scanNetworkModal.test.ts` 1 site); array-index loops with explicit bounds (`UhidInputMessage.createKeyboardReport` 6-byte loop, `DragAndDropHandler` dataTransfer.items/files iteration, `SvgImage.create` titles loop, `BasePlayer.STATE` Record access for the `'PLAYING'`/`'PAUSED'`/`'STOPPED'` literals, `StreamClientScrcpy.CODEC_ENCODER_PATTERN[codec]` for the 3-codec `as const` tuple, `BaseDeviceTracker.getOrCreateTrackerBlock` `el.children[0]` inside `el.children.length` while loop, `ConfigureScrcpy.populateEncoderDropdown` `matching[0]` after `matching.length > 0`, `ConfigureScrcpy.getValueFromSelect` `select.options[select.selectedIndex]`, `ScanNetworkModal.updateUserRow` `this.rows[idx]` after `idx === -1` guard, `Config.buildServers` + `index.ts` `config.servers[0].port` after `length > 0` guard, `ScrcpyConnection.startStreamSession` 3-socket destructure, `ScrcpyConnection.connectLocal` handshake-byte log line, `NodePtyResolver.fetchAndExtract` SHA-line split, `Device.detectViaInterfaces` array `ip.split('.').map(...)[N]` after `parts.length !== 4` reject, `SubnetParser.ipToInt` same).
  - **Explicit null-check + early return / explicit defaulting** where the index access genuinely can be undefined and the fallback is meaningful: `Device.shell` `[serial = '', state = '']`/`[serial = '', local = '', remote = '']` destructure-with-defaults on `line.trim().split()` output (the trim + split contract doesn't guarantee 2/3-element output); `runVersionCommand` regex match collapsed to `match?.[1] ?? null` (skip narrow + accept null result); `SubnetDetector.fromCidrString` `if (!ip || !prefixStr) return null` guard before parseInt; `SubnetDetector.runCommand` default `if (!bin) throw new Error('empty command')` since shell-string-split could in principle return empty array; `Util.parseBooleanEnv`/`parseIntEnv` `input[input.length - 1] ?? ''` post-array-narrow; `NetworkScanner.nextHost` `hostList[cursor++] ?? null` to preserve the function's `string | null` return contract; `InteractionHandler.mapTypeToAction` `EVENT_ACTION_MAP[type] ?? 0` since the dictionary doesn't cover every event-type string callers might pass.
  - **Inline narrowing block** where multiple subsequent accesses share the same precondition: `AdbClient.getProperties` `if (match[1] !== undefined && match[2] !== undefined) { props[match[1]] = match[2]; }` (TS2538 — `undefined` can't index a Record); `DeviceProbe.listEncodersViaDumpsys` `if (name === undefined) continue` once at the top of the regex-walk body so both downstream `name.includes` checks type as `string`.
  - **Real bug found and fixed:** `AdbClient.parseMdnsOutput`'s `const [name, service, addressPort] = parts;` was assigning a `string | undefined` triple to three locals all later used as `string`. The `if (parts.length < 3) continue;` line above guarantees 3+ elements, but EOP doesn't model the length contract — so I tightened with `as [string, string, string]` cast. Same pattern (length check + 3-tuple destructure) carries the same TS gap, and after the `as` cast this is now explicit-typed at the destructure site.
  - **No code-shape regressions.** Pure type-system tightening, runtime behavior identical at every site.
  - **Vitest 684/684 across 61 files unchanged** (re-measured pre + post per [[test-count-remeasure-before-recording]]; same count as the `326533b` post-§25c-2.4 baseline). `npx tsc --noEmit` clean.

- **§25c-2.4 — `tsconfig.json` `exactOptionalPropertyTypes: true`.** Fourth flag in the §25c-2 series. 86 violations fixed via consistent type widening — every `?: T` declaration that legitimately receives an explicit `undefined` (state-reset assignments, optional-then-cleared fields, conditionally-built object literals, public-API param surfaces) widened to `?: T | undefined`. Two DOM call sites needed conditional inclusion instead because `CloseEventInit` is a built-in browser type that can't be widened. **Touched surfaces:**
  - **Shared types — public API + internal contracts widened together:** `ParamsBase`, `ParamsStreamScrcpy`, `StreamParamsInput`, `VideoSettingsInput`, `StartStreamOptions` (public `ws-scrcpy.d.ts` surface — `?: T | undefined` is a strict supertype of `?: T`, so no external-consumer break), `HostItem`, `HostsItem`, `DependencyInfo`, `UpdateResult`, `UpdateServiceState`, `ServiceStatusResponse`, `ServiceClientFactoryResult`, `ServiceInstallOptions.scope`, `DetectedSubnet.interfaceName`, `AdbHandshakeResult.model`, `ElevatedResult.errorMessage`, `Modal.ModalOptions.onClose`, `VideoSettings` (`Settings` interface + class `crop`/`bounds`/`codecOptions`/`encoderName` fields), `CommandControlMessage.pushFileCommandFromData` return-type.
  - **Class fields cleared to `undefined` — widened in place:** `AudioPlayer.configData`, `ManagerClient.action`, `NetworkDiscoveryPanel.{chip, scanWs}`, `ConfigureScrcpy.deviceKind`, `ConnectModal.handle`, `ShellModal.{term, fitAddon, ws, resizeObserver}`, `ListFilesModal.{multiplexer, filePushHandler, fsChannel, reloadTimeout}`, `StreamClientScrcpy.{controlButtons, touchHandler, uhidManager, uhidKeyboard, uhidMouse, player, fitToScreen, demuxer, audioPlayer, stopFn, onMetadataReceived, onErrorReceived}`, `InteractionHandler.{touchPointImage, centerPointImage, multiTouchCenter, lastPosition}`, `BaseCanvasBasedPlayer.{animationFrameId, canvas}`, `BasePlayer.{screenInfo, parentElement, perSecondQualityStats, momentumQualityStats, sessionVideoCodec, sessionAudioCodec, sessionEncoder, qualityAnimationId}`, `WebCodecsPlayer.configData`, `FrameReader.{frameCallback, endCallback}`, `Device.{properties, updateTimeoutId, throttleTimeoutId}`, `FilePushReader.writeStream`, `ControlCenter.{instance, pollIntervalId}`, `Config.instance`, `DeviceLabelStore.instance`.
  - **Inline param-types widened to match the now-widened sources:** `BaseDeviceTracker.buildUrl({…pathname?: string | undefined})`, `ListFilesModal` constructor `params` (and matching class-field shape), `ShellModal` constructor `params` (and matching class-field shape), `detectBestCodecAndEncoder({hostname?, port?, secure?} all `| undefined`)`, `DeviceTracker.updateLink({…deviceKind?: '...' | undefined})`, `FilePushHandler.processData({value?: Uint8Array | undefined})`. These are call-site receivers of the widened source types; without widening here, `tsc --noEmit` rejects the narrower receiver.
  - **Two DOM-type call sites — conditional inclusion (carve-out from the widening strategy):** `Multiplexer.close()` and `Message.toCloseEvent()` previously built `CloseEventInit` literals with explicit `code: number | undefined` / `reason: string | undefined`. `CloseEventInit` is a `lib.dom` type with `?: number` / `?: string` that we can't widen. Both now construct `CloseEventInit` incrementally — `if (code !== undefined) init.code = code` — so when the values are undefined, the keys stay absent. Runtime CloseEvent behavior identical to before (DOM defaults `code=0`, `reason=''` when the keys are absent; same observable behavior).
  - **Semantic stance for the widening direction.** With `exactOptionalPropertyTypes: true`, `{ foo?: T }` and `{ foo?: T | undefined }` become distinct types — the former means "may be missing", the latter means "may be missing OR explicitly undefined". Almost every EOP-rejected site in this codebase legitimately passes `undefined` to indicate "cleared" / "no value yet" / "not provided". The two alternatives both fail: (a) `delete obj.field` changes runtime shape (`'field' in obj` flips from `true` to `false`), breaking iteration / `hasOwnProperty` consumers; (b) conditional spread bloats every call site for no semantic gain. Widening preserves runtime semantics exactly, keeps the type signatures honest about what callers actually pass, and matches what the TS team explicitly recommends for the "cleared field" idiom.
  - **Vitest 684/684 across 61 files unchanged** (re-measured pre + post per [[test-count-remeasure-before-recording]]; same count as `[[d83154a]]` HEAD baseline). `npx tsc --noEmit` clean.

- **§25c-2.3 — `tsconfig.json` `noPropertyAccessFromIndexSignature: true`.** Third flag in the §25c-2 series. 52 violations fixed across 8 files, all mechanical `obj.key` → `obj['key']` rewrites where `obj`'s static type is an index signature (`Record<string, unknown>`, `DOMStringMap`, `process.env`, runtime-shaped objects via `as Record<...>` casts, etc.). The flag enforces visual distinction between known compile-time properties (dot-access, type-checked) and string-keyed lookups into open-ended dictionaries (bracket-access, runtime-checked). Touched files:
  - **`AudioSettingsStore.ts` (5)** — `v.enabled/source/codec` on the `Record<string, unknown>` validation type-guard
  - **`DeviceTracker.ts` (4)** — `sleepBtn.dataset['awake']` (DOMStringMap is canonical index-signature)
  - **`StreamClientScrcpy.ts` (2)** — `STATE['PAUSED']`/`STATE['PLAYING']` (BasePlayer's STATE enum is typed via index signature)
  - **`GoogToolBox.ts` (1)** — `element.optional['code']`
  - **`BaseCanvasBasedPlayer.ts` (2)** — `STATE['PLAYING']`
  - **`BasePlayer.ts` (5)** — `STATE['STOPPED']` ×2, `STATE['PLAYING']` ×2, `STATE['PAUSED']`
  - **`UpdatesApi.ts` (8)** — `raw['autoUpdate']/['channel']/['githubOwner']/['updateCheckIntervalMinutes']` on `Record<string, unknown>` validation
  - **`server/index.ts` (8)** — diagnostic walk of arbitrary `Record<string, unknown>` handle objects: `handle['address']/['fd']/['spawnfile']/['path']/['_idleTimeout']`
  - **Test files (17)** — `__tests__/ServiceApi.test.ts` (3), `__tests__/UpdatesApi.test.ts` (2), `__tests__/UpdateService.test.ts` (8 + 2)
  - Vitest 684/684 unchanged. tsc clean. No behavioral change — pure access-syntax tightening.

- **§25c-2.2 — `tsconfig.json` `noUnusedLocals: true`.** Second flag in the §25c-2 series. 19 violations fixed, falling into three categories:
  - **Stale class fields (write-only or fully dead) — deletions:** `WelcomeModal.platform` (assigned from status fetch, never read), `WelcomeModal.scopeUserRadio` (assigned from radio el, never read; sibling `scopeSystemRadio` is the live one), `ConfigureScrcpy.resetSettingsButton` + `loadSettingsButton` (the `(this.X = document.createElement(...))` write-then-store-locally idiom was redundant; reverted to plain `const X = document.createElement(...)`), `ListFilesModal.requireClean` + `requestedPath` (initial value, no assignments anywhere). Total: 6 deleted fields + 4 cleaned-up DOM assignments.
  - **Dead test-file imports — deletions:** `modal.test.ts: ModalOptions`, `dependencyTypes.test.ts: DependencyStatus`, `adbClient.test.ts: afterAll + beforeAll`, `discoverServicePort.test.ts: beforeEach`, `libcDetect.test.ts: beforeEach`, `ConfigApi.ts: path`, `StreamClientScrcpy.ts: HostTracker + CommandControlMessage`. Total: 9 dead import-binding deletions.
  - **Dead method + destructured-but-unused locals — surgical removals:** `ScrcpyConnection.connectLocalRetry` method (declared private, zero callers anywhere) deleted entirely; `DeviceTracker.updateLink` destructured `name` removed (interface keeps it); `StreamClientScrcpy.onConfigureStreamClick` `const fullName = button.getAttribute(...)` removed (unused); `StreamClientScrcpy` constructor `private readonly deviceKind` → plain parameter (`deviceKind` was used in body but `this.deviceKind` field never read).
  - Vitest 684/684 unchanged. tsc clean.

- **§25c-2.1 — `tsconfig.json` `noUnusedParameters: true`.** First flag in the §25c-2 series (5 more candidate flags surfaced by the §25c-1.3 ship review: `noUnusedParameters` 6 viols, `noUnusedLocals` 19, `noPropertyAccessFromIndexSignature` 52, `exactOptionalPropertyTypes` 86, `noUncheckedIndexedAccess` 194 — series shipped ascending by volume). 6 violations fixed by renaming params to `_`-prefix (TypeScript's intentional-unused convention) at sites where the param is kept for API-contract / forward-compat reasons: `AudioDefaults.audioEnabledDefault(_kind)` + `defaultAudioSourceForSdk(_sdkInt)` (the `// eslint-disable-next-line @typescript-eslint/no-unused-vars` comments are now redundant and removed), `DependencyManager.install(_def, …)` + `installNodejs(_, _version, …)`, `ServyClient.restart(_name)` + `stop(_name)` (both throw "not yet wired" today; `name` preserved for the API surface). Vitest 684/684 unchanged. tsc clean.

- **§25c-1.3 — `tsconfig.json` `noImplicitOverride: true` (third + final flag in the §25c series).** Unlike PRs #28 + #29 (zero violations on flag enable), this one surfaced **~100 sites across 38 files** where class methods/properties override a base class member without the explicit `override` keyword. All converted mechanically — prepend `override` after access modifier + before method/field name. Three TypeScript error codes covered: `TS4114` (regular method/property override), `TS4115` (parameter property override, e.g., `public override readonly cause?: unknown` on `AdbExecError extends Error`), `TS4116` (abstract method override, e.g., `getPreferredVideoSetting` in `BaseCanvasBasedPlayer extends BasePlayer`). Touched inheritance chains: `Modal` subclasses (8 sites), `Mw` subclasses (server-side middleware, 6 files / 16 sites), `ControlMessage` subclasses (8 controlMessage types / 22 sites), `BaseDeviceTracker`/`ManagerClient` hierarchy (frontend, 6 sites), `BasePlayer`/`BaseCanvasBasedPlayer`/`WebCodecsPlayer` chain (17 sites), `TypedEmitter` on `Multiplexer`, `Readable` on `ReadStream`, `Error.cause` on `AdbExecError`. Vitest **684/684 across 61 files** (re-measured at branch HEAD, unchanged). `npx tsc --noEmit` clean. Going forward, every new class method that overrides a base class member must carry the `override` keyword — silent overrides (renames in base class with stale subclass copies) are now compile errors.

- **§25c-1.2 — `tsconfig.json` `noImplicitReturns: true`.** Second flag in the §25c series. Zero violations on `src/` as-written — every function in the codebase either has a single return path or has explicit return on every branch. tsc clean. vitest 684/684 unchanged. Guards against future PRs accidentally writing functions where some control-flow paths exit without returning a value (a subtle bug where callers silently get `undefined`).

- **§25c-1.1 — `tsconfig.json` `noFallthroughCasesInSwitch: true`.** First flag in the §25c series of additional TS strict-mode flags evaluated as part of TS6's broader compliance scope (the §25 mandate focused on `using` declarations; §25c picks up the audit-type-only-patterns sub-bullet). Zero violations on `src/` as-written — every existing `switch` statement already terminates each case with explicit `break` / `return` / `throw`. tsc clean. vitest 684/684 unchanged. Cheap signal-to-noise win — guards against future PRs accidentally introducing fallthrough bugs (a hard-to-catch class of error where execution silently bleeds into the next case).

### Security

- **`.github/workflows/scorecard.yml` — OpenSSF Scorecard supply-chain security workflow added.** Cross-repo carryover from control-menu (PR #14 + #15). Ws-scrcpy-web previously had CodeQL advanced setup with Rust scanning but no Scorecard visibility for the broader supply-chain check suite (Branch-Protection, Code-Review, Dangerous-Workflow, Dependency-Update-Tool, Maintained, Pinned-Dependencies, SAST, Security-Policy, Signed-Releases, Token-Permissions, etc.). Triggers: weekly cron (Monday 13:00 UTC), `branch_protection_rule` (catches ruleset regressions automatically), `push` to main (current-score reflects latest commit), `pull_request` to main (so the check can become a required-status check later without blocking merges forever). Workflow-level `permissions: read-all`; job-level explicit `security-events: write + id-token: write + contents: read + actions: read`. All actions SHA-pinned with commit SHAs (not tag-object SHAs — `ossf/scorecard-action@4eaacf0543bb3f2c246792bd56e8cdeffafb205a # v2.4.3` was dereferenced from annotated tag `f25eda87...` via `gh api .../git/tags/<tag-obj-sha>` per [[action-sha-pin-commit-not-tag-object]]; same SOP that control-menu PR #15 was the canonical incident for) and precise patch-level comments per [[dependabot-precise-version-comment]]. Repo `actions/permissions/selected-actions/patterns_allowed` extended via API to include `ossf/scorecard-action@*` before merge (else CI rejects under `sha_pinning_required: true`). `publish_results: ${{ github.event_name == 'push' }}` — gated to push events to avoid the OpenSSF webapp verifier's "imposter commit" rejection on PR branch SHAs.

- **`.github/workflows/codeql.yml` — `github/codeql-action` v3.35.5 → v4.35.5 cross-repo carryover.** Driven by Node 20 deprecation in the v3 line (CodeQL Action's v3 runtime EOL'd December 2026 per the deprecation warning surfaced during §27's first run). Bumps both pin sites (`init` line 85, `analyze` line 92) from SHA `458d36d7d4f47d0dd16ca424c1d3cda0060f1360` to `9e0d7b8d25671d64c341c19c0152d693099fb5ba`. Same dereferenced commit SHA control-menu PR #16 shipped 2026-05-19. Both SOPs applied at pin time: precise version comment `# v4.35.5` per [[dependabot-precise-version-comment]]; commit SHA (not annotated-tag-object SHA `f25eda876ebb741d872b63b9f2c6dfdd77f14b83`) per [[action-sha-pin-commit-not-tag-object]] — `gh api repos/github/codeql-action/git/ref/tags/v4.35.5` returns `{object.type: "tag"}`, dereferenced via `gh api repos/github/codeql-action/git/tags/<tag-obj-sha>` to the commit. CodeQL Action v4 uses Node 24 runtime; same query suites, same analysis behavior — no workflow logic changes needed.

- **§30 — Rust UAC in launcher replaces `powershell.exe` for service install/uninstall elevation. CLAUDE.md Local-Dependencies-Only compliance.** Pre-§30 the Node side invoked `powershell.exe Start-Process -Verb RunAs` (via `execFileAsync('powershell.exe', [...])`) to fire the UAC prompt for service install/uninstall — `powershell.exe` resolved via system PATH, a strict violation of CLAUDE.md's Local-Dependencies-Only rule (PowerShell 5.1 is OS-bundled but the rule doesn't carve out OS-bundled binaries). §30 replaces the PowerShell elevation layer entirely with a new `--request-uac` subcommand on the launcher that calls Win32 `ShellExecuteExW(verb="runas")` directly on the launcher binary itself (resolved via `std::env::current_exe()` — local-deps-compliant by definition).
  - **New module `launcher/src/uac_requester.rs`** — Windows-only via `#[cfg(windows)]` with a non-Windows stub returning exit 99. `handle(args)` parses `--request-uac <command> <args-path> <result-path>` argv positionally (same shape `--elevate-and-run` uses), builds a quoted parameters string `--elevate-and-run "..." "..." "..."` (defends against spaces in temp-dir paths), and calls `ShellExecuteExW(SHELLEXECUTEINFOW { lpVerb: "runas", lpFile: current_exe, lpParameters: ..., nShow: SW_HIDE })`. Exit codes:
    - **0** = UAC accepted; elevated launcher is spawning in the background. Node continues with result-file polling.
    - **1223** = UAC declined by user (Windows `ERROR_CANCELLED`, surfaced via `ShellExecuteExW` returning `Err` with HRESULT `0x800704C7`). Node maps this to "user declined elevation" — same user-facing message the PowerShell decline path produced.
    - **3** = unexpected `ShellExecuteExW` failure (admin policy disabled, missing current_exe, etc.).
    - **99** = invoked on non-Windows host.
  - **Wired into `launcher/src/main.rs`** at line 64 — handler dispatch BEFORE `elevated_runner::handle` (request-uac is the non-elevated entry point; elevate-and-run is the elevated-side handler — they're mutually exclusive). Same `Some(code) → std::process::exit(code)` shape as the existing dispatch branches.
  - **Reuses the existing `Win32_UI_Shell` workspace-level feature flag** on the `windows` crate (already enabled for `install_acl.rs`'s `ShellExecuteExW` use). No new dependencies.
  - **`src/server/service/elevatedRunner.ts:194-237` rewritten** to spawn the launcher with `--request-uac` instead of PowerShell. The surrounding result-file-polling flow is unchanged — `pollForResultFile(resultPath, ELEVATION_TIMEOUT_MS)` still reads the elevated launcher's JSON result the same way it did pre-§30. Removed `buildPsRunAsCommand` + `PsRunAsParams` (37 lines + helper) — no longer used; replaced by `execFileAsync(launcherPath, ['--request-uac', command, argsPath, resultPath])` whose argv is passed as a JS string array (no shell escaping concerns).
  - **Tests:** Dropped the 4 `buildPsRunAsCommand` unit tests (Start-Process structure, argv list, single-quote escape defense, ErrorActionPreference Stop) — they tested the PowerShell-shell-string-construction layer that no longer exists. Replacement coverage: exit-code mapping (0 vs 1223 vs other) is exercised end-to-end on Windows via the existing service install/uninstall flows; pure-unit coverage would require mocking the launcher subprocess, which would test the mock not the integration. New Rust unit tests in `uac_requester::tests`: `handle_returns_none_when_flag_absent`, `handle_returns_none_when_flag_absent_no_args`, `handle_returns_none_when_args_missing_after_flag` (3 sub-cases for argv with too few positionals); a `#[cfg(not(windows))]` test for the exit-99 non-Windows stub. Vitest: **684/684** across 61 files (down from 688 baseline by exactly the 4 buildPsRunAsCommand tests — re-measured per [[test-count-remeasure-before-recording]]). `npx tsc --noEmit` clean.
  - **Cross-repo precedent:** the local-deps-OK launcher binary (already SHA-pinned to release, lives in `<install>/current/`) was previously already used by Node for the `spawn-user-launcher` direct-spawn path (service-mode handoff). §30 brings the install/uninstall-service paths under the same architecture — Node always spawns the launcher (never PowerShell), and the launcher handles all Windows-API concerns (elevation, cross-session, registry, ACLs). One less moving part.

- **`.github/workflows/codeql.yml` — bare-major `# v3` SHA-pin comments on `github/codeql-action/init` + `/analyze` → precise `# v3.35.5`.** Cross-repo SOP audit ([[dependabot-precise-version-comment]] landed during this session via control-menu PR #14's `actions/upload-artifact` Dependabot blind-spot incident) flagged two bare-major comments in this repo. Bare `# v3` is interpreted by Dependabot as a "track v3 line" range pin — silently skipping major-bump PRs even when v4+ ships. The current SHA `458d36d7d4f47d0dd16ca424c1d3cda0060f1360` already resolves to v3.35.5 (released 2026-05-15); fix is comment-only, no SHA bump. Re-enables Dependabot bump discovery on the next weekly run. Audit also verified rule [[action-sha-pin-commit-not-tag-object]] across all 14 unique action pins in `ws-scrcpy-web/.github/workflows/` — every pin is a commit SHA (not annotated-tag-object SHA), including `actions/github-script@v9.0.0` which uses an annotated tag and was already correctly pinned to the commit. No SHA-type violations to fix.

### Changed

- **§25b — TS6 `using` adoption across `src/app/*` (frontend follow-up to §25).** Converts the 10 remaining `try/finally` cleanup sites carved out of §25 server-side because the frontend "DOM lifecycle is its own beast." On re-inspection per-site, these turned out to be cleaner than expected: every one is a button-state-restore pattern + `clearTimeout` + `window.parent` property restore for tests. All 10 converted with inline-Disposable literals — no shared helper needed (each captures different local DOM elements / instance fields / closure variables). `src/app/client/DependencyPanel.ts` ×2 (refreshDeps button + busy flag, updateDep busy flag), `src/app/client/NetworkDiscoveryPanel.ts` (manual-connect button), `src/app/client/SettingsModal.ts` ×4 (server-save button, update-check button with conditional re-enable, install-service button, uninstall-service button with `clearTimeout` for the 5s "still waiting" toast), `src/app/googDevice/client/DeviceTracker.ts` (sleep-wake button), `src/app/public/__tests__/themeEmbed.test.ts` ×2 (`window.parent` Object.defineProperty restore in two parallel tests). Vitest baseline unchanged (688/688 across 61 files — §25b doesn't add helpers or contract tests; the existing tests cover the cleanup paths). `tsc --noEmit` clean. With this PR, every `try/finally` cleanup site across `src/` is now TS6 `using`-style — `grep -rn "finally" src/` returns only the §25 explanatory comment in `WebsocketMultiplexer.ts` documenting the removal of a degenerate empty wrapper.

- **§25 — TS6 `using` / `await using` adoption across `src/server/` + `src/packages/multiplexer/` (release-readiness gate).** Replaces every `try { … } finally { /* cleanup */ }` pattern in the server-side codebase with TC39 Stage 3 Explicit Resource Management (native in TypeScript 6, ES2026). User direction 2026-05-18 was MUST-CONVERT across `src/`, with frontend `src/app/*` allowed slower-paced. 13 conversion sites this pass; 10 frontend `src/app/*` sites carved out for a follow-up.
  - **New helper module `src/server/util/disposable.ts` + tests `src/server/util/__tests__/disposable.test.ts`** (4 new tests, all passing). Exports one helper: `tempDir(prefix?: string): TempDirHandle` — `Disposable` wrapper around `fs.mkdtempSync` + `fs.rmSync` (recursive + force). Used at three sites where the pattern repeats verbatim; other cleanup shapes are kept as inline-Disposable literals at the call site to avoid over-extraction. Tests cover: directory exists during scope + removed after dispose, prefix is honored, default prefix is `ws-scrcpy-`, dispose is idempotent on already-removed dirs.
  - **6 production server sites converted:**
    - `src/server/DependencyManager.ts:130` — bespoke nested temp-dir path (`os.tmpdir()/ws-scrcpy-web/update-${name}-${Date.now()}`) → inline `using _tmpDirCleanup = { [Symbol.dispose]() { fs.rmSync(...) } }` (not extracted because the path layout is intentionally specific for debuggability of in-flight updates).
    - `src/server/service/elevatedRunner.ts:148` — `fs.mkdtempSync(os.tmpdir() + 'ws-scrcpy-elev-')` → `using td = tempDir('ws-scrcpy-elev-')`; entire outer try/finally body de-indented one level and the `finally` block removed (its rmSync now lives in the helper's dispose).
    - `src/server/AdbDaemonManager.ts:90` — `setTimeout` timer + `try { Promise.race } finally { clearTimeout(timer) }` → inline `using _timerCleanup = { [Symbol.dispose]() { if (timer) clearTimeout(timer); } }` declared after the Promise executor populates `timer`.
    - `src/server/network/NetworkScanner.ts:96` — instance state restore (`this.state = 'idle'; this.cancelFlag = false`) → inline `using _scanStateReset` declared at function entry so the invariant is restored on every exit path including the early-return on adb-not-ready.
    - `src/server/goog-device/filePush/FilePushReader.ts:157` — `this.cleanupTempFile()` cleanup → inline `using _tempFileCleanup` wrapped in a block scope so dispose fires before the unrelated `this.release()` call below it (same ordering as the prior finally).
    - `src/server/mw/WebsocketMultiplexer.ts:52` — **REMOVED** the empty `try { … } finally { }` wrapper. No cleanup was happening (the body was commented-out future-feature placeholder code). Wrapping nothing in a `Symbol.dispose() { /* nothing */ }` would just dress up the dead syntax — clearer to remove the wrapper. User confirmed this carve-out 2026-05-19.
  - **2 sites in `src/packages/multiplexer/Multiplexer.ts`** (vendored upstream multiplexer code from NetrisTV/ws-scrcpy origin): channel-CLOSING→CLOSED state transition (line 144) + class-level CLOSING→CLOSED transition in `close()` (line 240) → both converted to inline `using _closingState`. User confirmed 2026-05-19 that the fork is product-line, not slated for upstream PR, so TS6 stylistic conversions into vendored files are in-scope rather than carved out.
  - **5 test sites converted:**
    - `src/server/__tests__/adbClient.test.ts:113` — temp dir cleanup → `using td = tempDir('adb-test-')`.
    - `src/server/__tests__/dependencyDefinitions.test.ts:192` — `NODE_LTS_ABI` global mutation restore → inline `using _restoreNodeLtsAbi`.
    - `src/server/__tests__/adbHandshakeProbe.test.ts:202, 224, 238` — three TCP-server + sockets cleanup sites → three `await using _server = { [Symbol.asyncDispose]: () => closeServer(server, sockets) }` declarations (the only `await using` conversions in this pass; the rest are sync `using`).
  - **Test baseline:** **vitest 688/688** across 61 files (was 684/684 across 60 files at session start; delta is +4 tests / +1 file from the new `disposable.test.ts`). `npx tsc --noEmit` clean. Lint debt pre-dating this PR is unchanged (135 errors / 255 warnings on `main` — CI doesn't run Biome lint; pre-existing import-sort + deprecated-Buffer-slice noise across `src/`; §25 PR scope is TS6 idioms, not lint cleanup).
  - **Sites carved out for a follow-up §25b:** `src/app/googDevice/client/DeviceTracker.ts`, `src/app/client/DependencyPanel.ts` ×2, `src/app/client/NetworkDiscoveryPanel.ts`, `src/app/client/SettingsModal.ts` ×4, `src/app/public/__tests__/themeEmbed.test.ts` ×2 — 10 frontend sites where the cleanup is DOM lifecycle (modal scroll-lock, event-listener removal, counter decrement) rather than classic resource cleanup. The §25 scope text explicitly allowed `src/app/client/` to be slower-paced; converting these requires per-site DOM-lifecycle judgment that doesn't benefit from a mechanical sweep.

- **§26 — Biome 2.4.15 TS6 support verified, no bump needed (release-readiness gate prerequisite for §25).** Probe-file approach: created a one-file `__ts6_using_probe.ts` containing minimal `Disposable` + `AsyncDisposable` implementations and `using` + `await using` declarations, ran `npx @biomejs/biome check` against it — clean (no parse errors, no diagnostics). Also confirmed `npx tsc --noEmit` parses the same syntax cleanly under the project's existing `target: ES2022` + `moduleResolution: bundler` config. Probe file deleted post-verification. §26 closes as "verified, no bump needed" — the §25 conversion proceeds on Biome 2.4.15 without action.

### Security

- **§29(a) — SHA-pinned five remaining moving-tag action references across `.github/workflows/`.** Prerequisite to enabling repo-level `sha_pinning_required` enforcement to match Control Menu's hardening baseline.
  - **`dtolnay/rust-toolchain@stable` → `@29eef336d9b2848a0b548edc03f92a220660cdb8 # stable`** at three sites: `ci.yml:21` (build-and-test, `with: components: clippy`), `release.yml:61` (build-windows), `release.yml:172` (build-linux, `with: targets: x86_64-unknown-linux-musl`). The `stable` branch on `dtolnay/rust-toolchain` advances every Rust release; Dependabot keys on the trailing `# stable` comment for branch-tracking (parallel convention to `# v1.2.3` semver tracking for tagged actions — both supported by the `github-actions` ecosystem entry in `.github/dependabot.yml`).
  - **`docker/login-action@v3` → `@c94ce9fb468520275223c153574b00df6fe4bcc9 # v3.7.0`** at `docker-publish.yml.disabled:15`. Latest v3 release (2026-01-28); a newer v4 major exists (v4.1.0) but the workflow is currently disabled — preserve the existing v3 semantic for now, let Dependabot propose a major bump if/when the workflow is re-enabled.
  - **`docker/build-push-action@v5` → `@ca052bb54ab0790a636c9b5f226502c73d547a25 # v5.4.0`** at `docker-publish.yml.disabled:21`. Latest v5 release (2024-06-10); v7.1.0 is the current major but again, disabled workflow → preserve v5 semantic.
  - Verification: `grep -r "uses:" .github/workflows/` returns every action reference now ending with either `# vX.Y.Z` (semver) or `# stable` (branch) — zero moving-tag refs remain.

### Added

- **`.github/workflows/node-pty-prebuilds.yml` — paired `close-issue-on-success` job that auto-closes stale `prebuild-failure` issues when a subsequent matrix run completes successfully end-to-end.** Symmetric to the existing `open-issue-on-failure` job (which files an issue with labels `prebuild-failure` + `ci` whenever the matrix or publish fails — issue #6 was the first real-world firing, fired on the 2026-05-18 scheduled main run that hit the VS 2026 / node-gyp regression on the windows-latest x64 prior leg, and was closed manually after `d42de9e0` shipped the npm 11.14.1 fix). With this job in place, future failure → fix cycles self-heal on the next green run rather than leaving behind a manually-curated trail of resolved bot issues.
  - **Gate:** `needs.precheck.outputs.changed == 'true' && needs.build.result == 'success' && needs.publish.result == 'success'`. Explicit success on both build + publish (not just `success()`) so "no version delta, build skipped" runs don't false-trigger closure — those runs carry no signal about whether the prebuild path actually works.
  - **Mechanism:** `actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0` (same SHA pin the open job uses, Dependabot-tracked via the `github-actions` ecosystem entry in `dependabot.yml`). Paginates open issues filtered by `labels: 'prebuild-failure'` via `github.paginate(github.rest.issues.listForRepo, …)` — paginates because the GitHub list-issues endpoint returns max 100 per page and a long-running CI history could accumulate >100 stale issues if auto-close ever lags. Skips entries where `issue.pull_request` is set (the `listForRepo` endpoint returns both issues and PRs in a single list — filtering is the documented practice). For each remaining issue: adds a comment linking to the closing run URL, then `issues.update` with `state: 'closed', state_reason: 'completed'`.
  - **Permission scope:** per-job `permissions: issues: write` — same minimum write the open-issue job declares. Workflow-level default remains `contents: read`.
  - **Failure-mode notes.** (a) If a different failure recurs after the close, the next failed run opens a fresh issue via the existing open-issue job — no need to track reopens. (b) If `gh issue close` is invoked manually on an issue before the next successful run (as happened with #6 today), the close-issue-on-success job simply finds no open issues with the label on its next firing — idempotent no-op. (c) The job cannot misfire on the bot's *own* commenting/closing actions because `actions/github-script`'s default token is `GITHUB_TOKEN` (not a PAT) and issue-comment + issue-update events from that token don't re-trigger workflow runs by GitHub Actions design.

### Security

- **CodeQL §28 triage — 3 fixes + 6 dismissals to clear all 9 pre-existing alerts surfaced by the advanced-setup migration.** All 9 alerts had been visible in the Security tab during the default-setup era; the §27 migration put them back in front of us. Per user direction *"Today, EVERYTHING needs a solid security baseline"*, all 9 were triaged in this commit pair.
  - **`src/server/goog-device/Device.ts:255` — `.replace('\r', '')` → `.replaceAll('\r', '')`.** Fixes CodeQL alert #12 (`js/incomplete-sanitization`, high). Intent was to strip ALL trailing CRs from adb command output; the single `.replace` only stripped the first. Downstream is a `list.includes(parentPid)` check; impact was low (incorrect false-negative on PPID match against the `pidof init` output) but a real correctness bug.
  - **`.github/workflows/node-pty-prebuilds.yml` — added workflow-level `permissions: contents: read`.** Closes CodeQL alerts #3 (precheck job) + #5 (build job). The `publish` (line 176) and `open-issue-on-failure` (line 273) per-job overrides from the Tier 1 hardening pass are unaffected — they declare their own writes-needed scopes (contents:write / issues:write) and inherit nothing problematic from the new workflow-level default.
  - **6 alerts dismissed via API with documented rationale** (state=dismissed, dismissed_reason + dismissed_comment recorded on each):
    - **Alerts #7, #8 (`js/request-forgery`, critical, `src/app/client/ManagerClient.ts:41,58`):** dismissed as `won't fix`. The flagged `new WebSocket(url)` calls take a URL built from query parameters (`hostname`, `port`, `pathname`) that are by-design user-controlled — the entire product premise is "specify a remote ws-scrcpy-web server via URL params." Restricting these would break the product. CodeQL's `js/request-forgery` is server-side-SSRF-tuned; misfires for client-side WS-to-user-specified-URL. Rationale recorded in the alert metadata.
    - **Alerts #9, #10, #11 (`js/tainted-format-string`, high, `src/app/googDevice/client/ConfigureScrcpy.ts:272,275,340`):** dismissed as `false positive`. The flagged lines pass JS template literals to `console.log`/`console.error`; template literals are JS-native interpolation, not printf-style format strings. `console.log` does NOT `%s`-substitute the interpolated values. Alert #340's "format string" has no interpolation at all (`\`Display id from VideoSettings and DisplayInfo don't match\``). The rule is over-eager for JS.
    - **Alert #13 (`js/incomplete-url-substring-sanitization`, high, `src/server/__tests__/dependencyManager.update.test.ts:29`):** dismissed as `used in tests`. The flagged `url.includes('api.github.com')` is in a test stub for `global.fetch` that returns a mock GitHub-API response. Substring match is intentional — the stub needs to cover any URL format the dependency manager might construct for GitHub API calls. Strict host parsing would defeat the test's purpose.
  - **Net post-§28 state:** 0 open CodeQL alerts on `main`. The 3 fixed alerts closed automatically when CodeQL re-scanned after PR merge; the 6 dismissed alerts are recorded as `dismissed` with their rationale preserved in alert metadata + GitHub Security tab.

- **CodeQL — migrated from default setup to advanced setup; gain Rust coverage on both Linux and Windows.** Default setup is GitHub-managed and supports a fixed language list (`actions, c-cpp, csharp, go, java-kotlin, javascript-typescript, python, ruby, swift`) that does NOT include Rust — verified directly today (`PATCH ... languages[]=rust` returns `422 Invalid request: rust is not a possible value`). Advanced setup means we own a `.github/workflows/codeql.yml` workflow file and pick the languages + build modes + triggers + schedule explicitly; in exchange Rust analysis is available. User direction: "Today, EVERYTHING needs a solid security baseline, so not evaluating the code with the automated runners is a no-op." Migration ships in this commit. New file `.github/workflows/codeql.yml`:
  - **Languages + matrix:** `actions` + `javascript-typescript` + `rust` (×2). Rust runs on **both** `ubuntu-latest` AND `windows-latest` runners because the launcher + tray code is heavily `cfg(windows)`-gated (14 `cfg(windows)` blocks in `launcher/src` across `main.rs`, `hooks.rs`, `paths.rs`, `single_instance.rs`, `elevated_runner.rs`; the `tray` crate's `windows` dep is unconditional in the dep tree but only meaningful on Windows targets). Single-OS Rust scanning would miss the bulk of the security-relevant code.
  - **Build mode:** `none` for all four matrix entries. Empirically verified during PR #19 first push that Rust does NOT support `autobuild` in CodeQL 2.25.4 — the error is explicit: *"Rust does not support the autobuild build mode. Please try using one of the following build modes instead: none."* (Source-only extraction; CodeQL reads `.rs` files directly without invoking `cargo build`.) Faster than autobuild would have been + zero toolchain setup needed. Implication for the two-OS Rust matrix: with `build-mode: none`, both OS legs technically extract the same source files (cfg gates don't filter at source-extraction time). We keep both for now because future CodeQL versions may add per-target extraction, and extraction-only cost is small. Revisit when CodeQL ships proper Rust autobuild + target-platform support.
  - **SHA pinning:** `github/codeql-action/init@458d36d7d4f47d0dd16ca424c1d3cda0060f1360 # v3` and `analyze@458d36d7d4f47d0dd16ca424c1d3cda0060f1360 # v3`. Dependabot's `github-actions` ecosystem covers future bumps.
  - **Triggers:** `push` to `main`, `pull_request` to `main`, weekly cron Monday 09:00 ET (13:00 UTC during DST) — matches `dependabot.yml`'s cadence.
  - **Permissions:** workflow-level `contents: read`; per-job `security-events: write` (SARIF upload) + `packages: read` + `actions: read` + `contents: read`.
  - **Category labels:** `/language:actions`, `/language:javascript-typescript`, `/language:rust-linux`, `/language:rust-windows` — distinct labels for the two Rust runs so SARIF results are aggregated correctly.
  - **Default-setup disable (applied via API after merge, not in this commit):** `DELETE /repos/.../code-scanning/default-setup` to stop the old GitHub-managed scans. Brief overlap during the PR window is acceptable (just duplicate analyses, not a correctness issue).
  - **Cost accepted:** CI minutes (Rust autobuild on both platforms adds ~5-10 min per push/PR/cron run) + owning the workflow config + adopting future CodeQL features manually rather than getting them automatically via default setup. Per user direction, security posture takes precedence over CI latency.
  - **`feedback_do_that_thing.md` tweak (filed separately in `~/.claude` repo):** the "do that thing" SOP gains a new step-1 sub-bullet: in any Rust-containing repo with advanced-setup CodeQL, the SOP must verify the `codeql.yml` SHA pins are current and the most recent CodeQL run on `main` succeeded. This is the maintenance discipline the advanced-setup choice requires.

## [0.1.25-beta.6] - 2026-05-18

### Security

- **Tier 4 hardening — workflow least-privilege + Sigstore build attestations.** Audited ws-scrcpy-web's lockdown against the Control Menu repo (which today represents the canonical hardening baseline across my projects) and closed four concrete gaps in the GitHub Actions workflows:
  - **`.github/workflows/ci.yml`** — added workflow-level `permissions: contents: read`. Previously inherited the repo default; making it explicit follows the same least-privilege pattern the other workflows use and removes ambiguity for new jobs added later.
  - **`.github/workflows/release.yml`** — added per-job `permissions:` blocks to `prepare`, `build-windows`, and `build-linux` (the `publish` job already had one). `prepare` gets `contents: read`; both build jobs get `contents: read` + `id-token: write` + `attestations: write`. The id-token + attestations permissions are required for the Sigstore step in the next bullet — they live on the build jobs (not workflow-level) so other jobs in the workflow can't accidentally call attestation endpoints.
  - **`.github/workflows/release.yml`** — added `actions/attest-build-provenance@a2bbfa25375fe432b6a289bc6b6cd05ecd0c4c32 # v4.1.0` steps to both build jobs. `build-windows` attests the MSI + Portable.zip + nupkg (the three Windows release artifacts); `build-linux` attests the AppImage. Attestations link each artifact to the workflow run + commit + actor and are Sigstore-signed using a workflow OIDC token. Downstream consumers can verify via `gh attestation verify <artifact> --repo bilbospocketses/ws-scrcpy-web`. Mirrors Control Menu's identical pattern at the same SHA pin. When a code-signing path (Authenticode for Windows; the unselected Linux signer slot for AppImage) is wired in, the attestation will then cover the signed artifact rather than the unsigned one — attestation subject is the file content at step-evaluation time.
  - **Branch protection ruleset additions (applied via API after merge, not in this commit)**: `pull_request` rule added to `Protect main` ruleset (formal PR-required gate, complementing the existing `required_status_checks`-driven de-facto PR workflow); new `Protect release tags` ruleset created targeting `refs/tags/v*` with `deletion` + `non_fast_forward` rules, preventing release-tag deletion or rewrite. Both mirror Control Menu's ruleset shape.
- **CodeQL Rust coverage gap surfaced.** Investigation of today's claim that CodeQL was scanning `[actions, javascript-typescript, rust]` revealed that (a) the actual default-setup config has never included Rust (today's PATCH attempting to add it returned `422 Invalid request: rust is not a possible value`), and (b) the CodeQL default-setup supported-language list is `{actions, c-cpp, csharp, go, java-kotlin, javascript-typescript, python, ruby, swift}` — Rust is NOT in it. Adding Rust scanning would require migrating from default-setup to advanced-setup (custom `codeql.yml` workflow). The CHANGELOG entry from earlier today overstated the Rust coverage; reality is the launcher / tray Rust code (~few hundred lines each, ~mostly bindings into Node-side IPC) is unscanned by CodeQL. Clippy with `-D warnings` runs in `ci.yml` for lint-grade signal; CodeQL-grade taint analysis is the gap. Logged as a follow-up TODO; decision pending whether the surface justifies the migration cost.

## [0.1.25-beta.5] - 2026-05-18

### Changed

- **`.github/workflows/release.yml` — `actions/setup-dotnet` v4.3.1 → v5.2.0 (SHA-pinned) + `dotnet-version` 9.x → 10.x in both `build-windows` and `build-linux` jobs.** Two motivations: (1) brings the action up to its current major (only breaking change in v5.0.0 is the action's internal Node 24 runtime, which GitHub-hosted runners already satisfy); (2) bumps the SDK from .NET 9 (STS, end-of-life Nov 2026) to .NET 10 (current LTS, end-of-life Nov 2028) — consistent with Control Menu's same upgrade landed 2026-05-09. `vpk` (Velopack 0.0.1589-ga2c5a97) is a global tool installed via `dotnet tool install -g`; it runs on the SDK's runtime support stack, and .NET 10 SDK ships runtimes for older TFMs. **Supersedes Dependabot PR #11** which only proposed the setup-dotnet bump in isolation. Validation: signed commit on a feature branch → PR with `build-and-test` green → squash-merge → fresh beta tag fires `release.yml` end-to-end exercising both Windows and Linux build legs.

### Security

- **Repo hardening — Tier 3: CodeQL, required CI on main, SSH signed commits, Dependabot triage.** Continuation of the multi-tier hardening pass.
  - **CodeQL code scanning enabled** via API default setup (`PATCH /code-scanning/default-setup`, `query_suite: default`). Auto-detected languages: actions, javascript-typescript, rust. All three Analyze jobs (`Analyze (javascript-typescript)`, `Analyze (actions)`, `Analyze (rust)`) ran on the latest main commit with conclusion `success` — first scan baseline clean. Free for public repos; no workflow file authored (default setup is GitHub-managed).
  - **`build-and-test` (from `ci.yml`) added as a required status check on `main`** via PUT `/rulesets/16554336`. The "Protect main" ruleset now has 4 rules: `deletion`, `non_fast_forward`, `required_linear_history`, `required_status_checks`. Direct pushes to main are now blocked when CI hasn't completed successfully on the head commit — effectively requires PR workflow for code changes.
  - **PR workflow adopted for ws-scrcpy-web** as a consequence of the previous bullet. Enabled `allow_auto_merge` at repo level so `gh pr merge --auto` queues PRs for merge once required checks pass. Workflow change vs. solo-no-PR default: every code change goes through a branch → PR → CI green → merge cycle. Direct push to main is still possible for admin-bypass-able emergencies but blocked by default.
  - **SSH commit signing configured locally** with a dedicated ed25519 keypair (`~/.ssh/id_ed25519_signing`, no passphrase — disk-encryption-at-rest provides equivalent protection on this single-user machine). Git globals set: `gpg.format=ssh`, `user.signingkey=<path-to-pub-key>`, `commit.gpgsign=true`, `tag.gpgsign=true`. Public key registered on GitHub as a *Signing Key* (NOT an Authentication Key — separate list under Settings → SSH and GPG keys). This commit is the first signing-flow test. `require_signatures` rule deferred until first signed commit lands successfully — added in a follow-up.
  - **Dependabot triage** of the 7 PRs that fired on Dependabot's first scheduled scan after `.github/dependabot.yml` landed:
    - **Merged via `gh pr merge --rebase --auto`**: PR #8 (ws 8.20.0→8.20.1, patch), PR #9 (jsdom 29.0.2→29.1.1, minor), PR #10 (@biomejs/biome 2.4.12→2.4.15, patch), PR #12 (actions/github-script SHA bump on the v9.0.x line — Dependabot detected upstream tag movement, exactly the SHA-pin maintenance loop working as designed), PR #13 (vitest 4.1.4→4.1.6, patch). All 5 had `build-and-test` ✓ before merge.
    - **Closed**: PR #7 (@types/node 24.12.2→25.9.0 major bump). CI failed (tsc errors expected from a major @types bump); held for separate validation when we adopt Node 25 LTS as a target.
    - **Held open with comment**: PR #11 (actions/setup-dotnet 4.3.1→5.2.0 major bump). CI passes, but `ci.yml` doesn't exercise `release.yml` (only triggers on tag push), so passing CI doesn't validate the major action bump's behavior in the actual Windows + Linux release build jobs. Will pick up at the next release tag.

### Security

- **Repo hardening — branch protection, secret scanning, SHA-pinned GitHub Actions, Dependabot version updates, per-job least-privilege `permissions:` on `node-pty-prebuilds.yml`.** Surfaced from the GitHub UI banner *"Your main branch isn't protected"*. Five-part hardening:
  - **Branch protection ruleset on `main`** (ruleset ID 16554336, "Protect main"): blocks force-push (`non_fast_forward`), branch deletion (`deletion`), and merge commits (`required_linear_history` — codifies our existing FF-only practice). No required status checks gating — kept solo workflow friction zero.
  - **Secret Scanning + Push Protection enabled** at repo level. Free for public repos. Push Protection blocks `git push` from leaving the local machine when it detects a secret pattern.
  - **GITHUB_TOKEN permissions scoped per-job in `node-pty-prebuilds.yml`.** Workflow-level `contents: write` + `issues: write` block removed; `publish` job now gets `contents: write` only (for `softprops/action-gh-release` + the state-file commit push), `open-issue-on-failure` gets `issues: write` only (for failure-issue creation), and `precheck` + `build` matrix legs inherit the repo default `read`. `release.yml` already scoped this way (publish job only); `ci.yml` is read-only.
  - **All GitHub Actions SHA-pinned** across `ci.yml` (2 refs), `release.yml` (9 refs across 6 actions), `node-pty-prebuilds.yml` (10 refs across 6 actions), `docker-publish.yml.disabled` (1 ref). Format: `actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2`. Protects against a compromised action maintainer retagging a major (e.g., `v6`) to point at malicious code — a real supply-chain attack vector for the write-permission workflows. `dtolnay/rust-toolchain@stable` deliberately left as a rolling reference (upstream maintains it as a rolling alias).
  - **`.github/dependabot.yml` added** to track both `npm` and `github-actions` ecosystems weekly. Pairs with the SHA-pin step above — Dependabot keys on the `# vX.Y.Z` trailing comment to detect upstream tag movement and auto-PRs a SHA bump, solving the SHA-pin maintenance pain.

### Changed

- **GitHub Actions Node 24 migration — bumped all deprecated-Node-20 action pins ahead of the 2026-06-02 hard deadline.** Every workflow run since at least 2026-05-15 has emitted the deprecation banner: *"Actions will be forced to run with Node.js 24 by default starting June 2nd, 2026. Node.js 20 will be removed from the runner on September 16th, 2026."* Bumped pins across all three active workflow files (and the disabled docker-publish placeholder for consistency): `actions/checkout@v4` → `@v6` (latest stable v6.0.2; Node 24 default), `actions/setup-node@v4` → `@v6` (latest stable v6.4.0; Node 24 default), `actions/upload-artifact@v4` → `@v7` (latest stable v7.0.1; v7 made Node 24 the default), `actions/download-artifact@v4` → `@v8` (latest stable v8.0.1; v7 made Node 24 the default), `actions/github-script@v7` → `@v9` (latest stable v9.0.0; verified our inline `await github.rest.issues.create(...)` usage is unaffected by v9's ESM-only + `getOctokit` factory breaking changes — those only impact scripts that `require('@actions/github')` directly or redeclare `getOctokit` as a const/let), `softprops/action-gh-release@v2` → `@v3` (latest stable v3.0.0; v3 explicitly retargets the Node 24 Actions runtime). Total: 27 active references across `ci.yml`, `release.yml`, `node-pty-prebuilds.yml` plus 1 in `docker-publish.yml.disabled`. Untouched (not in deprecation banner): `actions/setup-dotnet@v4`, `dtolnay/rust-toolchain@stable`, `docker/login-action@v3`, `docker/build-push-action@v5`. Verified via post-merge CI run.

### Security

- **fast-uri bumped to 3.1.2 via package.json `overrides` — closes two Dependabot high-severity alerts on main.** Alerts: GHSA-q3j6-qgpj-74h6 (path traversal via percent-encoded dot segments, ≤3.1.0, fix in 3.1.1) and GHSA-v39h-62p7-jpjc (host confusion via percent-encoded authority delimiters, ≤3.1.1, fix in 3.1.2). fast-uri is a deeply nested transitive devDep (`mini-css-extract-plugin → schema-utils → ajv@8.18.0 → fast-uri@3.1.0`) — no direct dep to bump. Solution: top-level `overrides: { "fast-uri": "3.1.2" }` in package.json forces the nested ajv to resolve fast-uri to the patched version. ajv's `^3.0.0` range allows it. `npm ls fast-uri --all` confirms `fast-uri@3.1.2 overridden`; `npm audit` reports 0 vulnerabilities; vitest 684/684 + tsc clean.

### Fixed

- **node-pty prebuilds CI — VS 2026 detection on Windows x64 prior-LTS leg.** This morning's scheduled run (2026-05-18 12:33 UTC, workflow run 26033714786) failed at the `build (windows-latest, x64, prior)` matrix leg with `gyp ERR! find VS could not find a version of Visual Studio 2017 or newer to use`, blocking the entire publish job (other 9 legs passed). Auto-filed issue #5. Root cause: the `windows-latest` runner image was redirected to `windows-2025-vs2026` (MS-side migration, full cutover 2026-06-15) which ships VS 2026 (internal version 18) exclusively; Node 22 LTS ships npm 10.9.8 which bundles `node-gyp@11.5.0`, which only knows VS 2017/2019/2022 by hardcoded version mapping and rejects VS 2026 as `unknown version "undefined"`. **First fix attempt** (test run 26050335489, force-pushed away) installed `node-gyp@12.3.0` globally + set `npm_config_node_gyp` — failed identically because node-pty's install script is `node scripts/prebuild.js || node-gyp rebuild`, and `prebuild.js` does `require('node-gyp')` which resolves via Node module resolution to npm's BUNDLED node-gyp at `<npm-prefix>/node_modules/npm/node_modules/node-gyp` — globally-installed packages and `npm_config_node_gyp` are both bypassed by third-party scripts. **Working fix:** upgrade npm itself to `11.14.1` on Windows non-Alpine legs before the build step; npm 11.14.1 bundles `node-gyp@12.3.0` (added VS 2026 support in 12.1.0, 2025-11-12). Upgrading npm replaces the bundled node-gyp in place, so `require('node-gyp')` in third-party install scripts picks up the new version. Gating to all four Windows legs (x64 current+prior, arm64 current+prior) future-proofs the ARM runners against the same image migration whenever MS gets to them. Linux matrix legs use gcc/g++ via PATH and are unaffected.

## [0.1.25-beta.4] - 2026-05-15

### Fixed

- **scrcpy v4.0 wire-protocol port — device mirroring works again after the v4 dep update broke it.** Symptom: every device connection accepted, scrcpy-server started on device, log showed `Session ready: <Device> 2147483648x1920` (garbage width, height = the actual width). Canvas never sized correctly, persistent black screen, repeated `ECONNREFUSED 127.0.0.1:NNNNN` from browser retries. Confirmed by user that rolling the dep panel back to scrcpy-server 3.34 instantly restored mirroring. Root cause: scrcpy v4 added a 12-byte "session packet" wrapper between the codec ID and the width/height fields in the video socket header, AND shifted the media-packet flag bits down by one to make room for a new session-packet flag at MSB (verified against `scrcpy v4.0 Streamer.java`: `PACKET_FLAG_SESSION = 1L << 63`, `PACKET_FLAG_CONFIG = 1L << 62`, `PACKET_FLAG_KEY_FRAME = 1L << 61` — was `1L << 63 / 1L << 62` in v3). Our v3-era parser read 76 bytes, treated the session-packet flag word (`0x80000000`) as width and the actual width as height — exact match for the user's symptom. Two-file fix: `ScrcpyConnection.parseMetadata` now reads 80 bytes and pulls width @72 / height @76 with a sanity check on the session-packet flag MSB; `FrameReader` shifts CONFIG to bit 62 / KEY_FRAME to bit 61 / PTS mask to bits 0–60 and skips in-stream session packets (rotate/resize events the device sends — we don't expose rotation downstream today, deferred until requested). Fix-forward per the §17 binding decision: no version-branch backcompat for scrcpy 3.x; anyone who manually rolls back via dep panel after this lands will get a clear `expected session-packet flag MSB` error from `parseMetadata` rather than silent garbage.

- **Deliberate 2000ms hold before final event-loop drain on Ctrl+C** so PowerShell's prompt-redraw doesn't interleave with the shutdown log output. Real-shutdown now finishes in 10s of ms, which is faster than `npm.cmd`'s Ctrl+C acknowledgment to PowerShell — PS would redraw its prompt mid-output. A ref'd 2000ms `setTimeout` no-op in `exit()` holds the loop alive long enough for the prompt-redraw to settle on top of completed output. No correctness cost — the 10s watchdog backstops any real hang. Per user direction.

- **All `Stopping X` log lines now reach both console AND log file on Ctrl+C — child process is no longer killed mid-shutdown.** Real root cause finally pinned: `dev-supervisor.mjs` was calling `currentChild.kill(sig)` on receiving SIGINT, and per Node docs on Windows `subprocess.kill('SIGINT')` is `TerminateProcess` — equivalent to SIGKILL, not a graceful signal. The child was being nuked mid-`exit()` body. Evidence: even `fs.appendFileSync` writes to `ws-scrcpy-web.log` (synchronous!) didn't land — the log file showed nothing after `[AdbClient] daemon pre-warmed at startup` even though the console showed `[Server] Received signal SIGINT`. Console only got that one line because PowerShell's Ctrl+C had ALREADY broadcast CTRL_C_EVENT to the entire console process group, so the child's `process.on('SIGINT')` handler started running cleanly — TerminateProcess from the parallel supervisor.kill landed during the second log call. Fix: skip `currentChild.kill(sig)` on win32 in `dev-supervisor.mjs`. The console-group propagation already reaches the child gracefully; the supervisor's kill was both redundant (signal already delivered) AND destructive (it overrode the graceful handler mid-execution). POSIX path keeps `currentChild.kill(sig)` unchanged — real POSIX signals work properly. The 10s force-kill grace timer is unchanged on both platforms as the genuine-hang backstop. Earlier diagnostic instrumentation (active-handles dump from `36be51e`) + `setBlocking(true)` defensive layer (from `ef1abfc`) both stay, but the actual bug was upstream of where I was looking.

- **Server now exits cleanly within milliseconds on Ctrl+C — the 10s exit watchdog no longer fires.** Since b0dead3 (the 4-minute hang fix) the watchdog had been firing on EVERY shutdown, forcing `process.exit(0)` at the 10-second mark even on bare `npm start` with no browser, no devices, no interaction. Diagnosed by adding `process._getActiveHandles()` + `_getActiveRequests()` dump inside the watchdog `setTimeout` (which stays as permanent self-diagnosis for any future regression): every shutdown showed exactly 3 lingering handles — `ReadStream fd=0` (stdin) plus benign WriteStreams for fd=1/2. Root cause: the win32 `readline.createInterface({ input: process.stdin, output: process.stdout })` block in `index.ts` was a legacy workaround from pre-Node-10 days when `process.on('SIGINT')` didn't fire on Windows Ctrl+C. The `readline.createInterface()` call attaches keypress event listeners to `process.stdin`, putting it in flowing mode and ref'ing the ReadStream to the event loop — which prevented natural drain on `exit()` even after every service released cleanly. Modern Node (≥10, definitely 24.x) emits `process.on('SIGINT')` natively on Windows, so the readline workaround has been both unnecessary AND harmful. Removed: the `readline` import and the entire win32 `if` block. `process.on('SIGINT'/'SIGTERM')` (already registered two lines below the deleted block) is now the sole signal handler, and Ctrl+C still produces the expected `Received signal SIGINT` log line. Net: `Stopping...` lines fire, services release, event loop drains, process exits — typically within 50-100ms post-SIGINT instead of 10s.

- **adb daemon now has a single owner across the whole server — the multi-instance race that survived the detached-spawn fix is gone.** Detached spawn solved "the daemon dies when its parent's job object closes," but smoke against a fresh `npm start` still surfaced `could not read ok from ADB Server / failed to start daemon`. Watcher capture (`C:\Temp\watch-adb.ps1`) showed TWO `adb.exe` invocations 200 ms apart — one from the background pre-warm IIFE, one from `ControlCenter.init()`'s initial `adb devices` call — both forking fork-server children that fought for port 5037 and both lost. Root cause was architectural: seven `new AdbClient(...)` instances scattered across `src/server/` (scanAdb in `index.ts`, `ControlCenter`, `DeviceProbe`, `DeviceDiscoveryApi`, `Device`, `FilePushReader`, `AdbUtils`) each independently raced the daemon spawn, and the cross-module `adbReady.ts` coordination we added a day earlier was whack-a-mole — every new code path touching adb had to remember to `await whenAdbReady()`. New `src/server/AdbDaemonManager.ts` is a per-adbPath singleton that owns the daemon's full lifecycle: idle → starting → ready → killed state machine, single-flight `ensureReady()` (10 concurrent callers = 1 spawn), per-call `{ waitMs }` opt for scan-time short-circuit, `kill()` for clean shutdown, and a transparent delegation in `AdbClient` — every public method (`devices`, `shell`, `push`, `mdnsServices`, `connect`, `disconnect`, `forward`, etc.) awaits `daemon.ensureReady()` at the top before invoking adb. `AdbClient.startServer()` and `killServer()` become one-line delegates. `adbReady.ts` deleted; `ControlCenter.init()` no longer awaits `whenAdbReady()` because `adbClient.devices()` self-coordinates; `NetworkScanner`'s scan-time pre-warm dep is wired to `manager.ensureReady({ waitMs: 5_000 })` so a cold-install scan still gets the clean 5 s short-circuit instead of blocking for the manager's full 5 min budget. Net: future code paths that touch adb get daemon coordination for free; the multi-spawn race is impossible by construction.

- **adb daemon now actually survives our start-server call (Node job-object kill-on-close was murdering the daemon).** Visible since the parity branch landed: `[AdbClient] startup pre-warm failed: ... could not read ok from ADB Server / failed to start daemon` on every `npm start`, and `ControlCenter`'s 5 s poll continuously re-spawning `adb devices` only for both the parent and its would-be daemon child to die at the same millisecond every cycle (verified via `C:\Temp\watch-adb.ps1`). Root cause: Node's promisified-execFile on Windows places the spawned process in a job object with kill-on-job-close. When the parent `adb start-server` returns (or our 5 s timeout fires), the OS terminates every descendant in the job — including the `adb fork-server server` daemon child that's *supposed* to detach and survive. Manual `adb start-server` from PowerShell works fine because PowerShell doesn't use a job object. Fix: new `AdbClient.spawnDetachedDaemon()` replaces the promisified-execFile pathway for the start-server invocation only. Uses `spawn(adb, ['start-server'], { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })`. `detached: true` on Windows applies `CREATE_NEW_PROCESS_GROUP` which excludes the spawned process from Node's job, matching the PowerShell behavior. 30 s safety timeout (configurable via opts) replaces the old 5 s. `child.unref()` after exit so the daemon's stdio pipes don't pin our event loop.

- **Clean shutdown now tears down our adb daemon.** Server's `exit()` handler (SIGINT / SIGTERM path) calls `adbClient.killServer()` before service teardown. Fire-and-forget so the kill-server hang can't extend shutdown past the watchdog. The exit-75 restart path bypasses `exit()` entirely, so supervisor-driven restarts (Velopack apply, port change, dep update) still inherit a warm daemon as designed. Net: user-initiated quit owns the daemon's full lifecycle; restart-for-update keeps the existing handoff semantics.

- **`ControlCenter`'s initial device enumeration no longer races the startup adb daemon pre-warm.** On first page load against a cold daemon, `ControlCenter.init()`'s `adb devices` call fired ~2 s before the background `adbClient.startServer()` completed. Both adb invocations tried to spawn the daemon concurrently, neither won, and the user saw an empty device list followed by `[ControlCenter] ERROR Failed to list initial devices` in logs. The next 5 s poll cycle picked up devices cleanly (daemon was up by then), so the bug was a UX glitch rather than a functional break, but the noise in logs was real. New `src/server/adbReady.ts` module exposes a `whenAdbReady()` singleton promise; `index.ts` publishes the background pre-warm's outcome to it; `ControlCenter.init()` awaits it before the first adb call. Same class of race as the Quick Scan fix earlier today — different code path that wasn't covered.

- **Shutdown completes in seconds instead of minutes, and grandchildren get reaped.** Ctrl+C on `npm start` with a browser tab open produced a 4+ minute "Stopping..." hang followed by orphan Node processes surviving even a force-exit. Four layered fixes: (1) `WebSocketServer.release()` now `terminate()`s every open client after `wss.close()` — the `ws` library has no built-in timeout on close-handshake acknowledgment, so a single live browser tab pinned the server alive indefinitely. (2) `HttpServer.release()` now calls `server.closeAllConnections()` after `server.close()` — drops HTTP keepalive sockets immediately. (3) Server `exit()` handler gained a 10 s `setTimeout` watchdog that force-calls `process.exit(0)` if anything still pins the event loop. (4) Dev supervisor's signal handler races a 10 s grace period against `currentChild.kill(sig)`; if the child hasn't exited by then, `taskkill /T /F` (Windows) or `process.kill(-pid, 'SIGKILL')` (Linux) nukes the entire process tree including any orphaned node-pty workers or scrcpy helpers. A second Ctrl+C during the grace window fast-tracks straight to the force-kill. Also fixed the long-standing "Received signal undefined" log line — readline's SIGINT event doesn't pass the signal name to the handler; the registration is now wrapped to pass it literally.

- **`.restart` marker now lands where the launcher reads it (latent restart-mechanism bug, predates Phase 1).** Server-side `DependencyManager.requestRestart` and `ConfigApi`'s port-change handler both wrote the marker to `<depsPath>/.restart`, while the launcher's supervisor (`paths.rs:70`) read from `<dataRoot>/.restart`. The two paths never matched — the marker mechanism was silently dead code in install (and dev). Today exit-code-75 alone carries the restart signal via `supervisor.rs:36-45 decide_restart`'s OR semantics, masking the bug. Latent failure mode (now fixed): a server crash that committed `.restart` mid-config-write but didn't exit cleanly with 75 — launcher would never see the marker, no restart, manual recovery only. Fix: new `Config.dataRoot` + `Config.restartMarkerPath` getters; `DependencyManager` constructor takes an optional `{ restartMarkerPath }` opts arg; production wiring in `index.ts` routes the marker write through `Config.restartMarkerPath` so server and launcher agree.

- **Dev-mode port change in Settings now actually restarts the server, matching install behavior.** Previously, `npm start` was a bare `node dist/index.js` — when the server emitted `process.exit(75)` to request a restart (port change, dependency update, etc.), Node died, the browser redirect landed on a dead port, and you had to re-run `npm start` manually. New `scripts/dev-supervisor.mjs` mirrors `launcher/src/supervisor.rs:36-45`'s `decide_restart` semantics (marker-OR-exit-75) and respawns the server child. Crash-loop protection bails on >3 respawns in 10 s. SIGINT/SIGTERM forward to the child cleanly. `npm start` now invokes the supervisor; `npm run start:no-supervisor` is an escape hatch for debugging the server directly.

- **Dev-mode Node now resolves through `<repo>/seed/node/` (sha256-pinned v24.15.0) instead of the user's system Node.** The `prestart` chain invokes `scripts/fetch-node.mjs` to guarantee `seed/node/node.exe` exists, and the new dev supervisor follows `launcher/src/spawn.rs::resolve_node_with` priority exactly: `<dataRoot>/dependencies/node/node.exe` first, `<repo>/seed/node/node.exe` second, no system-Node fallback. Closes a Local-Dependencies-Only gap in dev that was supposed to have been cleaned up earlier this year but had no enforcement; the `pre-edit-local-deps-verify` hook caught this branch's initial draft re-introducing `process.execPath` as a fallback, exactly the safety-net behavior the hook was added for.

- **adb daemon-init race on Quick Scan against a cold daemon.** Symptom: clicking Quick Scan immediately after a fresh server start spawned multiple `adb.exe` processes which then all disappeared from Task Manager, leaving errors like `protocol fault: (couldn't read status): connection reset` and `daemon not running; starting now at tcp:5037 — timeout`. Root cause: `NetworkScanner` fires `concurrency` (default 16) parallel workers, each of which immediately invokes `adb devices`. With no daemon on port 5037, all N clients race to spawn one — losers report connection-reset, winning clients' daemon children get orphaned, no daemon survives, next scan repeats the race. Race only surfaced after the 2026-05-14 dev/install layout parity work because a wiped ProgramData was the first time anyone hit Quick Scan with no warm daemon already present. Fix: new `AdbClient.startServer()` with bounded wait-for-binary; called once at server startup (5-minute budget for cold first-install autoInstall) and again as a scan-time pre-warm (5-second budget for transient races) before `NetworkScanner` dispatches workers. Pre-warm failure surfaces as a single `scan.error` with a clear "wait for first-run setup to finish" message instead of N parallel spawn failures.

- **scrcpy-server "Update available" loop — clicking Update appeared to succeed but the row flipped back to "Update available" on the next "check for updates" click, forever.** Root cause: `DependencyDefinitions.scrcpy-server.checkInstalled` returned the bundled `SERVER_VERSION` constant (`'3.3.4'`) whenever the JAR existed on disk, regardless of what version the JAR actually was. The updater download did succeed end-to-end and replaced the on-disk binary; the "Update available" UI was a version-detection lie, not a failed install. New `src/server/scrcpyServerVersion.ts` persists the installed version to `<deps>/scrcpy-server/.version` after each updater install; `checkInstalled` reads from the marker, falling back to `SERVER_VERSION` only for legacy seed installs that predate the marker. `DependencyManager.update` now re-runs `checkInstalled` after install so in-memory state is always sourced from disk — no more drift between the post-update and post-check code paths. **Recovery for users currently in the broken state:** the UI will show "Update available" once after this hotfix lands; clicking Update once more will write the marker and the loop will not return.
- **scrcpy-server wire-protocol arg now matches the actual installed version.** `DeviceProbe.ts` and `ScrcpyConnection.ts` previously passed the bundled `SERVER_VERSION` constant to `app_process / com.genymobile.scrcpy.Server <version>` on every device connection. After an updater download, the constant no longer matched the on-disk JAR, and scrcpy's device-side version check would silently reject the handshake. Both call sites now resolve the version from the same on-disk marker that drives the dep-panel display, so the host's version arg always matches the JAR pushed to the device. (Note: this exposes scrcpy v3 → v4 wire-protocol differences if any exist; we'll deal with porting work if and when device connections actually break.)
- **Shell button grayed out when running from source via `npm start`.** Dev mode (`npm run build && node dist/index.js`) skipped the seed-staging step that `scripts/stage-publish.mjs` performs in CI, so `seed/node-pty-pkg/node_modules/` never got created. `NodePtyResolver.readSeedNodePtyVersion()` returned `null`, the resolver short-circuited with `reason: 'no-seed-package'`, `/api/capabilities` reported `shell: false`, and `DeviceTracker.applyShellCapability` dimmed the link with the (misleading) "no node-pty prebuilt matches your Node version" tooltip. Packaged installs were unaffected because CI runs `stage-publish.mjs` before `vpk pack`. New `scripts/stage-seed-node-pty.mjs` idempotently copies `node_modules/{node-pty,node-addon-api}` into `seed/node-pty-pkg/node_modules/`; wired into `npm start` via a `prestart` hook so `npm start` now stages the seed before launching the server.

### Changed

- `resolveDependenciesPath` now returns `<dataRoot>/dependencies/` on Windows regardless of dev-tell, matching `launcher/src/paths.rs` and the MSI install layout. Dev mode (`npm start` from repo) now reads/writes the same ProgramData state an installed app does. Linux dev unchanged. ([design spec](docs/superpowers/specs/2026-05-14-dev-install-layout-parity-design.md))
- `prestart` chain now also stages `assets/scrcpy-server` into `seed/scrcpy-server/` so `DependencyManager.promoteSeedScrcpyServer` works identically in dev and install — no first-launch network fetch for scrcpy-server when running from repo.
- **Code-signing path: SignPath Foundation declined the application.** SignPath cited project-awareness criteria — the OSS program looks for visible community engagement (GitHub stars, Reddit mentions, and similar signals) before issuing certificates, and ws-scrcpy-web didn't clear that bar. All SignPath references have been removed from public-facing docs (`README.md`, `PRIVACY.md`, `docs/RELEASING.md`, `RELEASE_NOTES.md`), and the auto-prepended SignPath credit has been stripped from CI-generated release notes (`scripts/extract-changelog.mjs`). The dormant `signpath/github-action-submit-signing-request@v2` steps in `.github/workflows/release.yml` have been commented out and left as scaffolding for a future signer; the `prepare` job's signing-mode gate now keys on a generic `SIGNING_API_TOKEN` secret so wiring a successor in won't require renaming. Historical design docs (`docs/plans/sp3-p6-contracts.md`, `docs/specs/2026-04-26-sp3-velopack-installer.md`, `docs/superpowers/plans/2026-04-28-program-files-migration.md`) carry top-of-file retraction headers pointing readers here; their bodies are otherwise preserved as point-in-time snapshots. Existing GitHub Releases bodies (v0.1.4 → v0.1.25-beta.3) had their SignPath credit + review-pending notice replaced with the same disclosure. Release artifacts remain **unsigned** for now — an alternative code-signing path is under evaluation. Integrity continues to be verifiable via the `SHA256SUMS` file shipped with each release; the `--unsigned` warning block in release notes has been rephrased to drop the SignPath name.

### Removed

- Pre-Phase-1 orphan `<repo>/config.json` (never read on Windows since dataRoot migration).

### Repository

- **Git history rewritten on `main`** to remove `Co-Authored-By: ... <noreply@anthropic.com>` trailers from 14 commits across the v0.1.20 → v0.1.21 packaging arc. The trailers were causing GitHub to credit Anthropic's noreply account as a project contributor. All commit SHAs from `be1b4f5` (v0.1.20) forward have changed; tags v0.1.20 through v0.1.25-beta.3 inclusive were re-pointed and force-pushed. Tags v0.1.10–v0.1.19 and `node-pty-prebuilds-*` are unchanged. Existing clones must `git fetch --tags` and `git reset --hard origin/main` (or re-clone) — `git pull` will not work from any clone whose `main` is at a pre-rewrite SHA.

## [0.1.25-beta.3] - 2026-04-30

### Added

- Admin-confirmation modal before clicking Install Service / Uninstall Service in the Settings panel. Sets the expectation that a Windows UAC prompt is coming and gives a clean cancel path before the OS dialog fires.

### Fixed

- **Service uninstall no longer silently fails for non-admin users.** Previously the backend's LocalSystem context would fall through to a direct `runElevated` call after the user-session handoff failed, but PowerShell `Start-Process -Verb RunAs` from LocalSystem has no interactive desktop to show the UAC prompt — the elevation silently never happened and the frontend's "uninstalling…" button hung. Backend now returns a clear 503 + actionable error instead.
- Service-mode failure responses now carry a `reason` discriminator and the frontend maps each variant to a specific actionable message (e.g., "Couldn't reach the user session. Make sure ws-scrcpy-web is running for your user, then try again.") instead of surfacing raw error strings.
- The "uninstalling…" button on the Settings modal now swaps to "still waiting for user session…" after 5 seconds so the user can tell the long handoff path is still working, not frozen.
- Tightened the gap between the home-page top-right controls and the connected-devices section's outer top border (page-container `padding-top` 64px → 56px).

## [0.1.25-beta.2] - 2026-04-30

### Fixed

- **HKLM\Run tray migration now works on upgrade from v0.1.24** — v0.1.25-beta.1's HKLM-Run write only fired from the live "install service" UI path; the Velopack `--veloapp-updated` hook just restarted the service without touching tray registration, so v0.1.24 → v0.1.25-beta.1 upgrades left HKLM unwritten and non-admin users got no tray icon at logon. The launcher now self-heals HKLM idempotently on every service start (LocalSystem context, no UAC), so the first service restart after upgrade completes the migration automatically.
- **No more duplicate tray icons in admin's session post-migration** — added a per-session single-instance mutex (`Local\WsScrcpyWebTray-SingleInstance`) to the standalone tray helper. The mutex winner also best-effort deletes the stale HKCU\Run\WsScrcpyWebTray value left over from v0.1.24, so subsequent logons spawn exactly one tray.

### Changed

- `scripts/bump-version.mjs` now correctly relocates `[Unreleased]` body content into the new `[<version>] - DATE` section (instead of leaving it under `[Unreleased]` with an empty new-version header), and strips leading blank lines to avoid a doubled blank between the heading and the first body line.
- `launcher` registry-cleanup helpers (`unregister_tray_run_key`, `cleanup_stale_hkcu_tray_run_key`) now use `reg.exe` exit-code parsing (locale-stable) instead of English-only stderr substring matching. Non-English Windows installs no longer silently fail the cleanup path.
- Home-page top padding (`64px`) so the fixed-position controls cluster (settings/theme/update) doesn't visually crowd the connected-devices section.

### Removed

- Dead `ARGS_STRING` export from `src/common/Constants.ts` (no callers since SP2 scrcpy-server v3 rewrite). `SERVER_PORT` retained — still used as a sentinel by `DeviceTracker` and `StreamClientScrcpy`.

## [0.1.25-beta.1] - 2026-04-30

### Fixed

- **Service-mode tray helper now registers under `HKLM\...\Run` instead of `HKCU\...\Run`**, so every user logging into the machine receives a tray icon at logon — not only the installing admin. Upgrades from v0.1.24 also clean up the stale HKCU value for the installing admin to avoid a one-time double-spawn at next admin logon.

## [0.1.24] - 2026-04-30

First stable v0.1.24 cut, rolling up the eight-beta investigation. Headline fix: **Theory D** — the service-uninstall flow no longer fails with `ERROR_ACCESS_DENIED`. After three layered Win32 attempts (privilege flips, session enumeration, primary-token forcing) all failed across betas 1–3, beta.8 dropped the cross-session WTS spawn entirely in favor of file-marker IPC: the LocalSystem service-Node writes a JSON marker under `<dataRoot>/control/`, and a polling thread inside the user-session tray helper detects it and natively spawns the launcher in its own session. Both v0.1.23 known-issues bug 1 (failed handoff) and bug B (Path B no-tray-after-fallback) are closed by this architectural change, end-to-end VM-verified. Also closed: the tray-icon-click went to a stale port after mode swaps — the tray now re-reads `config.json::webPort` on every click via a closure-injected URL provider.

Other v0.1.24 work folded into this stable: Settings modal layout overhaul (fixed-width 20rem labels + 16rem controls tracks, no reflow on dynamic content), four shorter user-facing strings to fit the new tracks, iframe theme bridge (`window.WsScrcpy.*` postMessage API for embedding hosts), MutationObserver-based theme toggle button visual sync, logs consolidation round 2 (`ws-scrcpy-web.log` and `service.log` joined `launcher.log` + `server.log` under `<dataRoot>/logs/`).

**Migration:** v0.1.23 stable users and v0.1.24-beta.{1..8} users can in-app update to v0.1.24 normally — no fresh-install required. The Theory D handoff path activates automatically on the first service uninstall attempt after upgrading. Old `<dataRoot>/dependencies/service.log` and `<dataRoot>/ws-scrcpy-web.log` files (pre-beta.7 paths) may linger; safe to delete by hand.

### Known issues (carried into v0.1.25)

- **Multi-user port drift in service mode (§1c bug 2).** User A flips to service on port 8004, logs out, User B logs in → tray-click opens a dead port because the actual service moved to 8005 and `config.json` wasn't re-persisted. Still deferred — needs a focused multi-user-VM diagnostic session with `handle.exe` / Procmon to answer "why does the service-Node restart on User B login at all?" Static code reading can't reach the root cause.
- **Theory D fallback retains the v0.1.23 broken-uninstall UX in the no-tray-helper edge case.** If the user has explicitly killed the standalone tray helper (or it never started), the marker write succeeds but no consumer picks it up; ServiceApi falls through to direct uninstall after the 30s discover timeout, browser sees "couldn't reach server." Same UX as v0.1.23, just much rarer to hit. Not tracked separately.
- **Cosmetic node-pty `AttachConsole failed` errors in server.log when opening shell sessions.** Functionally harmless — actual shell I/O works; these come from node-pty's internal `conpty_console_list_agent.js` helper failing to attach to our hidden-subsystem parent process. Tracked as todo §9a for a future seed-patch or upstream fix.

## [0.1.24-beta.8] - 2026-04-30

### Fixed

- **Service uninstall handoff — file-marker IPC replaces the broken cross-session WTS spawn (Theory D).** v0.1.24-beta.{1,2,3} attempted three layered fixes for the WTS handoff (privilege flips, session enumeration, primary-token forcing) and all failed with `ERROR_ACCESS_DENIED` when invoking `CreateProcessAsUserW` from the LocalSystem service-Node. Theory D drops the cross-session spawn entirely. The service-Node now writes a JSON marker at `<dataRoot>/control/uninstall-handoff.json`; a polling thread inside the user-session tray helper detects it and natively spawns the launcher in its own session — no `WTSQueryUserToken`, no `CreateProcessAsUserW`, no privilege hunting. End-to-end VM-verified on 2026-04-30: install → uninstall → install → uninstall completes smoothly with the correct tray icon at every step.
- **Tray icon URL no longer goes stale across mode swaps.** Pre-fix, the tray helper read `config.json::webPort` once at startup and cached the resulting URL; clicking the tray after a service-uninstall handoff opened the dead service port instead of the new local port. The tray now re-reads `config.json` on every click via a closure-injected URL provider, so `localhost:<port>` always points at whichever launcher is currently bound. Same fix in the launcher's in-process tray (local mode) and the standalone tray helper (service mode).

### Changed

- **Settings modal layout — fixed-width tracks so dynamic content never reflows the controls column.** Modal width restored to the original 640px cap. Labels track is now a fixed 20rem (down from 1fr greedy) and the controls track is widened to 16rem (up from 200px) so the longest steady-state button text ("not installed — install?") fits without wrapping. Column gap is 1rem with a small whitespace track on the right of the controls — the controls column now sits a touch left of the modal's right edge instead of hugging it. Result: changing button states (install ↔ uninstall, status messages, version strings) no longer shift the column horizontally.
- **Settings modal — shortened a handful of long strings** that were overflowing the new fixed-width tracks: the post-port-change save status `server restarting on new port. redirecting in a moment…` is now `restarting → redirecting…`; the apply-update button drops the redundant word ("apply update vX.Y.Z" → "apply vX.Y.Z"); the install/uninstall transition states adopt a parens style ("switching to service mode…" → "→ service mode (install)…", same shape for the user-mode-uninstall variant).

## [0.1.24-beta.7] - 2026-04-29

### Changed

- **Logs consolidation, round 2 — `ws-scrcpy-web.log` and `service.log` join the others under `<dataRoot>/logs/`.** v0.1.24-beta.3 moved `launcher.log` and `server.log` to `<dataRoot>/logs/` but missed two more log files: the Node app Logger's output (`ws-scrcpy-web.log`, formerly at `<dataRoot>/`) and Servy's service-mode stdio capture (`service.log`, formerly at `<dataRoot>/dependencies/`). Both now live in `<dataRoot>/logs/` alongside the others. `Logger.ts::resolveLogFilePath` updated to return `<dataRoot>/logs/ws-scrcpy-web.log`; `ServiceApi.ts` builds `<dataRoot>/logs/service.log` and `mkdirSync`s the directory before passing the path to Servy. Single source of truth for "where do logs live": `C:\ProgramData\WsScrcpyWeb\logs\`. Existing installs may have stale files at the old paths — safe to delete by hand.
- **Settings modal controls column trimmed 260px → 200px.** Visual feedback on v0.1.24-beta.3 showed ~60px of unused space at the right edge of the controls column. The widest button ("running — uninstall?", ~190px) now sits ~10–20px from the right edge with comfortable slack for future text growth, while the labels column gains the freed pixels for less wrapping.

## [0.1.24-beta.6] - 2026-04-29

### Fixed

- The in-app theme toggle button's icon and tooltip now stay in sync
  with the current theme regardless of how it changed. Previously the
  button only updated its own visual state when clicked directly, so
  it went stale when the theme was set via the iframe theme bridge or
  via `WsScrcpy.setTheme(...)`. Implemented via a `MutationObserver`
  on `<html data-theme>` with self-disconnect when the button is
  removed from the DOM (e.g., modal close).

## [0.1.24-beta.5] - 2026-04-29

> v0.1.24-beta.4 was a failed re-cut (release CI rejected the tag because
> `Cargo.toml` wasn't bumped alongside `package.json`). v0.1.24-beta.5 is
> the actual release of this content.

### Added

- **Iframe theme bridge** — public theme-embed API on `window.WsScrcpy.*`:
  `getTheme`, `setTheme`, `installThemeEmbedListener`, `notifyThemeReady`,
  `notifyThemeChanged`. Lets a host page embedding ws-scrcpy-web in an iframe
  sync dark/light theme via origin-validated `postMessage` (namespaced
  `ws-scrcpy-web:`). Auto-installed on page load; standalone usage is a no-op.
- README: new *Embedding: theme bridge* section documenting the protocol,
  host integration, race-condition mitigations, and `allowedOrigins` security.

### Changed

- `ThemeToggle` now uses the shared theme-embed helpers (single source of
  truth) and posts `theme-changed` to the parent on click. Standalone
  behavior unchanged.
- **Logs consolidated under `<dataRoot>/logs/`.** Both `launcher.log` and `server.log` now live in `C:\ProgramData\WsScrcpyWeb\logs\`. Pre-beta.3, `launcher.log` lived directly in dataRoot (`<dataRoot>\ws-scrcpy-web-launcher.log`) and `server.log` was tucked under `<dataRoot>\dependencies\server.log` — annoying for navigation and unintuitive. The launcher now creates `<dataRoot>\logs\` as needed and writes both files there. `spawn::spawn_server` signature gained a `data_root` parameter so it can resolve the new server.log path. Old log files at the legacy paths can be deleted by hand on existing installs; they're not auto-migrated. Velopack's own update logs continue to land where Velopack puts them (install root) — `vpk` doesn't expose a redirect.
- **Settings modal copy tightened.** Four label rewrites to fit cleanly in the v0.1.24-beta.1 widened label column without redundant words: "installs/uninstalls the server as an always-on service" → "installs/uninstalls server service"; "saving will restart the server and redirect to the new port" → "save restarts & redirects to new port"; "last checked Nm ago — up to date (vX.Y.Z)" → "up to date: vX.Y.Z" (drops the relative-timestamp prefix and parenthesized version); "vX.Y.Z ready to apply" → "update: vX.Y.Z". Removed the now-unused `formatRelative` helper.
- **Update-status text turns green when an update is ready.** New `.settings-status-ready` CSS class (#4caf50, mirrors the `.settings-btn-ready` button outline color) toggled on the status `<p>` when `s.status === 'ready'`. Pairs the description text color with the action button — green "update: vX.Y.Z" beside green "apply update" button, default muted "up to date: vX.Y.Z" beside blue "check for updates now". Mirrors how `.settings-status-error` already toggles red.

### Fixed

- **Service uninstall — `CreateProcessAsUserW` privileges + window station (§1c bug 1, layer 3).** v0.1.24-beta.2 fixed the session lookup (`WTSEnumerateSessions` correctly resolved testdude → session 1) and `WTSQueryUserToken` then succeeded, but `CreateProcessAsUserW` failed with `ERROR_ACCESS_DENIED` (HRESULT 0x80070005). Two root causes: (a) `CreateProcessAsUserW` requires `SE_ASSIGNPRIMARYTOKEN_NAME` and `SE_INCREASE_QUOTA_NAME` to be ENABLED on the caller's token (LocalSystem holds both but Servy hosts them disabled, same pattern as `SE_TCB_NAME` in beta.1); (b) the spawned process needs an explicit `lpDesktop = "winsta0\\default"` in `STARTUPINFOW`, otherwise it inherits the service's session-0 window station which the user's token has no access to. Refactored the privilege-enable code into a generic `enable_privilege` helper + `enable_cross_session_spawn_privileges` that flips all three privileges in one shot. Added the `lpDesktop` assignment.
- **Service uninstall WTS handoff — Hyper-V Enhanced Session / RDP regression (§1c bug 1, layer 2).** v0.1.24-beta.1 added `SE_TCB_NAME` enable-before-`WTSQueryUserToken` thinking the privilege was the issue. VM smoke test on v0.1.24-beta.1 proved otherwise: privilege flip succeeded but `WTSQueryUserToken` still failed with `ERROR_NO_TOKEN` (HRESULT 0x800703F0). Root cause: `WTSGetActiveConsoleSessionId()` returns the **physical console** session, not the user's interactive session. On Hyper-V Enhanced Session Mode (RDP-like VM access), real RDP, or any VDI scenario, the physical console is empty (`Conn` state, no logged-on user) while the user is in a different session. `qwinsta` on the VM confirmed: testdude was in session 1 but `WTSGetActiveConsoleSessionId` returned 3 (the empty console). Fix: replaced `WTSGetActiveConsoleSessionId` with a `WTSEnumerateSessionsW` walk that filters by `State == WTSActive` AND non-empty `WTSUserName`, returning the first matching session. Falls back to `WTSGetActiveConsoleSessionId` only if enumeration finds nothing (preserves existing behavior on bare-metal single-user installs). The SE_TCB_NAME enable from beta.1 is kept — still required, just not sufficient.

## [0.1.24-beta.3] - 2026-04-29

## [0.1.24-beta.2] - 2026-04-29

## [0.1.24-beta.1] - 2026-04-29

### Fixed

- **Service uninstall WTS handoff (§1c bug 1, first attempt — superseded by [Unreleased] / beta.2).** `spawn_in_active_user_session` now explicitly enables `SE_TCB_NAME` ("Act as part of the operating system") on the launcher's process token via `AdjustTokenPrivileges` before calling `WTSQueryUserToken`. Hypothesis was that Servy's service token had the privilege present-but-disabled. **The privilege flip succeeded on the VM but the WTS call still failed** — the actual root cause was different (see [Unreleased] / beta.2). The privilege enable is still kept since it's required for Servy hardening, just not sufficient on its own.

### Changed

- **Settings modal label column widened.** Grid layout changed from `[labels] 40% [controls] 1fr` to `[labels] 1fr [controls] 260px`. The 260px controls column reserves space for the widest button ("not installed — install?", ~210px) plus ~50px of slack for future button-text growth. Frees up ~90px for the labels column at the modal's max width, reducing description wrapping. All other modals untouched.

## [0.1.23] - 2026-04-29

First stable v0.1.23 cut, rolling up everything from the 26-beta investigation. Eight architectural fixes in the in-app updater chain (install-root ACL via UAC, Job Object kill-on-close release, Rust SDK auto-apply disable, adb pre-apply hygiene + cwd anchoring, node-pty Local-Dependencies-Only restructure with `process.getBuiltinModule` runtime require, Logger to dataRoot, UI uninstall-flow modal race code path), Settings modal redesign (label-control grid layout, dual-purpose apply-update button), CI prerelease flag drop, and migration documentation. See per-beta entries below for the diagnosis chain.

**Migration:** users on v0.1.21 / v0.1.22 / v0.1.23-beta.{1..6} must fresh-install the v0.1.23 MSI — the in-app updater on those builds is broken at varying severity and won't reach v0.1.23 by clicking apply. v0.1.23-beta.7+ users can in-app update normally. See `docs/PROGRAMDATA-MIGRATION.md` (removed in #452) for the per-bug fix-version table.

### Known issues (carried into v0.1.24)

- **Service uninstall flow doesn't redirect cleanly back to local mode.** Clicking "uninstall service" from the service-mode Settings UI shows "couldn't reach server" with a retry button rather than redirecting to the local launcher. The service WILL still uninstall correctly. Root cause traced to the WTS handoff (`spawn_user_launcher_command`) failing with exit code 4 in ~1ms — likely `WTSQueryUserToken` returning `ERROR_PRIVILEGE_NOT_HELD` because Servy hosts the service without `SE_TCB_NAME` explicitly enabled in the process token. Fix direction: `AdjustTokenPrivileges` before `WTSQueryUserToken` in `launcher/src/user_session_spawn.rs`.
- **Local tray doesn't restore after a service uninstall.** Even after the service is fully uninstalled (via the Settings → "stopped — uninstall?" button after a failed first attempt), the local-mode tray icon doesn't appear. Workaround: close `ws-scrcpy-web-launcher.exe` from Task Manager and relaunch via the Start menu shortcut. Root cause: launcher's `is_service_mode` decision is made once at startup; the in-launcher tray thread doesn't spawn dynamically when `installMode` flips post-uninstall.
- **Multi-user port drift in service mode (§1c bug 2).** User A flips to service on port 8004, logs out, User B logs in → tray-click opens a dead port because the actual service moved to 8005 and `config.json` wasn't re-persisted. Needs a focused multi-user-VM diagnostic session with `handle.exe` / Procmon to root-cause the unexpected service restart at User B login. Hypothesis: launcher's port-collision auto-shift fires during a User-B-login-time service restart, `Config.reconcileWebPort` updates in-memory but doesn't persist.
- **Cosmetic node-pty `AttachConsole failed` errors in server.log when opening shell sessions.** Functionally harmless — actual shell I/O works; these come from node-pty's internal `conpty_console_list_agent.js` helper failing to attach to our hidden-subsystem parent process. Tracked as todo §9a for a future seed-patch or upstream fix.

## [0.1.23-beta.26] - 2026-04-29

### Fixed

- **Service uninstall flow no longer leaves user stranded with the wrong modal + no tray (item 6 §1c bug 1).** Three sub-fixes:
  - **(1.a)** `maybeShowWelcomeModal` early-returns when `?resume=uninstall-service` is in the URL. Pre-fix it raced against the in-flight uninstall, fetching `/api/config` while installMode still showed the OUTGOING service mode, mounting `ServiceFirstRunModal`, native `<dialog>` stacking covered the uninstall progress overlay.
  - **(1.b)** `maybeResumeUninstall` reloads the page on success rather than just removing the overlay. The reload re-runs `maybeShowWelcomeModal` cleanly against the now-canonical `installMode='user'` and picks the right modal.
  - **(1.c)** `ServiceApi.handoffUninstallToUserSession` passes `['--local-takeover']` to the WTS-spawned user-session launcher. `main.rs` detects the flag and forces `is_service_mode=false` even though `config.json` still reads `'user-service'` at spawn time (the resume flow flips it AFTER the uninstall completes). New launcher boots with local tray as expected — pre-fix the user was left with no tray + an orphan browser tab they didn't click into.

### Notes

- **Item 6 §1c bug 3 (HKCU vs HKLM Run-key) resolved as no-code-change.** Audit confirmed `HKCU\...\Run\WsScrcpyWebTray` is the only Run-key write site and HKLM was never wired in any layer (no MSI customization, no Velopack hook, no Servy autostart). Per-user HKCU is the correct design — User A installed the service for themselves; their tray represents their UI affordance. Other users who launch via the Public desktop shortcut (Velopack default) get their own tray spawned for their session.
- **Item 6 §1c bug 2 (multi-user port drift) deferred to a future multi-user-VM diagnostic session.** Root cause requires live observation with `handle.exe` / Procmon at User B login time. Static code reading can't answer "why does the service-Node restart on User B login at all?" — fixing without that risks treating a symptom (port drift) without addressing the cause.

## [0.1.23-beta.25] - 2026-04-29

### Fixed

- **`ws-scrcpy-web.log` now lives at `<dataRoot>/ws-scrcpy-web.log` instead of `<installRoot>/current/ws-scrcpy-web.log`.** The previous location was inside the Velopack-swappable image, so every in-app update wiped accumulated logs (and made post-update troubleshooting harder). Path now resolves via `path.dirname(DEPS_PATH)` — the launcher already sets `DEPS_PATH=<dataRoot>/dependencies/`, so dataRoot derivation is consistent with everything else. Logger also adds an idempotent `mkdirSync` for the log directory so first-launch races don't lose lines.

### Known issues

- **Cosmetic node-pty AttachConsole errors in server.log when opening a shell session.** Originate from node-pty's internal `conpty_console_list_agent.js` helper which `fork()`s a Node child to enumerate processes attached to the conpty session and fails because our parent Node process runs without a console window (Windows hidden subsystem launcher). The error dumps to the agent's stderr which bubbles into server.log. **Functionally harmless** — actual shell I/O goes through a different node-pty path that works fine; commands like `dumpsys` execute correctly. Fixing requires either a node-pty patch or stripping the agent from the seed; deferred until we either expose a "list processes" feature or upstream fixes it.

## [0.1.23-beta.24] - 2026-04-29

No code changes. In-app update target for beta.23 — verifies node-pty actually loads from the dataRoot package across the upgrade boundary, not just at fresh install. Shell button on connected devices should be functional in both beta.23 and beta.24 (was disabled in beta.19–beta.22 due to the `(void 0)` resolver bug).

## [0.1.23-beta.23] - 2026-04-29

### Fixed

- **node-pty resolver actually loads (item 5 fix).** beta.19's Local-Dependencies-Only restructure shipped with a webpack-mangled require call: `import { createRequire } from 'module'` got tree-shaken to `void 0` and the bundled output had `(void 0)('node-pty')`. Resolver always failed with `(void 0) is not a function`, the shell button stayed disabled across a clean install + upgrade. Switched to `process.getBuiltinModule('module').createRequire(marker)('node-pty')` — webpack does not analyze `process.*` expressions, so the chain survives bundling untouched. `process.getBuiltinModule` is Node 22+, available in our shipped Node 24. Bare `require(absolutePath)` was also tried but webpack rewrote it into `__webpack_require__(<id>)` for a context-bundle and returned the wrong module; the process.getBuiltinModule path is the only escape that stays clean.

## [0.1.23-beta.22] - 2026-04-29

No code changes. In-app update target for beta.21 so the round-3 Settings modal layout (label-control rows everywhere, no centered footers) can be exercised via the in-app updater.

## [0.1.23-beta.21] - 2026-04-29

### Changed

- **Settings modal — every section unified as label-control rows.** Per UX feedback round 3: dropped the centered-footer pattern (buttons drifted to a different x-axis than the inputs above them). Every setting is now one row: description on the left (wraps as needed), control on the right (left-aligned in the right column). Updates section's status text rides along as the action row's label; Server section's redirect-explainer is the save-row label; Service section restored the informational blurb "installs/uninstalls the server as an always-on service" as label with the state-aware action button as control. Service install button now uses the green `.settings-btn-ready` styling to mirror the apply-update affordance; uninstall stays red.

## [0.1.23-beta.20] - 2026-04-29

No code changes. In-app update target for beta.19 — verifies the new node-pty Local-Dependencies-Only flow holds across an in-app upgrade: beta.19's runtime should already be loading from `<dataRoot>/dependencies/node-pty/`; applying beta.20 should leave that dataRoot package untouched (Velopack swaps `current/` only) and node-pty should continue to load cleanly post-upgrade.

## [0.1.23-beta.19] - 2026-04-29

### Changed

- **node-pty now loaded from `<dataRoot>/dependencies/node-pty/` exclusively (item 5 / Approach C).** Architectural compliance with Local-Dependencies-Only: the bundled image no longer ships node-pty in `<installRoot>/current/node_modules/`. At build time, `stage-publish.mjs` relocates node-pty + node-addon-api from `publish/node_modules/` to `publish/seed/node-pty-pkg/node_modules/`. At runtime, `NodePtyResolver.copySeedToDataRoot()` stages the seed to `<dataRoot>/dependencies/node-pty/v<version>-<host>/` on first launch, and all loads go through `createRequire(<dataRoot>/.../_marker)('node-pty')` — bypassing Node's default resolution that would otherwise look at the install image. Cache-miss path (Node ABI changes after auto-update) downloads the matching prebuilt tarball and overlays `pty.node` into the existing dataRoot package without writing to the install root. Pre-Approach-C, beta.7's icacls grant masked the architectural violation (the runtime copy could succeed by writing to install root); now the install root is genuinely read-only at runtime.

## [0.1.23-beta.18] - 2026-04-29

No code changes. In-app update target for beta.17 so the redesigned Settings → Updates UI can exercise its "apply update" button end-to-end with the green-when-ready state.

## [0.1.23-beta.17] - 2026-04-29

### Changed

- **Settings modal polish round 2.** Section reorder (Updates → Server → Service → App), equal row heights across all sections (fixes the squeezed channel row in the Updates list), section footers switched from right-aligned to a centered vertical stack so status text can wrap above the action button without forcing the modal wide. New inline footer variant (Server: `[save]` + always-visible note "saving will restart the server and redirect to the new port"). Service section absorbed status into the action button text — single centered button reads "not installed — install?" or "<status> — uninstall?" instead of a 2-row status + footer pairing. Updates section's action button gets green outline + text when status === 'ready', mirroring the home-page UpdateButton chip.

## [0.1.23-beta.16] - 2026-04-29

No code changes. Cut as an in-app update target so v0.1.23-beta.15 fresh installs can exercise the redesigned Settings modal's "apply update" button end-to-end via the in-app updater (gear icon → Updates section → "apply update v0.1.23-beta.16").

## [0.1.23-beta.15] - 2026-04-29

### Changed

- **Settings modal redesigned to a clean two-column grid (description left, control right).** Every section — Server, Updates, Service, App — now uses the same `.settings-section-body` CSS grid (`[labels] 40% [controls] 1fr`) so labels and controls align vertically across rows AND across sections. Inputs are no longer nested inside their labels (the previous pattern made input X-position drift with label-text length). Action buttons (save / install / uninstall / check-for-updates / apply-update) moved to dedicated `.settings-section-footer` rows that span both columns and right-align. Mirrors the ConfigureScrcpy modal aesthetic. Files: `src/app/client/SettingsModal.ts` (~530 lines rewritten), `src/style/modal.css` (settings-modal block).
- **Settings → Updates "apply update" path.** The action button is now dual-purpose: it shows "check for updates now" when there's nothing to apply, and flips to "apply update v0.1.X" (with an apply-and-reload click handler) when status === 'ready'. Same UX as the home-page chip but accessible from anywhere via the gear icon. Status text live-updates through "applying update… → server restarting to apply update — page will reload…" during the apply window.
- **CI: dropped `prerelease: true` flag from beta tag releases.** GitHub's `/releases/latest` API endpoint excludes prereleases, and Velopack's GithubSource queries that endpoint to find the latest release in the configured channel — flagging beta tags as prereleases broke in-app updater discovery for beta-channel users. Channel separation is already handled by Velopack's per-channel `releases.<channel>.json` feed file, so the prerelease flag was redundant gating that broke discovery. Live workaround was applied 7 times during the v0.1.23-beta.{2..14} test cycle (`gh release edit --prerelease=false`); now permanent. File: `.github/workflows/release.yml`.

## [0.1.23-beta.14] - 2026-04-29

No code changes. Cut as an in-app update target so v0.1.23-beta.13 fresh installs can exercise the post-hygiene swap path. Pairs with the beta.9 Job Object kill-on-close release fix (Update.exe survives launcher exit), beta.11 Rust auto-apply disable (no post-apply Update.exe loop), and beta.13 pre-apply hygiene (adb daemon doesn't lock install root). This should be the first end-to-end-clean apply: Update.exe spawns, parent exits, daemon is killed, swap renames `current\` successfully, hooks fire, beta.14 launcher boots automatically with no manual intervention required.

## [0.1.23-beta.13] - 2026-04-29

### Fixed

- **In-app updater can now actually swap `current\` (adb daemon CWD-lock fix).** v0.1.23-beta.11 → beta.12 VM testing surfaced the third in-app-updater failure mode: Velopack downloaded the package, ran `--veloapp-obsolete` cleanly, then failed to rename `current\` to a backup folder with "The process cannot access the file because it is being used by another process," retried 10×1s, and gave up with `Apply error: Unable to start the update, because one or more running processes prevented it.` Sysinternals `handle.exe` showed `adb.exe` (the long-lived `adb start-server` daemon) holding `C:\Program Files\WsScrcpyWeb\current` as a file handle across multiple apply attempts. Daemon inherited cwd from Node, which inherited from the launcher running from `current\`. Two fixes:
  - **Pre-apply hygiene** in `UpdateService.applyUpdate` (now async): runs `adb kill-server` via the bundled adb client, then Windows-only `taskkill /F /IM adb.exe /T` belt-and-braces, then a 250ms settle delay before `waitExitThenApplyUpdate`. All steps failure-tolerant — apply still proceeds if hygiene partially fails. `UpdatesApi.handleApply` now `await`s `applyUpdate` so the deferred `process.exit` timer doesn't fire before Velopack actually has Update.exe spawned.
  - **Architectural cwd fix** in `AdbClient`: spawned adb processes now use `path.dirname(adbPath)` as their cwd (which lives at `<dataRoot>\dependencies\adb\` per Local-Dependencies-Only) instead of inheriting the launcher's working directory. Even if `kill-server` fails or the daemon respawns, its cwd-lock no longer falls inside the install root and can't block a future swap. Applied to all three adb spawn paths: `exec` wrapper, `shell`, and `shellSpawn`.

## [0.1.23-beta.12] - 2026-04-29

No code changes. Cut as an in-app update target so v0.1.23-beta.11 fresh installs can exercise the post-apply auto-relaunch path now that the Rust-SDK auto-apply default is disabled. Pairs with the beta.9 Job Object kill-on-close release fix as the second half of the in-app updater story: beta.9 lets `Update.exe` survive launcher exit; beta.11 stops the post-swap launcher from re-firing `Update.exe` in a loop.

## [0.1.23-beta.11] - 2026-04-29

### Fixed

- **Update.exe loop after successful apply (Gotcha 1 redux on the Rust SDK).** v0.1.23-beta.9 → beta.10 VM testing surfaced this: clicking Apply ran Update.exe, swap completed, launcher relaunched as beta.10 — and then the SAME pending package re-fired Update.exe, looping. Root cause: v0.1.23-beta.3 disabled `setAutoApplyOnStartup` on the Node-side Velopack SDK (`src/server/index.ts`) but the parallel Rust `VelopackApp` (velopack crate 0.0.1298) defaults `auto_apply: true` and does the exact same `manager.get_update_pending_restart()` → auto-fire-Update.exe check from `launcher/src/main.rs:114`. Fix: explicit `.set_auto_apply_on_startup(false)` on the Rust SDK call too. Apply now fires ONLY on explicit user click via `UpdateService.applyUpdate`. Stuck users on beta.9/beta.10 can recover by deleting the staged `.nupkg` from `C:\Program Files\WsScrcpyWeb\packages\WsScrcpyWeb-*-beta-full.nupkg` before next launch (or fresh-installing beta.11 over the loop).

## [0.1.23-beta.10] - 2026-04-29

No code changes. Cut as an in-app update target so v0.1.23-beta.9 fresh installs can exercise the auto-relaunch path now that the Job Object kill-on-close release is in place. This is the first release that should let `Update.exe` survive past launcher exit and complete the swap + relaunch automatically — no manual relaunch required.

## [0.1.23-beta.9] - 2026-04-29

### Fixed

- **In-app updater no longer killed mid-extract by our own Job Object.** v0.1.23-beta.7 → beta.8 VM testing showed the auto-relaunch failing — clicking "apply update" shut down the app cleanly but never relaunched the new version; only a manual relaunch completed the swap. Velopack log cut off mid-line at `Extracting 393 app files...`, the classic `TerminateProcess` signature. Root cause: the v0.1.22 Job Object (`KILL_ON_JOB_CLOSE`) added to clean up Node + `node-pty` descendants on launcher exit was inheriting `Update.exe` (a grandchild via Node) into the same job. When the launcher exited gracefully after `applyUpdate()`, our last handle to the job closed and the kernel terminated `Update.exe` mid-extract, leaving the install in a half-state. Fix: `launcher/src/job_object.rs::release()` clears the kill-on-close flag before the launcher's last handle drops, so the job dissolves quietly without killing remaining members. Hard-kill paths (Servy stop, Task Manager, crash) bypass this cleanup, so the v0.1.22 safety net still fires on abnormal termination as intended.
- **`Update.exe`'s "Failed to wait for process … (Access is denied)"** still appears in `velopack_WsScrcpyWeb.log` because of an integrity-level mismatch on `OpenProcess` from the post-UAC launcher chain. Velopack continues anyway via its `Continuing...` fallback, and with the Job Object fix above the apply now completes successfully. The warning is cosmetic at this point but tracked separately.

## [0.1.23-beta.8] - 2026-04-29

No code changes. Cut as an in-app update target so v0.1.23-beta.7 fresh installs can exercise the fully-automatic update path: UAC prompt for icacls at first launch (one-time), subsequent updates apply silently with no further UAC.

## [0.1.23-beta.7] - 2026-04-29

### Fixed

- **Install-root ACL grant now survives MSI install (Fix 2 follow-up).** The `--veloapp-install` hook's `icacls` grant on `C:\Program Files\WsScrcpyWeb\` was getting stripped by MSI's component-permission step (~3 seconds after our hook ran). v0.1.23-beta.7 adds a deferred grant: at first non-hook launcher start, if the install root isn't user-writable, `ShellExecuteExW(verb="runas")` invokes `icacls.exe` elevated to apply the grant — single one-time UAC prompt per install. Once granted, all subsequent launches find the install root writable and skip the elevation entirely. Also fixes migrations from v0.1.21 / v0.1.22 / v0.1.23-beta.{1..6} → beta.7+ (those installs lack the grant; first launch under beta.7 catches them). UAC dismissal is logged and swallowed — the app keeps running with degraded auto-update; user can manually retry by relaunching.
- **`--veloapp-obsolete` promoted to a proper handler.** v0.1.23-beta.5 → beta.6 VM testing surfaced this previously-unknown velopack lifecycle flag, which beta.1's catch-all caught and exited cleanly. beta.7 now recognizes it as `HookKind::Obsolete` with a named handler so it stops appearing as `[ERROR] hook: unknown velopack flag` in the launcher log; the runtime behavior is unchanged (log + exit 0 to allow Update.exe to swap `current\`).

### Notes

- v0.1.23-beta.7 is the first build with the fully-automatic in-app updater path. Fresh-install via the MSI; on first launch, accept the UAC prompt for icacls; subsequent updates apply silently with no further UAC prompts.
- Migrations from v0.1.21 / v0.1.22 / v0.1.23-beta.{1..6}: the in-app updater on those builds is broken at varying levels. To get to beta.7, uninstall via Add/Remove Programs and fresh-install the v0.1.23-beta.7 MSI. From beta.7 forward, the updater is fully automatic.

## [0.1.23-beta.6] - 2026-04-28

No code changes. Cut as an in-app update target so v0.1.23-beta.5 fresh installs can exercise the explicit-Apply path now that the install root is user-writable. Tests whether Velopack's swap actually completes when no elevation step is required.

## [0.1.23-beta.5] - 2026-04-28

### Fixed

- **In-app updater swap actually completes (Fix 2 of v0.1.22 yank investigation).** The `--veloapp-install` hook now grants `Authenticated Users:Modify (OI)(CI)` on the install root (`C:\Program Files\WsScrcpyWeb\`), in addition to the existing grant on the data root (`C:\ProgramData\WsScrcpyWeb\`). Velopack's writability self-test on the install root now passes for the running user, which short-circuits the elevated-`Update.exe` re-launch pathway that was silently failing in v0.1.23-beta.3 → beta.4 testing ("Re-launching as administrator" log line followed by zero further log entries from the elevated process). The swap becomes a regular file rename the running user can do directly — no UAC prompt during update apply, no LocalAppData fallback. Trade-off: any logged-in user can modify the binaries at `C:\Program Files\WsScrcpyWeb\`. For a personal-tooling app this is acceptable; multi-tenant deployments may want to revisit (the deferred Phase 6 ACL-tightening item is the natural lever).

### Notes

- v0.1.21 / v0.1.22 / v0.1.23-beta.{1..4} → v0.1.23-beta.5 in-app update is still subject to the older Velopack architecture and will likely fail (their existing Update.exe doesn't have the new ACL). To get to beta.5: uninstall via Add/Remove Programs and fresh-install the v0.1.23-beta.5 MSI. From beta.5 forward, the in-app updater should be functional.

## [0.1.23-beta.4] - 2026-04-28

No code changes. Cut as an in-app update target so v0.1.23-beta.3 fresh installs can exercise the explicit-Apply path now that autoApply is disabled. Tests whether the underlying Update.exe swap actually completes when the user explicitly clicks Apply (vs the loop-on-startup behavior beta.1 → beta.2 surfaced).

## [0.1.23-beta.3] - 2026-04-28

### Fixed

- **In-app updater spawn-loop after failed apply (root cause of v0.1.22 yank).** The Velopack JS SDK's `VelopackApp` defaults `_autoApply = true`, so every Node startup auto-detected a previously-staged nupkg in `<localappdata>\WsScrcpyWeb\packages\` and auto-fired `Update.exe apply`, then exited the Node process. After any failed apply (lock contention, UAC dismissed, or other Update.exe failure), the staged package stayed, and every subsequent app launch re-fired the loop — visible as "UAC prompt for updater that closes silently with the app never coming back." Fix: `VelopackApp.build().setAutoApplyOnStartup(false).run()` in `src/server/index.ts`. Apply now fires ONLY on explicit `UpdateService.applyUpdate` user click. Users with a stuck staged package can recover by closing the app instead of being trapped.

### Notes

- Updating from v0.1.23-beta.1 to this beta is still subject to the underlying Update.exe swap failure (separate root-cause investigation). Use a fresh MSI install of beta.3 instead. To clear a stuck staged package without uninstall, delete `%LocalAppData%\WsScrcpyWeb\packages\*.nupkg`.

## [0.1.23-beta.2] - 2026-04-28

No code changes. Cut as an in-app update target so v0.1.23-beta.1 fresh installs can exercise the in-app updater path under the new argv-logging diagnostic + unknown-flag catch-all from beta.1. The launcher.log entry for the post-Update.exe respawn will reveal which velopack lifecycle flag was tripping `VelopackApp::build().run()` to silent-exit, which feeds the proper handler in v0.1.23 (final).

## [0.1.23-beta.1] - 2026-04-28

Diagnostic-only beta cut. Targets the v0.1.22 in-app updater spawn-loop investigation. Fresh-install only — the in-app updater from v0.1.21 / v0.1.22 to this beta is the same broken Update.exe and will hang/loop the same way.

### Added

- **Argv logging in launcher startup.** `launcher/src/main.rs` now logs `argv: [...]` immediately after collecting args, on every launcher invocation. v0.1.22's Update.exe spawn-loop bug couldn't be diagnosed because we had no record of which velopack lifecycle flag Update.exe was passing on respawn. With this in place, the next failed update flow leaves a per-spawn argv trace in `<dataRoot>\ws-scrcpy-web-launcher.log`.
- **Catch-all handler for unknown `--veloapp-*` flags.** `launcher/src/hooks.rs` now matches any `--veloapp-*` flag not in our explicit `{install, updated, uninstall}` set, logs it via `log::error` (so it stands out), and exits 0. Without this, `VelopackApp::build().run()` silently consumed the unknown flag and exited the process before our supervisor branch fired, which `Update.exe` interpreted as launcher failure and retried indefinitely. The catch-all converts the infinite respawn loop into a single clean exit, so `Update.exe` either completes the swap or surfaces a definitive error instead of hanging.

## [0.1.22] - 2026-04-28 [YANKED]

**This release was yanked on 2026-04-28** after VM testing showed the in-app updater never completes the v0.1.21 → v0.1.22 swap. The fresh-MSI install of v0.1.22 itself works correctly; only the auto-update path is broken across the v0.1.21 → v0.1.22 boundary.

### Known issues (why this was yanked)

- **In-app updater hangs (service mode) or silently fails (local mode).** velopack.log confirms the JS SDK downloads the v0.1.22 nupkg into `<installRoot>\packages\` correctly and hands off to `Update.exe apply --waitPid <pid> --silent --root <installRoot>`. `Update.exe` then enters a retry loop respawning the launcher every ~13 s, and the launcher exits silently without reaching its supervisor, so `current\` is never swapped. Service mode shows `Update.exe` running indefinitely with the service stopped; local mode appears to "succeed" but the post-update launcher reports `v0.1.21` again. Root cause is being investigated in v0.1.23 — likely an unhandled velopack lifecycle flag the launcher exits silently on.
- **To upgrade from v0.1.21 to a future v0.1.23+:** uninstall ws-scrcpy-web via Add/Remove Programs and fresh-install the new MSI. The in-app updater will not work across this version boundary; the v0.1.21 binary's `Update.exe` is the same broken `Update.exe` shipped in v0.1.22, so only a clean reinstall escapes it.

### Added

- **Job Object on Node spawn (Windows).** The launcher adopts the supervised Node child into a process-wide kill-on-close Windows Job Object. When the launcher exits — graceful, killed by Servy stop, or torn down by MSI uninstall — the OS automatically terminates Node and every descendant (node-pty, scrcpy.exe, etc.). Fixes orphaned `node.exe` after service uninstall, and the cosmetic `pty.node` MSI-rename-to-`.rbf` residual observed in v0.1.21 (the running Node held the `.node` loaded; killing it on launcher exit means the file is no longer locked when the MSI scheduler runs). No-op on non-Windows. Failure to create or assign the job is logged and swallowed — the launcher continues with v0.1.21 behavior.

### Removed

- **Setup.exe artifact.** The PerMachine MSI is the only Windows install path from v0.1.22 forward. Setup.exe was kept through v0.1.21 as a per-user fallback during the migration window; the multi-user / service-mode / Velopack-under-SYSTEM trade-offs make it no longer worth shipping. CI release workflow drops the Setup.exe sign + upload steps and the windows-final + GitHub-Release artifact patterns. README, RELEASING.md, and PROGRAMDATA-MIGRATION.md updated.
- **v0.1.20 service-install env-var passthrough.** `ServiceApi.handleInstall` no longer freezes the installing user's `LOCALAPPDATA`/`APPDATA`/`USERPROFILE` into the service-Node's env block. The Phase-2 `VelopackLocatorConfig` override (v0.1.21) makes the service-Node's `UpdateManager` work under SYSTEM at root cause; the env-var workaround was kept only as belt-and-braces during the migration window.
- **v0.1.20→v0.1.21 legacy-config migration shim** (`launcher/src/migrate.rs`). The one-shot copy from `%LocalAppData%\WsScrcpyWeb\config.json` to `<dataRoot>\config.json` was only meaningful during the in-place upgrade window. v0.1.22+ ships exclusively as a fresh PerMachine MSI install, so the shim is dead code on every install path.

### Fixed

- Pre-existing clippy regressions surfaced by the rust-clippy 1.95 toolchain bump (doc list overindent in `common/src/tray.rs`, field-reassign-with-default in `launcher/src/user_session_spawn.rs`) so `cargo clippy --workspace -- -D warnings` stays green.

## [0.1.21] - 2026-04-28

### Changed

- **Install layout migrated to per-machine** (Windows). Binaries now live at `C:\Program Files\WsScrcpyWeb\` (Velopack-managed); writable runtime state (`config.json`, `dependencies\`, logs) lives at `C:\ProgramData\WsScrcpyWeb\` with `Authenticated Users:Modify (OI)(CI)` granted at MSI install time. **Existing v0.1.x users must uninstall + reinstall** — Velopack auto-update cannot migrate across install locations. Detailed upgrade instructions in `docs/PROGRAMDATA-MIGRATION.md` (removed in #452). The Setup.exe artifact still ships through v0.1.21 as a fallback for users who prefer per-user installs without UAC on every update; v0.1.22 will drop Setup.exe.
- **Service-mode + multi-user state is now coherent.** All users (and the Local System service-Node) share `C:\ProgramData\WsScrcpyWeb\config.json` and the downloaded `dependencies\` tree. Settings changed in any context are visible to all others. Bob's first login after Alice installs the service automatically picks up the existing service URL via the shared config — no second WelcomeModal, no orphaned per-user instances.
- **Updates require UAC every apply** (consequence of per-machine install). Velopack's `Update.exe` writes to Program Files which non-admin users cannot modify. The signed Update.exe triggers a single UAC prompt per update. Documented in PROGRAMDATA-MIGRATION.md (removed in #452).
- **Tray menu** — left-click now opens the app in the default browser (the most common action becomes the cheapest gesture). Right-click shows a popup menu with "Open ws-scrcpy-web" + "Exit". Pre-v0.1.21 left-click was the exit-confirm dialog only; that path moved to the right-click menu's "Exit" item. Both the user-mode launcher tray and the standalone service-mode tray helper share the new menu.

### Added

- **Two-root path resolution** under the hood. `installRoot` (binaries, Velopack-managed) and `dataRoot` (writable state) are now distinct concepts in both the TS server (`resolveDataRoot` + `Config.dataRoot`) and the Rust launcher (`Paths::data_root`). `dataRoot` defaults to `%PROGRAMDATA%\WsScrcpyWeb` on Windows and collapses to `installRoot` on non-Windows hosts (Linux AppImage layout unchanged).
- **VelopackLocator runtime override.** `UpdateService.init()` builds a `VelopackLocatorConfig` from `installRoot` and passes it to `new UpdateManager(...)`. Velopack no longer relies on `%LOCALAPPDATA%`-walking auto-locate, fixing the v0.1.20 service-mode failure ("Could not auto-locate app manifest. Treating as dev mode.") at root cause. The v0.1.20 `LOCALAPPDATA`/`APPDATA`/`USERPROFILE` env-var passthrough in `ServiceApi.handleInstall` remains in place as belt-and-braces; v0.1.22 will remove it.
- **One-shot legacy-config migration shim** (`launcher/src/migrate.rs`). When v0.1.21+ runs over a v0.1.20 install (i.e. Setup.exe → MSI upgrade where the user retained `%LocalAppData%\WsScrcpyWeb\config.json`), the launcher copies the legacy config to `<dataRoot>` on first start so settings carry over. Idempotent; no-op once `<dataRoot>\config.json` exists.
- `docs/PROGRAMDATA-MIGRATION.md` (removed in #452) — full upgrade guide for existing v0.1.x users.

### Fixed

- **Service-mode auto-update silently bailed.** Per-machine install resolves Velopack auto-locate cleanly without env-var hackery; the service-Node (Local System) and user-mode launcher both see the same install root via the explicit `VelopackLocatorConfig`. UI Settings → Updates now reports the live version + channel in service mode instead of dev-mode copy.
- **Settings → Updates section blanked out on every PATCH** (toggling `autoUpdate`, changing `githubOwner` / channel / interval). The frontend's response-shape "tolerate either flat or wrapped" type-narrowing was always-true because `UpdatesStatusResponse` itself has a `status: UpdateState` string field, so the response was unwrapped to the literal status string and `syncControlsToStatus` painted every control with `undefined`. Pre-existing bug across the entire v0.1.x line; surfaced during v0.1.21 manual validation. Drop the wrapping check; read the flat shape directly.
- **MSI uninstall left the Windows service registered.** The Velopack `on_uninstall` hook invoked `servy-cli stop WsScrcpyWeb` and `servy-cli uninstall WsScrcpyWeb` with positional args; Servy 8.2's CLI requires `--name <NAME>` for service-targeting commands. The v0.1.5 Servy-8.2 flag migration updated `elevated_runner.rs` (in-app "uninstall service" button) but missed `hooks.rs::run_servy`. Result: servy-cli ran but the SCM entry survived MSI uninstall + reboot. Three call sites fixed (stop / uninstall / restart).
- **MSI uninstall left the tray helper resident + HKCU Run key behind.** After the Servy fix removed the SCM entry cleanly, the standalone `ws-scrcpy-web-tray.exe` helper kept running (its on-disk exe MSI-renamed to `C:\Config.Msi\<id>.rbf` and scheduled for delete-on-reboot). The `HKCU\...\Run\WsScrcpyWebTray` entry pointed at the deleted path. Both cleanups exist in `elevated_runner::uninstall_service` (the in-app "uninstall service" path) but were absent from the Velopack `on_uninstall` hook. Mirrors the in-app uninstall: `taskkill /F /IM ws-scrcpy-web-tray.exe` + `unregister_tray_run_key`.

## [0.1.20] - 2026-04-28

### Fixed

- **First-run dependency UI didn't auto-refresh.** The `FirstRunBanner` (top-of-page "missing dependency" warning) and `DependencyPanel` (Settings dependency table) were both one-shot — they only refreshed on user action (Retry click / "check for updates" button). When the background dep manager finished installing Node/ADB/scrcpy-server, the UI kept showing stale "Not installed / Unknown" until a full page reload. Both now poll `/api/dependencies` every 15 s. The banner stops polling and hides itself once `pendingDeps.length === 0`. The panel skips a poll tick while the user's own check/update/restart action is in flight (a `busy` flag) so an in-progress "Updating…" button never gets clobbered mid-action.
- **Service install redirect landed on Welcome modal instead of Service first-run modal.** `ServiceApi.handleInstall` persisted `installMode = '*-service'` to `config.json` *after* Servy had already started the service. The new service-Node loaded `Config.getInstance()` synchronously at startup, before the local instance had committed the new mode to disk, and served `/api/config` from its stale in-memory copy showing the old `installMode`. The post-redirect page then routed to `WelcomeModal` instead of `ServiceFirstRunModal` because `installMode` didn't match `'user-service' | 'system-service'`. `installMode` now writes to disk *before* the Servy install fires; install failures revert it.

### Added

- **Service-mode Velopack support (experimental).** When the service-Node runs as Local System, Velopack's `UpdateManager` constructor previously failed with "Could not auto-locate app manifest" because `%LOCALAPPDATA%`, `%APPDATA%`, and `%USERPROFILE%` resolve to the system profile (`C:\Windows\system32\config\systemprofile\…`) where no Velopack state exists, and the Settings → Updates section showed dev-mode copy. `ServiceApi.handleInstall` now freezes the installing user's `LOCALAPPDATA`/`APPDATA`/`USERPROFILE` into the service's env block via Servy's `--envVars`. Both the service-launcher (Velopack init in Rust) and the supervised Node (UpdateService init) see real user paths instead of the system profile. **Risk:** if Velopack stages an update from service mode, files staged into the user's `LOCALAPPDATA` will be SYSTEM-owned; a later user-mode launcher may trip on ACLs. Watch during real update tests.

## [0.1.19] - 2026-04-28

### Notes

- Updater validation — no code changes. Cut to give v0.1.18 a target to detect on a fresh install (local + service mode end-to-end).

## [0.1.18] - 2026-04-28

### Fixed

- **Updater "check failed: 404" against GitHub Releases.** `buildFeedUrl` returned `https://github.com/<owner>/<repo>/releases/latest/download/` — that's GitHub's browser-friendly redirect alias for asset URLs. Velopack doesn't recognize it as a GitHub source, so it fell through to its static-URL HTTP client which can't navigate the 302→302→`release-assets.githubusercontent.com` chain GitHub serves and surfaced "404." Now returns the bare repo URL (`https://github.com/<owner>/<repo>`); Velopack detects it as a GitHub source and queries `api.github.com/repos/<owner>/<repo>/releases` directly — no redirect chain.

## [0.1.17] - 2026-04-28

### Fixed

- **In-app updater detection used the wrong marker file.** v0.1.0–v0.1.16 looked for `sq.version` (Squirrel.Windows naming, Velopack's predecessor) at the install root. Velopack actually drops `Update.exe` there. Combined with the v0.1.15 `installRoot` fix, this was the second of two stacked wrong assumptions keeping the updater in permanent dev mode. Now checks `Update.exe` on Windows; Linux AppImage continues to be treated as dev mode.
- **`server.log` had no timestamps.** `Logger` already wrote ISO timestamps to its own `ws-scrcpy-web.log` file, but the `console.log/warn/error` output that the launcher captures into `server.log` was bare `[tag] message`. `console.*` calls now include the timestamp prefix too, so `server.log` and `launcher.log` align side-by-side.

### Added

- **Current app version surfaced in Settings → Updates section.** Both production and dev mode now show `current: vX.Y.Z` at the top of the Updates panel — makes it obvious what build is on disk even when the updater can't run. New `getAppVersion()` helper reads `package.json` directly (replaces the `npm_package_version` env-var path which only worked under `npm start`).
- **First-run dependency-warning note in `WelcomeModal`.** Amber callout warning users that the dep manager fetches Node, ADB, and scrcpy-server in the background on first launch — up to ~3 minutes on slower networks — and that any "missing dependency" warnings during that window clear themselves automatically. Stops users from clicking around assuming something's wrong.

## [0.1.16] - 2026-04-28

### Notes

- Update-flow validation — no code changes. Cut to exercise the in-app updater end-to-end against a v0.1.15 install (local instance + service instance).

## [0.1.15] - 2026-04-28

### Fixed

- **In-app updater never noticed new releases.** `UpdateService` derived its install root from `path.dirname(process.execPath)`, which under our launcher resolves to `<base>\seed\node\` or `<base>\dependencies\node\` — neither contains the Velopack `sq.version` marker, which lives at `<base>\` alongside `current/`. The service silently fell into "dev mode" on every startup and skipped its check. Anchoring at `__dirname` (the webpack bundle's location, always `<base>\current\dist\`) and walking two levels up reliably hits the install root. Same pattern as the v0.1.10 scrcpy-server seed-path fix.

## [0.1.14] - 2026-04-28

### Fixed

- **Welcome modal didn't redisplay after dismiss-without-checkbox.** Pre-v0.1.14 the gate ANDed `firstRunComplete === false` with `!welcomeDismissed`. Clicking "no, run on demand" without the checkbox PATCHed `firstRunComplete=true` server-side but left `welcomeDismissed` unset, so the gate evaluated `false && true = false` and the welcome modal stayed silent on refresh — `PortChangeModal` fired instead. Gate now uses the localStorage flag alone; modal redisplays until the user explicitly checks "don't show again," matching the original spec.
- **Port modal could redundantly fire on first-run pages.** Both `WelcomeModal` and `ServiceFirstRunModal` already include bookmark-hint copy in their callouts, so the port modal would have been duplicate noise. Constructors now eagerly set `bookmarkDismissedForPort = currentPort` — state-level enforcement of "first-run overrides port modal," not just code-path order in `index.ts`. Later port changes still re-trigger `PortChangeModal` correctly because the saved port mismatches the new one.

## [0.1.13] - 2026-04-28

### Notes

- Upgrade test — no code changes. Cut to exercise the in-app update notification flow against a v0.1.12 install.

## [0.1.12] - 2026-04-28

### Fixed

- **Shell modal "File not found:" on clean VM.** `RemoteShell.createTerminal` was passing bare `'adb.exe'` to `pty.spawn`, which falls back to system `PATH` — a clean Win11 VM has no adb on PATH, so the spawn ENOENT'd silently and the xterm went black. Same family of bug as the v0.1.4 `AdbClient` bare-`'adb'` issue and the v0.1.9 `scrcpy-server dist/assets/` issue. Now resolves via `Config.getInstance().adbPath` (`<deps>/adb/adb.exe`) per the Local Dependencies Only rule.

### Added

- **Settings → "Reset welcome prompts" button.** Clears the three v0.1.10 localStorage gates (`welcomeDismissed`, `serviceFirstRunDismissed`, `bookmarkDismissedForPort`) and reloads the page so the appropriate modals re-fire. Two-step UX with explanatory copy on confirm; only touches first-run gates, not audio prefs / theme / scan history. Uninstall does not (and cannot reliably) clear browser localStorage; this gives users a clean reset path that doesn't require clearing their entire browser cache.

## [0.1.11] - 2026-04-28

### Fixed

- **Redundant `PortChangeModal` after first-run dismiss.** v0.1.10's `WelcomeModal` and `ServiceFirstRunModal` both contain bookmark copy in their info-callouts, but dismissing them with "don't show again" only set the per-modal flag — `bookmarkDismissedForPort` was untouched, so `PortChangeModal` fired on the very next page load asking the user to bookmark a port they had just acknowledged. Both modals now also save the current port to `bookmarkDismissedForPort` when dismissed with the checkbox; later port changes still re-trigger `PortChangeModal` correctly because the saved port mismatches the new one.

## [0.1.10] - 2026-04-28

### Fixed

- **scrcpy-server missing on clean-VM installs.** v0.1.9's `checkInstalled` for scrcpy-server returned `SERVER_VERSION` unconditionally without checking the filesystem, so `autoInstallMissing` skipped both the seed-promote and the network-download paths. The seed-promote path itself was also pointed one directory too high (`<installRoot>/seed/...` vs the actual `<installRoot>/current/seed/...`). Both fixed; `dependencies/scrcpy-server/` now populates on first run.
- **node-pty unavailable on clean VM (false-positive v0.1.8 fix).** `NodePtyResolver` always fetched the prebuilt manifest from GitHub before doing anything else, so a clean VM with restrictive networking returned `available: false` even with a perfectly good `pty.node` already shipped in the installer. v0.1.10 tries the bundled `import('node-pty')` first and only falls back to the manifest+download path if that import fails (e.g., ABI mismatch after a Node auto-update).
- **First-run modal re-fired after service uninstall + reinstall.** Pre-v0.1.10 gating used server-side `firstRunComplete` / `serviceFirstRunSeen` flags, which got reset across uninstall/reinstall cycles. Modal gating now runs entirely off localStorage flags that survive mode flips and are only set when the user explicitly checks "don't show again."

### Added

- **"Don't show again" checkboxes on `WelcomeModal` and `ServiceFirstRunModal`.** Dismissal only persists when the box is checked; otherwise the modal returns on the next page load. Resets only via browser cache clear (no in-app reset by design).
- **`PortChangeModal`** — bookmark reminder shown on every page load when the saved `bookmarkDismissedForPort` ≠ current port. Same "don't show again" pattern; changing ports later auto-clears the effective dismissal because the saved port no longer matches.
- **`firstRunGate.ts`** — typed wrapper around the three new localStorage keys (`wsScrcpy.welcomeDismissed`, `wsScrcpy.serviceFirstRunDismissed`, `wsScrcpy.bookmarkDismissedForPort`) with private-mode-safe getters/setters.

## [0.1.9] - 2026-04-28

### Fixed

- **scrcpy-server architectural fix.** The runtime path for the JAR (read by `DeviceProbe.ts` and `ScrcpyConnection.ts`) used to be `<install>/current/dist/assets/scrcpy-server` — the build-bundled copy. Meanwhile `DependencyManager` registered scrcpy-server in the dep updater and downloaded user-clicked-update versions to `<deps>/scrcpy-server/scrcpy-server`. So the dep updater was *load-bearing but invisible*: the path it wrote to was never read by runtime code, and a Velopack app update would silently overwrite the bundled `dist/assets/scrcpy-server` with whatever the build pipeline shipped — possibly older than what the user's dep updater had pulled. Same family of bug as the v0.1.4 bare-`'adb'` and v0.1.6 `process.execPath` issues: runtime code resolving to the wrong location.
  - Removed `import '../../assets/scrcpy-server';` from `DeviceProbe.ts` and `ScrcpyConnection.ts` (those imports tell webpack to copy the asset into `dist/`).
  - Replaced `path.join(__dirname, 'assets', 'scrcpy-server')` with a `serverFile()` getter that returns `path.join(Config.getInstance().dependenciesPath, 'scrcpy-server', 'scrcpy-server')`. Same architectural pattern as `Config.adbPath` from v0.1.4.
  - `DependencyManager.autoInstallMissing` now seed-promotes `<install>/seed/scrcpy-server/scrcpy-server` → `<deps>/scrcpy-server/scrcpy-server` on first run (idempotent — no-op if dest exists). Offline-capable: a fresh install on a network-restricted host still has a working scrcpy-server; the dep updater overwrites the seed-promoted copy with the latest from Genymobile when run.
  - `scripts/stage-publish.mjs` stages `assets/scrcpy-server` → `publish/seed/scrcpy-server/scrcpy-server` so Velopack ships the seed alongside `seed/node/`.
- **Uninstall-handoff failure when the user-session launcher inherited Local System's environment.** v0.1.8's `user_session_spawn.rs` called `CreateProcessAsUserW(.. lpEnvironment = None)`, which means the spawned child inherits the **caller's** environment — and the caller is a Local System process, not the user. So the new launcher started up with `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%`, `%TEMP%` all pointing at `C:\Windows\system32\config\systemprofile\…`. Velopack init reads `%APPDATA%` for its update cache, various launcher startup paths break, and the spawned launcher exited before reaching its supervisor's HTTP listen — `discoverServicePort` would then time out, the handoff would return false, and the fallback direct uninstall would kill the service from session 0. Result: service uninstalled, but the user's tab said "can't reach server" and no local instance came up.
  - Fix: build the user's actual environment block via `CreateEnvironmentBlock(env_ptr, user_token, FALSE)` and pass `env_ptr` as `lpEnvironment`. Add `CREATE_UNICODE_ENVIRONMENT` to `dwCreationFlags` (mandatory when `lpEnvironment` came from `CreateEnvironmentBlock`, which always returns UTF-16). Call `DestroyEnvironmentBlock` after spawn returns. Adds `Win32_System_Environment` feature to the windows-rs crate.
- **`SettingsModal.onUninstallService` now honors `data.redirectTo`.** v0.1.8 added the redirect handling to the install path but missed the uninstall path. When the service-instance API successfully spawned a user-session local launcher and returned 200 with `redirectTo` + `resumeToken`, the frontend ignored both fields and called `refreshService()` instead. UI showed "service still running" because the local instance hadn't fired the actual uninstall yet, button reset, user thought nothing happened. Now the frontend navigates to `redirectTo` (carrying the resume token in URL params) so the local instance can pick up the work in its own UAC context.
- **WelcomeModal no longer shows on service-mode instances regardless of `firstRunComplete`.** v0.1.8 service install would auto-redirect the user to the new service instance, which then re-showed the welcome modal because its in-memory `firstRunComplete` was still false (Config was loaded before the local instance flipped the flag on disk). Gating the modal trigger on `installMode !== 'user-service' && installMode !== 'system-service'` makes the bug structurally impossible — service instances by definition don't need an install-mode prompt.

### Added

- **Auto-open browser on first run (user mode only).** When a fresh local user instance starts (`firstRunComplete === false` AND `installMode` is not service-mode), the server invokes `cmd /c start "" <url>` (Windows) / `xdg-open <url>` (Linux) / `open <url>` (macOS) so the user's default browser lands directly on the welcome modal instead of requiring them to remember the URL. Best-effort, detached + ignored stdio. New `src/server/openBrowser.ts` module.
- **Bookmark hint paragraph in WelcomeModal.** Tells the user to wait until after picking install mode before bookmarking, because picking "yes install service" shifts the server to a new port. Styled as an info callout.
- **`ServiceFirstRunModal`** (modal, not banner). Shows once when a service-mode instance loads for the first time — informational, says "the service will start at boot, this URL stays valid across reboots, bookmark it now." Single dismiss button. Persists `serviceFirstRunSeen: true` via PATCH `/api/config` so it never re-fires.
- **`serviceFirstRunSeen` flag in `AppConfig`.** Separate from `firstRunComplete` to keep the two flows independent. Validated via `validateField('serviceFirstRunSeen', ...)` and persisted to `config.json`.
- **Post-uninstall bookmark reminder.** Resume overlay text on the local instance after a service uninstall now reads "service uninstalled. ws-scrcpy-web is running in user mode now (port {LOCAL_PORT}). if you bookmarked the service-mode page, update it to this URL." Visible for 5s instead of 2s.

### Audit notes

- **node-pty path-dependency audit closed.** User confirmed in v0.1.8 testing that node-pty resolution is working correctly on both the local host and the test VM. The audit conclusion from v0.1.8 (resolver chain is local-deps-correct) holds. The earlier-reported "node-pty issue on test box" appears to have been a transient first-run download artifact, not a path-resolution bug.

## [0.1.8] - 2026-04-28

### Fixed

- **Install modal stuck on "installing…" forever after a successful service install.** v0.1.7's `elevatedRunner.ts` used PowerShell's `Start-Process -Wait -PassThru` to wait for the elevated child, but `-Wait` is unreliable for `-Verb RunAs` because the elevated process runs in a different logon session and `-Wait` cannot always track cross-session children. Service install would actually succeed (binary registered, port bound) but the Node `fetch` call never resolved, leaving the welcome modal indefinitely grayed out with the "installing…" label. v0.1.8 replaces the wait pattern with **result-file polling**: PowerShell kicks off `Start-Process -Verb RunAs` and exits immediately; Node polls `fs.existsSync(resultPath)` at 200ms intervals up to a 5-minute timeout (UAC dialog can legitimately stay up that long). Bulletproof against cross-session quirks. Frontend resolves cleanly whether the user accepts UAC, declines it, or walks away from the keyboard.
- **Port-change "restart and open new tab" actually does that now.** Settings → port change → Apply previously updated `config.json` and showed "server will restart on the new port. browser will redirect." but no restart fired and no redirect happened. v0.1.8 wires `PATCH /api/config`'s `restartRequired: true` path to (a) write `<deps>/.restart` to trigger the supervisor's restart loop, (b) `process.exit(75)` 1s after responding so the supervisor restarts Node on the new port, and (c) include `redirectTo` in the response so the frontend redirects to the new port 4s later. Settings UI status text and timing aligned with reality.

### Added

- **Install-flow auto-redirect (Windows).** When the user clicks "yes install service" on the local app, the elevated helper installs and starts the service, then the local instance polls `localhost:8000..8099/api/whoami` (new endpoint, exposes `pid`/`installMode`/`version`) for an instance that is not us. The discovered URL is returned as `redirectTo` in the install response. Frontend writes "service mode active. switching you over…" and navigates 500ms later. The local instance schedules its own `process.exit(0)` 5s after responding so the user doesn't end up with two app instances and two tray icons. Result: one click, one UAC prompt, one seamless mode switch — no port confusion, no manual cleanup.
- **Uninstall-flow Path A handoff.** When the user clicks "uninstall service" while connected to the service-instance UI, the service-Node process detects it is running as Local System (via `os.userInfo().username === 'SYSTEM'`) and routes through a new cross-session spawn helper instead of attempting to uninstall itself (which would terminate the user's own browser tab mid-request). The helper uses Windows Terminal Services APIs (`WTSGetActiveConsoleSessionId`, `WTSQueryUserToken`, `CreateProcessAsUserW` — all in a new `launcher/src/user_session_spawn.rs` module) to spawn a fresh user-session local launcher. Once the new launcher's HTTP server is reachable, the service-Node issues a single-use **resume token** and returns it with `redirectTo`. The user's browser navigates to the local instance with `?resume=uninstall-service&token=…`. The local-instance frontend reads the URL params, posts to `/api/service/uninstall` with an `X-Resume-Token` header, and the local-instance API consumes the token and runs the uninstall in its own UAC context. Result: zero manual user steps. Service uninstall feels like a single-click action even though it spans two app instances.
  - **Single-use, time-bounded, action-bound resume tokens** — 16-byte hex strings stored at `<install>/.resume-tokens/<token>.json` with a 10-minute TTL. Validated, deleted-on-success in one operation. Won't replay (single-use), won't fire on a stale URL bookmarked yesterday (expiry), won't authorize the wrong action (action binding). Defense scope: accidental replay and confused-deputy attacks; not against an attacker with filesystem read access (acceptable threat for a local tray app managing a local service).
  - **Tray helper cleanup on uninstall.** v0.1.6/0.1.7 unregistered the HKCU Run-key on uninstall but didn't kill the running tray icon, leaving it pointing at a service that no longer exists. v0.1.8's elevated uninstall handler also runs `taskkill /F /IM ws-scrcpy-web-tray.exe` so the tray icon disappears immediately.
- **Single-instance launcher mutex now allows one elevated + one non-elevated instance to coexist.** v0.1.7 already namespaced by integrity level (`-User` vs `-Admin` mutex names). v0.1.8 extends the design to handle the v0.1.8 uninstall handoff case — the service-spawned local launcher in user session and any pre-existing user-session launcher get the same `-User` mutex; the launcher exits cleanly if it's the second one, leaving the existing one to handle the resume token. (The mechanism was already in place; this is an explicit acknowledgment that the design composes correctly with the new flow.)
- **`launcher.log` timestamps + `<deps>/server.log` plumbing** were added in v0.1.7 but invaluable for v0.1.8 testing — the install-modal-hang root-cause analysis took minutes instead of hours because the launcher.log made the cross-session timing visible.
- **`/api/whoami` endpoint** exposes `{ pid, installMode, version }` for cross-instance identification during install-flow port discovery. Deliberately minimal — no privileged data.
- **`shellReason` surfaced in `/api/capabilities`** when node-pty resolution fails. Previously the shell modal was silently hidden when the resolver returned `available: false`; now the frontend can render an actionable error (which the user can paste into a bug report).

### Audit notes

- **node-pty path-dependency audit completed.** The resolver chain (`src/server/NodePtyResolver.ts`) is verified local-deps-correct: downloads from our own GitHub releases (`bilbospocketses/ws-scrcpy-web/releases/.../node-pty-prebuilds-v<version>/<key>.tar.gz`) → caches at `<deps>/node-pty/v<version>/<platform>-<arch>` → copies the prebuilt to `<install>/current/node_modules/node-pty/build/Release/`. No system PATH lookups, no env-var resolution, no ambient state assumptions. The reported test-box failure is more likely a missing-prebuilt-for-host-ABI case than a path-resolution bug; the new `shellReason` surfacing should make that diagnosable from a screenshot in future reports.

## [0.1.7] - 2026-04-27

### Fixed

- **Service install no longer requires the user to manually launch as Administrator.** v0.1.6 returned 503 with "service install requires running ws-scrcpy-web as Administrator" because Velopack installs ws-scrcpy-web per-user under `%LocalAppData%` without elevation, and Servy's CLI needs admin to register services with SCM. The v0.1.6 guard correctly identified the problem but pushed the burden onto the user (right-click → Run as administrator on every launch). v0.1.7 elevates *only when needed*: clicking "yes install service" or Uninstall now spawns the launcher binary with a new `--elevate-and-run` argv mode via PowerShell's `Start-Process -Verb RunAs`, which fires the UAC prompt for that single operation. The main app continues to run unelevated. Implementation:
  - **`launcher/src/elevated_runner.rs` (new)** — Rust handler that reads a JSON args file, runs `servy-cli` + `reg.exe` (HKCU Run-key for tray) + tray spawn directly in the elevated process, and writes a structured result JSON for the parent to read.
  - **`src/server/service/elevatedRunner.ts` (new)** — Node-side counterpart. Writes args to a temp file, spawns the launcher with `Start-Process -Verb RunAs -Wait -PassThru`, reads the result. UAC denial is detected (PowerShell exits non-zero, no result file) and surfaced as a structured `{ ok: false, errorMessage: 'user declined elevation' }` payload.
  - **`src/server/service/ServyClient.ts`** — `install()` and `uninstall()` route through `runElevated`. `status()` switches from `servy-cli status` (which would also need admin) to `sc.exe query <name>` (read-only SCM access, no admin needed) so routine status polling never prompts UAC. `start()` / `stop()` / `restart()` throw "not yet wired through elevation helper" — no current UI calls them, and adding them needs the spawn-local-and-redirect flow planned for v0.1.8.
  - **New `ServiceInstallError` class** carries the elevated helper's structured result so callers can detect UAC denial via `err.isUacDeclined()`. `ServiceApi` maps that case to **HTTP 403** so the frontend can render UAC-aware retry instead of a generic 500.
  - The v0.1.6 admin guard (`isWindowsAdmin()` + `ServiceApi` 503) is removed entirely; elevation is handled at the operation site, not at the API boundary. `src/server/isWindowsAdmin.ts` is deleted.

### Added

- **Timestamps on every `launcher.log` line.** Format: `YYYY-MM-DD HH:MM:SS.fff` UTC. The v0.1.6 service-mode debugging tonight was slower than it needed to be because adjacent log entries had no time information — multiple "supervisor: server started (pid X)" lines could have been seconds or hours apart. Implementation in `launcher/src/log.rs` is dependency-free (closed-form Unix-epoch-to-civil-date math, no chrono/time crate) so the launcher binary stays tiny.
- **Server stdout/stderr captured to `<install>/dependencies/server.log`.** Without this, a Node child crash during boot (port-bind failure, native module load error, unhandled rejection) was completely invisible — release-build launchers detach from the console, and we never redirected stdio. The v0.1.6 "service runs but app unreachable" + "no port bound, no idea why" debugging required manually running Node from PowerShell to see the actual error. Now the same information lands in `server.log` automatically.
- **Single-instance launcher guard with integrity-level namespacing.** Windows named mutex (`Local\WsScrcpyWeb-SingleInstance-User` for medium-integrity, `Local\WsScrcpyWeb-SingleInstance-Admin` for high-integrity) prevents accidental duplicate launches while *intentionally* allowing one non-elevated and one elevated instance to coexist. The legitimate use case: a user has the normal app running in their tray, then needs to do a service install/uninstall — they can right-click → Run as administrator to get a parallel admin instance, do the operation, and exit it. Same-integrity duplicates (two non-elevated, two elevated) are still blocked. Implementation in `launcher/src/single_instance.rs`. Velopack hooks and elevate-and-run helpers skip the guard because they legitimately race with a running instance.

### Known issues queued for v0.1.8

- **Port-change "restart and open new tab" does nothing.** Settings → port change → Apply: server doesn't restart, no new tab opens, page stays as-is. Needs a repro pass on the client/server contract.
- **Uninstalling from a service-running session kills the user's browser tab.** When the user is interacting with the service-hosted web UI (browser pointed at the service's port) and clicks Uninstall, the elevated helper stops + deletes the service, which terminates the running web server, which kills the user's tab. v0.1.7 workaround: stop the service via `services.msc` first, OR launch a separate non-service local instance (now possible thanks to the integrity-namespaced single-instance guard) and uninstall from there. v0.1.8 will detect service-mode-self-uninstall and spawn-local-and-redirect automatically.
- **node-pty path-dependency audit.** Earlier user report: node-pty resolution may be looking for a system install rather than the local `dependencies/node-pty/`. Same family of bug as the v0.1.4 bare-`'adb'` and v0.1.6 `process.execPath` issues. Audit deferred to v0.1.8 to keep v0.1.7 shippable.

## [0.1.6] - 2026-04-27

### Fixed

- **Windows service mode now actually runs the app.** v0.1.5 fixed Servy's install flag names so the wizard stopped erroring out, but service install was still broken in three deeper ways that only surfaced once you clicked through the install:
  - **`binPath` was wrong.** `ServiceApi.ts` passed `process.execPath` — the currently-running Node binary — as the executable Servy should launch. Servy then ran `node.exe` with no script argument, Node sat idle in REPL mode, port 8000 never bound, the wrapper reported RUNNING to SCM but the app was unreachable. Same architectural failure pattern as the v0.1.4 bare-`'adb'` bug: trusting an ambient resolution (`process.execPath` resolves through PATH in dev) instead of an explicit local-deps path. v0.1.6 binds `binPath` to `<install>/ws-scrcpy-web-launcher.exe`, the packaged launcher, which already knows how to spawn Node + supervise + manage the lifecycle. Existence-check before passing to Servy so dev/from-source runs return a clear 500 rather than installing a broken service.
  - **`startupDir` was never set.** Servy logs showed `Working directory fallback applied: C:\nvm4w\nodejs` — Servy fell back to the directory of the (wrong) `binPath`, and the launcher's relative resolution of `seed/`, `dependencies/`, `dist/` silently broke. v0.1.6 adds `startupDir` to `ServiceInstallOptions` and pins it to the install root on Windows. SystemdClient on Linux now emits a `WorkingDirectory=` directive from the same field.
  - **Service didn't auto-start after install.** Servy's `install` subcommand only registers the service; it doesn't start it. With `--startupType Automatic`, Windows would have started it at next boot, but the welcome modal's "yes install service" UX leads users to expect the service to come up live. v0.1.6 calls `servy-cli start --name <name>` immediately after `install`. Wrapped in try/catch so a start failure surfaces as a warning + a "stopped" status, not a failed install.
- **Service status was always "not installed."** v0.1.5 used `servy-cli list` to derive status, but **Servy 8.2 has no `list` subcommand at all** — invoking `list` fell through to Servy's help text, which our `parseServyListStatus` parsed and never matched. UI showed "not installed" even when the service was registered and running. v0.1.6 replaces the list-parser with `parseServyStatus` that calls `servy-cli status --name <name>` and matches Servy 8.2's actual output (`Service status for '<name>': <State>`). Servy returns non-zero with a "service not found" message when the service is absent; we map that one specific case to `'not-installed'` and rethrow other errors so genuine failures (binary missing, permission denied) surface to the API layer.
- **Admin elevation was unguarded.** Servy CLI requires Administrator to register services with SCM, but Velopack installs ws-scrcpy-web per-user under `%LocalAppData%` without elevation by default. An unelevated user clicking "yes install service" would either hit a UAC prompt that hung `execFileSync` (browser sees "couldn't reach server") or get a confusing 500. v0.1.6 adds `isWindowsAdmin()` (probes via `net session`) and `ServiceApi` returns `503` with an actionable "service install requires running ws-scrcpy-web as Administrator" message before invoking Servy when the process isn't elevated.
- Added `--recoveryAction RestartProcess` to install argv. v0.1.5 omitted `--recoveryAction` and Servy logs showed `recoveryAction: None`, so a child crash had no recovery — the wrapper would just stop. RestartProcess works for every supported account (including Local Service / Network Service if we ever switch off Local System).

### Migration note for users on v0.1.4 / v0.1.5

If you installed the Windows service via the welcome modal on v0.1.4 or v0.1.5, the service is registered with a broken configuration that points at Node-with-no-script. Clean up before reinstalling:

```
servy-cli.exe stop -n WsScrcpyWeb
servy-cli.exe uninstall -n WsScrcpyWeb
```

Then run ws-scrcpy-web v0.1.6 as Administrator and re-enable service mode from Settings → Service.

## [0.1.5] - 2026-04-27

### Fixed

- **Service install wizard hard-failed with "Option 'binPath' is unknown."** The Windows ServyClient was passing `--binPath`, `--account`, `--startType`, and `--logPath` — none of which are valid Servy 8.2 CLI flags (those names look like NSSM, which Servy was originally inspired by but does not match). Servy 8.2 uses `--path`, `--startupType`, `--stdout`, `--stderr`, and `--user` (the latter omitted entirely now). The bug was hidden during v0.1.4 fresh-VM smoke because that smoke stopped at "Setup runs, app launches, page reachable" — nobody clicked "yes install service" on the welcome modal. Fixed by:
  - Rewriting the install args in `src/server/service/ServyClient.ts` to use Servy 8.2's actual flag names: `--path` (not `--binPath`), `--startupType` (not `--startType`), and `--stdout` + `--stderr` (not `--logPath`, both pointed at the same file for a unified service log).
  - Dropping `--account` entirely. The Windows service now runs as Local System (Servy's default when `--user` is omitted), which side-steps password capture in the welcome modal and is the standard for tray-app service installs.
  - Removing the `account: ServiceAccount` field from the cross-platform `ServiceInstallOptions` interface, dropping the `ServiceAccount` type from `src/server/service/ServiceClient.ts`, and stripping the corresponding plumbing from `src/server/api/ServiceApi.ts`. SystemdClient on Linux had never actually consumed `account` (it derives behavior from `scope`), so the field was dead weight there too.
  - Updating `src/server/__tests__/ServyClient.test.ts` to assert the correct Servy 8.2 argv shape *and* explicitly assert that the v0.1.4-broken flag names (`--binPath`, `--account`, `--startType`, `--logPath`, `--user`) are NOT present in argv — regression guard against a future revert.

## [0.1.4] - 2026-04-27

**v0.1.0, v0.1.1, v0.1.2, AND v0.1.3 all shipped broken and have been withdrawn.** That's four broken releases in a row. If you installed any of them: apologies for the wasted time. v0.1.4 is the FIFTH attempt and the first one where every previously-deferred packaging-path bug has been closed instead of "noted for later."

The honest accounting of how we got here:

- **v0.1.0** — Setup.exe crashed on a clean Win11 install with `VCRUNTIME140.dll was not found`. The Rust launcher and tray binaries were dynamically linked against the Visual C++ Redistributable, which a clean Win11 doesn't ship. Fixed in v0.1.1 by statically linking the MSVC C runtime.
- **v0.1.1** — Setup.exe completed, but the launcher silent-failed at first run because no Node binary could be found at `<install>/current/seed/node/`. The SP3 spec called for shipping a bootstrap Node binary at that path, but the script that populates `seed/` was deferred during P6 packaging and never landed. Fixed in v0.1.2 with a `scripts/fetch-node.mjs` that downloads + SHA256-verifies Node v24.15.0 LTS during CI.
- **v0.1.2** — `seed/node/node.exe` shipped correctly, but the launcher STILL silent-failed because the supervisor was unconditionally setting `DEPS_PATH` on its own process env before calling `resolve_node`, making `resolve_node` enforce strict mode and refuse the seed fallback. Fixed in v0.1.3 by passing `DEPS_PATH` to the Node child env directly instead of the launcher's own env.
- **v0.1.3** — Setup.exe finally installed and the app launched, but the network scan (full + quick) and device discovery hung indefinitely on every click — chip never moved, cancel did nothing, only a page refresh reset the UI. Root cause: the server invoked bare `'adb'` (PATH lookup), and on a clean machine that hit ENOENT, while on a machine with a system adb already installed it triggered a version-mismatch hang. The chip-freeze symptom was made worse by `NetworkScanner.start()` having no `catch` block — any exception got silently swallowed by `ScanMw`'s `.catch(() => {})` and the WebSocket waited forever for a message that never came. **This bug was foreseeable.** A 2026-04-15 cross-platform audit had explicitly noticed that all `new AdbClient()` calls used the default `'adb'` PATH lookup AND that `Config.adbPath` itself didn't auto-resolve to the bundled binary — and filed both as "low priority — works when ADB is in the dependencies folder or on PATH." That self-granted deferral, made by the AI assistant doing the audit, was the actual cause of v0.1.3 shipping broken; the deferred items were the bug. v0.1.4 is the fix, plus a new architectural rule (in CLAUDE.md) that bans this category of deferral on installer-shipping projects.

### Fixed (v0.1.4)

- **Network scan + device discovery work again.** `Config.adbPath` now resolves *exclusively* to the local `<install>/dependencies/adb/adb[.exe]` path (or to a user-explicit `config.json` `adbPath` override). There is no system-PATH fallback. There is no `ADB_PATH` env-var resolution. If the bundled binary isn't there yet on first run, `DependencyManager.autoInstallMissing` fetches it; until it's present, adb-dependent operations throw `AdbExecError('spawn', ...)` and surface as a `scan.error` message in the UI rather than freezing the chip.
- **`AdbClient` constructor now requires an explicit `adbPath` argument** (compile-time guardrail). The previous `'adb'` default had silently masked the bug. All 6 production call sites (`DeviceProbe`, `AdbUtils`, `Device`, `FilePushReader`, `ControlCenter`, `ScrcpyConnection`) updated to pass `Config.getInstance().adbPath`.
- **Hard timeouts on adb control-plane calls.** `AdbClient.exec` now sets `timeout` + `killSignal: 'SIGKILL'` on `devices` (5s), `mdns services` (8s), `connect` (8s), `disconnect`/forward ops (5s). Long-running commands (`shell`, `push`, `pull`) remain unbounded by design.
- **Typed `AdbExecError`** carries `kind` (`timeout` | `spawn` | `exit` | `unknown`), the resolved `adbPath`, and the `args` so the failure message is debuggable from logs alone.
- **`NetworkScanner.start()` has a `catch` block** that emits `scan.error` with the exception message before `finally` resets state. Any future scanner-side failure surfaces visibly instead of hanging the UI.
- **`AdbClient.mdnsServices` no longer swallows errors** and returns `[]` — that behavior was the original sin masking the v0.1.3 hang. It now throws and lets the caller decide on degradation.

### Installation

- **Windows installer (`Setup.exe`)** — installs per-user under `%LocalAppData%`, no admin required. Best for most users. Velopack-managed auto-updates from the in-app **Settings** panel or the header **Update Available** button.
- **Linux AppImage** — single executable; `chmod +x` and run, on any glibc 2.31+ or musl-libc distro. Velopack-managed auto-updates.
- **Windows portable ZIP** — unzip and run; no install required, no auto-updates. Air-gapped friendly.
- Stable and beta release channels, switchable in Settings without reinstall.
- Manual install path still works: clone the repo, `npm install`, `npm start`.

### Service mode

- Optional Windows service (managed by [Servy](https://github.com/aelassas/servy)) so `ws-scrcpy-web` runs at login or boot. Pick from the first-run welcome modal or Settings → Service.
- Optional Linux systemd unit. User scope (no sudo) writes to `~/.config/systemd/user/`; system scope (requires sudo) writes to `/etc/systemd/system/`. Welcome modal asks per-platform; `loginctl enable-linger` keeps user-scope services alive after logout.
- A small system-tray icon on Windows shows a single confirm-and-exit dialog. (Linux skips the tray entirely; use the web UI Stop Server button.)

### Streaming features

- **Multi-codec video** (H.264, H.265, AV1) and **multi-codec audio** (Opus, AAC, FLAC, raw PCM), all decoded via WebCodecs in the browser. No WASM fallbacks.
- **Audio capture** is SDK-aware with three sources (output / playback / mic), per-device persisted preferences, and graceful gating for older Android. Playback mode keeps device audio audible during capture (Android 13+).
- **D-pad / Touch input modes** with a toolbar toggle for leanback TV apps. UHID keyboard and mouse with hardware-level input via USB HID. Scroll wheel and Shift+scroll forwarding tuned for high-latency streams.
- **Programmatic stream API**: load `ws-scrcpy.umd.js` or `ws-scrcpy.esm.js` and call `WsScrcpy.startStream(container, deviceId, options)` to embed a stream into any DOM element. Bundled TypeScript types. Thin `embed.html?device=<udid>` shim for iframe consumers.

### Device discovery

- **Network scan** combining mDNS (modern devices) with a TCP-port-5555 sweep (older devices that do not advertise). Auto-detects gateway subnet; accepts additional subnets as CIDR, bare IP, or IP range. mDNS and TCP hits dedupe automatically.
- **Quick Scan** button on the home page for fast mDNS-only discovery.
- **Device labels** persist across sessions, keyed by both serial and MAC, so devices keep their names whether they show up via mDNS or TCP.
- **Sleep / wake toggle** on each device card with server-polled state, kept in sync over WebSocket so buttons stay accurate when the device sleeps via timer or remote.

### UI

- **First-run welcome modal** that shows the chosen port (with auto-shift if 8000 is busy) and the service-install prompt.
- **Settings panel** (gear icon, top-right) for web port, auto-update preferences, channel selection, GitHub owner override, and service install/uninstall. Dev-mode banner when running from source.
- **Dark / light theme toggle** persisted in localStorage.
- File browser with breadcrumbs, sortable columns, drag-and-drop upload, download with progress, bulk delete.
- Remote ADB shell terminal with xterm.js.
- Browser tab title is now static ("Android Power Tools") on every page.

### Self-contained dependencies

- Bundled Node.js 24.15.0 LTS (ships in the installer payload, no first-run download needed). ADB platform-tools and `scrcpy-server` v3.3.4 download on first run with SHA256 verification.
- Native `node-pty` prebuilds for Windows (x64, arm64) and Linux glibc (x64, arm64), built weekly via GitHub Actions matrix. Falls back to source-compile on unsupported targets.
- **In-app dependency updater** in the Settings panel: check and update Node.js, ADB, and `scrcpy-server` from the home page with one click.

### Linux portability

- Launcher built for `x86_64-unknown-linux-musl` — zero glibc dependency on the launcher itself. The bundled Node 24 binary still requires glibc 2.31+, which is the actual minimum-glibc for the full app.
- AppImage runtime stub swapped post-`vpk pack` with the upstream static-fuse runtime from [AppImage/type2-runtime](https://github.com/AppImage/type2-runtime). The .AppImage no longer needs `libfuse2` or `libfuse3` installed on the host.

### Privacy and code signing

- `PRIVACY.md` documents outbound traffic (update checks, optional dep installs from `nodejs.org`, `dl.google.com`, `github.com`). No telemetry. No analytics. No project-operated server.
- ~~Code signing via [SignPath Foundation](https://signpath.org)'s free OSS program — application is in review. Once approved, the next release will be the first signed release. Until then, integrity is verifiable via the `SHA256SUMS` file shipped with each release.~~ *(Retracted 2026-05-07: SignPath Foundation declined the application — see docs/RELEASING.md "Future signer setup".)*

## [0.1.3] - 2026-04-27 [YANKED]

**Withdrawn.** Setup.exe installed and the app launched, but the network scan (full + quick) and device discovery hung on every click — chip frozen at 0/N, cancel button non-functional, only a page refresh reset the UI. Root cause was bare `'adb'` PATH lookup combined with a missing `catch` block in the scanner's main try. See [0.1.4] above for the full root-cause writeup and fix. The GitHub Release page was deleted. Tag retained for archaeology.

## [0.1.2] - 2026-04-27 [YANKED]

**First actually-installable release.** v0.1.0 (initial tag) and v0.1.1 (VCRUNTIME fix + branded icons) both shipped with broken installers — v0.1.0 crashed on a clean Win11 install with `VCRUNTIME140.dll was not found`, and v0.1.1 fixed that crash but exposed a separate gap where the post-install app launch silent-failed because the bundled Node bootstrap binary was missing from the installer payload. Both have been withdrawn from the Releases page; this is the first version that actually installs and runs end-to-end on a clean machine. See § Install-blocker fixes below for the full chain.

### Install-blocker fixes (the v0.1.0 → v0.1.2 journey)

- **v0.1.1 fix → still in v0.1.2:** the Rust launcher and tray binaries now statically link the MSVC C runtime (`-C target-feature=+crt-static`), so they have no runtime DLL dependency on the Visual C++ Redistributable. v0.1.0 crashed with `VCRUNTIME140.dll was not found` on any Windows install missing VCRedist (true of fresh Win11). Verified with `dumpbin /dependents`: only Windows-native DLLs remain.
- **v0.1.2 fix:** `Setup.exe` now actually launches the installed app. v0.1.1 fixed the VCRUNTIME crash but the launcher then silent-failed at first run because no Node binary could be found at `<install>/current/seed/node/`. Process lifetime was under 200 ms — invisible in Task Manager. The SP3 spec called for shipping a bootstrap Node binary at that path, but the script that populates `seed/` was deferred during P6 packaging and never landed. New `scripts/fetch-node.mjs` downloads + SHA256-verifies Node v24.15.0 LTS from `nodejs.org/dist/`, stages the binary into `seed/node/`, and is invoked from `release.yml` before `stage-publish.mjs` on both Windows and Linux jobs.
- **v0.1.1 fix → still in v0.1.2:** branded app icon now appears in Explorer, taskbar, Start Menu, Add/Remove Programs, and the Setup.exe installer itself. Setup.exe gets it via `vpk pack --icon`; launcher and tray binaries embed it via `winresource`-driven `build.rs` files.
- **v0.1.1 change → still in v0.1.2:** the broken Velopack `--msiDeploymentTool` MSI artifact was withdrawn from the release pipeline. It was an SCCM/Intune deployment-tool harness, not a user-clickable installer. Setup.exe (per-user, wizardful) and Portable.zip remain the supported Windows install paths. A real user-facing WiX MSI is logged as a future enhancement.
- **v0.1.2 change:** Linux AppImage is now truly portable — `chmod +x` and run on any Linux from the last 18 years. Two changes land together: (i) the Rust launcher is built for `x86_64-unknown-linux-musl`, so the binary itself has zero glibc dependency (`ldd` on the shipped ELF reports `not a dynamic executable`); (ii) the AppImage runtime stub is swapped post-`vpk pack` with the upstream static-fuse runtime from [AppImage/type2-runtime](https://github.com/AppImage/type2-runtime), so the .AppImage no longer needs `libfuse2` (or `libfuse3`) installed on the host. Net minimum-glibc is still 2.31+ (set by the bundled Node 24), but the launcher itself runs on anything including musl-libc distros like Alpine.

### Installation

- **Windows installer (`Setup.exe`)** — installs per-user under `%LocalAppData%`, no admin required. Best for most users. Velopack-managed auto-updates from the in-app **Settings** panel or the header **Update Available** button.
- **Linux AppImage** — single executable; `chmod +x` and run, on any glibc 2.31+ or musl-libc distro. Velopack-managed auto-updates.
- **Windows portable ZIP** — unzip and run; no install required, no auto-updates. Air-gapped friendly.
- Stable and beta release channels, switchable in Settings without reinstall.
- Manual install path still works: clone the repo, `npm install`, `npm start`.

### Service mode

- Optional Windows service (managed by [Servy](https://github.com/aelassas/servy)) so `ws-scrcpy-web` runs at login or boot. Pick from the first-run welcome modal or Settings → Service.
- Optional Linux systemd unit. User scope (no sudo) writes to `~/.config/systemd/user/`; system scope (requires sudo) writes to `/etc/systemd/system/`. Welcome modal asks per-platform; `loginctl enable-linger` keeps user-scope services alive after logout.
- A small system-tray icon on Windows shows a single confirm-and-exit dialog. (Linux skips the tray entirely; use the web UI Stop Server button.)

### Streaming features

- **Multi-codec video** (H.264, H.265, AV1) and **multi-codec audio** (Opus, AAC, FLAC, raw PCM), all decoded via WebCodecs in the browser. No WASM fallbacks.
- **Audio capture** is SDK-aware with three sources (output / playback / mic), per-device persisted preferences, and graceful gating for older Android. Playback mode keeps device audio audible during capture (Android 13+).
- **D-pad / Touch input modes** with a toolbar toggle for leanback TV apps. UHID keyboard and mouse with hardware-level input via USB HID. Scroll wheel and Shift+scroll forwarding tuned for high-latency streams.
- **Programmatic stream API**: load `ws-scrcpy.umd.js` or `ws-scrcpy.esm.js` and call `WsScrcpy.startStream(container, deviceId, options)` to embed a stream into any DOM element. Bundled TypeScript types. Thin `embed.html?device=<udid>` shim for iframe consumers.

### Device discovery

- **Network scan** combining mDNS (modern devices) with a TCP-port-5555 sweep (older devices that do not advertise). Auto-detects gateway subnet; accepts additional subnets as CIDR, bare IP, or IP range. mDNS and TCP hits dedupe automatically.
- **Quick Scan** button on the home page for fast mDNS-only discovery.
- **Device labels** persist across sessions, keyed by both serial and MAC, so devices keep their names whether they show up via mDNS or TCP.
- **Sleep / wake toggle** on each device card with server-polled state, kept in sync over WebSocket so buttons stay accurate when the device sleeps via timer or remote.

### UI

- **First-run welcome modal** that shows the chosen port (with auto-shift if 8000 is busy) and the service-install prompt.
- **Settings panel** (gear icon, top-right) for web port, auto-update preferences, channel selection, GitHub owner override, and service install/uninstall. Dev-mode banner when running from source.
- **Dark / light theme toggle** persisted in localStorage.
- File browser with breadcrumbs, sortable columns, drag-and-drop upload, download with progress, bulk delete.
- Remote ADB shell terminal with xterm.js.
- Browser tab title is now static ("Android Power Tools") on every page.

### Self-contained dependencies

- Bundled Node.js 24.15.0 LTS, ADB platform-tools, and `scrcpy-server` v3.3.4. The app downloads ADB and `scrcpy-server` on first run if missing, with SHA256 verification. Node ships in the installer payload itself (the v0.1.2 fix above) so first-run works offline.
- Native `node-pty` prebuilds for Windows (x64, arm64) and Linux glibc (x64, arm64), built weekly via GitHub Actions matrix. Falls back to source-compile on unsupported targets.
- **In-app dependency updater** in the Settings panel: check and update Node.js, ADB, and `scrcpy-server` from the home page with one click.

### Privacy and code signing

- `PRIVACY.md` documents outbound traffic (update checks, optional dep installs from `nodejs.org`, `dl.google.com`, `github.com`). No telemetry. No analytics. No project-operated server.
- ~~Code signing via [SignPath Foundation](https://signpath.org)'s free OSS program — application is in review. Once approved, the next release will be the first signed release. Until then, integrity is verifiable via the `SHA256SUMS` file shipped with each release.~~ *(Retracted 2026-05-07: SignPath Foundation declined the application — see docs/RELEASING.md "Future signer setup".)*

## [0.1.1] - 2026-04-27 [YANKED]

### Fixed

- **Setup.exe now installs successfully on clean Windows boxes.** v0.1.0 failed with `VCRUNTIME140.dll was not found` → `application install hook failed` on any machine missing the Visual C++ Redistributable (true of a fresh Win11 install). The Rust launcher and tray binaries now statically link the MSVC C runtime (`-C target-feature=+crt-static`), so they have no runtime DLL dependency on VCRedist. Verified with `dumpbin /dependents`: only Windows-native DLLs remain. *(Setup.exe install completes; app launch is still broken in v0.1.1 — see v0.1.2.)*
- Internal: `libcDetect.test.ts` mock typing widened from `string` to `fs.PathLike`, and `detectInstallScope` now uses `path.win32.dirname` for execPath splitting on POSIX CI hosts. CI-only fixes; no runtime behavior change.

### Changed

- **Branded app icon** now appears in Explorer, taskbar, Start Menu, Add/Remove Programs, and the Setup.exe installer itself. Previously all three displayed the default Rust toolchain / Velopack generic icon. Setup.exe gets it via `vpk pack --icon`; the launcher and tray binaries embed it via new `build.rs` files using the `winresource` crate.

### Removed

- **Windows MSI artifact withdrawn.** The MSI we shipped in v0.1.0 was Velopack's `--msiDeploymentTool` output — designed for SCCM / Intune mass deployment, not user-clickable (it silently registered as a "Deployment Tool" in Add/Remove Programs without installing the actual app). Setup.exe (per-user, wizardful) and Portable.zip remain the supported Windows install paths. A real user-facing WiX MSI is logged as a future enhancement.

## [0.1.0] - 2026-04-27 [YANKED]

First public release.

### Installation

- **Windows installer (`Setup.exe`)** — installs per-user under `%LocalAppData%`, no admin required. Best for most users. Velopack-managed auto-updates from the in-app **Settings** panel or the header **Update Available** button.
- **Windows MSI** — installs system-wide under `Program Files` (requires admin). For corporate / SCCM / Group Policy deployment scenarios. Same auto-update behavior as Setup.exe.
- **Linux AppImage** — single executable; `chmod +x` and run. Velopack-managed auto-updates.
- **Windows portable ZIP** — unzip and run; no install required, no auto-updates. Air-gapped friendly.
- Stable and beta release channels, switchable in Settings without reinstall.
- Manual install path still works: clone the repo, `npm install`, `npm start`.

### Service mode

- Optional Windows service (managed by [Servy](https://github.com/aelassas/servy)) so `ws-scrcpy-web` runs at login or boot. Pick from the first-run welcome modal or Settings → Service.
- Optional Linux systemd unit. User scope (no sudo) writes to `~/.config/systemd/user/`; system scope (requires sudo) writes to `/etc/systemd/system/`. Welcome modal asks per-platform; `loginctl enable-linger` keeps user-scope services alive after logout.
- A small system-tray icon on Windows shows a single confirm-and-exit dialog. (Linux skips the tray entirely; use the web UI Stop Server button.)

### Streaming features

- **Multi-codec video** (H.264, H.265, AV1) and **multi-codec audio** (Opus, AAC, FLAC, raw PCM), all decoded via WebCodecs in the browser. No WASM fallbacks.
- **Audio capture** is SDK-aware with three sources (output / playback / mic), per-device persisted preferences, and graceful gating for older Android. Playback mode keeps device audio audible during capture (Android 13+).
- **D-pad / Touch input modes** with a toolbar toggle for leanback TV apps. UHID keyboard and mouse with hardware-level input via USB HID. Scroll wheel and Shift+scroll forwarding tuned for high-latency streams.
- **Programmatic stream API**: load `ws-scrcpy.umd.js` or `ws-scrcpy.esm.js` and call `WsScrcpy.startStream(container, deviceId, options)` to embed a stream into any DOM element. Bundled TypeScript types. Thin `embed.html?device=<udid>` shim for iframe consumers.

### Device discovery

- **Network scan** combining mDNS (modern devices) with a TCP-port-5555 sweep (older devices that do not advertise). Auto-detects gateway subnet; accepts additional subnets as CIDR, bare IP, or IP range. mDNS and TCP hits dedupe automatically.
- **Quick Scan** button on the home page for fast mDNS-only discovery.
- **Device labels** persist across sessions, keyed by both serial and MAC, so devices keep their names whether they show up via mDNS or TCP.
- **Sleep / wake toggle** on each device card with server-polled state, kept in sync over WebSocket so buttons stay accurate when the device sleeps via timer or remote.

### UI

- New **first-run welcome modal** that shows the chosen port (with auto-shift if 8000 is busy) and the service-install prompt.
- **Settings panel** (gear icon, top-right) for web port, auto-update preferences, channel selection, GitHub owner override, and service install/uninstall. Dev-mode banner when running from source.
- **Dark / light theme toggle** persisted in localStorage.
- File browser with breadcrumbs, sortable columns, drag-and-drop upload, download with progress, bulk delete.
- Remote ADB shell terminal with xterm.js.
- Browser tab title is now static ("Android Power Tools") on every page.

### Self-contained dependencies

- Bundled Node.js, ADB platform-tools, and `scrcpy-server` v3.3.4. The app downloads these on first run if missing, with SHA256 verification.
- Native `node-pty` prebuilds for Windows (x64, arm64) and Linux glibc (x64, arm64), built weekly via GitHub Actions matrix. Falls back to source-compile on unsupported targets.
- **In-app dependency updater** in the Settings panel: check and update Node.js, ADB, and `scrcpy-server` from the home page with one click.

### Privacy and code signing

- New `PRIVACY.md` documenting outbound traffic (update checks, optional dep installs from nodejs.org / dl.google.com / github.com). No telemetry. No analytics. No project-operated server.
- ~~Code signing via [SignPath Foundation](https://signpath.org)'s free OSS program — application is in review at v0.1.0 release. Once approved, **v0.1.1** will be the first signed release. Until then, integrity is verifiable via the `SHA256SUMS` file shipped with the release.~~ *(Retracted 2026-05-07: SignPath Foundation declined the application — see docs/RELEASING.md "Future signer setup".)*

### Notes

- See `docs/RELEASING.md` for the release runbook.
- `docs/TECHNICAL_GUIDE.md` covers architecture and module-level details.

## [1.0.0] - 2026-04-17

First public release. Browser-based Android screen mirroring rebuilt from the ground up on vanilla scrcpy v3.x with a modernized Node.js + TypeScript stack.

### Added

**Stream API + embed mode** (this release's headline)
- Public `WsScrcpy.startStream(container, deviceId, options)` library shipped as UMD (`ws-scrcpy.umd.js`) and ES module (`ws-scrcpy.esm.js`) with bundled TypeScript types (`ws-scrcpy.d.ts`)
- `/embed.html?device=<udid>` thin wrapper for iframe consumers; transparent background, auto-connect, full toolbar
- `StreamHandle` with idempotent `stop()`, `isConnected`, `deviceId`
- `onConnect` / `onDisconnect` / `onError` lifecycle callbacks with typed payloads
- Full URL parameter surface (`host`, `port`, `secure`, `pathname`, `codec`, `encoder`, `bitrate`, `maxFps`, `maxSize`, `audio`, `keyboard`)

**Modal system**
- Native HTML `<dialog>` base class (`Modal`) with glassmorphism styling, `@starting-style` transitions, and `addHeaderButton()` helper
- `ConfigureScrcpy`, `ShellModal`, `ConnectModal`, `ListFilesModal` all extend the base class
- Device labels displayed in modal headers

**File browser** (`ListFilesModal`)
- Sticky header, reserved actions column, SVG hover icons that scale with size picker, sortable columns, breadcrumb navigation, bulk selection, drag-and-drop upload, download with progress, client-side filter

**Input**
- UHID keyboard + mouse via USB HID report descriptors (pointer lock)
- D-pad / Touch input mode toggle (D-pad default for TV apps, fire-then-debounce for scroll wheel)
- Scroll wheel with i16fp encoding (`sc_float_to_i16fp`) and latent-stream-tuned normalization
- Clipboard toolbar buttons (GET device→host, SET host→device) — modernized from legacy MoreBox textarea flow

**Codecs**
- Multi-codec video: H.264, H.265 (HEVC), AV1 with smart auto-selection (H.265 preferred, falls back to H.264 for Firefox)
- Multi-codec audio: Opus, AAC, FLAC, raw PCM via WebCodecs `AudioDecoder` + `AudioWorklet`
- HEVC SPS parser with RBSP stripping, AV1 config record parser
- Edge H.265 rendering fix: 8-arg `drawImage` using full coded rect as source (Edge reports display dims ≠ coded dims)

**Device management**
- Connected-devices card grid with live WebSocket updates
- Network scan via `adb mdns services` with one-click connect
- Device labels persisted to `device-labels.json`, keyed by `ro.serialno`
- Per-card sleep/wake toggle with server-side polling (`dumpsys power`, 5s loop, `Promise.all` concurrency)
- Disconnect button for network-connected devices

**Deployment**
- Self-contained folder layout: `dependencies/node/`, `dependencies/adb/`, `start.cmd` / `start.sh` launcher scripts
- In-app updater for Node.js + node-pty (paired), ADB platform-tools, scrcpy-server
- Windows file-locking workaround: rename running `node.exe`, write `.restart` marker, launcher relaunches
- Dark/light theme toggle with localStorage persistence

**Server**
- Tagged logger (`Logger.for('Tag')`) replaces all raw `console.log`; tees to `ws-scrcpy-web.log` with ISO timestamps, 5MB rotation
- `uncaughtException` + `unhandledRejection` handlers log to file before exit
- Crash-safe WebSocket close (readyState guard, 123-byte reason truncation)
- Vanilla scrcpy-server v3.3.4 binary; no Java patching

**API endpoints**
- `GET /api/dependencies/*` — updater status and operations
- `GET /api/devices/labels` / `PUT /api/devices/labels`
- `POST /api/devices/scan` — mDNS discovery
- `POST /api/devices/connect` / `POST /api/devices/disconnect`
- `POST /api/devices/files/*` — file browser operations including delete

**Quality stats overlay**
- Top-left HUD shows resolution, video codec, encoder name, bitrate, FPS counters; font scales with canvas resolution
- Toolbar bar-chart button toggles stats visibility
- Server echoes encoder in session metadata

**Tests**
- Vitest suite for control messages, binary readers/writers, multiplexer, codec configs, device labels
- 87 tests passing across the final release

### Changed

- Dependencies overhaul: Node 24 LTS, TypeScript 6, Biome 2, webpack 5, node-pty 1.1.0, xterm 6.x
- Runtime dependencies reduced to 2 total: `ws`, `node-pty`
- Control message protocol: `ScrollControlMessage` now 20-byte int16 (not 25-byte int32); `TouchControlMessage` payload corrected to 31 bytes
- Default keyboard: ON at stream start
- Default FPS: 15 (tuned for latent network streams)
- Default encoder: auto-selects hardware HEVC (`c2.mtk.hevc.encoder`, Qualcomm or Exynos equivalents)
- Home page centered at max-width 1800px (5 cards on 4K)
- Toolbar icons centered via SVG sizing; vertical spacing increased

### Removed

- iOS support, Chrome DevTools proxy, WASM decoder fallbacks, vendor decoder shims (~6,500 lines deleted)
- `adbkit`, Express, YAML, ESLint, path-browserify (replaced by own implementations)
- `GoogMoreBox` (383 lines) — clipboard flow replaced by toolbar buttons
- `#!action=stream` URL hash routing
- `?embed=true` URL parameter and all `body.embed` CSS rules
- Patched `scrcpy-server.jar` — project now uses unmodified Genymobile binaries

### Fixed

- Edge WebCodecs H.265 displayWidth/codedWidth mismatch causing blurry or clipped frames
- Firefox `VideoDecoder.isConfigSupported` falsely rejecting `avc1.42E01E` — H.264 now skips the check
- Mouse click freeze after stream-quality refresh (race: old demuxer's async `onclose` fired after `isRefreshing` reset)
- Stale device cards persisting across disconnects (ControlCenter + client-side `updateDescriptor` both now remove disconnected devices)
- Scan Network missed plain `_adb._tcp` services (filter was restricted to `_adb-tls-connect`)
- `RemoteShell` crash from `ws.send()` on closed socket (readyState guard)
- `AdbUtils.ts` and `RemoteShell.ts` cross-platform fixes (hardcoded `'adb'` → `Config.adbPath`, `env.PWD` → `process.cwd()`)

### Security

- WebSocket close reason truncated to 123-byte spec limit with try/catch — offline devices no longer crash the Node process
