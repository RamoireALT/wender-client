# Wender Client

A Minecraft Bedrock (Windows) PvP client with its own launcher. It does **not** inject into or modify the game: the launcher starts Minecraft through Mojang's own `minecraft:` protocol and installs regular add-on packs (behavior and resource packs).

## Layout

| Folder | What it is |
| --- | --- |
| `launcher/` | Electron launcher (Windows `.exe`) |
| `addon/` | Behavior and resource packs the launcher installs (coming next) |

## What the launcher does now

- Detects whether Minecraft Bedrock for Windows is installed
- Launches the game, straight into it (16:9 window, launch on the left)
- Shows the account in use on the right, picked up automatically: every Microsoft account added to this PC (Settings > Accounts > Email & accounts) is tried as a gamertag, and the one that matches is shown with its skin, rendered as a slowly turning 3D model (drag it to spin). A Bedrock account keeps its skin with Xbox, so until you type the gamertag it shows a stand-in head made from the account
- Lets you switch to another account on this PC with one click, or type a gamertag in
- Copies the packs from `addon/` into Minecraft's development pack folders before launching
- Remembers your settings

## Run it in development (Windows)

Needs [Node.js](https://nodejs.org) 22 or newer.

```
cd launcher
npm install
npm start
```

## Build the .exe

Locally on Windows:

```
cd launcher
npm install
npm run dist
```

The installer appears in `launcher/dist/` (`Wender Client Setup <version>.exe`).

## Auto updates

Install the launcher once and it keeps itself current from this repository's GitHub releases: it
checks on start and every three hours, downloads in the background, and installs when it closes.

To publish a new version, push a tag that matches `launcher/package.json`'s version:

```
cd launcher
npm version patch --no-git-tag-version
git commit -am "Release" && git tag v$(node -p "require('./package.json').version")
git push && git push --tags
```

The **Build launcher** workflow builds and publishes the release. Pushes without a version only
build, and their `.exe` files stay in the run's **Artifacts**.

Because this repository is private, the launcher needs a read-only GitHub token in the `GH_TOKEN`
environment variable to read releases — see [UPDATES.md](UPDATES.md).

## Notes

- The `.exe` is not code-signed, so Windows SmartScreen may warn on first start ("More info" then "Run anyway").
- The account shown is whoever Windows is signed in with. The launcher only reads the display name from the account's local token cache; it never asks for or stores a password, and it starts no sign-in flow. If the gamertag cannot be read, type it in on the right.
- The skin comes from the player's public Minecraft profile and is cached, so it still shows offline. Accounts without a profile there (Bedrock-only accounts) show a flat head tile instead.
- Packs installed by the launcher show up in Minecraft under **My Packs**. Activate them on the world or server settings.
- Planned next: HP nametags and effect UI (add-on), FPS and ping overlay (launcher).
