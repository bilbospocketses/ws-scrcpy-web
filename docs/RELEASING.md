# Releasing ws-scrcpy-web

This is the operational runbook for cutting a release. Every step is a concrete command. If a step is unclear, fix this doc rather than guess.

## Cutting a stable release

1. **Pick the version.** Stable releases use plain semver: `vX.Y.Z` (no suffix).
2. **Update the working tree.** From a clean `main`:
   ```bash
   git checkout main
   git pull --ff-only
   ```
3. **Edit `CHANGELOG.md`.** Move pending entries from `[Unreleased]` into a real heading by running:
   ```bash
   node scripts/bump-version.mjs X.Y.Z
   ```
   This bumps `package.json`, `Cargo.toml`, and inserts the dated changelog header. The `[Unreleased]` block stays at the top, empty, ready for the next cycle.
4. **Sanity-check the working tree.**
   ```bash
   node scripts/assert-version-sync.mjs vX.Y.Z
   npx tsc --noEmit          # the build transpiles via swc and does NOT type-check
   npm test
   cargo test --workspace
   npm run build
   node scripts/assert-bump-blob-sync.mjs
   ```

   `tsc --noEmit` is not optional here: since the swc migration, `npm run build`
   strips types without checking them, so a green build says nothing about type
   safety. `assert-bump-blob-sync.mjs` confirms the files `bump-version.mjs` writes
   are all uploaded by the auto-release workflow — the drift that burned
   `v0.1.30-beta.74`. Both also run in CI; running them here just fails faster.
5. **Preview the release notes.**
   ```bash
   node scripts/extract-changelog.mjs vX.Y.Z
   ```
   Confirm the captured section reads correctly. While releases remain unsigned, also try `--unsigned` to preview the warning block CI will inject.
6. **Land the bump via a PR — the tag is created for you.** `main` is protected (PR + passing checks on a branch up to date with `main` + signed commit required; CI itself runs on the PR only, not again on the merge), so you can **not** `git push origin main`, and you do **not** tag by hand. The `auto-release.yml` pipeline (fires on every push to `main`) does the tagging. Two ways in:

   **(a) Label-driven (preferred).** Put a `release:beta` or `release:stable` label on the feature PR before it merges. On merge, the `Auto Release` workflow computes the next version, opens an **API-signed** bump PR (web-flow-signed so it satisfies `required_signatures`), and auto-merges it; that bump-commit merge then triggers the tag push. Nothing manual after labeling.

   **(b) Manual bump PR.** Otherwise open the bump PR yourself. The commit subject **must** start with `chore: bump to v` — `Auto Release` keys off it (mode 2):
   ```bash
   git checkout -b chore/bump-vX.Y.Z
   git add package.json Cargo.toml CHANGELOG.md   # files already edited in step 3
   git commit -m "chore: bump to vX.Y.Z"
   git push -u origin chore/bump-vX.Y.Z
   gh pr create --title "chore: bump to vX.Y.Z" --body "release vX.Y.Z"
   gh pr merge --squash --delete-branch --auto
   ```
   On merge, `Auto Release` detects the bump commit and pushes the `vX.Y.Z` tag itself, which triggers `release.yml`. **Never** run `git tag` / `git push origin vX.Y.Z` by hand — the release bot owns tagging.
7. **Watch CI.** The tag push triggers `.github/workflows/release.yml`. Both Windows and Linux jobs run in parallel; the `publish` job uploads artifacts (MSI, portable ZIP, AppImage, nupkg, releases.stable.json, SHA256SUMS) and creates a GitHub Release with auto-generated notes. (When a code-signing path is wired in, signed artifacts and detached signatures will be published alongside.)
   ```bash
   gh run watch
   ```
   The same tag push also triggers `.github/workflows/docker-publish.yml` — a separate workflow, so a Docker failure never blocks the installer release or vice versa. It builds the image, runs the Docker Scout gate (a fixable critical/high CVE fails the publish), and pushes the same tag set to both coordinates, `bilbospocketses/ws-scrcpy-web` and `ghcr.io/bilbospocketses/ws-scrcpy-web` (the deprecated `jchapz30/ws-scrcpy-web` stopped after 2026-12-09): the immutable `:X.Y.Z[-beta.N]` tag plus `:beta` for a beta, or `:stable` + `:latest` for a stable. Watch it with `gh run list --workflow docker-publish.yml`.
8. **Verify the release** on the GitHub Releases page. Smoke-test downloads on a clean machine if possible.
9. **Verify the image.** The channel tag must point at the tag you just cut:
   ```bash
   docker manifest inspect bilbospocketses/ws-scrcpy-web:X.Y.Z-beta.N | head -5   # exists
   docker pull bilbospocketses/ws-scrcpy-web:beta                                  # or :latest for a stable
   docker image inspect bilbospocketses/ws-scrcpy-web:beta --format '{{json .RepoDigests}}'
   docker buildx imagetools inspect ghcr.io/bilbospocketses/ws-scrcpy-web:beta --format '{{.Manifest.Digest}}'   # must equal the Hub digest
   ```
   The pulled `:beta` digest must equal the immutable tag's. Smoke row 20.8 (`container-publish.spec.ts`, CI only) asserts exactly this on every PR against the live Hub; a mismatch after a release means the publish workflow pushed one tag and not the other.

## Cutting a beta release

Same flow as stable (PR-based, auto-tagged), but the version carries a `-beta.N` suffix.

The fastest path is the **`release:beta` label** (step 6a): label the feature PR, merge it, and `Auto Release` cuts the next `-beta.N` for you. To cut a specific beta by hand, open a bump PR whose commit subject is `chore: bump to vX.Y.Z-beta.N` (step 6b); `Auto Release` tags it on merge:

```bash
git checkout -b chore/bump-vX.Y.Z-beta.N
node scripts/bump-version.mjs X.Y.Z-beta.N
git add package.json Cargo.toml CHANGELOG.md
git commit -m "chore: bump to vX.Y.Z-beta.N"
git push -u origin chore/bump-vX.Y.Z-beta.N
gh pr create --title "chore: bump to vX.Y.Z-beta.N" --body "release vX.Y.Z-beta.N"
gh pr merge --squash --delete-branch --auto
# Auto Release pushes the tag on merge — do NOT tag by hand.
```

The release workflow detects `*-beta*` in the tag name, sets `channel=beta`, and uses a separate Velopack feed file (`releases.beta.json`), so a stable install never sees a beta. The beta channel is a superset of stable: a beta install's update check reads both feeds and is offered whichever release has the higher version, so a stable release newer than every beta reaches beta installs too (`src/server/UpdateService.ts`, `feedChannels`). The install stays on the beta channel and keeps getting betas after that. That needs the channel stored: a version with no stored channel defaults to its own (beta for a `-beta.N` build, stable otherwise), and only a change on the Updates radio stores one, so before applying an update whose version would default to a different channel the app stores the current one (`keepChannelAcrossApply`).

After a stable `X.Y.Z` has shipped, never ship another `X.Y.Z-beta.N`: the stable release outranks every beta with its core, so beta installs would never be offered it. The next beta is `X.Y.(Z+1)-beta.1` or higher (the `release:beta` label bump already does this; a hand bump must too).

**Note (post-v0.1.23):** `softprops/action-gh-release` is NOT invoked with `prerelease: true`. Channel separation is handled by the per-channel feed file alone. When the in-app updater still used Velopack's `GithubSource`, a prerelease flag hid the build: that source drops prereleases from the 10 newest releases it reads. Since the 2026-10-04 feed fix the app finds the selected channel's newest release itself (`src/server/updateFeedResolver.ts`, paging the releases API) and hands Velopack that release's download folder, and the resolver skips every release marked prerelease, as it skips drafts.

**Never add `prerelease: true` back.** The resolver treats a prerelease as a retracted release and never offers it, so flagging betas would hide every beta from beta-channel installs. The flag is reserved for the rollback procedure below, which relies on exactly that skip.

Beta users opt in by setting `channel=beta` in Settings → Updates (stored in the app's database, `app_settings`, together with a `channelPinned` row; a beta build is on beta already unless `stable` was saved on the Updates tab, because on a beta build a database `stable` without the pin is ignored, and so is a `config.json` `stable` when the database holds no channel; a `config.json` `beta` still counts); they receive betas and stable releases.

**Note on no-op companion releases:** earlier in the v0.1.23-beta.{1..18} chain, every fix beta was paired with a no-op target beta (e.g., beta.13 fix + beta.14 no-op) so we could test the in-app updater itself. Once the updater stabilized at beta.23, that practice was retired — fix betas now ship solo, and the upgrade path is tested by installing any earlier kept beta and updating to the new one (the smoke doc's Module 6 names the current "update from" build).

## Rollback procedure

**Never delete a release** -- existing installs may have already pulled it. Instead, fix-forward:

1. **Mark the bad release as a pre-release.** The in-app update check skips prereleases (`src/server/updateFeedResolver.ts`), so from the next check no install is offered it; the channel falls back to its highest-versioned release that is not marked. Installs that already took it stay on it until the fix-forward release in step 2 ships, because Velopack never offers a lower version. It also drops off the default Releases banner:
   ```bash
   gh release edit vX.Y.Z --prerelease
   ```
2. **Cut a fix-forward release.** Bump to vX.Y.(Z+1), apply the fix, and push the tag. CI publishes a new release; the auto-update flow will pick it up on the next check.
3. (Optional) Edit the bad release's body on GitHub to add a "do not use, see vX.Y.(Z+1)" notice.

Reasoning: Velopack feed entries are append-only; deleting an entry breaks any client that already saw it.

**The container image follows the same rule.** Never delete a published tag: the immutable `:X.Y.Z` stays where it is, and the fix-forward release moves the channel tag (`:beta`, or `:stable` + `:latest`) to the new version — that is the whole rollback for Docker users, since they pull the channel. If the bad image must not be pulled by name either, retag rather than delete: push the fix-forward image under the bad version's tag as well (`docker buildx imagetools create -t bilbospocketses/ws-scrcpy-web:X.Y.Z -t ghcr.io/bilbospocketses/ws-scrcpy-web:X.Y.Z bilbospocketses/ws-scrcpy-web:X.Y.(Z+1)`), which keeps every existing reference resolvable.

## Future signer setup (placeholder)

Release artifacts are currently unsigned. SignPath Foundation declined the OSS application on 2026-05-07. Code-signing is under evaluation; when a signer is selected, this section will document:

- The CI secret(s) and repository variable(s) needed to enable the signed-mode branch in `.github/workflows/release.yml`.
- The first signed release version + cut procedure.
- Verification steps (Windows: Properties → Digital Signatures; Linux: GPG `--verify` of the detached signature, if applicable).

Until then, the `prepare` job in `release.yml` always resolves `signing_mode=unsigned` (gated on a generic `SIGNING_API_TOKEN` secret that doesn't exist yet) and the dormant signer steps in `build-windows` / `build-linux` are commented out as scaffolding. The `--unsigned` warning block is auto-prepended to release notes by `scripts/extract-changelog.mjs`.

## Manual update-flow test (Windows)

Before a release, update a real install to a build of the commit you are about to ship, over a local feed, to catch packaging problems CI cannot see. This is the recipe that worked on 2026-10-08, on four Windows upgrade-path test installs. It is not a CI gate: it needs a real install, a real browser and someone watching.

Run it on a test machine or guest, **not** on a machine whose real install you care about: the MSI is per-machine, so it installs over whatever is there, and the update replaces it.

**1. Install the build to update FROM.** Use an earlier release's MSI from GitHub Releases (smoke-test.md's pre-flight names the current "update from" build), in the mode you want to test, local or service. The build you make below must have a higher version than this one.

**2. Build the target in a detached worktree outside the repo.** Never in your main working tree: the version bump below rewrites `package.json`, `Cargo.toml`, `Cargo.lock` and `CHANGELOG.md`, and none of that may reach a commit. The steps mirror the `build-windows` job in `.github/workflows/release.yml`; check them against it before you run them, because that job is the source of truth.

```pwsh
$repo    = 'C:\path\to\ws-scrcpy-web'      # your clone
$wt      = 'C:\wsw-update-test\build'       # outside the repo; deleted at the end
$feed    = 'C:\wsw-update-test\feed'        # the local feed folder
$ver     = '0.5.1-beta.2'                   # higher than the installed build
$channel = 'beta'                           # the channel the installed FROM build reads (step 3)

git -C $repo worktree add --detach $wt <commit>
node "$wt\scripts\bump-version.mjs" $ver
node "$wt\scripts\vpk-path.mjs"
npm --prefix $wt ci --omit=dev
npm --prefix $wt run build
cargo build --release --workspace --manifest-path "$wt\Cargo.toml" --config "$wt\.cargo\config.toml"
node "$wt\scripts\fetch-servy.mjs"
node "$wt\scripts\fetch-node.mjs"
node "$wt\scripts\stage-publish.mjs"
$vpk = node "$wt\scripts\vpk-path.mjs"
& $vpk pack --packId WsScrcpyWeb --packVersion $ver --packDir "$wt\publish" `
    --mainExe ws-scrcpy-web-launcher.exe --packTitle "ws-scrcpy-web" `
    --packAuthors "ws-scrcpy-web contributors" --channel $channel `
    --icon "$wt\assets\tray-icon.ico" --msi --instLocation PerMachine -o $feed
```

What each part guards against:

- **`--config "$wt\.cargo\config.toml"`.** Cargo finds `.cargo/config.toml` from the directory you run it in, not from `--manifest-path`, so without it the exes are built without `+crt-static` and need the Visual C++ runtime, which a clean Windows install does not have.
- **`fetch-node.mjs`.** It stages the bundled Node runtime the first run starts from. A package without it is not the package users get.
- **`--channel`.** Pack with the channel the installed **FROM** build reads, not the one the new version would get. With `VELOPACK_FEED_URL` set, the app skips its release lookup and the beta-reads-stable-too rule (`feedChannels` in `src/server/UpdateService.ts` applies only WITHOUT the override), and Velopack reads exactly one file from the feed: `releases.<channel>.json` for the FROM install's configured channel, the one Settings → Updates shows. That channel follows the installed build's own version unless it was pinned by saving it there. So a `0.5.1-beta.x` install (channel `beta`) updating to a local `0.5.1` packed `--channel stable` finds no update. To test beta → stable, either choose `stable` on the FROM install's Updates tab and save first, or pack the stable version `--channel beta`. (`release.yml` packs by the new version's own channel because, without the override, a beta install reads both feeds.)
- **`--instLocation PerMachine`.** This is what ships. `Either` is not.
- **The MSI this writes into `$feed` is not used, and must not be installed.** The update reads only the `.nupkg` and `releases.<channel>.json`. `release.yml` also patches the MSI afterwards so it installs to `C:\Program Files\WsScrcpyWeb` (`scripts/msi-default-programfiles.ps1`, its "Default MSI install dir to Program Files" step), and this recipe skips that step, so this MSI would install to the drive root. To install a build you made yourself as the FROM build, run `./scripts/msi-default-programfiles.ps1 -Msi <msi>` on it first.

Every script in that block locates the repo from its own path, and `npm --prefix` runs the npm scripts in the worktree, so nothing needs `cd` or `Push-Location`.

**3. Point the install at the feed as a plain local path.** `VELOPACK_FEED_URL` is handed to Velopack as it is (`overrideFeed` in `UpdateService.ts`). Velopack reads a local path with its file source and sends any URL to its HTTP downloader (`node_modules/velopack/lib/index.d.ts`, `UpdateSource`), so give it `C:\wsw-update-test\feed`, never `file:///C:/...`.

- **Local mode:** `[Environment]::SetEnvironmentVariable('VELOPACK_FEED_URL', $feed, 'User')`, then exit the app from the tray and start it again from the Start menu, so the new launcher inherits the variable.
- **Service mode:** the same at **`'Machine'`** scope, from an elevated shell, then restart the computer. The service gets its environment from the service manager, not from your shell, so a variable set only in your session never reaches it.

**4. Update.** Settings → Updates (check that the channel shown is the one you packed with) → check for updates offers `$ver`; apply it. After the restart the Settings footer reads `v$ver`. Then read `launcher.log` for the post-update rows in smoke-test.md (6.8 local, 6.10 service): one tray, the hand-off marker consumed, the operation-server helper refreshed with no error.

**5. Clean up.** Remove the variable (`[Environment]::SetEnvironmentVariable('VELOPACK_FEED_URL', $null, 'User')`, or `'Machine'`) and the worktree (`git -C $repo worktree remove --force $wt`), and delete the feed folder.

Until 0.5.1 this was `scripts/test-update-flow.ps1`. It was removed rather than fixed: it bumped the version in the main working tree, skipped the bundled Node runtime, packed `--channel stable --instLocation Either`, and served the feed as a `file:///` URL, which Velopack 1.2.161 hands to its HTTP downloader. A script that installs over the machine's real install cannot be checked without running that install, and an unchecked one is how the old one went stale.

## See also

- `docs/TECHNICAL_GUIDE.md` §26 -- the container image: what ships, the volume contract, the process model, verification.
- `docs/specs/2026-06-09-sp4-docker-image-design.md` -- the Docker image design and its amendments (§16).
- `docs/specs/2026-04-26-sp3-velopack-installer.md` -- design rationale for the packaging stack.
- `docs/plans/2026-04-26-sp3-velopack-installer.md` -- the SP3 phasing plan.
- `docs/plans/sp3-p6-contracts.md` -- the agent contracts that produced this runbook.
- `PRIVACY.md` -- what the app does and doesn't send over the network.
