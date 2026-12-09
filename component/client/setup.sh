#!/bin/sh
# Fetches the two libraries the client is built with (Dear ImGui and MinHook) into third_party/.
set -e
cd "$(dirname "$0")"
mkdir -p third_party && cd third_party
[ -d imgui ]   || git clone --depth 1 --branch v1.91.5 https://github.com/ocornut/imgui.git
[ -d minhook ] || git clone --depth 1 https://github.com/TsudaKageyu/minhook.git
