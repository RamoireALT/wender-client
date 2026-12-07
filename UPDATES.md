# How updates reach the launcher

The launcher updates itself from this repository's **GitHub Releases** (via `electron-updater`).
You install it once; after that it checks GitHub on every start and every three hours while it is
open, downloads a newer version in the background, and installs it when the launcher closes.

## What you do when you change something

1. Make your changes and push them to `main` (that alone only builds — no release).
2. Bump the version and push a tag:

   ```
   cd launcher
   npm version patch --no-git-tag-version   # or minor / major
   git commit -am "Release v$(node -p "require('./package.json').version")"
   git tag v$(node -p "require('./package.json').version")
   git push && git push --tags
   ```

   Or, without a tag: run the **Build launcher** workflow from the Actions tab with a
   `version` (e.g. `0.2.0`). Either way the version the installer carries is set from it.

The workflow then builds the NSIS installer and publishes a GitHub release with:

- `Wender Client Setup <version>.exe` (what the launcher downloads)
- `latest.yml` (what the launcher reads to find it) and the `.blockmap` (for small delta downloads)

Installed launchers see the new version on their next check.

> Push a tag **only after** `package.json` says that version, or the installed app will think it
> already is that version and skip the update.

## The repository is private — that needs a token

GitHub only lets an app read releases from a private repository with a token, and a token
compiled into the installer would be extractable from it. So the token is not in the app:

- electron-updater reads the feed as private and takes the token from the **`GH_TOKEN`**
  (or `GITHUB_TOKEN`) **environment variable** on the machine running the launcher.
- The easiest way to set it for an installed launcher: add it to your Windows user environment
  (`setx GH_TOKEN <token>` in a terminal, then sign out and back in), or start the launcher from a
  shortcut that sets it.
- The token only needs **read** access to this repository (a fine-grained token with
  *Contents: Read* on `RamoireALT/wender-client`).

Without a token the launcher still runs normally — the update bar just reports that the
repository is private and needs `GH_TOKEN`.

## Making it update with no token

If you make the repository **public**, nothing else has to change: releases are then readable
without a token and every install updates on its own. (A separate public repository that only
holds the release files would work too.)

## Without releases at all

An installed launcher needs a **release**: the `latest.yml` and the installer in an Actions
artifact are only reachable by someone signed in to GitHub. Builds without a version stay in the
run's **Artifacts** tab, as before.

## Notes

- The `.exe` is not code-signed, so SmartScreen may warn on first install ("More info" then
  "Run anyway"). An unsigned update still installs; signing is only needed to stop the warnings.
- The NSIS installer is per-user, so updates install without a UAC prompt.
- Uninstalling asks whether to keep the launcher's data (settings and account history).
