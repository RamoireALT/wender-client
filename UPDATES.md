# How updates reach the launcher

The launcher updates itself from this repository's **GitHub Releases** (via `electron-updater`).
You install it once; after that it checks GitHub on every start and every three hours while it is
open, downloads a newer version in the background, and installs it when the launcher closes.

## 1.0.6

- **Share your look.** A new panel in the launcher copies the client's own
  config - HUD layout, colours, watermark text, menu key, everything in
  `%ProgramData%\WenderClient\config.ini` - as a short code (about 550
  characters, fits in a Discord message), or saves it as a file. A friend pastes
  the code (or opens the file) and gets the same look. Nothing is uploaded: the
  code goes wherever you paste it.
- Import keeps the old config as `config.ini.backup`, and a code that is not a
  Wender Client config is refused without touching anything.
- The client's own menu is unchanged: it has no import or export of its own, so
  this works around it rather than replacing it.

## 1.0.5

- **The client loads once the game is up, not during its start-up.** The helper
  now waits until Minecraft's own window is really there (visible, and bigger
  than the splash) plus a moment, and only then loads Wender Client. Hooking the
  renderer while the game is still building it is what stops some PCs on a white
  screen; loading after the game's frame exists avoids that.
- **An option for it**: "Load the client once the game is up" in Options, on by
  default. Turn it off to load the client as soon as the game's process exists
  (the old behaviour), for a PC where waiting does not help.
- The launcher's inject log now says which timing it used, and the helper logs
  "waiting for the game window" / "game window is up" so a launch that hangs is
  visible line by line.

## 1.0.4

- **The "?" on the Discord card is gone.** Discord draws a question-mark box
  for an art key the app does not have, and the card was asking for `logo` and
  `discord` before they were uploaded. The card now asks for no pictures at
  all: it reads "Playing - Wender Client", the line of what you are doing, who
  is signed in, the clock, and the **Join the Discord** button.
- When the art is in the Discord app's Rich Presence Art Assets, set
  `WENDER_RPC_ART=1` for the launcher and the pictures come back.

## 1.0.3

- **The newest Wender Client DLL.** The launcher ships the new build
  (3,654,668 bytes, x64) and injects it into the game as before - the in-game
  menu is the client's own, nothing else changed in how it loads.
- **Discord card: the logo and the invite button.** The presence now names both
  of its pictures (`logo` for the big image, `discord` for the corner badge) and
  keeps the **Join the Discord** button on the invite. Both pictures are
  uploaded in the Discord app's Rich Presence Art Assets.

## 1.0.2

- **Minecraft on your Discord profile.** While you are signed in, the launcher
  publishes a Rich Presence card to Discord: "Playing with Wender Client" with
  your name, the Wender Client logo, a session clock, and a **Join the Discord**
  button that opens the server invite. It appears once the game starts with
  Wender Client in it, and reads "In the launcher" when the game is closed.
- **An option to turn it off.** "Show Minecraft on Discord" in Options - on by
  default. Switching it off clears the card at once and stops the launcher
  talking to Discord; it also stays off until you turn it back on.
- **The game watch no longer undoes a launch.** It used to report "not in
  game" on its own tick, seconds after a launch said Wender Client was in; a
  running game now keeps what the launch reported until the game stops.
- Presence logs (only when something goes wrong) are kept in
  `%APPDATA%\wender-launcher\presence.log`.

## 1.0.1

- **The icon is in the launcher itself.** The isometric block beside the
  "Wender Client" name is gone: the header shows the launcher's own icon, the
  same one on your desktop shortcut.
- **A system tray icon.** The launcher now sits in the tray (next to the
  clock) with a menu that shows who is signed in, whether Minecraft is running
  and whether an update is ready - plus Open and Quit. Clicking the tray icon
  brings the window back.
- Closing the window now **hides it to the tray** instead of ending the
  launcher, so it keeps checking for updates and watching for the game. "Quit
  Wender Client" in the tray menu, or the tray's update entry, is how it ends.
  "Close the launcher after launching" now hides it too, so it is one click
  away while you play.

## 1.0.0 (BETA)

- **The launcher's icon is your upload.** The 2000x2000 artwork from the
  repository is trimmed to the lettering, its placeholder grey and glow are
  dropped, and the wordmark sits on the launcher's dark purple with rounded
  corners - one icon for the desktop shortcut, the Start menu, the taskbar and
  the window's title bar.
- `npm run icons` rebuilds it from `resources/icons/icon-source.png`, so a new
  upload is one command. `WENDER_ICON_BG=source` keeps the upload's own
  background colour instead of the launcher purple.
- **BETA 1.0.0**: the first 1.0 build - the real client DLL, Discord sign-in
  and the launcher icon, all in one installer.

## 0.1.26

- **The launcher has an icon of its own.** It is your client's wordmark, the
  `WENDER CLIENT` title texture, trimmed and set on the launcher's dark purple
  so it reads in the Start menu, on the desktop shortcut, in the taskbar and in
  the window's title bar.
- The icon is made from `resources/icons/source-wordmark.png` by
  `npm run icons`, so changing the wordmark is one command, not a drawing job.

## 0.1.25

- **Wender Client's own client is now the in-game overlay.** The DLL you built
  (`WenderClient.dll`) ships inside the launcher and is loaded into Minecraft
  when **Use Wender Client in game** is ticked, so the game gets the real
  client: its menu with the **HUD Editor**, **Install resource pack**, the
  open/close key you can rebind, and **Unload client**. The old proof-of-panel
  overlay is no longer used.
- The launcher no longer waits for the old overlay's answer on its pipe: your
  client draws its own menu and has nothing to say on it, so the launcher now
  treats a loaded DLL as ready instead of timing out on a handshake that would
  never come.
- The client's own log is `%APPDATA%\WenderClient\log.txt`, and its settings
  and layout are saved in `%APPDATA%\WenderClient\config.ini` and
  `imgui.ini` beside it.

## 0.1.24

- **Fixed: "Your profile picture could not be loaded" when the picture was
  there.** The launcher's own page blocked every outside image, Discord's CDN
  included, so a fresh sign-in could never show it. Discord's CDN is allowed now.
- If the CDN still cannot be reached, the launcher falls back to the copy it
  keeps on your PC, and fetches one first if it never had one.
- The sentence now says "profile picture".
- **New: the Discord banner is the background behind your picture.** A Nitro
  banner is shown across the top of the account panel, kept on your PC too, and
  a banner that is only a colour is used as that colour.

## 0.1.23

- **The account picture is your Discord profile picture.** The skin face is gone
  (it came from the Xbox account, which is gone too): the launcher now shows
  your own Discord avatar, round and sharp, at 256px.
- It is kept on your PC, so the picture still shows when you are offline, and
  signing out deletes it.
- If you have no Discord picture set, Discord's own default avatar is used, so
  the panel is never blank.

## 0.1.22

- **The Microsoft account is gone from the launcher entirely.** No Xbox sign-in,
  no device code, no Microsoft page, no token kept on disk, no account list. The
  module that held it was deleted.
- **Discord is the account.** Sign in with Discord and the launcher shows your
  Discord name and profile picture.
- **No Discord, no game.** The launch button says "Sign in with Discord first"
  and Minecraft is not started.
- What went with it: the Minecraft skin face (there is no Xbox account to read a
  skin from any more), so the account panel now shows your Discord avatar.

## 0.1.21

- **Discord is the only account.** The Microsoft sign-in is gone: no code to
  copy, no Microsoft page, nothing that asks for an Xbox account.
- **Sign in with Discord to play.** Without a Discord account the launcher does
  not start Minecraft at all — the button says "Sign in with Discord first" and
  the status line says why.
- Your Minecraft skin is still read from the Xbox gamertag you signed in with
  before, if you had one, so it does not disappear.

## 0.1.20

- **Sign in with Discord.** The launcher's account is now a Discord account:
  press the button, sign in on Discord's own page, and the launcher shows your
  Discord name and profile picture. No password is ever seen by the launcher,
  and nothing secret is shipped inside it (the flow is PKCE, so the app holds no
  client secret).
- **Join the Wender Client server** from the account panel — that is where
  updates are posted.
- The Microsoft account is still used for one thing: your real Minecraft skin.
  If you signed in with Microsoft before, the gamertag stays, so the skin keeps
  working.

## 0.1.9

- **The in-game panel is real now.** Press **L** in Minecraft and a Wender Client
  panel opens over the game, with three pages (**Tab** changes page):
  - **Info** — that it is loaded, how long this game has been open, whether the
    panel is shown, and the game's process id.
  - **Modules** — a short list you can move through with the arrows and switch
    on and off with Space.
  - **Keys** — what each key does.
  The panel follows the game window, sits over it, and never takes the focus or
  the mouse. Every key still reaches the game: L only toggles the panel when no
  modifier is held and only on the first press.
- **The launcher says what it is doing while it launches.** "Starting
  Minecraft...", then "Waiting for the game to load Wender Client...", then the
  result — instead of one silent wait ending in a verdict.
- **When it does not load, the launcher says why.** The helper's own last line
  is shown in the window, so a failed launch no longer needs a trip to a log
  file. The two "running" states now also say what to do next.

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

## Why the repository must be public

The launcher reads `latest.yml` from this repository's releases **on every player's PC**, with no
token at all — that is the only way auto-update works for people who just install the `.exe`.
GitHub does not serve releases from a **private** repository without a token, so a private repo
means every install fails its update check with "the update repository is not public".

Making this repository public is the whole fix: nothing in the code changes.

A token is **not** an option here: a token inside the installer can be extracted and used by
anyone, and asking players to set `GH_TOKEN` on their own PC defeats the point of a public client.
(For your own testing on a private repo, a read-only token in your `GH_TOKEN` environment variable
does work — that is exactly the 404/"not public" error you saw before.)

## Why the workflow makes a draft release first

`electron-builder` publishes its files as two parallel tasks (the `.exe` and its
`.blockmap`). On a tag push GitHub has already created an empty release for the tag,
so both tasks tried to create one: the first succeeded, the second got
`422 already_exists`, and the build failed with nothing published.

The workflow now creates a **draft** release for the version before building, so both
uploads attach to that one release. The draft is then published — and a draft release
is invisible to the launcher's update check until it is, which is what makes a failed
build harmless: no half-published version is ever offered to players.

## What happens on a public repo

- The launcher checks on start and every three hours, downloads quietly, installs on close.
- No token, no sign-in, nothing to configure on a player's PC.

## Without releases at all

An installed launcher needs a **release**: the `latest.yml` and the installer in an Actions
artifact are only reachable by someone signed in to GitHub. Builds without a version stay in the
run's **Artifacts** tab, as before.

## Notes

- The `.exe` is not code-signed, so SmartScreen may warn on first install ("More info" then
  "Run anyway"). An unsigned update still installs; signing is only needed to stop the warnings.
- The NSIS installer is per-user, so updates install without a UAC prompt.
- Uninstalling asks whether to keep the launcher's data (settings and account history).
