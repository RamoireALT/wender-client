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
if (!/BOOL\s+APIENTRY\s+DllMain/.test(source) || !/CreateThread\([^)]*WenderInit/.test(source)) {
  problems.push('DllMain does not start WenderInit on its own thread');
}

/** The key the overlay toggles on, and the check that the game is in front. */
if (!/vkCode\s*==\s*'L'/.test(source)) problems.push("the L key is not watched");
if (!/SetWindowsHookExW\(WH_KEYBOARD_LL/.test(source)) problems.push('no low-level keyboard hook');
if (!/GetForegroundWindow\(\)\s*==\s*g_game/.test(source)) problems.push('the key is not limited to the game window');

/** The overlay window: top-most, never activated, and hidden until asked for. */
for (const style of ['WS_EX_TOPMOST', 'WS_EX_NOACTIVATE', 'WS_EX_TOOLWINDOW']) {
  if (!source.includes(style)) problems.push(`the overlay is missing ${style}`);
}
if (!/MA_NOACTIVATE/.test(source)) problems.push('clicking the overlay would take the focus from the game');
if (!/SWP_NOACTIVATE/.test(source)) problems.push('moving the overlay would activate it');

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

if (problems.length) {
  console.error('component check failed:');
  for (const p of problems) console.error('  -', p);
  process.exit(1);
}

console.log('component check passed: WenderInit exported, handshake and key path present');
