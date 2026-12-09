---
name: release
description: Cut a new release of Hatchbox Enhancer — update CHANGELOG.md from the commits since the last tag, bump the version, build the Chrome Web Store zip and the userscript, tag, push, create the GitHub release, and submit to the Chrome Web Store. Use when the user asks to release, publish, ship, or bump the version.
---

# Release Hatchbox Enhancer

`scripts/release.mjs` (also `npm run release -- <bump>`) does the mechanical part: preflight checks, version bump in `package.json` and `extension/manifest.json`, moving the changelog's Unreleased notes under the new version, building, committing `Release vX.Y.Z`, tagging `vX.Y.Z`, pushing, creating a GitHub release with the zip and the userscript attached, then uploading the zip to the Chrome Web Store and submitting it for review (`scripts/cws-publish.mjs`). Your job is the changelog and the version choice.

Invoking this skill is the user's go-ahead to commit, tag, push, create the GitHub release and submit to the Chrome Web Store.

## Steps

1. **Preflight.** Run `git status --porcelain` and `git log origin/main..HEAD --oneline`. If there are uncommitted changes, ask whether to commit them as part of the release or stop. The script refuses a dirty tree, and it only runs on `main`: if `main` is checked out in another worktree, run the release there (`git worktree list`) after checking that tree is clean and pulling.

   The store step needs `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN` and `CWS_PUBLISHER_ID` in the environment or in the repo's `.env` (setup in README.md, "Chrome Web Store API"). The script refuses to start without them. If `.env` is missing, the values are in 1Password, item "Hatchbox Enhancer – Chrome Web Store API". If they're not set up at all, ask whether to release with `--skip-store` and upload by hand.

2. **Collect changes.** `git describe --tags --abbrev=0` gives the last tag (if none, use all history). Read `git log <last-tag>..HEAD --format='%h %s%n%b'`, and the diff (`git diff <last-tag>..HEAD -- src extension`) when commit messages are vague. If there are no user-facing changes since the last tag, say so and stop.

3. **Write the changelog.** Under `## [Unreleased]` in `CHANGELOG.md`, add entries grouped by `### Added`, `### Changed`, `### Fixed`, `### Removed`. Write for users of the extension, not developers: what they'll notice, in plain sentences. Leave out refactors, build tweaks and README edits unless they change behavior. Keep any entries already under Unreleased. Commit it: `git commit -am "Update changelog"`.

4. **Pick the bump.** Default `patch` for fixes only, `minor` when anything is added or changed, `major` only for breaking changes to saved settings or if the user asks. Use the user's explicit choice if they gave one.

5. **Dry run, then release.**
   ```sh
   node scripts/release.mjs <bump> --dry-run   # prints version and notes, changes nothing
   node scripts/release.mjs <bump>              # add --skip-store to leave the store upload to the user
   ```
   If it fails partway, read the error: before the commit, `git checkout -- .` restores the tree; after the tag is pushed, don't re-tag — fix forward or create the GitHub release with the command it prints. If only the store step failed, fix the cause and rerun it alone with `node scripts/cws-publish.mjs dist/hatchbox-enhancer-<version>.zip`. Don't bump the version to retry: the zip was never accepted, so the same version is still valid.

6. **Report** the version, the zip path (`dist/hatchbox-enhancer-<version>.zip`, clickable absolute path), the GitHub release URL, and the Chrome Web Store state the script printed (normally `PENDING_REVIEW`: Google reviews it before it goes live, often within a few days). If the store step was skipped or failed, give the manual step: Developer Dashboard → Hatchbox Enhancer → **Package** → **Upload new package** → **Submit for review**. Userscript users update from the latest GitHub release.

## Notes

- The store takes the `.zip`, never a `.crx`; Google signs it.
- The store rejects a version that isn't higher than the published one, so never reuse or lower a version.
- `node scripts/release.mjs --current` tags and releases the version already in `package.json` using its existing changelog section (used for the first release, 1.0.0).
