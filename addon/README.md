# Wender add-on

Put the Bedrock packs for the client here. The launcher copies them into Minecraft before launching.

```
addon/
  behavior_pack/   (Script API: HP nametags, effect UI, ...)
    manifest.json
  resource_pack/   (HUD text, textures, ...)
    manifest.json
```

A pack folder is only installed when it contains a `manifest.json`, so this folder can stay empty until the packs exist.
