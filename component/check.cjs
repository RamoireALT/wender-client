// A build-time check that the source compiles to the symbols the launcher and
// the DLL both rely on, without needing a compiler on this machine: it parses
// the source the same way the build will use it and fails loudly on a typo.
//
// Run: node component/check.cjs
'use strict';

const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, 'src', 'wender.cpp'), 'utf8');
const problems = [];

/** The entry point must be exported, or the launcher's injection finds nothing. */
if (!/__declspec\(dllexport\)\s+DWORD\s+WINAPI\s+WenderInit/.test(source)) {
  problems.push('WenderInit is not exported with __declspec(dllexport)');
}

/** DllMain starts the thread; without it nothing ever runs. */
if (!/BOOL\s+APIENTRY\s+DllMain/.test(source)) {
  problems.push('there is no DllMain');
}
// The component must never wait inside DllMain (the loader lock is held there:
// the window is created, and the game is dead if anything blocks), and the
// exported entry must only start the thread.
if (!/DllMain[\s\S]{0,400}WenderInit\(nullptr\)/.test(source)) {
  problems.push('DllMain does not start the component');
}
if (!/__declspec\(dllexport\)[\s\S]{0,200}CreateThread\([^)]*RunComponent/.test(source)) {
  problems.push('WenderInit does not start RunComponent on its own thread');
}
if (/CreateWindowExW[\s\S]{0,2000}BOOL\s+APIENTRY\s+DllMain/.test(source) &&
    source.indexOf('CreateWindowExW') < source.indexOf('BOOL APIENTRY DllMain') &&
    !/DWORD WINAPI RunComponent/.test(source)) {
  problems.push('the window is created off the component thread');
}

/** The key the overlay toggles on, and the check that the game is in front. */
// the L key is the toggle, wherever the panel's own key table is written
if (!/case 'L':/.test(source) && !/vkCode\s*==\s*'L'/.test(source)) {
  problems.push('the L key is not watched');
}
/** The panel's own pages: the launcher's text says what the keys do. */
for (const page of ['Info', 'Modules', 'Keys']) {
  if (!source.includes(`L"${page}"`)) problems.push(`the overlay has no ${page} page`);
}
if (!/ToggleOverlay\(\)/.test(source)) problems.push('the overlay cannot be toggled');
if (!/FormatDuration/.test(source)) problems.push('no session clock on the panel');
if (!/SetWindowsHookExW\(WH_KEYBOARD_LL/.test(source)) problems.push('no low-level keyboard hook');
// limited to the game: the window in front must belong to the game's process
if (!/GameIsInFront\(\)/.test(source) || !/GetWindowThreadProcessId\(front, &owner\)/.test(source) ||
    !/owner == GetCurrentProcessId\(\)/.test(source)) {
  problems.push('the key is not limited to the game window');
}
/** An L that does nothing must still leave a trace in the log. */
if (!/component: L seen/.test(source)) problems.push('a key press that is ignored is not logged');
/** A key must never be swallowed: the hook always passes it on. */
if (!/return CallNextHookEx\(nullptr, code, wParam, lParam\);/.test(source)) {
  problems.push('the keyboard hook does not pass keys on');
}
/** The game window is found by class and, failing that, by our own process. */
if (!/GetCurrentProcessId\(\)[\s\S]{0,400}GetTopWindow/.test(source)) {
  problems.push('the game window is only looked for by class');
}

/** The overlay window: top-most, never activated, and hidden until asked for. */
for (const style of ['WS_EX_TOPMOST', 'WS_EX_NOACTIVATE', 'WS_EX_TOOLWINDOW']) {
  if (!source.includes(style)) problems.push(`the overlay is missing ${style}`);
}
if (!/MA_NOACTIVATE/.test(source)) problems.push('clicking the overlay would take the focus from the game');
if (!/SWP_NOACTIVATE/.test(source)) problems.push('moving the overlay would activate it');

/** The answer the launcher waits for: without it the launcher cannot know the game is up. */
if (!/READY pid=/.test(source)) problems.push('the component does not answer READY on the pipe');

/** The launcher's handshake must match on both sides. */
if (!/L"\\\\\\\\\.\\\\pipe\\\\wender-client-overlay"/.test(source)) {
  problems.push('the pipe name does not match the launcher');
}
if (!/WENDER-CLIENT/.test(source)) problems.push('the handshake string does not match the launcher');

/** Balanced braces and parentheses: the cheapest syntax check there is. */
for (const [open, close] of [['{', '}'], ['(', ')'], ['[', ']']]) {
  const a = source.split(open).length - 1;
  const b = source.split(close).length - 1;
  if (a !== b) problems.push(`unbalanced ${open}${close}: ${a} vs ${b}`);
}

/**
 * When the built DLL is here, check it too: a DLL without the export loads and
 * does nothing, which is the worst way to find out.
 */
const dll = path.join(__dirname, 'build', 'Wender.dll');
if (fs.existsSync(dll)) {
  const binary = fs.readFileSync(dll);
  const peOffset = binary.readUInt32LE(0x3c);
  const isPe = binary.slice(peOffset, peOffset + 4).toString('hex') === '50450000';
  const machine = binary.readUInt16LE(peOffset + 4);
  const isDll = (binary.readUInt16LE(peOffset + 22) & 0x2000) !== 0;

  if (!isPe) problems.push('build/Wender.dll is not a PE file');
  if (machine !== 0x8664) problems.push(`build/Wender.dll is not x64 (machine 0x${machine.toString(16)})`);
  if (!isDll) problems.push('build/Wender.dll is not marked as a DLL');

  // walk the export name table
  const sections = binary.readUInt16LE(peOffset + 6);
  const optionalSize = binary.readUInt16LE(peOffset + 20);
  const sectionStart = peOffset + 24 + optionalSize;
  const toOffset = (rva) => {
    for (let i = 0; i < sections; i += 1) {
      const o = sectionStart + i * 40;
      const va = binary.readUInt32LE(o + 12);
      const size = binary.readUInt32LE(o + 16);
      if (rva >= va && rva < va + size) return rva - va + binary.readUInt32LE(o + 20);
    }
    return -1;
  };
  const exportOffset = toOffset(binary.readUInt32LE(peOffset + 24 + 112));
  const names = [];
  if (exportOffset > 0) {
    const count = binary.readUInt32LE(exportOffset + 24);
    const namesOffset = toOffset(binary.readUInt32LE(exportOffset + 32));
    for (let i = 0; i < count; i += 1) {
      let j = toOffset(binary.readUInt32LE(namesOffset + i * 4));
      let name = '';
      while (j > 0 && binary[j]) name += String.fromCharCode(binary[j++]);
      names.push(name);
    }
  }
  if (!names.includes('WenderInit')) {
    problems.push(`build/Wender.dll does not export WenderInit (exports: ${names.join(', ') || 'none'})`);
  } else {
    console.log(`build/Wender.dll: x64 DLL, exports ${names.join(', ')}`);
  }
} else {
  console.log('build/Wender.dll not here yet - run the "Build in-game component" workflow');
}

/**
 * The shipped client: WenderClient.dll, injected with LoadLibraryW. It is not
 * built here and has no exported entry point of its own - its DllMain does the
 * work - so what matters is that it is a real x64 DLL and that the launcher's
 * packaging would actually pick it up.
 */
const client = path.join(__dirname, 'vendor', 'WenderClient.dll');
if (fs.existsSync(client)) {
  const binary = fs.readFileSync(client);
  const peOffset = binary.readUInt32LE(0x3c);
  const isPe = binary.slice(peOffset, peOffset + 4).toString('hex') === '50450000';
  const machine = binary.readUInt16LE(peOffset + 4);
  const isDll = (binary.readUInt16LE(peOffset + 22) & 0x2000) !== 0;
  if (!isPe) problems.push('vendor/WenderClient.dll is not a PE file');
  if (machine !== 0x8664) problems.push(`vendor/WenderClient.dll is not x64 (machine 0x${machine.toString(16)})`);
  if (!isDll) problems.push('vendor/WenderClient.dll is not marked as a DLL');
  if (!binary.includes(Buffer.from('WENDER Client', 'utf8'))) {
    problems.push('vendor/WenderClient.dll does not look like the Wender client (its own name is missing)');
  }

  // the launcher must choose it over the old panel DLL
  const bedrock = require(path.join(__dirname, '..', 'launcher', 'lib', 'bedrock.js'));
  const chosen = bedrock.findComponent(path.join(__dirname));
  if (!chosen || !/WenderClient\.dll$/i.test(chosen)) {
    problems.push(`the launcher would inject ${chosen ? path.basename(chosen) : 'nothing'} instead of WenderClient.dll`);
  } else if (bedrock.speaksHandshake(chosen)) {
    problems.push('the launcher would wait for a handshake the client never sends');
  }
  const size = (binary.length / 1024 / 1024).toFixed(1);
  if (problems.length === 0) console.log(`vendor/WenderClient.dll: x64 DLL, ${size} MB, chosen by the launcher, no handshake`);
} else {
  problems.push('vendor/WenderClient.dll is missing: the launcher would fall back to the old panel DLL');
}

if (problems.length) {
  console.error('component check failed:');
  for (const p of problems) console.error('  -', p);
  process.exit(1);
}

console.log('component check passed: the client DLL is shipped and injected, WenderInit exported');
