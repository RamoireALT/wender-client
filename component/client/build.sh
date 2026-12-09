#!/bin/bash
set -e
cd "$(dirname "$0")"
CXX=x86_64-w64-mingw32-g++; CC=x86_64-w64-mingw32-gcc
T=third_party; I=$T/imgui; M=$T/minhook
mkdir -p build
FLAGS="-O2 -std=c++17 -DNDEBUG -I$I -I$I/backends -I$M/include -Wno-attributes -DWIDL_EXPLICIT_AGGREGATE_RETURNS -include src/compat.h"
$CC -O2 -c $M/src/hook.c $M/src/buffer.c $M/src/trampoline.c $M/src/hde/hde64.c -I$M/include -I$M/src 2>&1 || true
mv -f hook.o buffer.o trampoline.o hde64.o build/ 2>/dev/null || true
$CXX $FLAGS -shared -o build/WenderClient.dll src/main.cpp \
  $I/imgui.cpp $I/imgui_draw.cpp $I/imgui_tables.cpp $I/imgui_widgets.cpp \
  $I/backends/imgui_impl_win32.cpp $I/backends/imgui_impl_dx11.cpp $I/backends/imgui_impl_dx12.cpp \
  build/hook.o build/buffer.o build/trampoline.o build/hde64.o \
  -static -static-libgcc -static-libstdc++ -ld3d12 -ld3d11 -ldxgi -ld3dcompiler -ldwmapi -lws2_32 -liphlpapi -luser32 -lgdi32 -ladvapi32 -lole32
$CXX -O2 -municode -o build/WenderInjector.exe src/injector.cpp -static -ladvapi32 -lole32
ls -la build/*.dll build/*.exe
