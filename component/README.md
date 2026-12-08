# Wender Client in game

The code the launcher loads into Minecraft when **Use Wender Client in game** is
ticked. Today it is a proof of life: it injects, it runs inside the game's
process, and **L** toggles an overlay.

## What it does now

- `WenderInit` (exported) starts on its own thread — the game is never delayed.
- The launcher says hello on the pipe `\\.\pipe\wender-client-overlay` once it has
  started the game; the component answers `READY pid=<pid>`. That answer is how
  the launcher knows the game is up **with Wender Client inside it** instead of
  guessing from a timer.
- **L** toggles the overlay, but only while the Minecraft window is in front.
  A held key does not flicker it, and L with Ctrl/Alt/Shift held is left alone so
  game shortcuts keep working.
- The overlay is a small top-most window of ours, placed over the game and never
  taking its focus. It says "Wender Client — Overlay works. Press L to close it."

The overlay is deliberately **not** drawn inside Minecraft's rendering: that
needs a graphics hook, and there is nothing to draw in game yet. When there is,
this is the file that starts drawing it.

## How it gets in

`launcher/resources/inject.ps1`, run hidden by the launcher:

1. starts Minecraft through its app protocol (`minecraft:`);
2. waits for `Minecraft.Windows.exe`;
3. loads `Wender.dll` into it with `CreateRemoteThread(LoadLibraryW)`;
4. says hello on the pipe and waits for the component's `READY`, then writes the
   ready file the launcher watches.

The launcher itself follows the game for as long as it is open (`tasklist`
every 2 s), so the window always knows whether Minecraft is running, starting,
or closed — and whether this session has Wender Client in it.

Every step is written to `%APPDATA%\wender-launcher\inject.log`. If anything
fails the game still starts; only the overlay is missing, and the log says why.

## Build it

The DLL needs a C++ compiler. This computer has no Visual Studio C++ toolchain,
so the build runs on GitHub:

```
Actions → Build in-game component → Run workflow
```

The artifact is `wender-component` (one file, `Wender.dll`). The workflow fails
loudly if the export is missing.

## Ship it

Put `Wender.dll` in `component/build/Wender.dll` and push a release
(`sh release.sh 0.1.5`). The launcher's build copies `component/build` into the
installer, and "Use Wender Client in game" then has something to load.

## Known limits

- **Unsigned DLL, unsigned launcher.** Windows Defender and SmartScreen will
  notice a DLL being injected into another process. It works, but a public
  release wants a code-signing certificate.
- The overlay is a separate window, so it does not follow the game's 3D scene;
  it sits over it.
- Nothing is hooked yet, so no game code is modified and nothing is read from
  the game's memory.
