# Wender Client in game

The code the launcher loads into Minecraft when **Use Wender Client in game** is
ticked. It runs inside the game's process and draws Wender Client's own menu
over the game window.

Two things live here:

| What | Where | Injected |
| --- | --- | --- |
| **The client** — the real in-game menu (HUD Editor, resource pack, rebindable key) | `vendor/WenderClient.dll` | always, it is the one the launcher ships |
| The older proof-of-panel overlay, kept as a fallback | `src/wender.cpp` → `build/Wender.dll` | only if the client DLL is missing |

The client draws its own menu and has no pipe to answer on, so the launcher
treats a loaded client as ready. Its own log is
`%APPDATA%\WenderClient\log.txt`, and its settings and layout are
`config.ini` and `imgui.ini` beside that log.

The rest of this file describes the older overlay, which is still built and
still works the same way.

## What it does now

- `WenderInit` (exported) starts on its own thread — the game is never delayed.
- The launcher says hello on the pipe `\\.\pipe\wender-client-overlay` once it has
  started the game; the component answers `READY pid=<pid>`. That answer is how
  the launcher knows the game is up **with Wender Client inside it** instead of
  guessing from a timer.
- **L** toggles the overlay, but only while the Minecraft window is in front.
  A held key does not flicker it, and L with Ctrl/Alt/Shift held is left alone so
  game shortcuts keep working.
- The panel is a small top-most window of ours, placed over the game and never
  taking its focus. It follows the game window as it moves or resizes, and hides
  itself when the game is minimised.

## What the panel shows

Three pages, **Tab** changes page:

| Page | What is on it |
| --- | --- |
| **Info** | Loaded state, how long this game has been open, whether the panel is shown, the game's process id |
| **Modules** | A short list — Overlay, Game watch, Session clock — chosen with the arrows and switched on and off with Space |
| **Keys** | What each key does |

The panel is deliberately **not** drawn inside Minecraft's rendering: that needs
a graphics hook, and a separate window cannot break the game's frame or crash
it. It is also why the panel looks the same whatever the game is drawing.

## When the game stops on a white screen

The client draws inside Minecraft's own DX12 frame, so a fault in its draw
takes the game's frame down with it: the window stays white, no menu appears,
and the game may never reach its title screen. The client's `log.txt` says how
far it got:

| Last line in `log.txt` | What it means |
| --- | --- |
| `DX12 ImGui initialised, hwnd=...` and nothing more | the hook was built and the overlay was set up, but the frame it drew never finished. Most often the GPU or the game's renderer (an older DX12 path, a modded/emulated Minecraft, a second overlay such as Steam or Xbox Game Bar) rejects what the client draws. |
| `DX12 init failed. Overlay disabled.` | the client gave up cleanly; the game should still play, without the menu. |
| `failed to build dummy swapchain` / `could not create dummy D3D12 device` | the client could not set itself up at all; the game is unaffected. |
| `pack: copy failed: File exists` | only the resource pack: the pack was already registered. Harmless, the menu still works. |

**What to try, in this order**, all of them without changing the game:

1. **Press `L`.** The menu is drawn by the client, and the white frame can be
   the menu's own window over an unfinished frame: if `log.txt` gains
   `menu toggled: 1`, the hook is alive and only the drawing is stuck.
2. **Turn the other overlays off** — Xbox Game Bar (Settings → Gaming → Game
   Bar), Discord's overlay, Steam's, NVIDIA/AMD's, and any recording software.
   Two overlays in one DX12 frame is the most common cause.
3. **Windows Graphics settings**: set Minecraft (`Microsoft.MinecraftUWP`) to
   **High performance** so it uses the dedicated GPU, and turn off
   **Optimisations for windowed games** for it. Restart the game.
4. **Update the GPU driver**, then restart the PC (a driver update is not live
   until then).
5. **Try windowed, not fullscreen** (F11), and the other renderer if the game
   offers one (Settings → Video → Graphics).
6. **Turn the client off**: untick **Use Wender Client in game** in the
   launcher. The game then starts clean, which tells you whether the client is
   the cause at all — and it is the way to play while this is looked into.

If `log.txt` shows the hook lines and the screen still stays white with every
other overlay off, the fault is in the client's drawing path, not in the
launcher: the DLL is the same file every player gets, and the launcher only
loads it.

## How it gets in

`launcher/resources/inject.ps1`, run hidden by the launcher:

1. starts Minecraft through its app protocol (`minecraft:`);
2. waits for `Minecraft.Windows.exe`;
3. loads `Wender.dll` into it with `CreateRemoteThread(LoadLibraryW)`;
4. says hello on the pipe and waits for the component's `READY`, then writes the
   ready file the launcher watches.

Two mistakes in this path are worth remembering, because both failed silently:
`$error` is a read-only automatic variable in PowerShell (use any other name),
and the component's `READY` answer must end with a newline or a reader waiting
for a line reads back an empty string.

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
