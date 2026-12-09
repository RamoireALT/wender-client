# Wender Client source (the DLL in `../vendor/WenderClient.dll`)

`src/main.cpp` is the whole client: a Dear ImGui overlay hooked into Minecraft's
DirectX 11 or 12 swap chain (MinHook), with the HUD editor, per-element
customiser, ping, toggle sprint, low health glow and the resource pack installer.

## Build (Linux, MinGW cross compiler)

```
sudo apt install mingw-w64
sh setup.sh      # fetches Dear ImGui and MinHook into third_party/
sh build.sh      # writes build/WenderClient.dll
cp build/WenderClient.dll ../vendor/WenderClient.dll
```

## Where its data comes from

| Module | Source |
| --- | --- |
| FPS, CPS, keystrokes, clock | the client itself |
| Ping | the game's UDP destination, measured with a RakNet ping (ICMP fallback) |
| Armor HUD, Item Durability, Low Health Glow | the `WENDERDATA|...` line that `addon/behavior_pack` prints to the content log; the client reads the newest file in `%APPDATA%\Minecraft Bedrock\logs` |

The data add-on needs **Settings → Creator → content log file** turned on, and
only works in worlds where behavior packs are allowed. Without data these three
modules show an editor preview only. If the pack does not load, the
`@minecraft/server` version in `addon/behavior_pack/manifest.json` probably
needs to match the game.

Nothing here reads other players or entities from the game's memory.
