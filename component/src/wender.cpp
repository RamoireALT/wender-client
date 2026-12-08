/*
 * Wender Client in-game component.
 *
 * A minimal proof that the launcher can put this code inside Minecraft: it
 * runs inside the game's process, answers the launcher's handshake, and draws
 * an overlay that the L key toggles.
 *
 * Nothing here hooks or patches the game yet. The overlay is a second, small,
 * top-most window of our own placed over the game window, so it needs no
 * access to Minecraft's rendering and cannot break it. When there is something
 * real to draw in game, this is the file that starts drawing it.
 *
 * Built by the "Build in-game component" workflow (see component/README.md).
 */

#ifndef UNICODE
#define UNICODE
#endif
#define WIN32_LEAN_AND_MEAN

#include <windows.h>
#include <cstring>

namespace {

constexpr wchar_t kClassName[] = L"WenderClientOverlay";
constexpr wchar_t kWindowTitle[] = L"Wender Client";

/** Where the launcher keeps the pipe name, so both sides agree on one. */
constexpr wchar_t kPipeName[] = L"\\\\.\\pipe\\wender-client-overlay";

/** The launcher writes this to the pipe; anything else is ignored. */
constexpr char kHello[] = "WENDER-CLIENT";

constexpr UINT_PTR kFollowTimer = 1;
constexpr UINT kFollowIntervalMs = 250;

HINSTANCE g_instance = nullptr;
HWND g_game = nullptr;
HWND g_overlay = nullptr;
bool g_visible = false;
bool g_quit = false;

/** The size the overlay is drawn at; the game window may be any size. */
constexpr int kOverlayW = 320;
constexpr int kOverlayH = 96;

/** The overlay's look: a dark rounded panel with a purple edge. */
constexpr COLORREF kPanel = RGB(20, 15, 33);
constexpr COLORREF kEdge = RGB(160, 107, 255);
constexpr COLORREF kTitle = RGB(233, 226, 255);
constexpr COLORREF kBody = RGB(178, 170, 200);

void PaintOverlay(HWND hwnd) {
  PAINTSTRUCT ps;
  HDC dc = BeginPaint(hwnd, &ps);

  // A memory DC keeps the panel from flickering while it follows the game.
  HDC buffer = CreateCompatibleDC(dc);
  HBITMAP bitmap = CreateCompatibleBitmap(dc, kOverlayW, kOverlayH);
  HGDIOBJ previous = SelectObject(buffer, bitmap);

  HBRUSH panel = CreateSolidBrush(kPanel);
  RECT all = {0, 0, kOverlayW, kOverlayH};
  FillRect(buffer, &all, panel);
  DeleteObject(panel);

  // the purple edge, drawn as a frame just inside the window
  HPEN edge = CreatePen(PS_SOLID, 2, kEdge);
  HGDIOBJ oldPen = SelectObject(buffer, edge);
  HGDIOBJ oldBrush = SelectObject(buffer, GetStockObject(NULL_BRUSH));
  Rectangle(buffer, 1, 1, kOverlayW - 1, kOverlayH - 1);
  SelectObject(buffer, oldBrush);
  SelectObject(buffer, oldPen);
  DeleteObject(edge);

  SetBkMode(buffer, TRANSPARENT);

  HFONT title = CreateFontW(-20, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                            DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                            CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
  HGDIOBJ oldFont = SelectObject(buffer, title);
  SetTextColor(buffer, kTitle);
  RECT titleRect = {16, 14, kOverlayW - 16, 44};
  DrawTextW(buffer, L"Wender Client", -1, &titleRect, DT_LEFT | DT_SINGLELINE);

  SetTextColor(buffer, kBody);
  RECT bodyRect = {16, 46, kOverlayW - 16, kOverlayH - 12};
  DrawTextW(buffer, L"Overlay works. Press L to close it.", -1, &bodyRect,
            DT_LEFT | DT_WORDBREAK);

  SelectObject(buffer, oldFont);
  DeleteObject(title);

  BitBlt(dc, 0, 0, kOverlayW, kOverlayH, buffer, 0, 0, SRCCOPY);
  SelectObject(buffer, previous);
  DeleteObject(bitmap);
  DeleteDC(buffer);
  EndPaint(hwnd, &ps);
}

/**
 * Put the overlay over the game: centred near the top, only while the game is
 * in front. The overlay is a normal window, so it must never take the focus
 * from the game - it is shown without activation and marked no-activate.
 */
void PlaceOverlay() {
  if (!g_overlay) return;
  if (!g_game || !IsWindow(g_game) || !IsWindowVisible(g_game) || IsIconic(g_game)) {
    ShowWindow(g_overlay, SW_HIDE);
    return;
  }
  if (!g_visible) return;

  RECT game;
  if (!GetClientRect(g_game, &game)) return;
  POINT topLeft = {0, 0};
  ClientToScreen(g_game, &topLeft);
  const int gameW = game.right - game.left;

  const int x = topLeft.x + (gameW - kOverlayW) / 2;
  const int y = topLeft.y + 40;

  SetWindowPos(g_overlay, nullptr, x, y, kOverlayW, kOverlayH,
               SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
  InvalidateRect(g_overlay, nullptr, FALSE);
}

void ToggleOverlay() {
  g_visible = !g_visible;
  if (!g_visible && g_overlay) ShowWindow(g_overlay, SW_HIDE);
  PlaceOverlay();
}

LRESULT CALLBACK OverlayProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam) {
  switch (message) {
    case WM_PAINT:
      PaintOverlay(hwnd);
      return 0;
    case WM_ERASEBKGND:
      return 1; // painted in WM_PAINT, so no flash of the background
    case WM_MOUSEACTIVATE:
      return MA_NOACTIVATE; // clicking it must not pull focus from the game
    case WM_TIMER:
      if (wParam == kFollowTimer) {
        PlaceOverlay();
        return 0;
      }
      break;
    case WM_DESTROY:
      g_overlay = nullptr;
      return 0;
    default:
      break;
  }
  return DefWindowProcW(hwnd, message, wParam, lParam);
}

bool RegisterOverlayClass() {
  WNDCLASSEXW wc = {sizeof(wc)};
  wc.lpfnWndProc = OverlayProc;
  wc.hInstance = g_instance;
  wc.lpszClassName = kClassName;
  wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
  wc.hbrBackground = nullptr;
  return RegisterClassExW(&wc) != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS;
}

/**
 * The L key, seen from the whole desktop.
 *
 * A low-level keyboard hook is the only way to see a key while another
 * process has the focus. It never swallows the key (it always passes it on),
 * and it only reacts while the game window is in front.
 */
LRESULT CALLBACK KeyProc(int code, WPARAM wParam, LPARAM lParam) {
  if (code == HC_ACTION && (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN)) {
    const KBDLLHOOKSTRUCT* key = reinterpret_cast<KBDLLHOOKSTRUCT*>(lParam);
    if (key->vkCode == 'L' && g_game && GetForegroundWindow() == g_game) {
      // ignore L while a modifier is held, so a game shortcut (Ctrl+L and so
      // on) still does its own thing, and only act on a real key-down, not on
      // the auto-repeat a held key sends
      const bool modifier = (GetAsyncKeyState(VK_CONTROL) | GetAsyncKeyState(VK_MENU) |
                             GetAsyncKeyState(VK_SHIFT)) & 0x8000;
      const bool held = (GetAsyncKeyState('L') & 0x8000) != 0;
      if (!modifier && !held) ToggleOverlay();
    }
  }
  return CallNextHookEx(nullptr, code, wParam, lParam);
}

/** One line to the launcher: the game has started and the overlay is ready. */
void ReportReady(HANDLE pipe) {
  // A zero-terminated line, because the launcher reads it as a line: an
  // unterminated buffer reads back as empty and looks like no answer at all.
  char reply[64] = {0};
  const int length = wsprintfA(reply, "READY pid=%lu\n", GetCurrentProcessId());
  DWORD written = 0;
  WriteFile(pipe, reply, static_cast<DWORD>(length), &written, nullptr);
}

/**
 * The launcher says hello on this pipe once it has started the game.
 *
 * The launcher may connect before the game's process is ours to write to, so
 * this pipe waits for it and answers. The answer is how the launcher knows the
 * game is up with Wender Client inside it, rather than guessing from a timer.
 */
DWORD WINAPI HandshakeThread(LPVOID) {
  for (;;) {
    HANDLE pipe = CreateNamedPipeW(
        kPipeName, PIPE_ACCESS_DUPLEX,
        PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT,
        1, 256, 256, 0, nullptr);

    if (pipe == INVALID_HANDLE_VALUE) {
      if (g_quit) break;
      Sleep(500);
      continue;
    }

    // Wait for a client to arrive, then answer once. The launcher may knock
    // more than once while it decides, so the loop serves each knock.
    if (ConnectNamedPipe(pipe, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED) {
      char buffer[64] = {0};
      DWORD read = 0;
      if (ReadFile(pipe, buffer, sizeof(buffer) - 1, &read, nullptr) && read > 0) {
        if (memcmp(buffer, kHello, sizeof(kHello) - 1) == 0) {
          OutputDebugStringW(L"Wender Client: launcher handshake received\n");
          ReportReady(pipe);
        } else {
          OutputDebugStringW(L"Wender Client: unexpected hello, ignored\n");
        }
      }
      FlushFileBuffers(pipe);
      DisconnectNamedPipe(pipe);
    }
    CloseHandle(pipe);

    if (g_quit) break;
  }
  return 0;
}

}  // namespace

extern "C" __declspec(dllexport) DWORD WINAPI WenderInit(LPVOID) {
  if (!RegisterOverlayClass()) return 1;

  // The game window is the one with the class Minecraft opens for itself.
  g_game = FindWindowW(L"Minecraft", nullptr);
  if (!g_game) g_game = FindWindowW(L"ApplicationFrameWindow", nullptr);

  g_overlay = CreateWindowExW(
      WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED,
      kClassName, kWindowTitle, WS_POPUP,
      0, 0, kOverlayW, kOverlayH, nullptr, nullptr, g_instance, nullptr);
  if (!g_overlay) return 2;

  SetLayeredWindowAttributes(g_overlay, 0, 236, LWA_ALPHA);
  SetTimer(g_overlay, kFollowTimer, kFollowIntervalMs, nullptr);

  HHOOK hook = SetWindowsHookExW(WH_KEYBOARD_LL, KeyProc, g_instance, 0);
  if (!hook) return 3;

  HANDLE handshake = CreateThread(nullptr, 0, HandshakeThread, nullptr, 0, nullptr);

  // A message loop of its own: the game's loop is not ours to borrow.
  MSG msg;
  while (!g_quit && GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  UnhookWindowsHookEx(hook);
  if (handshake) {
    g_quit = true;
    // wake the pipe thread so it can leave
    HANDLE poke = CreateFileW(kPipeName, GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                              OPEN_EXISTING, 0, nullptr);
    if (poke != INVALID_HANDLE_VALUE) CloseHandle(poke);
    WaitForSingleObject(handshake, 1000);
    CloseHandle(handshake);
  }
  return 0;
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    g_instance = module;
    DisableThreadLibraryCalls(module);
    // The host process is not ours to delay: start everything on our own thread.
    HANDLE thread = CreateThread(nullptr, 0, WenderInit, nullptr, 0, nullptr);
    if (thread) CloseHandle(thread);
  }
  return TRUE;
}
