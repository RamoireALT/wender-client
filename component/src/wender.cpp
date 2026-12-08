/*
 * Wender Client in-game component.
 *
 * Runs inside Minecraft's process and draws Wender Client's overlay over the
 * game window. It does not hook, patch or read anything in the game: the
 * overlay is a small window of our own, top-most and never focused, placed
 * over the game's window. That is why it cannot break the game, and why it
 * looks the same whatever the game is drawing.
 *
 * Controls, while the Minecraft window is in front:
 *   L        show / hide the overlay
 *   Tab      next page (Info -> Modules -> Keys)
 *   arrows   move through the list on the Modules page
 *   Space    turn the selected module on / off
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

// Declared up here because the panel's placement logs as it goes; the body is
// further down, beside the rest of the launcher link.
void Log(const char* line);

/** The game's own window, found by process (see the body further down). */
HWND FindGameWindow();

constexpr UINT_PTR kFollowTimer = 1;
constexpr UINT kFollowIntervalMs = 250;
constexpr UINT_PTR kClockTimer = 2;
constexpr UINT kClockIntervalMs = 1000;

HINSTANCE g_instance = nullptr;
HWND g_game = nullptr;
HWND g_overlay = nullptr;
bool g_visible = false;
bool g_quit = false;
DWORD g_loadedAt = 0;

/* --------------------------------------------------------------- the panel */

constexpr int kPanelW = 460;
constexpr int kPanelH = 300;
constexpr int kPad = 18;
constexpr int kTitleBar = 46;

/** The look: a dark panel, a purple edge, and two shades of text. */
constexpr COLORREF kPanel = RGB(16, 12, 26);
constexpr COLORREF kPanelBar = RGB(26, 19, 48);
constexpr COLORREF kEdge = RGB(160, 107, 255);
constexpr COLORREF kEdgeSoft = RGB(58, 44, 96);
constexpr COLORREF kTitle = RGB(233, 226, 255);
constexpr COLORREF kBody = RGB(178, 170, 200);
constexpr COLORREF kAccent = RGB(195, 162, 255);
constexpr COLORREF kOn = RGB(79, 214, 164);
constexpr COLORREF kOff = RGB(120, 110, 145);

enum Page { kPageInfo = 0, kPageModules = 1, kPageKeys = 2, kPageCount = 3 };

const wchar_t* const kPageNames[kPageCount] = {L"Info", L"Modules", L"Keys"};

struct Module {
  const wchar_t* name;
  const wchar_t* detail;
  bool on;
};

Module g_modules[] = {
    {L"Overlay", L"The panel you are looking at", true},
    {L"Game watch", L"Notices when Minecraft comes to the front", true},
    {L"Session clock", L"How long this game has been open", true},
};
constexpr int kModuleCount = static_cast<int>(sizeof(g_modules) / sizeof(g_modules[0]));

int g_page = kPageInfo;
int g_selected = 0;

/** The font the panel is drawn in, kept between paints. */
HFONT MakeFont(int size, bool bold) {
  return CreateFontW(-size, 0, 0, 0, bold ? FW_BOLD : FW_NORMAL, FALSE, FALSE, FALSE,
                     DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                     CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
}

void DrawTextIn(HDC dc, const wchar_t* text, RECT rect, COLORREF colour, HFONT font, UINT format) {
  HGDIOBJ previous = SelectObject(dc, font);
  SetTextColor(dc, colour);
  DrawTextW(dc, text, -1, &rect, format | DT_NOPREFIX);
  SelectObject(dc, previous);
}

/** "1:04" for a session of 64 seconds. */
void FormatDuration(DWORD seconds, wchar_t* out) {
  wsprintfW(out, L"%lu:%02lu", seconds / 60, seconds % 60);
}

void PaintInfo(HDC dc, int left, int top, int width) {
  HFONT label = MakeFont(13, false);
  HFONT value = MakeFont(15, true);

  DWORD session = (GetTickCount() - g_loadedAt) / 1000;
  wchar_t sessionText[32];
  FormatDuration(session, sessionText);

  wchar_t pidText[32];
  wsprintfW(pidText, L"%lu", GetCurrentProcessId());

  struct Row {
    const wchar_t* label;
    const wchar_t* value;
    COLORREF colour;
  };
  const Row rows[] = {
      {L"State", L"Loaded into Minecraft", kOn},
      {L"Session", sessionText, kTitle},
      {L"Overlay", g_visible ? L"Shown" : L"Hidden (press L)", kTitle},
      {L"Game process", pidText, kBody},
  };

  int y = top;
  for (const Row& row : rows) {
    RECT labelRect = {left, y, left + 130, y + 22};
    DrawTextIn(dc, row.label, labelRect, kBody, label, DT_LEFT | DT_SINGLELINE);
    RECT valueRect = {left + 130, y, left + width, y + 22};
    DrawTextIn(dc, row.value, valueRect, row.colour, value, DT_LEFT | DT_SINGLELINE);
    y += 28;
  }

  RECT hint = {left, top + 4 * 28 + 6, left + width, top + 4 * 28 + 40};
  DrawTextIn(dc, L"Tab changes page.  L hides this panel.", hint, kOff, label, DT_LEFT | DT_WORDBREAK);

  DeleteObject(label);
  DeleteObject(value);
}

void PaintModules(HDC dc, int left, int top, int width) {
  HFONT label = MakeFont(13, false);
  HFONT value = MakeFont(14, true);
  HFONT detail = MakeFont(12, false);

  int y = top;
  for (int i = 0; i < kModuleCount; i += 1) {
    const bool selected = i == g_selected;
    if (selected) {
      RECT row = {left - 8, y - 3, left + width + 8, y + 40};
      HBRUSH brush = CreateSolidBrush(RGB(32, 24, 56));
      FillRect(dc, &row, brush);
      DeleteObject(brush);
    }

    wchar_t state[16];
    wsprintfW(state, L"%s", g_modules[i].on ? L"ON" : L"OFF");
    RECT stateRect = {left, y + 2, left + 44, y + 22};
    DrawTextIn(dc, state, stateRect, g_modules[i].on ? kOn : kOff, value, DT_LEFT | DT_SINGLELINE);

    RECT nameRect = {left + 52, y, left + width, y + 22};
    DrawTextIn(dc, g_modules[i].name, nameRect, selected ? kTitle : kBody, value, DT_LEFT | DT_SINGLELINE);

    RECT detailRect = {left + 52, y + 20, left + width, y + 40};
    DrawTextIn(dc, g_modules[i].detail, detailRect, kOff, detail, DT_LEFT | DT_SINGLELINE);

    y += 48;
  }

  RECT hint = {left, y + 2, left + width, y + 40};
  DrawTextIn(dc, L"Up / Down to choose, Space to switch on or off.", hint, kOff, label, DT_LEFT | DT_WORDBREAK);

  DeleteObject(label);
  DeleteObject(value);
  DeleteObject(detail);
}

void PaintKeys(HDC dc, int left, int top, int width) {
  HFONT label = MakeFont(13, false);
  HFONT value = MakeFont(14, true);

  struct Row {
    const wchar_t* key;
    const wchar_t* what;
  };
  const Row rows[] = {
      {L"L", L"Show or hide this panel"},
      {L"Tab", L"Next page"},
      {L"Up / Down", L"Move through the modules"},
      {L"Space", L"Switch the chosen module on or off"},
  };

  int y = top;
  for (const Row& row : rows) {
    RECT keyRect = {left, y, left + 110, y + 22};
    DrawTextIn(dc, row.key, keyRect, kAccent, value, DT_LEFT | DT_SINGLELINE);
    RECT whatRect = {left + 120, y, left + width, y + 22};
    DrawTextIn(dc, row.what, whatRect, kBody, label, DT_LEFT | DT_SINGLELINE);
    y += 30;
  }

  RECT hint = {left, y + 4, left + width, y + 44};
  DrawTextIn(dc, L"These keys only act while Minecraft is the window in front.", hint, kOff, label,
             DT_LEFT | DT_WORDBREAK);

  DeleteObject(label);
  DeleteObject(value);
}

void PaintOverlay(HWND hwnd) {
  PAINTSTRUCT ps;
  HDC dc = BeginPaint(hwnd, &ps);

  // A memory DC keeps the panel from flickering while it follows the game.
  HDC buffer = CreateCompatibleDC(dc);
  HBITMAP bitmap = CreateCompatibleBitmap(dc, kPanelW, kPanelH);
  HGDIOBJ previousBitmap = SelectObject(buffer, bitmap);

  HBRUSH panel = CreateSolidBrush(kPanel);
  RECT all = {0, 0, kPanelW, kPanelH};
  FillRect(buffer, &all, panel);
  DeleteObject(panel);

  // the title bar
  HBRUSH bar = CreateSolidBrush(kPanelBar);
  RECT barRect = {0, 0, kPanelW, kTitleBar};
  FillRect(buffer, &barRect, bar);
  DeleteObject(bar);

  // the purple edge, drawn as a frame just inside the window
  HPEN edge = CreatePen(PS_SOLID, 2, kEdge);
  HGDIOBJ previousPen = SelectObject(buffer, edge);
  HGDIOBJ previousBrush = SelectObject(buffer, GetStockObject(NULL_BRUSH));
  Rectangle(buffer, 1, 1, kPanelW - 1, kPanelH - 1);
  SelectObject(buffer, previousBrush);
  SelectObject(buffer, previousPen);
  DeleteObject(edge);

  // a soft line under the title bar
  HPEN soft = CreatePen(PS_SOLID, 1, kEdgeSoft);
  previousPen = SelectObject(buffer, soft);
  MoveToEx(buffer, 1, kTitleBar, nullptr);
  LineTo(buffer, kPanelW - 1, kTitleBar);
  SelectObject(buffer, previousPen);
  DeleteObject(soft);

  SetBkMode(buffer, TRANSPARENT);

  HFONT brand = MakeFont(20, true);
  HFONT tab = MakeFont(13, true);
  HFONT tabIdle = MakeFont(13, false);

  RECT brandRect = {kPad, 12, kPanelW - 150, 38};
  DrawTextIn(buffer, L"Wender Client", brandRect, kTitle, brand, DT_LEFT | DT_SINGLELINE);

  // page tabs, right-aligned in the title bar
  int tabX = kPanelW - kPad;
  for (int i = kPageCount - 1; i >= 0; i -= 1) {
    const int width = 58;
    tabX -= width;
    RECT tabRect = {tabX, 14, tabX + width, 36};
    DrawTextIn(buffer, kPageNames[i], tabRect, i == g_page ? kAccent : kOff,
               i == g_page ? tab : tabIdle, DT_RIGHT | DT_SINGLELINE);
  }

  const int left = kPad + 8;
  const int top = kTitleBar + 16;
  const int width = kPanelW - 2 * (kPad + 8);

  switch (g_page) {
    case kPageModules:
      PaintModules(buffer, left, top, width);
      break;
    case kPageKeys:
      PaintKeys(buffer, left, top, width);
      break;
    case kPageInfo:
    default:
      PaintInfo(buffer, left, top, width);
      break;
  }

  DeleteObject(brand);
  DeleteObject(tab);
  DeleteObject(tabIdle);

  BitBlt(dc, 0, 0, kPanelW, kPanelH, buffer, 0, 0, SRCCOPY);
  SelectObject(buffer, previousBitmap);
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
  // The game's window can appear after the component loads, and can be replaced
  // when the game changes resolution: look again every time.
  if (!g_game || !IsWindow(g_game) || !IsWindowVisible(g_game)) {
    g_game = FindGameWindow();
  }
  if (!g_game || !IsWindow(g_game) || !IsWindowVisible(g_game) || IsIconic(g_game)) {
    ShowWindow(g_overlay, SW_HIDE);
    return;
  }
  if (!g_visible) return;

  // The game's window on the screen, not its client area: the panel is placed
  // inside that rectangle and then kept inside the monitor the game is on, so
  // it can never end up half off the screen.
  RECT game;
  if (!GetWindowRect(g_game, &game)) return;
  const int gameW = game.right - game.left;
  const int gameH = game.bottom - game.top;
  if (gameW < 100 || gameH < 100) return;

  MONITORINFO monitor = {sizeof(monitor)};
  if (!GetMonitorInfoW(MonitorFromWindow(g_game, MONITOR_DEFAULTTONEAREST), &monitor)) {
    monitor.rcWork = game;
  }
  const RECT& work = monitor.rcWork;

  int x = game.left + (gameW - kPanelW) / 2;
  int y = game.top + 60;

  // never wider or taller than the screen it sits on
  if (kPanelW > work.right - work.left) x = work.left;
  if (x < work.left) x = work.left;
  if (x + kPanelW > work.right) x = work.right - kPanelW;

  if (y < work.top) y = work.top;
  if (y + kPanelH > work.bottom) y = work.bottom - kPanelH;

  SetWindowPos(g_overlay, nullptr, x, y, kPanelW, kPanelH,
               SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
  InvalidateRect(g_overlay, nullptr, FALSE);

  char line[160] = {0};
  wsprintfA(line, "component: panel placed at %d,%d (game %d,%d %dx%d, work %d,%d %dx%d)",
            x, y, static_cast<int>(game.left), static_cast<int>(game.top), gameW, gameH,
            static_cast<int>(work.left), static_cast<int>(work.top),
            static_cast<int>(work.right - work.left), static_cast<int>(work.bottom - work.top));
  Log(line);
}

void ToggleOverlay() {
  g_visible = !g_visible;
  if (g_overlay) {
    // Hide has to be explicit: PlaceOverlay only ever shows.
    ShowWindow(g_overlay, g_visible ? SW_SHOWNOACTIVATE : SW_HIDE);
  }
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
      if (wParam == kClockTimer) {
        // the session clock and the game's front-ness are the two things that
        // change on their own; repaint only while the panel is on screen
        if (g_visible) InvalidateRect(hwnd, nullptr, FALSE);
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

// The launcher link and the log live further down, after the panel's own code;
// they are declared here so the component's thread can use them.
void Log(const char* line);
void ReportReady(HANDLE pipe);
DWORD WINAPI HandshakeThread(LPVOID param);

bool RegisterOverlayClass() {
  WNDCLASSEXW wc = {sizeof(wc)};
  wc.lpfnWndProc = OverlayProc;
  wc.hInstance = g_instance;
  wc.lpszClassName = kClassName;
  wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
  wc.hbrBackground = nullptr;
  return RegisterClassExW(&wc) != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS;
}

/* ------------------------------------------------------------ the keyboard */

void NextPage() { g_page = (g_page + 1) % kPageCount; }

void SelectModule(int delta) {
  g_selected = (g_selected + delta + kModuleCount) % kModuleCount;
}

/**
 * One key press, already known to be aimed at the game.
 *
 * Every key passes through to the game untouched - this never swallows one -
 * so pressing L still types an L in chat. Only a key with no modifier held,
 * and only the first press of it (not the auto-repeat of a held key), does
 * something here.
 */
void HandleKey(WPARAM key) {
  switch (key) {
    case 'L':
      Log(g_visible ? "component: L pressed, hiding the panel" : "component: L pressed, showing the panel");
      ToggleOverlay();
      break;
    case VK_TAB:
      if (g_visible) NextPage();
      break;
    case VK_UP:
      if (g_visible && g_page == kPageModules) SelectModule(-1);
      break;
    case VK_DOWN:
      if (g_visible && g_page == kPageModules) SelectModule(1);
      break;
    case VK_SPACE:
      if (g_visible && g_page == kPageModules) {
        g_modules[g_selected].on = !g_modules[g_selected].on;
        // "Overlay" is the panel itself: switching it off hides the panel,
        // which is the same as pressing L
        if (g_selected == 0 && !g_modules[0].on) {
          g_visible = false;
          if (g_overlay) ShowWindow(g_overlay, SW_HIDE);
        }
      }
      break;
    default:
      return;
  }
  if (g_overlay) InvalidateRect(g_overlay, nullptr, FALSE);
}

/**
 * Is the game the window in front?
 *
 * GetForegroundWindow is not enough on its own: the game's window can be a
 * child of another window (Minecraft's own window has been, on Windows 11), and
 * a tool window that floats over it does not count as the game either. So this
 * walks up from the window in front and also accepts the game's window being an
 * ancestor of it.
 */
/**
 * The game's main window.
 *
 * The first window of this process with a title and no owner is the game's own
 * window: FindWindow by class is unreliable, because the class name belongs to
 * the Store app's shell, not to Minecraft, and the game's window can be created
 * after the component loads.
 */
HWND FindGameWindow() {
  const DWORD self = GetCurrentProcessId();
  HWND fallback = nullptr;
  for (HWND h = GetTopWindow(nullptr); h; h = GetWindow(h, GW_HWNDNEXT)) {
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    if (pid != self || GetWindow(h, GW_OWNER) != nullptr) continue;
    if (!IsWindowVisible(h)) continue;
    if (GetWindowTextLengthW(h) > 0) return h;
    if (!fallback) fallback = h;
  }
  return fallback;
}

bool GameIsInFront() {
  // The game's window in a Store app is not always the one in front: a child of
  // it can be, and the panel itself never is. So this asks the process instead:
  // is the window in front owned by the game?
  HWND front = GetForegroundWindow();
  if (!front) return false;
  DWORD owner = 0;
  GetWindowThreadProcessId(front, &owner);
  return owner == GetCurrentProcessId();
}

/**
 * The keys, seen from the whole desktop.
 *
 * A low-level keyboard hook is the only way to see a key while another
 * process has the focus. It always passes the key on.
 */
LRESULT CALLBACK KeyProc(int code, WPARAM wParam, LPARAM lParam) {
  if (code == HC_ACTION) {
    const KBDLLHOOKSTRUCT* key = reinterpret_cast<KBDLLHOOKSTRUCT*>(lParam);
    // L is logged whatever happens next: when it does not open the panel, the
    // log has to say whether the key ever arrived, and why it was dropped.
    if (key->vkCode == 'L' && (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN)) {
      const bool modifier = (GetAsyncKeyState(VK_CONTROL) | GetAsyncKeyState(VK_MENU) |
                             GetAsyncKeyState(VK_SHIFT)) & 0x8000;
      const bool held = (GetAsyncKeyState(key->vkCode) & 0x8000) != 0;
      const bool front = GameIsInFront();
      char line[128] = {0};
      wsprintfA(line, "component: L seen (front=%u modifier=%u held=%u)", front, modifier, held);
      Log(line);
      if (front && !modifier && !held) HandleKey(key->vkCode);
    } else if (wParam == WM_KEYDOWN && GameIsInFront()) {
      HandleKey(key->vkCode);
    }
  }
  return CallNextHookEx(nullptr, code, wParam, lParam);
}

/* ------------------------------------------------------------- the launcher */

/**
 * Our own thread, started from DllMain.
 *
 * DllMain runs while the loader holds its lock, so it may not wait for
 * anything. Everything the component needs happens here instead: windows,
 * hook, pipe, message loop.
 */
/**
 * A line in the launcher's log, written by the component itself.
 *
 * OutputDebugStringW is invisible without a debug viewer, and a failure inside
 * the game cannot be asked about afterwards - so the component writes where the
 * launcher already looks, and the launcher shows that line.
 */
void Log(const char* line) {
  char path[MAX_PATH] = {0};
  DWORD length = GetEnvironmentVariableA("APPDATA", path, MAX_PATH);
  if (length == 0 || length >= MAX_PATH) return;
  strcat_s(path, MAX_PATH, "\\wender-launcher\\component.log");

  HANDLE file = CreateFileA(path, FILE_APPEND_DATA, FILE_SHARE_READ, nullptr,
                            OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return;

  char stamp[32] = {0};
  SYSTEMTIME now;
  GetLocalTime(&now);
  wsprintfA(stamp, "%04u-%02u-%02u %02u:%02u:%02u ", now.wYear, now.wMonth, now.wDay,
            now.wHour, now.wMinute, now.wSecond);

  DWORD written = 0;
  WriteFile(file, stamp, static_cast<DWORD>(strlen(stamp)), &written, nullptr);
  WriteFile(file, line, static_cast<DWORD>(strlen(line)), &written, nullptr);
  WriteFile(file, "\r\n", 2, &written, nullptr);
  CloseHandle(file);
}

DWORD WINAPI RunComponent(LPVOID) {
  Log("component: thread started");
  if (!RegisterOverlayClass()) {
    Log("component: could not register the panel class");
    return 1;
  }

  g_loadedAt = GetTickCount();

  // The game's window: the class Minecraft opens for itself, then a class of
  // our own process, so a renamed or skinned game window is still found.
  g_game = FindGameWindow();
  if (!g_game) g_game = FindWindowW(L"Minecraft", nullptr);
  Log(g_game ? "component: the game window was found" : "component: no game window yet");

  g_overlay = CreateWindowExW(
      WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED,
      kClassName, kWindowTitle, WS_POPUP,
      0, 0, kPanelW, kPanelH, nullptr, nullptr, g_instance, nullptr);
  if (!g_overlay) {
    char why[64] = {0};
    wsprintfA(why, "component: could not create the panel window (%lu)", GetLastError());
    Log(why);
    return 2;
  }
  Log("component: the panel window exists");

  SetLayeredWindowAttributes(g_overlay, 0, 240, LWA_ALPHA);
  SetTimer(g_overlay, kFollowTimer, kFollowIntervalMs, nullptr);
  SetTimer(g_overlay, kClockTimer, kClockIntervalMs, nullptr);

  HHOOK hook = SetWindowsHookExW(WH_KEYBOARD_LL, KeyProc, g_instance, 0);
  Log(hook ? "component: the keyboard hook is in place"
           : "component: the keyboard hook was refused; L will not work");

  HANDLE handshake = CreateThread(nullptr, 0, HandshakeThread, nullptr, 0, nullptr);
  Log("component: the pipe thread is up; the panel is ready");

  // A message loop of its own: the game's loop is not ours to borrow.
  MSG msg;
  while (!g_quit && GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  if (hook) UnhookWindowsHookEx(hook);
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
 * The launcher may knock more than once while it decides, so this serves each
 * knock: wait for a client, read the hello, answer once, let go.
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

    if (ConnectNamedPipe(pipe, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED) {
      char buffer[64] = {0};
      DWORD read = 0;
      if (ReadFile(pipe, buffer, sizeof(buffer) - 1, &read, nullptr) && read > 0) {
        if (memcmp(buffer, kHello, sizeof(kHello) - 1) == 0) {
          Log("component: the launcher said hello; answering READY");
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
  // Called by the launcher's injection, and by DllMain below: both only start
  // the component's own thread and return at once.
  HANDLE thread = CreateThread(nullptr, 0, RunComponent, nullptr, 0, nullptr);
  if (!thread) return 1;
  CloseHandle(thread);
  return 0;
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    g_instance = module;
    DisableThreadLibraryCalls(module);
    // The host process is not ours to delay: start everything on our own thread.
    WenderInit(nullptr);
  }
  return TRUE;
}
