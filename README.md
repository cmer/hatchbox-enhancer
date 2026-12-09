# Hatchbox Enhancer

A browser extension ([Chrome Web Store](https://chromewebstore.google.com/detail/bpiiminbibelibmggcbbioiifdooidkc)) and userscript that reorganizes the [Hatchbox](https://hatchbox.io/apps) apps list:

- **Environments nested under production.** `acme-api-staging` sits under `acme-api` (or `acme-api-production`), so each project is one block.
- **Your own groups.** Create groups, rename them, reorder them, collapse them.
- **Prefix rules.** Give a group one or more prefixes (e.g. `acme-`) and matching apps, including ones you create later, land there automatically.
- **Drag and drop.** Drag projects to reorder them or move them between groups. Drag group headers to reorder groups. The ⋯ menu on each row does the same without dragging.
- **Status roll-up.** Group headers show failing and deploying apps, so collapsed groups still tell you when something is wrong. Other environments start folded under production (your choice per project is remembered); a folded `+ staging` turns red when that app is failing.
- **Syncs across machines** through your browser account (extension), plus JSON import/export.
- Works in light and dark mode. **Original view** switches back to the stock Hatchbox list at any time.

It only rearranges the rows Hatchbox already renders. Links, deploy buttons and everything else stay Hatchbox's own.

![Apps grouped by client, with staging and QA nested under production](store/screenshots/1-grouped-light.png)

<table>
  <tr>
    <td width="50%"><img src="store/screenshots/2-grouped-dark.png" alt="The same view in dark mode"><br><sub>Dark mode</sub></td>
    <td width="50%"><img src="store/screenshots/4-move-to-group.png" alt="The row menu with Move to group"><br><sub>Move a project to another group from its ⋯ menu</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="store/screenshots/3-settings-groups.png" alt="Settings dialog with groups and prefix rules"><br><sub>Groups and prefix rules</sub></td>
    <td width="50%"><img src="store/screenshots/5-sync-dark.png" alt="Settings dialog, Sync tab"><br><sub>Sync across machines</sub></td>
  </tr>
</table>

<sub>Screenshots use made-up app names.</sub>

## Install

### Browser extension (recommended)

**The easiest way to install is from the [Chrome Web Store](https://chromewebstore.google.com/detail/bpiiminbibelibmggcbbioiifdooidkc).** It updates automatically and syncs your setup through your browser account. Works in Chrome, Edge, Brave, Arc and other Chromium browsers.

- **From the Chrome Web Store:** [install Hatchbox Enhancer](https://chromewebstore.google.com/detail/bpiiminbibelibmggcbbioiifdooidkc).
- **Manually:** download `hatchbox-enhancer-<version>.zip` from the [latest release](https://github.com/cmer/hatchbox-enhancer/releases/latest), unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the unzipped folder. Manual installs don't update themselves.
- **From source:** clone this repo, run `npm run build`, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick `dist/extension`.

The only permissions it asks for are `storage` and access to `hatchbox.io`.

### Userscript

For Tampermonkey or Violentmonkey users. **[Install the userscript](https://github.com/cmer/hatchbox-enhancer/releases/latest/download/hatchbox-enhancer.user.js)** and your userscript manager offers to add it. It updates automatically when a new release is published. It can sync across machines through a private GitHub Gist (see below).

## How apps are paired

The environment comes from the end of the app name, or from the app's cluster when the name has no suffix:

| Suffix | Environment |
| --- | --- |
| `-production`, `-prod` | production (the parent row) |
| `-staging`, `-stage`, `-stg` | staging |
| `-uat`, `-qa`, `-test`, `-demo`, `-preview`, `-dev`, `-development`, `-sandbox` | shown as their own environment |
| no suffix | the environment of the app's cluster, as shown on Hatchbox (production if the cluster has none) |

Everything before the suffix is the **project**. Groups, prefix rules and ordering all apply to projects, so a project's environments always move together. A project with no production app uses its staging (or other) app as the top row, labeled with its environment.

## Where a project lands

1. A **manual move** (drag, or ⋯ → Move to group) always wins.
2. Otherwise, the group with the **longest matching prefix**. A prefix like `acme-` matches `acme-api` and `acme-web`. `acme` also matches the project `acme` itself.
3. Otherwise, **Ungrouped**.

To undo a manual move, use ⋯ → *Follow prefix rules*.

## Sync

### Extension: browser account

The extension stores your setup in `chrome.storage.sync`, so it follows your browser account to every machine where the extension is installed. The browser has to be signed in, with **Extensions** included in what it syncs. Whether you're in Original view is stored per machine.

Browser sync gives each extension about 100 KB, which is plenty: large lists are split into chunks automatically. If a save to sync ever fails, the change is kept on that machine and a red cloud button explains what happened.

### Userscript: GitHub Gist

1. Create a [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new). Under **Account permissions**, set **Gists** to **Read and write**. No repository access is needed.
2. On the Hatchbox apps page, click the cloud button and paste the token.
3. The script creates a private gist named `hatchbox-enhancer.json`. On your other machines, paste a token the same way and the script finds that gist and loads it.

After that, changes push about a second and a half after you make them. The script pulls when the page loads and when you come back to the tab. If two machines both changed things, the most recent save wins. The cloud button's dot shows the state: green when synced, blue while syncing, red on errors.

The token is stored only in your userscript manager's storage and is only sent to `api.github.com`. It is never written to the gist or to exports.

### Between browsers

Extension sync stays within one browser family, and the extension and the userscript don't share settings. To move a setup across, or to share one with a teammate, use **Settings (gear icon) → Import / Export**.

## Development

```sh
npm run build     # dist/extension/ and hatchbox-enhancer.user.js
npm run package   # also dist/hatchbox-enhancer-<version>.zip for the Web Store
npm run icons     # regenerate extension/icons/
```

There are no dependencies. Layout:

- `store/screenshots/`: Web Store listing screenshots (1280×800).
- `src/core.js`: the organizer itself (reads the page, renders groups, menus, drag and drop, settings dialog).
- `src/platform-extension.js`: storage via `chrome.storage.sync`, with chunking and a local fallback.
- `src/platform-userscript.js`: storage via `GM_getValue`/`GM_setValue` (falling back to `localStorage`), plus GitHub Gist sync.
- `scripts/build.mjs`: wraps the core with each platform and writes both outputs.

`hatchbox-enhancer.user.js` is generated and committed. Users install and update it from the latest GitHub release, not from `main`, so unreleased changes never reach them. Edit `src/`, then rebuild. The version comes from `package.json`.

The userscript build falls back to `localStorage` when the `GM_*` APIs are missing, so you can paste it into the DevTools console on `/apps` to try a change quickly.

## Releasing

Changes go in [`CHANGELOG.md`](CHANGELOG.md) under **Unreleased**. Then:

```sh
npm run release -- patch      # or minor, major, or an exact x.y.z; add --dry-run to preview
```

This bumps the version in `package.json` and the manifest, moves the Unreleased notes under the new version, builds `dist/hatchbox-enhancer-<version>.zip`, commits, tags `v<version>`, pushes, creates a GitHub release with the zip and userscript attached, then uploads the zip to the Chrome Web Store and submits it for review. In Claude Code, `/release` also writes the changelog entries from the commits since the last tag.

Userscript users update from the latest GitHub release. The store takes the `.zip` (it signs the extension itself), requires each version to be higher than the last, and reviews every submission before it goes live.

To upload by hand instead, pass `--skip-store` and use the [Developer Dashboard](https://chrome.google.com/webstore/devconsole): **Package → Upload new package**, then **Submit for review**. To retry only the store step for an existing build: `npm run store -- dist/hatchbox-enhancer-<version>.zip`.

### Chrome Web Store API

The store step uses the [Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api) (v2) and reads these variables from the environment or from a gitignored `.env` file at the repo root (`.worktreeinclude` copies it into new worktrees). The release script stops before changing anything if one is missing, unless you pass `--skip-store`.

| Variable | Where it comes from |
|---|---|
| `CWS_PUBLISHER_ID` | Developer Dashboard → **Publisher → Settings** |
| `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` | Google Cloud OAuth client (below) |
| `CWS_REFRESH_TOKEN` | OAuth Playground (below) |
| `CWS_EXTENSION_ID` | Optional. Defaults to `bpiiminbibelibmggcbbioiifdooidkc` |

One-time setup:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Chrome Web Store API**.
2. Configure the **OAuth consent screen** as **External** and add your Google account under **Test users**.
3. Under **Credentials → Create credentials → OAuth client ID**, pick **Web application** and add `https://developers.google.com/oauthplayground` as an authorized redirect URI. Note the client ID and secret.
4. In the [OAuth Playground](https://developers.google.com/oauthplayground), open the settings gear, tick **Use your own OAuth credentials** and enter them. Under **Input your own scopes**, enter `https://www.googleapis.com/auth/chromewebstore`, click **Authorize APIs**, sign in with the account that owns the extension, then **Exchange authorization code for tokens**. Copy the refresh token.

The Google account needs 2-step verification to publish updates.

Listing notes: the single purpose is "reorganize the Hatchbox apps list". `storage` saves the user's groups and ordering. Host access to `hatchbox.io` is needed to rearrange that page. No data is collected or sent anywhere.

## License

[MIT](LICENSE)
