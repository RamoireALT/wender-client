// WENDER Client - overlay + HUD editor for Minecraft Bedrock (Windows, D3D11)
// Build: see ../build.sh
#define WIDL_EXPLICIT_AGGREGATE_RETURNS
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>
#include <icmpapi.h>
#include <algorithm>
#include <cmath>
#include <cstdarg>
#include <d3d11.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <dxgi.h>
#include <deque>
#include <string>
#include <vector>
#include <cstdio>
#include <cstring>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <sstream>

#include "imgui.h"
#include "imgui_impl_win32.h"
#include "imgui_impl_dx11.h"
#include "imgui_impl_dx12.h"
#include "MinHook.h"

extern IMGUI_IMPL_API LRESULT ImGui_ImplWin32_WndProcHandler(HWND, UINT, WPARAM, LPARAM);

// ---------------------------------------------------------------- palette / data model
static ImVec4 Mul(ImVec4 c, float f) { return ImVec4(std::min(c.x * f, 1.f), std::min(c.y * f, 1.f), std::min(c.z * f, 1.f), c.w); }
static ImVec4 WithA(ImVec4 c, float a) { c.w = a; return c; }

static const ImVec4 kPurple    = ImVec4(75 / 255.f, 46 / 255.f, 131 / 255.f, 1.0f);   // #4B2E83
static const ImVec4 kGray      = ImVec4(0.115f, 0.115f, 0.130f, 1.0f);                // dark gray
static const ImVec4 kGrayLight = ImVec4(0.18f, 0.18f, 0.20f, 1.0f);

struct Config {
    int    menuKey   = 'L';
    float  dim       = 0.45f;     // how much the screen darkens while the client is open
    float  menuAlpha = 0.92f;
    ImVec4 accent    = kPurple;
} g_cfg;
static ImVec4 Acc()  { return g_cfg.accent; }
static ImVec4 AccL() { return Mul(g_cfg.accent, 1.45f); }
static ImVec4 AccD() { return Mul(g_cfg.accent, 0.72f); }

struct Style {
    ImVec4 bg     = ImVec4(kGray.x, kGray.y, kGray.z, 0.65f);
    ImVec4 text   = ImVec4(0.93f, 0.92f, 0.97f, 1.0f);
    ImVec4 border = ImVec4(kPurple.x, kPurple.y, kPurple.z, 0.90f);
    ImVec4 accent = ImVec4(0.41f, 0.275f, 0.69f, 1.0f);
    float rounding = 6, borderSize = 1, padding = 8, scale = 1;
    bool showBg = true, showBorder = true, shadow = false;
};

struct Module {
    const char* id; const char* label; const char* desc;
    bool enabled; float x, y; bool dirtyPos;
    bool preview;                 // needs in-game data we cannot read yet -> editor preview only
    Style st; bool b[4]; char txt[32];
    float w = 0, h = 0;
    Style defSt; bool defB[4]; float defX, defY;
};
enum { M_WATERMARK, M_FPS, M_CPS, M_KEYS, M_CLOCK, M_PING, M_ARMOR, M_DURA, M_SPRINT, M_LOWHP };
static std::vector<Module> g_mods;

static void AddMod(const char* id, const char* label, const char* desc, bool en, float x, float y, bool preview,
                   bool b0 = false, bool b1 = false, bool b2 = false, bool b3 = false, const char* txt = "") {
    Module m = {}; m.id = id; m.label = label; m.desc = desc; m.enabled = en; m.x = x; m.y = y; m.dirtyPos = true; m.preview = preview;
    m.st = Style(); m.b[0] = b0; m.b[1] = b1; m.b[2] = b2; m.b[3] = b3;
    strncpy(m.txt, txt, 31);
    m.defSt = m.st; memcpy(m.defB, m.b, sizeof(m.b)); m.defX = x; m.defY = y;
    g_mods.push_back(m);
}
static void InitModules() {
    g_mods.clear();
    AddMod("watermark", "Watermark",  "Client name tag",               true,  10,  10, false, 0,0,0,0, "WENDER Client");
    AddMod("fps",       "FPS",        "Frames per second",             true,  10,  52, false, 1);
    AddMod("cps",       "CPS",        "Clicks per second",             true,  10,  94, false, 1);
    AddMod("keys",      "Keystrokes", "WASD, mouse and space",         true,  10, 136, false, 1, 1);
    AddMod("clock",     "Clock",      "Local time",                    false, 10, 290, false, 1, 1);
    AddMod("ping",      "Ping",       "Server latency (0 when offline)", true, 10, 332, false, 1);
    AddMod("armor",     "Armor HUD",  "Worn armor and durability",     false, 10, 374, true,  1, 1, 1);
    AddMod("dura",      "Item Durability", "Durability of held item",  false, 10, 520, true,  1);
    AddMod("sprint",    "Toggle Sprint", "Tap W once to keep sprinting", true, 10, 560, false, 1);
    AddMod("lowhp",     "Low Health Glow", "Red screen edges at low HP", true, 10, 602, true, 1);
    g_mods.back().st.accent = ImVec4(0.9f, 0.1f, 0.1f, 1.0f); g_mods.back().defSt = g_mods.back().st;
}

// ---------------------------------------------------------------- config
static std::string g_dir, g_iniPath, g_logPath;

static void Log(const char* fmt, ...) {
    FILE* f = fopen(g_logPath.c_str(), "a");
    if (!f) return;
    va_list a; va_start(a, fmt); vfprintf(f, fmt, a); va_end(a);
    fputc('\n', f); fclose(f);
}

static void PutS(const char* sec, const char* k, const std::string& v) { WritePrivateProfileStringA(sec, k, v.c_str(), g_iniPath.c_str()); }
static void PutF(const char* sec, const char* k, float v) { PutS(sec, k, std::to_string(v)); }
static void PutC(const char* sec, const char* k, ImVec4 c) { char b[96]; snprintf(b, 96, "%.4f,%.4f,%.4f,%.4f", c.x, c.y, c.z, c.w); PutS(sec, k, b); }
static float GetF(const char* s, const char* k, float d) {
    char buf[64]; char def[64]; snprintf(def, 64, "%f", d);
    GetPrivateProfileStringA(s, k, def, buf, 64, g_iniPath.c_str());
    return (float)atof(buf);
}
static ImVec4 GetC(const char* s, const char* k, ImVec4 d) {
    char buf[96] = {};
    GetPrivateProfileStringA(s, k, "", buf, 96, g_iniPath.c_str());
    float r, g, b, a;
    if (sscanf(buf, "%f,%f,%f,%f", &r, &g, &b, &a) == 4) return ImVec4(r, g, b, a);
    return d;
}

static void SaveConfig() {
    PutS("general", "menuKey", std::to_string(g_cfg.menuKey));
    PutF("general", "dim", g_cfg.dim);
    PutF("general", "menuAlpha", g_cfg.menuAlpha);
    PutC("general", "accent", g_cfg.accent);
    for (auto& m : g_mods) {
        const char* s = m.id;
        PutS(s, "enabled", m.enabled ? "1" : "0");
        PutF(s, "x", m.x); PutF(s, "y", m.y);
        PutC(s, "bg", m.st.bg); PutC(s, "text", m.st.text); PutC(s, "border", m.st.border); PutC(s, "accent", m.st.accent);
        PutF(s, "rounding", m.st.rounding); PutF(s, "borderSize", m.st.borderSize); PutF(s, "padding", m.st.padding); PutF(s, "scale", m.st.scale);
        PutS(s, "showBg", m.st.showBg ? "1" : "0"); PutS(s, "showBorder", m.st.showBorder ? "1" : "0"); PutS(s, "shadow", m.st.shadow ? "1" : "0");
        for (int i = 0; i < 4; i++) PutS(s, (std::string("b") + std::to_string(i)).c_str(), m.b[i] ? "1" : "0");
        PutS(s, "txt", m.txt);
    }
}

static void LoadConfig() {
    g_cfg.menuKey   = (int)GetF("general", "menuKey", 'L');
    g_cfg.dim       = GetF("general", "dim", 0.45f);
    g_cfg.menuAlpha = GetF("general", "menuAlpha", 0.92f);
    g_cfg.accent    = GetC("general", "accent", kPurple);
    for (auto& m : g_mods) {
        const char* s = m.id;
        m.enabled = GetF(s, "enabled", m.enabled ? 1.f : 0.f) != 0.f;
        m.x = GetF(s, "x", m.x); m.y = GetF(s, "y", m.y);
        m.st.bg = GetC(s, "bg", m.st.bg); m.st.text = GetC(s, "text", m.st.text);
        m.st.border = GetC(s, "border", m.st.border); m.st.accent = GetC(s, "accent", m.st.accent);
        m.st.rounding = GetF(s, "rounding", m.st.rounding); m.st.borderSize = GetF(s, "borderSize", m.st.borderSize);
        m.st.padding = GetF(s, "padding", m.st.padding); m.st.scale = GetF(s, "scale", m.st.scale);
        m.st.showBg = GetF(s, "showBg", m.st.showBg) != 0.f; m.st.showBorder = GetF(s, "showBorder", m.st.showBorder) != 0.f;
        m.st.shadow = GetF(s, "shadow", m.st.shadow) != 0.f;
        for (int i = 0; i < 4; i++) m.b[i] = GetF(s, (std::string("b") + std::to_string(i)).c_str(), m.b[i]) != 0.f;
        char buf[32] = {};
        GetPrivateProfileStringA(s, "txt", m.txt, buf, 32, g_iniPath.c_str());
        if (buf[0]) strncpy(m.txt, buf, 31);
        m.dirtyPos = true;
    }
}

// ---------------------------------------------------------------- resource pack installer
namespace fs = std::filesystem;
static std::string ReadAll(const fs::path& p) { std::ifstream f(p, std::ios::binary); std::stringstream ss; ss << f.rdbuf(); return ss.str(); }

static bool ParseManifest(const fs::path& m, std::string& uuid, std::string& ver) {
    std::string t = ReadAll(m);
    size_t h = t.find("\"header\""); if (h == std::string::npos) return false;
    size_t u = t.find("\"uuid\"", h); if (u == std::string::npos) return false;
    size_t q1 = t.find('"', t.find(':', u) + 1), q2 = t.find('"', q1 + 1);
    uuid = t.substr(q1 + 1, q2 - q1 - 1);
    size_t v = t.find("\"version\"", h); if (v == std::string::npos) return false;
    size_t b = t.find('[', v), e = t.find(']', b);
    ver.clear(); for (size_t i = b; i <= e; i++) if (!isspace((unsigned char)t[i])) ver += t[i];
    return true;
}

static void InstallPack() {
    try {
        fs::path src = "C:\\ProgramData\\WenderClient\\pack";
        std::error_code ec;
        if (!fs::exists(src, ec)) { Log("pack: folder %s not found (put your pack there)", src.string().c_str()); return; }
        fs::path root = src;
        if (!fs::exists(root / "manifest.json", ec))
            for (auto& e : fs::directory_iterator(src, ec))
                if (e.is_directory() && fs::exists(e.path() / "manifest.json", ec)) { root = e.path(); break; }
        if (!fs::exists(root / "manifest.json", ec)) { Log("pack: manifest.json not found in %s", src.string().c_str()); return; }
        std::string uuid, ver;
        if (!ParseManifest(root / "manifest.json", uuid, ver)) { Log("pack: could not read uuid/version from manifest.json"); return; }

        char appdata[MAX_PATH] = {}, local[MAX_PATH] = {};
        GetEnvironmentVariableA("APPDATA", appdata, MAX_PATH);
        GetEnvironmentVariableA("LOCALAPPDATA", local, MAX_PATH);
        fs::path cands[2] = {
            fs::path(appdata) / "Minecraft Bedrock" / "Users" / "Shared" / "games" / "com.mojang",
            fs::path(local) / "Packages" / "Microsoft.MinecraftUWP_8wekyb3d8bbwe" / "LocalState" / "games" / "com.mojang" };
        fs::path com;
        for (auto& c : cands) if (fs::exists(c, ec)) { com = c; break; }
        if (com.empty()) { Log("pack: com.mojang folder not found (%s | %s)", cands[0].string().c_str(), cands[1].string().c_str()); return; }

        fs::path dst = com / "resource_packs" / "WenderPack";
        fs::remove_all(dst, ec);
        fs::create_directories(dst, ec);
        fs::copy(root, dst, fs::copy_options::recursive | fs::copy_options::overwrite_existing, ec);
        if (ec) { Log("pack: copy failed: %s", ec.message().c_str()); return; }

        fs::path gj = com / "minecraftpe" / "global_resource_packs.json";
        fs::create_directories(gj.parent_path(), ec);
        std::string entry = "{\"pack_id\":\"" + uuid + "\",\"version\":" + ver + "}";
        std::string cur = fs::exists(gj, ec) ? ReadAll(gj) : "";
        if (cur.find(uuid) != std::string::npos) { Log("pack: already registered (%s)", uuid.c_str()); }
        else {
            size_t b = cur.find('[');
            std::string out;
            if (b == std::string::npos) out = "[" + entry + "]";
            else {
                size_t e = cur.find(']', b);
                bool empty = true; for (size_t i = b + 1; i < e; i++) if (!isspace((unsigned char)cur[i])) { empty = false; break; }
                out = cur.substr(0, b + 1) + entry + (empty ? "" : ",") + cur.substr(b + 1);
            }
            std::ofstream(gj, std::ios::binary | std::ios::trunc) << out;
            Log("pack: registered %s in %s", uuid.c_str(), gj.string().c_str());
        }
        Log("pack: installed to %s", dst.string().c_str());
    } catch (...) { Log("pack: exception during install"); }
}

// ---------------------------------------------------------------- state
typedef HRESULT(__stdcall* PresentFn)(IDXGISwapChain*, UINT, UINT);
typedef HRESULT(__stdcall* ResizeFn)(IDXGISwapChain*, UINT, UINT, UINT, DXGI_FORMAT, UINT);
typedef BOOL(WINAPI* SetCursorPosFn)(int, int);
typedef HRESULT(__stdcall* Present1Fn)(IDXGISwapChain*, UINT, UINT, const DXGI_PRESENT_PARAMETERS*);
typedef HRESULT(__stdcall* Resize1Fn)(IDXGISwapChain*, UINT, UINT, UINT, DXGI_FORMAT, UINT, const UINT*, IUnknown* const*);
static Present1Fn oPresent1 = nullptr;
static Resize1Fn  oResize1 = nullptr;
static IDXGISwapChain* g_sc12 = nullptr;
static bool g_failed = false;
static bool g_inPresent = false;

static PresentFn oPresent = nullptr;
static ResizeFn  oResize  = nullptr;
static SetCursorPosFn oSetCursorPos = nullptr;
static WNDPROC   oWndProc = nullptr;

enum Api { API_NONE, API_DX11, API_DX12 };
static Api g_api = API_NONE;

// ---- DX12 state
struct Frame12 { ID3D12CommandAllocator* alloc = nullptr; ID3D12Resource* buf = nullptr; D3D12_CPU_DESCRIPTOR_HANDLE rtv = {}; UINT64 fv = 0; };
typedef void(__stdcall* ExecFn)(ID3D12CommandQueue*, UINT, ID3D12CommandList* const*);
static ExecFn oExec = nullptr;
static ID3D12Device* g_dev12 = nullptr;
static ID3D12CommandQueue* g_queue = nullptr;
static ID3D12DescriptorHeap *g_rtvHeap = nullptr, *g_srvHeap = nullptr;
static ID3D12GraphicsCommandList* g_cl = nullptr;
static ID3D12Fence* g_fence = nullptr;
static HANDLE g_fevent = nullptr;
static UINT64 g_fval = 0;
static std::vector<Frame12> g_frames;
static bool g_bufsOk = false;
static DXGI_FORMAT g_fmt = DXGI_FORMAT_R8G8B8A8_UNORM;

static HWND g_hwnd = nullptr;
static ID3D11Device* g_dev = nullptr;
static ID3D11DeviceContext* g_ctx = nullptr;
static ID3D11RenderTargetView* g_rtv = nullptr;
static bool g_init = false;
static bool g_open = false;
static bool g_capturing = false;
static bool g_prevKey[256] = {};
static HMODULE g_self = nullptr;
static volatile bool g_unload = false;

// CPS tracking
static std::deque<double> g_clicksL, g_clicksR;
static bool g_prevL = false, g_prevR = false;
static double Now() {
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

static std::string KeyName(int vk) {
    char buf[64] = {};
    UINT sc = MapVirtualKeyA(vk, MAPVK_VK_TO_VSC);
    if (GetKeyNameTextA((LONG)(sc << 16), buf, 64) > 0) return buf;
    return "VK " + std::to_string(vk);
}

// ---------------------------------------------------------------- hooks
static BOOL WINAPI hkSetCursorPos(int x, int y) {
    if (g_open) return TRUE;               // don't let the game re-centre the cursor while menu is open
    return oSetCursorPos(x, y);
}

static LRESULT CALLBACK hkWndProc(HWND h, UINT m, WPARAM w, LPARAM l) {
    if (g_init) ImGui_ImplWin32_WndProcHandler(h, m, w, l);
    if (g_open) {
        switch (m) {
        case WM_LBUTTONDOWN: case WM_LBUTTONUP: case WM_LBUTTONDBLCLK:
        case WM_RBUTTONDOWN: case WM_RBUTTONUP: case WM_MBUTTONDOWN: case WM_MBUTTONUP:
        case WM_MOUSEWHEEL: case WM_MOUSEMOVE: case WM_KEYDOWN: case WM_KEYUP:
        case WM_SYSKEYDOWN: case WM_SYSKEYUP: case WM_CHAR: case WM_INPUT:
            return 0;
        }
    }
    return CallWindowProcW(oWndProc, h, m, w, l);
}

// ---------------------------------------------------------------- ping (network-based, no game memory needed)
typedef int (WSAAPI* SendToFn)(SOCKET, const char*, int, int, const sockaddr*, int);
typedef int (WSAAPI* WSASendToFn)(SOCKET, LPWSABUF, DWORD, LPDWORD, DWORD, const sockaddr*, int, LPWSAOVERLAPPED, LPWSAOVERLAPPED_COMPLETION_ROUTINE);
static SendToFn    oSendTo = nullptr;
static WSASendToFn oWSASendTo = nullptr;

struct Dest { double t; uint32_t ip; uint16_t port; };
static Dest g_ring[512]; static int g_ringPos = 0;
static SRWLOCK g_ringLock = SRWLOCK_INIT;
static volatile int  g_pingMs = 0;       // 0 = not on a server, -1 = on a server but unmeasurable
static volatile bool g_onServer = false;
static HANDLE g_pingThread = nullptr;

static void NoteDest(const sockaddr* a, int len) {
    if (!a || len < (int)sizeof(sockaddr_in) || a->sa_family != AF_INET) return;
    const sockaddr_in* in = (const sockaddr_in*)a;
    uint32_t ip = ntohl(in->sin_addr.s_addr); uint16_t port = ntohs(in->sin_port);
    uint32_t a8 = ip >> 24;
    if (ip == 0 || a8 == 10 || a8 == 127 || a8 >= 224 || (ip >> 16) == 0xC0A8 || (ip >> 20) == 0xAC1 || (ip >> 16) == 0xA9FE) return;  // private/local/multicast
    if (port == 53 || port == 123 || port == 3478 || port == 3479 || port == 5353) return;  // DNS, NTP, STUN
    AcquireSRWLockExclusive(&g_ringLock);
    g_ring[g_ringPos] = { Now(), in->sin_addr.s_addr, in->sin_port };
    g_ringPos = (g_ringPos + 1) % 512;
    ReleaseSRWLockExclusive(&g_ringLock);
}
static int WSAAPI hkSendTo(SOCKET s, const char* b, int l, int f, const sockaddr* to, int tl) { NoteDest(to, tl); return oSendTo(s, b, l, f, to, tl); }
static int WSAAPI hkWSASendTo(SOCKET s, LPWSABUF b, DWORD n, LPDWORD sent, DWORD f, const sockaddr* to, int tl, LPWSAOVERLAPPED o, LPWSAOVERLAPPED_COMPLETION_ROUTINE c) {
    NoteDest(to, tl); return oWSASendTo(s, b, n, sent, f, to, tl, o, c);
}

static bool PickServer(uint32_t& ip, uint16_t& port) {   // the busiest public UDP destination of the last 3 s
    struct C { uint32_t ip; uint16_t port; int n; } c[16] = {}; int nc = 0;
    double now = Now();
    AcquireSRWLockShared(&g_ringLock);
    for (int i = 0; i < 512; i++) {
        const Dest& d = g_ring[i];
        if (d.t == 0 || now - d.t > 3.0) continue;
        int k = 0; for (; k < nc; k++) if (c[k].ip == d.ip && c[k].port == d.port) break;
        if (k == nc) { if (nc == 16) continue; c[nc++] = { d.ip, d.port, 0 }; }
        c[k].n++;
    }
    ReleaseSRWLockShared(&g_ringLock);
    int best = -1, bn = 0;
    for (int k = 0; k < nc; k++) if (c[k].n > bn) { bn = c[k].n; best = k; }
    if (best < 0 || bn < 15) return false;       // game servers send many packets per second
    ip = c[best].ip; port = c[best].port; return true;
}

static DWORD WINAPI PingThread(LPVOID) {
    WSADATA w; WSAStartup(MAKEWORD(2, 2), &w);
    SOCKET s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    DWORD to = 900; setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&to, sizeof(to));
    HANDLE ic = IcmpCreateFile();
    static const unsigned char magic[16] = { 0x00,0xff,0xff,0x00,0xfe,0xfe,0xfe,0xfe,0xfd,0xfd,0xfd,0xfd,0x12,0x34,0x56,0x78 };
    while (!g_unload) {
        for (int i = 0; i < 20 && !g_unload; i++) Sleep(100);
        uint32_t ip; uint16_t port;
        if (!PickServer(ip, port)) { g_onServer = false; g_pingMs = 0; continue; }
        g_onServer = true;
        sockaddr_in a = {}; a.sin_family = AF_INET; a.sin_addr.s_addr = ip; a.sin_port = port;
        // RakNet "unconnected ping" -> "unconnected pong" round trip
        unsigned char pkt[33] = { 0x01 };
        memcpy(pkt + 9, magic, 16);
        double t0 = Now(); int ms = -1;
        sendto(s, (const char*)pkt, sizeof(pkt), 0, (sockaddr*)&a, sizeof(a));
        for (int tries = 0; tries < 4; tries++) {
            char buf[512]; sockaddr_in from; int fl = sizeof(from);
            int r = recvfrom(s, buf, sizeof(buf), 0, (sockaddr*)&from, &fl);
            if (r <= 0) break;
            if ((unsigned char)buf[0] == 0x1c && from.sin_addr.s_addr == ip) { ms = (int)((Now() - t0) * 1000.0 + 0.5); break; }
        }
        if (ms < 0 && ic != INVALID_HANDLE_VALUE) {   // fallback: ICMP echo
            char data[8] = { 'w','e','n','d','e','r',0,0 }; char reply[256];
            if (IcmpSendEcho(ic, ip, data, sizeof(data), nullptr, reply, sizeof(reply), 900) > 0) ms = (int)((ICMP_ECHO_REPLY*)reply)->RoundTripTime;
        }
        g_pingMs = ms;
    }
    if (ic != INVALID_HANDLE_VALUE) IcmpCloseHandle(ic);
    closesocket(s);
    return 0;
}

// ---------------------------------------------------------------- game-data hook point (for later: armor, durability)
// Signature scanner: patterns like "48 8B 05 ?? ?? ?? ?? 48 85 C0". Patterns are read from signatures.ini next to the config.
// Nothing reads live inventory data yet: that needs patterns found by reverse-engineering the exact game build.
struct GameData {
    bool valid = false;
    int hp = -1, maxHp = 20;       // -1 = unknown
    struct Item { bool present; int dur, max; } armor[4]; Item held;
};
static GameData g_game;

static uintptr_t ScanModule(const char* pattern) {
    HMODULE m = GetModuleHandleW(nullptr);
    auto* dos = (IMAGE_DOS_HEADER*)m; auto* nt = (IMAGE_NT_HEADERS*)((uint8_t*)m + dos->e_lfanew);
    uint8_t* base = (uint8_t*)m; size_t size = nt->OptionalHeader.SizeOfImage;
    std::vector<int> pat; std::istringstream ss(pattern); std::string tok;
    while (ss >> tok) pat.push_back(tok[0] == '?' ? -1 : (int)strtol(tok.c_str(), nullptr, 16));
    if (pat.empty()) return 0;
    for (size_t i = 0; i + pat.size() < size; i++) {
        size_t j = 0; for (; j < pat.size(); j++) if (pat[j] >= 0 && base[i + j] != (uint8_t)pat[j]) break;
        if (j == pat.size()) return (uintptr_t)(base + i);
    }
    return 0;
}
static void ResolveSignatures() {
    char names[2048] = {};
    GetPrivateProfileStringA("signatures", nullptr, "", names, sizeof(names), g_iniPath.c_str());
    int n = 0;
    for (char* p = names; *p; p += strlen(p) + 1) {
        char pat[512] = {}; GetPrivateProfileStringA("signatures", p, "", pat, sizeof(pat), g_iniPath.c_str());
        uintptr_t r = ScanModule(pat); n++;
        Log("signature '%s': %s (0x%llx)", p, r ? "FOUND" : "not found", (unsigned long long)r);
    }
    if (!n) Log("no signatures configured: armor/durability stay in preview mode");
}


// ---------------------------------------------------------------- data feed from the WENDER Data add-on (via the content log)
static volatile ULONGLONG g_dataStamp = 0;
static HANDLE g_dataThread = nullptr;

static fs::path NewestLog() {
    char ap[MAX_PATH] = {}, lp[MAX_PATH] = {};
    GetEnvironmentVariableA("APPDATA", ap, MAX_PATH); GetEnvironmentVariableA("LOCALAPPDATA", lp, MAX_PATH);
    fs::path dirs[2] = { fs::path(ap) / "Minecraft Bedrock" / "logs",
                         fs::path(lp) / "Packages" / "Microsoft.MinecraftUWP_8wekyb3d8bbwe" / "LocalState" / "logs" };
    fs::path best; fs::file_time_type bt{};
    std::error_code ec;
    for (auto& d : dirs) {
        if (!fs::exists(d, ec)) continue;
        for (auto& e : fs::directory_iterator(d, ec)) {
            if (!e.is_regular_file(ec)) continue;
            auto t = e.last_write_time(ec);
            if (best.empty() || t > bt) { best = e.path(); bt = t; }
        }
    }
    return best;
}

static void ParseDataLine(const char* p) {
    int hp, mx, d[5], m[5];
    if (sscanf(p, "WENDERDATA|%d|%d|%d,%d|%d,%d|%d,%d|%d,%d|%d,%d", &hp, &mx, &d[0], &m[0], &d[1], &m[1], &d[2], &m[2], &d[3], &m[3], &d[4], &m[4]) == 12) {
        g_game.hp = hp; g_game.maxHp = mx > 0 ? mx : 20;
        for (int i = 0; i < 4; i++) { g_game.armor[i].present = m[i] > 0; g_game.armor[i].dur = d[i]; g_game.armor[i].max = m[i]; }
        g_game.held.present = m[4] > 0; g_game.held.dur = d[4]; g_game.held.max = m[4];
        g_dataStamp = GetTickCount64();
    }
}

static DWORD WINAPI DataThread(LPVOID) {
    fs::path file; ULONGLONG lastScan = 0; uintmax_t lastSize = 0; bool loggedFile = false;
    while (!g_unload) {
        Sleep(250);
        ULONGLONG now = GetTickCount64();
        if (file.empty() || now - lastScan > 3000) { fs::path f = NewestLog(); lastScan = now; if (!f.empty() && f != file) { file = f; lastSize = 0; loggedFile = false; } }
        if (file.empty()) { g_game.valid = false; continue; }
        if (!loggedFile) { Log("data feed: watching %s", file.string().c_str()); loggedFile = true; }
        std::error_code ec; uintmax_t sz = fs::file_size(file, ec);
        if (!ec && sz != lastSize) {
            lastSize = sz;
            std::ifstream f(file, std::ios::binary);
            if (f) {
                size_t n = (size_t)std::min<uintmax_t>(sz, 65536);
                f.seekg((std::streamoff)(sz - n)); std::string buf(n, '\0'); f.read(&buf[0], n); buf.resize((size_t)f.gcount());
                size_t k = buf.rfind("WENDERDATA|");
                if (k != std::string::npos) ParseDataLine(buf.c_str() + k);
            }
        }
        g_game.valid = (GetTickCount64() - g_dataStamp) < 4000 && g_dataStamp != 0;
    }
    return 0;
}

// ---------------------------------------------------------------- style
static float g_fps = 0;
static float g_anim = 0;            // 0..1 open animation
static bool  g_editor = false;      // HUD editor mode
static int   g_page = 0;            // 0 modules, 1 settings
static int   g_sel = -1;            // module open in the customizer
static bool  g_custOpen = false, g_custPlace = false;

static void ApplyStyle() {
    ImGuiStyle& s = ImGui::GetStyle();
    s.WindowRounding = 10; s.FrameRounding = 6; s.GrabRounding = 6; s.TabRounding = 6;
    s.ChildRounding = 8; s.PopupRounding = 8; s.WindowBorderSize = 1; s.FrameBorderSize = 0;
    s.WindowPadding = ImVec2(14, 12); s.ItemSpacing = ImVec2(8, 8); s.FramePadding = ImVec2(8, 5);
    s.Alpha = std::max(g_anim, 0.0f);
    ImVec4* c = s.Colors;
    ImVec4 A = Acc(), AL = AccL(), AD = AccD();
    c[ImGuiCol_WindowBg]       = ImVec4(kGray.x, kGray.y, kGray.z, g_cfg.menuAlpha);
    c[ImGuiCol_ChildBg]        = ImVec4(kGrayLight.x, kGrayLight.y, kGrayLight.z, 0.45f);
    c[ImGuiCol_PopupBg]        = ImVec4(kGray.x, kGray.y, kGray.z, 0.97f);
    c[ImGuiCol_Border]         = WithA(A, 0.85f);
    c[ImGuiCol_TitleBg]        = WithA(AD, 0.9f);
    c[ImGuiCol_TitleBgActive]  = WithA(A, 0.95f);
    c[ImGuiCol_FrameBg]        = ImVec4(0.2f, 0.2f, 0.23f, 0.75f);
    c[ImGuiCol_FrameBgHovered] = WithA(A, 0.45f);
    c[ImGuiCol_FrameBgActive]  = WithA(A, 0.7f);
    c[ImGuiCol_CheckMark]      = AL;
    c[ImGuiCol_SliderGrab]     = A;
    c[ImGuiCol_SliderGrabActive] = AL;
    c[ImGuiCol_Button]         = WithA(A, 0.85f);
    c[ImGuiCol_ButtonHovered]  = WithA(AL, 0.95f);
    c[ImGuiCol_ButtonActive]   = AD;
    c[ImGuiCol_Header]         = WithA(A, 0.6f);
    c[ImGuiCol_HeaderHovered]  = WithA(A, 0.85f);
    c[ImGuiCol_HeaderActive]   = AL;
    c[ImGuiCol_Separator]      = WithA(A, 0.5f);
    c[ImGuiCol_Text]           = ImVec4(0.93f, 0.92f, 0.97f, 1.0f);
    c[ImGuiCol_TextDisabled]   = ImVec4(0.58f, 0.56f, 0.66f, 1.0f);
}

// ---------------------------------------------------------------- small widgets
static void DrawCog(ImDrawList* dl, ImVec2 c, float r, ImU32 col) {
    dl->AddCircle(c, r * 0.58f, col, 20, r * 0.30f);
    for (int i = 0; i < 8; i++) {
        float a = i * 0.7853982f;
        ImVec2 d(cosf(a), sinf(a));
        dl->AddLine(ImVec2(c.x + d.x * r * 0.65f, c.y + d.y * r * 0.65f), ImVec2(c.x + d.x * r, c.y + d.y * r), col, r * 0.36f);
    }
}
static bool CogButton(const char* id, float size) {
    ImVec2 p = ImGui::GetCursorScreenPos();
    ImGui::InvisibleButton(id, ImVec2(size, size));
    bool hov = ImGui::IsItemHovered(), clk = ImGui::IsItemClicked();
    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 c(p.x + size / 2, p.y + size / 2);
    dl->AddCircleFilled(c, size / 2, hov ? ImGui::GetColorU32(WithA(AccL(), 0.9f)) : IM_COL32(48, 48, 56, 230));
    DrawCog(dl, c, size * 0.32f, IM_COL32(240, 238, 250, 255));
    return clk;
}
static bool Toggle(const char* id, bool* v) {
    ImVec2 p = ImGui::GetCursorScreenPos(); const float w = 38, h = 20;
    ImGui::InvisibleButton(id, ImVec2(w, h));
    bool clk = ImGui::IsItemClicked(); if (clk) *v = !*v;
    ImDrawList* dl = ImGui::GetWindowDrawList();
    dl->AddRectFilled(p, ImVec2(p.x + w, p.y + h), *v ? ImGui::GetColorU32(Acc()) : IM_COL32(62, 62, 72, 255), h / 2);
    float kx = *v ? p.x + w - h / 2 : p.x + h / 2;
    dl->AddCircleFilled(ImVec2(kx, p.y + h / 2), h / 2 - 3, IM_COL32(245, 243, 252, 255));
    return clk;
}
static bool NavButton(const char* label, bool selected, float w) {
    ImGui::PushStyleColor(ImGuiCol_Button, selected ? WithA(Acc(), 0.95f) : ImVec4(0, 0, 0, 0));
    ImGui::PushStyleColor(ImGuiCol_ButtonHovered, WithA(AccL(), 0.6f));
    ImGui::PushStyleVar(ImGuiStyleVar_ButtonTextAlign, ImVec2(0.08f, 0.5f));
    bool r = ImGui::Button(label, ImVec2(w, 36));
    ImGui::PopStyleVar(); ImGui::PopStyleColor(2);
    return r;
}

// ---------------------------------------------------------------- HUD modules
static int CountCPS(std::deque<double>& q, double now) { while (!q.empty() && now - q.front() > 1.0) q.pop_front(); return (int)q.size(); }

static bool BeginModule(Module& m, bool editing) {
    ImGuiWindowFlags f = ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_AlwaysAutoResize | ImGuiWindowFlags_NoSavedSettings |
        ImGuiWindowFlags_NoFocusOnAppearing | ImGuiWindowFlags_NoNav | ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoBringToFrontOnFocus;
    if (!editing) f |= ImGuiWindowFlags_NoInputs;
    if (m.dirtyPos) { ImGui::SetNextWindowPos(ImVec2(m.x, m.y), ImGuiCond_Always); m.dirtyPos = false; }
    if (m.st.shadow && m.st.showBg && m.w > 0)
        ImGui::GetBackgroundDrawList()->AddRectFilled(ImVec2(m.x + 3, m.y + 4), ImVec2(m.x + m.w + 3, m.y + m.h + 4), IM_COL32(0, 0, 0, 90), m.st.rounding);
    ImGui::PushStyleColor(ImGuiCol_WindowBg, m.st.showBg ? m.st.bg : ImVec4(0, 0, 0, 0));
    ImGui::PushStyleColor(ImGuiCol_Border, editing && !m.st.showBorder ? WithA(AccL(), 0.6f) : m.st.border);
    ImGui::PushStyleColor(ImGuiCol_Text, m.st.text);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(m.st.padding, m.st.padding * 0.7f));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowRounding, m.st.rounding);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowBorderSize, (m.st.showBorder || editing) ? std::max(m.st.borderSize, editing ? 1.0f : 0.0f) : 0.0f);
    ImGui::PushStyleVar(ImGuiStyleVar_Alpha, 1.0f);
    bool ok = ImGui::Begin(m.label, nullptr, f);
    ImGui::SetWindowFontScale(m.st.scale);
    return ok;
}
static void EndModule(Module& m) {
    ImVec2 p = ImGui::GetWindowPos(), z = ImGui::GetWindowSize();
    m.x = p.x; m.y = p.y; m.w = z.x; m.h = z.y;
    ImGui::End();
    ImGui::PopStyleVar(4); ImGui::PopStyleColor(3);
}

static void KeyBox(Module& m, const char* label, int vk, ImVec2 size, ImVec2 pos, ImDrawList* dl) {
    bool d = Down(vk);
    ImVec2 a = pos, b(pos.x + size.x, pos.y + size.y);
    ImVec4 idle(std::min(m.st.bg.x + 0.08f, 1.f), std::min(m.st.bg.y + 0.08f, 1.f), std::min(m.st.bg.z + 0.08f, 1.f), std::max(m.st.bg.w, 0.5f));
    dl->AddRectFilled(a, b, ImGui::GetColorU32(d ? WithA(m.st.accent, 0.95f) : idle), std::max(m.st.rounding - 2, 0.f));
    dl->AddRect(a, b, ImGui::GetColorU32(m.st.border), std::max(m.st.rounding - 2, 0.f));
    ImVec2 ts = ImGui::CalcTextSize(label);
    dl->AddText(ImVec2(a.x + (size.x - ts.x) / 2, a.y + (size.y - ts.y) / 2), ImGui::GetColorU32(m.st.text), label);
}

static void DrawArmorPreview(Module& m, bool editing) {
    static const char* names[4] = { "H", "C", "L", "B" };
    int dur[4] = { 310, 480, 400, 200 }, mx[4] = { 363, 592, 555, 481 };
    bool live = g_game.valid;
    if (live) for (int i = 0; i < 4; i++) { dur[i] = g_game.armor[i].dur; mx[i] = g_game.armor[i].present ? g_game.armor[i].max : 0; }
    float sc = m.st.scale, sz = 34 * sc, gap = 6 * sc;
    ImVec2 o = ImGui::GetCursorScreenPos(); ImDrawList* dl = ImGui::GetWindowDrawList();
    bool vert = m.b[0];
    for (int i = 0; i < 4; i++) {
        ImVec2 p = vert ? ImVec2(o.x, o.y + i * (sz + gap)) : ImVec2(o.x + i * (sz + gap + (m.b[1] ? 22 * sc : 0)), o.y);
        dl->AddRectFilled(p, ImVec2(p.x + sz, p.y + sz), IM_COL32(60, 60, 70, 200), 4);
        dl->AddRect(p, ImVec2(p.x + sz, p.y + sz), ImGui::GetColorU32(m.st.border), 4);
        ImVec2 ts = ImGui::CalcTextSize(names[i]);
        dl->AddText(ImVec2(p.x + (sz - ts.x) / 2, p.y + (sz - ts.y) / 2), ImGui::GetColorU32(m.st.text), names[i]);
        bool has = mx[i] > 0;
        float fr = has ? (float)dur[i] / mx[i] : 0;
        if (m.b[2] && has) {
            dl->AddRectFilled(ImVec2(p.x, p.y + sz + 1), ImVec2(p.x + sz, p.y + sz + 3 * sc), IM_COL32(30, 30, 34, 220));
            dl->AddRectFilled(ImVec2(p.x, p.y + sz + 1), ImVec2(p.x + sz * fr, p.y + sz + 3 * sc), ImGui::GetColorU32(fr > 0.5f ? ImVec4(0.3f, 0.85f, 0.4f, 1) : fr > 0.25f ? ImVec4(0.95f, 0.8f, 0.2f, 1) : ImVec4(0.9f, 0.3f, 0.3f, 1)));
        }
        if (!has) continue;
        if (m.b[1] && vert) { char b[16]; snprintf(b, 16, "%d", dur[i]); dl->AddText(ImVec2(p.x + sz + 6 * sc, p.y + (sz - ImGui::GetFontSize()) / 2), ImGui::GetColorU32(m.st.text), b); }
        else if (m.b[1]) { char b[16]; snprintf(b, 16, "%d", dur[i]); dl->AddText(ImVec2(p.x + sz + 3 * sc, p.y + (sz - ImGui::GetFontSize()) / 2), ImGui::GetColorU32(m.st.text), b); }
    }
    float w = vert ? sz + (m.b[1] ? 46 * sc : 0) : 4 * (sz + gap + (m.b[1] ? 22 * sc : 0));
    float h = vert ? 4 * (sz + gap) : sz + gap;
    ImGui::Dummy(ImVec2(w, h));
    if (editing && !live) { ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 0.8f, 0.3f, 1)); ImGui::SetWindowFontScale(0.75f); ImGui::TextUnformatted("PREVIEW"); ImGui::PopStyleColor(); }
}

static bool g_sprintHeld = false, g_prevW = false;
static void SprintTick() {
    Module& m = g_mods[M_SPRINT];
    bool focused = (GetForegroundWindow() == g_hwnd);
    bool w = focused && !g_open && Down('W');
    if (m.enabled && w && !g_prevW) {            // W pressed: tap Left Ctrl so the game starts sprinting and keeps it until W is released
        INPUT in[2] = {};
        in[0].type = INPUT_KEYBOARD; in[0].ki.wVk = VK_LCONTROL; in[0].ki.wScan = 0x1D;
        in[1] = in[0]; in[1].ki.dwFlags = KEYEVENTF_KEYUP;
        SendInput(2, in, sizeof(INPUT));
        g_sprintHeld = true;
    }
    if (!w) g_sprintHeld = false;
    g_prevW = w;
}

static void DrawLowHpGlow(Module& m, bool editing) {
    float strength = 0;
    if (g_game.valid && g_game.hp >= 0) {
        float frac = (float)g_game.hp / std::max(g_game.maxHp, 1);
        if (frac <= 0.3f) strength = 1.0f - frac / 0.3f * 0.5f;
    } else if (editing && m.b[0]) strength = 0.8f;      // preview while arranging the HUD
    if (strength <= 0) return;
    float pulse = 0.75f + 0.25f * sinf((float)Now() * 4.0f);
    ImGuiIO& io = ImGui::GetIO();
    ImDrawList* dl = ImGui::GetBackgroundDrawList();
    float W = io.DisplaySize.x, H = io.DisplaySize.y, t = std::min(W, H) * 0.22f * m.st.scale;
    ImVec4 c = m.st.accent;
    ImU32 on = ImGui::GetColorU32(ImVec4(c.x, c.y, c.z, 0.65f * strength * pulse)), off = ImGui::GetColorU32(ImVec4(c.x, c.y, c.z, 0));
    dl->AddRectFilledMultiColor(ImVec2(0, 0), ImVec2(W, t), on, on, off, off);
    dl->AddRectFilledMultiColor(ImVec2(0, H - t), ImVec2(W, H), off, off, on, on);
    dl->AddRectFilledMultiColor(ImVec2(0, 0), ImVec2(t, H), on, off, off, on);
    dl->AddRectFilledMultiColor(ImVec2(W - t, 0), ImVec2(W, H), off, on, on, off);
}

static void DrawBody(size_t i, Module& m, bool editing, double now) {
    switch (i) {
    case M_WATERMARK: {
        const char* t = m.txt[0] ? m.txt : "WENDER Client";
        const char* sp = strchr(t, ' ');
        std::string first = sp ? std::string(t, sp - t) : std::string(t);
        ImGui::TextColored(m.st.accent, "%s", first.c_str());
        if (sp) { ImGui::SameLine(0, 4 * m.st.scale); ImGui::TextUnformatted(sp + 1); }
        break; }
    case M_FPS:
        if (m.b[0]) ImGui::Text("FPS: %d", (int)(g_fps + 0.5f)); else ImGui::Text("%d", (int)(g_fps + 0.5f));
        break;
    case M_CPS:
        if (m.b[0]) ImGui::Text("CPS: %d | %d", CountCPS(g_clicksL, now), CountCPS(g_clicksR, now));
        else ImGui::Text("CPS: %d", CountCPS(g_clicksL, now));
        break;
    case M_CLOCK: {
        SYSTEMTIME st; GetLocalTime(&st);
        int h = st.wHour; const char* suf = "";
        if (!m.b[0]) { suf = h >= 12 ? " PM" : " AM"; h = h % 12; if (!h) h = 12; }
        if (m.b[1]) ImGui::Text("%02d:%02d:%02d%s", h, st.wMinute, st.wSecond, suf); else ImGui::Text("%02d:%02d%s", h, st.wMinute, suf);
        break; }
    case M_PING: {
        int p = g_pingMs; const char* u = m.b[0] ? " ms" : "";
        if (!g_onServer) ImGui::Text("Ping: 0%s", u);
        else if (p < 0) ImGui::Text("Ping: --%s", u);
        else ImGui::Text("Ping: %d%s", p, u);
        break; }
    case M_KEYS: {
        float sc = m.st.scale, k = 34 * sc, gap = 4 * sc;
        ImVec2 o = ImGui::GetCursorScreenPos(); ImDrawList* dl = ImGui::GetWindowDrawList();
        KeyBox(m, "W", 'W', ImVec2(k, k), ImVec2(o.x + k + gap, o.y), dl);
        KeyBox(m, "A", 'A', ImVec2(k, k), ImVec2(o.x, o.y + k + gap), dl);
        KeyBox(m, "S", 'S', ImVec2(k, k), ImVec2(o.x + k + gap, o.y + k + gap), dl);
        KeyBox(m, "D", 'D', ImVec2(k, k), ImVec2(o.x + 2 * (k + gap), o.y + k + gap), dl);
        float w3 = 3 * k + 2 * gap, h2 = k * 0.7f, y = 2 * (k + gap), tot = y;
        if (m.b[0]) {
            KeyBox(m, "LMB", VK_LBUTTON, ImVec2((w3 - gap) / 2, h2), ImVec2(o.x, o.y + y), dl);
            KeyBox(m, "RMB", VK_RBUTTON, ImVec2((w3 - gap) / 2, h2), ImVec2(o.x + (w3 + gap) / 2, o.y + y), dl);
            y += h2 + gap; tot = y;
        }
        if (m.b[1]) { KeyBox(m, "SPACE", VK_SPACE, ImVec2(w3, h2 * 0.8f), ImVec2(o.x, o.y + y), dl); tot = y + h2 * 0.8f; }
        ImGui::Dummy(ImVec2(w3, tot));
        break; }
    case M_SPRINT:
        ImGui::Text("Sprint: %s", g_sprintHeld ? "Toggled" : "Ready");
        break;
    case M_LOWHP:
        ImGui::TextUnformatted("Low HP glow");
        if (editing) { ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 0.8f, 0.3f, 1)); ImGui::SetWindowFontScale(0.75f); ImGui::TextUnformatted("PREVIEW - no data yet"); ImGui::PopStyleColor(); }
        break;
    case M_ARMOR: DrawArmorPreview(m, editing); break;
    case M_DURA:
        if (g_game.valid) {
            if (g_game.held.present) {
                int pc = g_game.held.max ? g_game.held.dur * 100 / g_game.held.max : 0;
                if (m.b[0]) ImGui::Text("Durability: %d/%d (%d%%)", g_game.held.dur, g_game.held.max, pc);
                else ImGui::Text("Durability: %d/%d", g_game.held.dur, g_game.held.max);
            } else ImGui::TextUnformatted("Durability: --");
        } else ImGui::Text(m.b[0] ? "Durability: 1250/1561 (80%%)" : "Durability: 1250/1561");
        if (editing && !g_game.valid) { ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 0.8f, 0.3f, 1)); ImGui::SetWindowFontScale(0.75f); ImGui::TextUnformatted("PREVIEW"); ImGui::PopStyleColor(); }
        break;
    }
}

static void CogFor(size_t i) {
    Module& m = g_mods[i];
    bool sel = g_custOpen && g_sel == (int)i;
    ImVec2 pos = m.y > 28 ? ImVec2(m.x + m.w - 24, m.y - 26) : ImVec2(m.x + m.w + 2, m.y);
    ImVec2 a(std::min(m.x, pos.x), std::min(m.y, pos.y)), b(std::max(m.x + m.w, pos.x + 24), m.y + m.h);
    bool hov = ImGui::IsMouseHoveringRect(a, b, false);
    if (!hov && !sel) return;
    ImGui::SetNextWindowPos(pos);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowBorderSize, 0);
    ImGui::Begin((std::string("##cog") + m.id).c_str(), nullptr, ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoBackground | ImGuiWindowFlags_AlwaysAutoResize |
        ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoFocusOnAppearing | ImGuiWindowFlags_NoNav);
    if (CogButton("c", 24)) { g_sel = (int)i; g_custOpen = true; g_custPlace = true; }
    ImGui::End();
    ImGui::PopStyleVar(2);
}

static void DrawHUD(bool editing) {
    double now = Now();
    bool focused = (GetForegroundWindow() == g_hwnd);
    bool l = focused && Down(VK_LBUTTON), r = focused && Down(VK_RBUTTON);
    if (!g_open) {
        if (l && !g_prevL) g_clicksL.push_back(now);
        if (r && !g_prevR) g_clicksR.push_back(now);
    }
    g_prevL = l; g_prevR = r;
    for (size_t i = 0; i < g_mods.size(); i++) {
        Module& m = g_mods[i];
        if (!m.enabled) continue;
        if (i == M_LOWHP) DrawLowHpGlow(m, editing);
        if (i == M_LOWHP && !editing) continue;           // glow only; the chip is an editor handle
        if (m.preview && !g_game.valid && !editing) continue;   // preview-only modules appear in the editor until real data exists
        BeginModule(m, editing);
        DrawBody(i, m, editing, now);
        EndModule(m);
        if (editing) CogFor(i);
    }
}

// ---------------------------------------------------------------- customizer panel (opened from a cogwheel)
static void DrawCustomizer() {
    if (!g_custOpen || g_sel < 0 || g_sel >= (int)g_mods.size()) return;
    Module& m = g_mods[g_sel];
    ImGuiIO& io = ImGui::GetIO();
    if (g_custPlace) {
        float x = m.x + m.w + 12; if (x + 330 > io.DisplaySize.x) x = std::max(10.f, m.x - 342);
        float y = std::min(m.y, io.DisplaySize.y - 480.f);
        ImGui::SetNextWindowPos(ImVec2(x, std::max(10.f, y)), ImGuiCond_Always);
        g_custPlace = false;
    }
    ImGui::SetNextWindowSize(ImVec2(330, 0));
    bool open = true;
    ImGui::Begin((std::string("Customize - ") + m.label + "###cust").c_str(), &open, ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_AlwaysAutoResize);
    if (m.preview) ImGui::TextColored(ImVec4(1, 0.8f, 0.3f, 1), "Preview only: live game data is not hooked yet.");
    ImGuiColorEditFlags cf = ImGuiColorEditFlags_AlphaBar | ImGuiColorEditFlags_NoInputs;
    ImGui::SeparatorText("Look");
    ImGui::Checkbox("Background", &m.st.showBg); ImGui::SameLine(); ImGui::ColorEdit4("##bg", &m.st.bg.x, cf);
    ImGui::Checkbox("Border", &m.st.showBorder);     ImGui::SameLine(); ImGui::ColorEdit4("##bd", &m.st.border.x, cf);
    ImGui::Text("Text color"); ImGui::SameLine(130); ImGui::ColorEdit4("##tx", &m.st.text.x, cf);
    ImGui::Text("Accent color"); ImGui::SameLine(130); ImGui::ColorEdit4("##ac", &m.st.accent.x, cf);
    ImGui::SetNextItemWidth(170); ImGui::SliderFloat("Size", &m.st.scale, 0.6f, 3.0f, "%.2fx");
    ImGui::SetNextItemWidth(170); ImGui::SliderFloat("Corner radius", &m.st.rounding, 0, 20, "%.0f");
    ImGui::SetNextItemWidth(170); ImGui::SliderFloat("Border width", &m.st.borderSize, 0.5f, 4, "%.1f");
    ImGui::SetNextItemWidth(170); ImGui::SliderFloat("Padding", &m.st.padding, 2, 20, "%.0f");
    ImGui::Checkbox("Drop shadow", &m.st.shadow);
    ImGui::SeparatorText("Options");
    switch (g_sel) {
    case M_WATERMARK: ImGui::SetNextItemWidth(200); ImGui::InputText("Text", m.txt, 32); break;
    case M_FPS:  ImGui::Checkbox("Show \"FPS:\" label", &m.b[0]); break;
    case M_CPS:  ImGui::Checkbox("Show right click", &m.b[0]); break;
    case M_KEYS: ImGui::Checkbox("Show mouse buttons", &m.b[0]); ImGui::Checkbox("Show space bar", &m.b[1]); break;
    case M_CLOCK: ImGui::Checkbox("24-hour clock", &m.b[0]); ImGui::Checkbox("Show seconds", &m.b[1]); break;
    case M_PING: ImGui::Checkbox("Show \"ms\" unit", &m.b[0]); break;
    case M_ARMOR: ImGui::Checkbox("Vertical layout", &m.b[0]); ImGui::Checkbox("Show durability numbers", &m.b[1]); ImGui::Checkbox("Show durability bars", &m.b[2]); break;
    case M_DURA: ImGui::Checkbox("Show percentage", &m.b[0]); break;
    case M_SPRINT: ImGui::TextDisabled("Taps Left Ctrl when you press W."); break;
    case M_LOWHP: ImGui::Checkbox("Preview glow in HUD editor", &m.b[0]); ImGui::TextDisabled("\"Accent color\" = glow color, \"Size\" = glow width."); break;
    }
    ImGui::Separator();
    if (ImGui::Button("Reset look")) { m.st = m.defSt; memcpy(m.b, m.defB, sizeof(m.b)); }
    ImGui::SameLine();
    if (ImGui::Button("Done")) open = false;
    ImGui::End();
    if (!open) { g_custOpen = false; SaveConfig(); }
}

// ---------------------------------------------------------------- main menu
static void DrawMainWindow() {
    ImGuiIO& io = ImGui::GetIO();
    ImGui::SetNextWindowSize(ImVec2(800, 480), ImGuiCond_Always);
    ImGui::SetNextWindowPos(ImVec2(io.DisplaySize.x * 0.5f, io.DisplaySize.y * 0.5f + (1.0f - g_anim) * 14.f), ImGuiCond_Always, ImVec2(0.5f, 0.5f));
    ImGui::Begin("##main", nullptr, ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoMove);

    ImGui::BeginChild("##side", ImVec2(170, 0), false);
    ImGui::SetWindowFontScale(1.7f); ImGui::TextColored(AccL(), "WENDER"); ImGui::SetWindowFontScale(1.0f);
    ImGui::TextDisabled("Client  v0.2");
    ImGui::Dummy(ImVec2(0, 14));
    if (NavButton("  Modules", g_page == 0, 160)) g_page = 0;
    if (NavButton("  HUD Editor", false, 160)) { g_editor = true; g_custOpen = false; }
    if (NavButton("  Settings", g_page == 1, 160)) g_page = 1;
    ImGui::SetCursorPosY(ImGui::GetWindowHeight() - 46);
    ImGui::TextDisabled("Press [%s] to close", KeyName(g_cfg.menuKey).c_str());
    ImGui::EndChild();
    ImGui::SameLine();
    ImGui::BeginChild("##content", ImVec2(0, 0), false);

    if (g_page == 0) {
        ImGui::SetWindowFontScale(1.25f); ImGui::TextUnformatted("Modules"); ImGui::SetWindowFontScale(1.0f);
        ImGui::TextDisabled("Toggle elements on or off. Click the cogwheel to customize how one looks.");
        ImGui::Spacing();
        ImGui::BeginChild("##list", ImVec2(0, 0), false);
        float cw = (ImGui::GetContentRegionAvail().x - 10) / 2;
        for (size_t i = 0; i < g_mods.size(); i++) {
            Module& m = g_mods[i];
            ImGui::PushID((int)i);
            ImGui::BeginChild("##card", ImVec2(cw, 66), true, ImGuiWindowFlags_NoScrollbar);
            ImGui::SetCursorPos(ImVec2(12, 9));  ImGui::TextUnformatted(m.label);
            ImGui::SetCursorPos(ImVec2(12, 33)); ImGui::TextDisabled("%s", m.preview ? "Editor preview (needs game data)" : m.desc);
            ImGui::SetCursorPos(ImVec2(cw - 108, 10)); Toggle("##t", &m.enabled);
            ImGui::SetCursorPos(ImVec2(cw - 56, 8));  if (CogButton("##c", 26)) { g_sel = (int)i; g_custOpen = true; g_custPlace = true; }
            ImGui::EndChild();
            ImGui::PopID();
            if (i % 2 == 0) ImGui::SameLine();
        }
        ImGui::EndChild();
    } else {
        ImGui::SetWindowFontScale(1.25f); ImGui::TextUnformatted("Settings"); ImGui::SetWindowFontScale(1.0f);
        ImGui::Spacing();
        ImGui::TextUnformatted("Open / close menu key");
        std::string label = g_capturing ? "Press a key...  (Esc = cancel)" : KeyName(g_cfg.menuKey);
        if (ImGui::Button((label + "##bind").c_str(), ImVec2(260, 0))) g_capturing = true;
        ImGui::TextDisabled("Default: L. Click the button, then press the new key.");
        ImGui::SeparatorText("Appearance");
        ImGui::SetNextItemWidth(260); ImGui::SliderFloat("Screen darkening", &g_cfg.dim, 0.0f, 0.85f, "%.2f");
        ImGui::SetNextItemWidth(260); ImGui::SliderFloat("Menu transparency", &g_cfg.menuAlpha, 0.4f, 1.0f, "%.2f");
        ImGui::ColorEdit3("Accent color", &g_cfg.accent.x, ImGuiColorEditFlags_NoInputs);
        ImGui::SameLine(); if (ImGui::SmallButton("Reset")) g_cfg.accent = kPurple;
        ImGui::SeparatorText("Resource pack");
        if (ImGui::Button("Install resource pack")) InstallPack();
        ImGui::TextDisabled("Pack folder: C:\\ProgramData\\WenderClient\\pack");
        ImGui::SeparatorText("Client");
        if (ImGui::Button("Save settings")) SaveConfig();
        ImGui::SameLine();
        if (ImGui::Button("Unload client")) g_unload = true;
    }
    ImGui::EndChild();
    ImGui::End();
}

static void DrawEditorToolbar() {
    ImGuiIO& io = ImGui::GetIO();
    ImGui::SetNextWindowPos(ImVec2(io.DisplaySize.x * 0.5f, 14), ImGuiCond_Always, ImVec2(0.5f, 0));
    ImGui::Begin("##edtool", nullptr, ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_AlwaysAutoResize | ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoScrollbar);
    ImGui::TextColored(AccL(), "HUD EDITOR"); ImGui::SameLine();
    ImGui::TextDisabled("  drag elements to move them  |  hover one and click the cogwheel to customize");
    ImGui::SameLine(0, 18);
    if (ImGui::Button("Reset layout")) for (auto& m : g_mods) { m.x = m.defX; m.y = m.defY; m.dirtyPos = true; }
    ImGui::SameLine();
    if (ImGui::Button("Done")) { g_editor = false; g_custOpen = false; SaveConfig(); }
    ImGui::End();
}

static void DrawUI() {
    ImGuiIO& io = ImGui::GetIO();
    float target = g_open ? 1.f : 0.f;
    g_anim += (target - g_anim) * std::min(1.0f, io.DeltaTime * 14.f);
    if (fabsf(target - g_anim) < 0.003f) g_anim = target;
    if (g_anim > 0.001f)   // darken the game behind the client
        ImGui::GetBackgroundDrawList()->AddRectFilled(ImVec2(0, 0), io.DisplaySize, IM_COL32(0, 0, 0, (int)(255 * g_cfg.dim * g_anim)));
    ApplyStyle();
    bool editing = g_open && g_editor;
    DrawHUD(editing);
    if (g_open) {
        if (g_editor) DrawEditorToolbar(); else DrawMainWindow();
        DrawCustomizer();
    }
}

// ---------------------------------------------------------------- render
static void CreateRTV(IDXGISwapChain* sc) {
    ID3D11Texture2D* bb = nullptr;
    if (SUCCEEDED(sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void**)&bb)) && bb) {
        g_dev->CreateRenderTargetView(bb, nullptr, &g_rtv);
        bb->Release();
    }
}
static void ReleaseRTV() { if (g_rtv) { g_rtv->Release(); g_rtv = nullptr; } }

// ---- DX12 helpers
static void __stdcall hkExec(ID3D12CommandQueue* q, UINT n, ID3D12CommandList* const* l) {
    if (!g_queue) {
        D3D12_COMMAND_QUEUE_DESC d = {};
        q->GetDesc(&d);
        if (d.Type == D3D12_COMMAND_LIST_TYPE_DIRECT) { g_queue = q; Log("captured DIRECT command queue %p", q); }
    }
    oExec(q, n, l);
}

static void WaitIdle12() {
    if (!g_queue || !g_fence || !g_fevent) return;
    UINT64 v = ++g_fval;
    if (SUCCEEDED(g_queue->Signal(g_fence, v)) && g_fence->GetCompletedValue() < v) {
        g_fence->SetEventOnCompletion(v, g_fevent);
        WaitForSingleObject(g_fevent, 2000);
    }
}

static void ReleaseBuffers12() {
    WaitIdle12();
    for (auto& f : g_frames) { if (f.buf) { f.buf->Release(); f.buf = nullptr; } f.fv = 0; }
    g_bufsOk = false;
}

static bool CreateBuffers12(IDXGISwapChain* sc) {
    for (size_t i = 0; i < g_frames.size(); i++) {
        ID3D12Resource* b = nullptr;
        if (FAILED(sc->GetBuffer((UINT)i, __uuidof(ID3D12Resource), (void**)&b)) || !b) return false;
        g_frames[i].buf = b;
        g_dev12->CreateRenderTargetView(b, nullptr, g_frames[i].rtv);
    }
    g_bufsOk = true;
    return true;
}

static bool InitDX12(IDXGISwapChain* sc) {
    if (FAILED(sc->GetDevice(__uuidof(ID3D12Device), (void**)&g_dev12)) || !g_dev12) return false;
    DXGI_SWAP_CHAIN_DESC d; sc->GetDesc(&d);
    g_hwnd = d.OutputWindow; g_fmt = d.BufferDesc.Format;
    UINT n = d.BufferCount; if (n < 1) n = 2;
    Log("DX12 init: buffers=%u format=%d", n, (int)g_fmt);

    D3D12_DESCRIPTOR_HEAP_DESC rd = {}; rd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_RTV; rd.NumDescriptors = n;
    D3D12_DESCRIPTOR_HEAP_DESC sd = {}; sd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV; sd.NumDescriptors = 1; sd.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
    if (FAILED(g_dev12->CreateDescriptorHeap(&rd, __uuidof(ID3D12DescriptorHeap), (void**)&g_rtvHeap))) return false;
    if (FAILED(g_dev12->CreateDescriptorHeap(&sd, __uuidof(ID3D12DescriptorHeap), (void**)&g_srvHeap))) return false;
    UINT inc = g_dev12->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_RTV);
    D3D12_CPU_DESCRIPTOR_HANDLE h; g_rtvHeap->GetCPUDescriptorHandleForHeapStart(&h);

    g_frames.assign(n, Frame12());
    for (UINT i = 0; i < n; i++) {
        if (FAILED(g_dev12->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, __uuidof(ID3D12CommandAllocator), (void**)&g_frames[i].alloc))) return false;
        g_frames[i].rtv.ptr = h.ptr + (SIZE_T)i * inc;
    }
    if (FAILED(g_dev12->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, g_frames[0].alloc, nullptr, __uuidof(ID3D12GraphicsCommandList), (void**)&g_cl))) return false;
    g_cl->Close();
    if (FAILED(g_dev12->CreateFence(0, D3D12_FENCE_FLAG_NONE, __uuidof(ID3D12Fence), (void**)&g_fence))) return false;
    g_fevent = CreateEventW(nullptr, FALSE, FALSE, nullptr);

    ImGui::CreateContext();
    ImGuiIO& io = ImGui::GetIO();
    io.IniFilename = nullptr;
    io.ConfigFlags |= ImGuiConfigFlags_NoMouseCursorChange;
    ApplyStyle();
    ImGui_ImplWin32_Init(g_hwnd);
    D3D12_CPU_DESCRIPTOR_HANDLE sc_cpu; D3D12_GPU_DESCRIPTOR_HANDLE sc_gpu;
    g_srvHeap->GetCPUDescriptorHandleForHeapStart(&sc_cpu);
    g_srvHeap->GetGPUDescriptorHandleForHeapStart(&sc_gpu);
    if (!ImGui_ImplDX12_Init(g_dev12, (int)n, g_fmt, g_srvHeap, sc_cpu, sc_gpu)) { Log("ImGui_ImplDX12_Init failed"); return false; }
    oWndProc = (WNDPROC)SetWindowLongPtrW(g_hwnd, GWLP_WNDPROC, (LONG_PTR)hkWndProc);
    g_init = true; g_api = API_DX12;
    Log("DX12 ImGui initialised, hwnd=%p", g_hwnd);
    return true;
}

static void Teardown12() {
    Log("DX12 teardown (device/swapchain changed)");
    WaitIdle12();
    for (auto& f : g_frames) { if (f.buf) f.buf->Release(); if (f.alloc) f.alloc->Release(); }
    g_frames.clear(); g_bufsOk = false;
    ImGui_ImplDX12_Shutdown(); ImGui_ImplWin32_Shutdown(); ImGui::DestroyContext();
    if (oWndProc && IsWindow(g_hwnd)) SetWindowLongPtrW(g_hwnd, GWLP_WNDPROC, (LONG_PTR)oWndProc);
    oWndProc = nullptr;
    if (g_cl) { g_cl->Release(); g_cl = nullptr; }
    if (g_rtvHeap) { g_rtvHeap->Release(); g_rtvHeap = nullptr; }
    if (g_srvHeap) { g_srvHeap->Release(); g_srvHeap = nullptr; }
    if (g_fence) { g_fence->Release(); g_fence = nullptr; }
    if (g_fevent) { CloseHandle(g_fevent); g_fevent = nullptr; }
    if (g_dev12) { g_dev12->Release(); g_dev12 = nullptr; }
    g_queue = nullptr; g_sc12 = nullptr; g_init = false; g_api = API_NONE; g_failed = false; g_open = false;
}

static void RenderDX12(IDXGISwapChain* sc) {
    if (!g_queue || !g_init) return;
    if (!g_bufsOk && !CreateBuffers12(sc)) return;
    IDXGISwapChain3* sc3 = nullptr;
    if (FAILED(sc->QueryInterface(__uuidof(IDXGISwapChain3), (void**)&sc3)) || !sc3) return;
    UINT idx = sc3->GetCurrentBackBufferIndex(); sc3->Release();
    if (idx >= g_frames.size() || !g_frames[idx].buf) return;
    Frame12& f = g_frames[idx];

    if (g_fence->GetCompletedValue() < f.fv) {
        g_fence->SetEventOnCompletion(f.fv, g_fevent);
        WaitForSingleObject(g_fevent, 2000);
    }
    f.alloc->Reset();
    g_cl->Reset(f.alloc, nullptr);
    D3D12_RESOURCE_BARRIER b = {};
    b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    b.Transition.pResource = f.buf;
    b.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    b.Transition.StateBefore = D3D12_RESOURCE_STATE_PRESENT;
    b.Transition.StateAfter = D3D12_RESOURCE_STATE_RENDER_TARGET;
    g_cl->ResourceBarrier(1, &b);
    g_cl->OMSetRenderTargets(1, &f.rtv, FALSE, nullptr);
    g_cl->SetDescriptorHeaps(1, &g_srvHeap);
    ImGui_ImplDX12_RenderDrawData(ImGui::GetDrawData(), g_cl);
    b.Transition.StateBefore = D3D12_RESOURCE_STATE_RENDER_TARGET;
    b.Transition.StateAfter = D3D12_RESOURCE_STATE_PRESENT;
    g_cl->ResourceBarrier(1, &b);
    g_cl->Close();
    ID3D12CommandList* lists[] = { g_cl };
    g_queue->ExecuteCommandLists(1, lists);
    g_queue->Signal(g_fence, ++g_fval);
    f.fv = g_fval;
}

static void PollKeys() {
    static bool first = true;
    if (first) { for (int i = 0; i < 256; i++) g_prevKey[i] = Down(i); first = false; }
    bool focused = (GetForegroundWindow() == g_hwnd);
    if (g_capturing) {
        for (int vk = 8; vk < 255; vk++) {
            if (vk >= VK_LBUTTON && vk <= VK_XBUTTON2) continue;
            bool d = Down(vk);
            if (d && !g_prevKey[vk]) {
                if (vk != VK_ESCAPE) { g_cfg.menuKey = vk; SaveConfig(); }
                g_capturing = false;
                g_prevKey[vk] = d;
                break;
            }
        }
    } else if (focused) {
        bool d = Down(g_cfg.menuKey);
        if (d && !g_prevKey[g_cfg.menuKey]) {
            g_open = !g_open;
            Log("menu toggled: %d", (int)g_open);
            if (!g_open) { g_editor = false; g_custOpen = false; SaveConfig(); }
        }
    }
    for (int i = 0; i < 256; i++) g_prevKey[i] = Down(i);
}

static void InitImGui(IDXGISwapChain* sc) {
    DXGI_SWAP_CHAIN_DESC d; sc->GetDesc(&d);
    g_hwnd = d.OutputWindow;
    ImGui::CreateContext();
    ImGuiIO& io = ImGui::GetIO();
    io.IniFilename = nullptr;
    io.ConfigFlags |= ImGuiConfigFlags_NoMouseCursorChange;
    ApplyStyle();
    ImGui_ImplWin32_Init(g_hwnd);
    ImGui_ImplDX11_Init(g_dev, g_ctx);
    oWndProc = (WNDPROC)SetWindowLongPtrW(g_hwnd, GWLP_WNDPROC, (LONG_PTR)hkWndProc);
    g_init = true;
    Log("ImGui initialised, hwnd=%p", g_hwnd);
}

static void OverlayFrame(IDXGISwapChain* sc) {
    static bool seen = false, waitLogged = false;
    if (!seen) { seen = true; Log("Present hook fired (swapchain %p)", sc); }

    if (g_init && g_api == API_DX12) {
        ID3D12Device* d = nullptr;
        if (SUCCEEDED(sc->GetDevice(__uuidof(ID3D12Device), (void**)&d)) && d) {
            bool changed = (d != g_dev12); d->Release();
            if (changed) { Teardown12(); waitLogged = false; return; }
        }
        if (g_sc12 != sc) {                      // new swapchain on the same device: drop old buffer refs
            for (auto& f : g_frames) if (f.buf) { f.buf->Release(); f.buf = nullptr; }
            g_bufsOk = false; g_sc12 = sc;
            DXGI_SWAP_CHAIN_DESC dd; sc->GetDesc(&dd);
            if (dd.BufferCount != g_frames.size() || dd.BufferDesc.Format != g_fmt) { Teardown12(); return; }
        }
    }

    if (!g_init && !g_failed) {
        if (SUCCEEDED(sc->GetDevice(__uuidof(ID3D11Device), (void**)&g_dev)) && g_dev) {
            g_dev->GetImmediateContext(&g_ctx);
            InitImGui(sc);
            g_api = API_DX11;
        } else if (g_queue) {
            if (!InitDX12(sc)) { g_failed = true; Log("DX12 init failed. Overlay disabled."); }
            else g_sc12 = sc;
        } else if (!waitLogged) {
            waitLogged = true; Log("DX12 detected, waiting for the game's command queue...");
        }
    }
    if (!g_init || g_unload) return;

    PollKeys();
    ImGuiIO& io = ImGui::GetIO();
    static double last = Now(); double n = Now();
    float dt = (float)(n - last); last = n;
    if (dt > 0) g_fps = g_fps * 0.9f + (1.0f / dt) * 0.1f;
    io.MouseDrawCursor = g_open;

    if (g_api == API_DX11) {
        if (!g_rtv) CreateRTV(sc);
        ImGui_ImplDX11_NewFrame();
    } else {
        ImGui_ImplDX12_NewFrame();
    }
    ImGui_ImplWin32_NewFrame();
    ImGui::NewFrame();
    SprintTick();
    DrawUI();
    ImGui::Render();
    if (g_api == API_DX11) {
        if (g_rtv) g_ctx->OMSetRenderTargets(1, &g_rtv, nullptr);
        ImGui_ImplDX11_RenderDrawData(ImGui::GetDrawData());
    } else {
        RenderDX12(sc);
    }
}

static HRESULT __stdcall hkPresent(IDXGISwapChain* sc, UINT sync, UINT flags) {
    bool outer = !g_inPresent;
    if (outer) { g_inPresent = true; OverlayFrame(sc); }
    HRESULT r = oPresent(sc, sync, flags);
    if (outer) g_inPresent = false;
    return r;
}

static HRESULT __stdcall hkPresent1(IDXGISwapChain* sc, UINT sync, UINT flags, const DXGI_PRESENT_PARAMETERS* pp) {
    bool outer = !g_inPresent;
    if (outer) { g_inPresent = true; OverlayFrame(sc); }
    HRESULT r = oPresent1(sc, sync, flags, pp);
    if (outer) g_inPresent = false;
    return r;
}

static HRESULT __stdcall hkResize1(IDXGISwapChain* sc, UINT c, UINT w, UINT h, DXGI_FORMAT f, UINT fl, const UINT* nm, IUnknown* const* q) {
    if (g_init && g_api == API_DX11) { ReleaseRTV(); ImGui_ImplDX11_InvalidateDeviceObjects(); }
    if (g_init && g_api == API_DX12) ReleaseBuffers12();
    HRESULT r = oResize1(sc, c, w, h, f, fl, nm, q);
    if (g_init && g_api == API_DX11) ImGui_ImplDX11_CreateDeviceObjects();
    return r;
}

static HRESULT __stdcall hkResize(IDXGISwapChain* sc, UINT c, UINT w, UINT h, DXGI_FORMAT f, UINT fl) {
    if (g_init && g_api == API_DX11) { ReleaseRTV(); ImGui_ImplDX11_InvalidateDeviceObjects(); }
    if (g_init && g_api == API_DX12) ReleaseBuffers12();
    HRESULT r = oResize(sc, c, w, h, f, fl);
    if (g_init && g_api == API_DX11) ImGui_ImplDX11_CreateDeviceObjects();
    return r;
}

// ---------------------------------------------------------------- bootstrap
static LRESULT CALLBACK DummyProc(HWND h, UINT m, WPARAM w, LPARAM l) { return DefWindowProcW(h, m, w, l); }

static bool GetSwapChainVTable(void** out /*[40]*/) {
    WNDCLASSEXW wc = { sizeof(wc), CS_CLASSDC, DummyProc, 0, 0, GetModuleHandleW(nullptr), 0, 0, 0, 0, L"WenderDummy", 0 };
    RegisterClassExW(&wc);
    HWND hw = CreateWindowW(wc.lpszClassName, L"d", WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, 0, 0, wc.hInstance, 0);
    DXGI_SWAP_CHAIN_DESC sd = {};
    sd.BufferCount = 1; sd.BufferDesc.Width = 100; sd.BufferDesc.Height = 100;
    sd.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM; sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    sd.OutputWindow = hw; sd.SampleDesc.Count = 1; sd.Windowed = TRUE;
    IDXGISwapChain* sc = nullptr; ID3D11Device* dev = nullptr; ID3D11DeviceContext* ctx = nullptr;
    D3D_FEATURE_LEVEL fl;
    HRESULT hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0,
        D3D11_SDK_VERSION, &sd, &sc, &dev, &fl, &ctx);
    bool ok = SUCCEEDED(hr);
    if (ok) {
        void** vt = *(void***)sc;
        memcpy(out, vt, sizeof(void*) * 18);
        IDXGISwapChain3* s3 = nullptr;
        if (SUCCEEDED(sc->QueryInterface(__uuidof(IDXGISwapChain3), (void**)&s3)) && s3) {
            void** v3 = *(void***)s3;
            out[22] = v3[22];   // Present1
            out[39] = v3[39];   // ResizeBuffers1
            s3->Release();
        }
        sc->Release(); dev->Release(); ctx->Release();
    }
    DestroyWindow(hw); UnregisterClassW(wc.lpszClassName, wc.hInstance);
    return ok;
}

static DWORD WINAPI MainThread(LPVOID) {
    char base[MAX_PATH] = {};
    GetEnvironmentVariableA("LOCALAPPDATA", base, MAX_PATH);   // package-local inside the UWP/GDK sandbox
    g_dir = std::string(base) + "\\WenderClient";
    // prefer a shared, easy-to-find folder if the game is allowed to write there
    {
        std::string pd = "C:\\ProgramData\\WenderClient";
        CreateDirectoryA(pd.c_str(), nullptr);
        std::string t = pd + "\\.w";
        HANDLE h = CreateFileA(t.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h != INVALID_HANDLE_VALUE) { CloseHandle(h); DeleteFileA(t.c_str()); g_dir = pd; }
    }
    CreateDirectoryA(g_dir.c_str(), nullptr);
    g_iniPath = g_dir + "\\config.ini";
    g_logPath = g_dir + "\\log.txt";
    DeleteFileA(g_logPath.c_str());
    Log("WENDER Client loading");
    InitModules();
    LoadConfig();
    InstallPack();

    void* vt[40] = {};
    if (!GetSwapChainVTable(vt)) { Log("failed to build dummy swapchain"); return 0; }
    if (MH_Initialize() != MH_OK) { Log("MH_Initialize failed"); return 0; }
    MH_CreateHook(vt[8],  (void*)hkPresent, (void**)&oPresent);
    MH_CreateHook(vt[13], (void*)hkResize,  (void**)&oResize);
    if (vt[22]) MH_CreateHook(vt[22], (void*)hkPresent1, (void**)&oPresent1);
    if (vt[39]) MH_CreateHook(vt[39], (void*)hkResize1,  (void**)&oResize1);
    MH_CreateHook((void*)SetCursorPos, (void*)hkSetCursorPos, (void**)&oSetCursorPos);
    {   // network hooks: learn the game server address for the ping module
        HMODULE ws = LoadLibraryW(L"ws2_32.dll");
        void* p1 = ws ? (void*)GetProcAddress(ws, "sendto") : nullptr;
        void* p2 = ws ? (void*)GetProcAddress(ws, "WSASendTo") : nullptr;
        if (p1) MH_CreateHook(p1, (void*)hkSendTo, (void**)&oSendTo);
        if (p2) MH_CreateHook(p2, (void*)hkWSASendTo, (void**)&oWSASendTo);
    }
    {   // ID3D12CommandQueue::ExecuteCommandLists (vtable slot 10) to capture the game's queue
        typedef HRESULT(WINAPI* D3D12CreateDeviceFn)(IUnknown*, D3D_FEATURE_LEVEL, REFIID, void**);
        HMODULE m12 = LoadLibraryW(L"d3d12.dll");
        auto cd = m12 ? (D3D12CreateDeviceFn)GetProcAddress(m12, "D3D12CreateDevice") : nullptr;
        ID3D12Device* dd = nullptr; ID3D12CommandQueue* dq = nullptr;
        if (cd && SUCCEEDED(cd(nullptr, D3D_FEATURE_LEVEL_11_0, __uuidof(ID3D12Device), (void**)&dd)) && dd) {
            D3D12_COMMAND_QUEUE_DESC qd = {}; qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
            if (SUCCEEDED(dd->CreateCommandQueue(&qd, __uuidof(ID3D12CommandQueue), (void**)&dq)) && dq) {
                void** qvt = *(void***)dq;
                MH_CreateHook(qvt[10], (void*)hkExec, (void**)&oExec);
                Log("DX12 queue hook prepared");
                dq->Release();
            }
            dd->Release();
        } else Log("could not create dummy D3D12 device");
    }
    MH_EnableHook(MH_ALL_HOOKS);
    g_pingThread = CreateThread(nullptr, 0, PingThread, nullptr, 0, nullptr);
    g_dataThread = CreateThread(nullptr, 0, DataThread, nullptr, 0, nullptr);
    ResolveSignatures();
    Log("hooks installed (dir=%s)", g_dir.c_str());

    while (!g_unload) Sleep(100);

    // clean unload
    g_open = false;
    Sleep(200);
    MH_DisableHook(MH_ALL_HOOKS);
    if (g_dataThread) { WaitForSingleObject(g_dataThread, 2000); CloseHandle(g_dataThread); }
    if (g_pingThread) { WaitForSingleObject(g_pingThread, 3000); CloseHandle(g_pingThread); }
    Sleep(200);
    if (g_init) {
        SetWindowLongPtrW(g_hwnd, GWLP_WNDPROC, (LONG_PTR)oWndProc);
        if (g_api == API_DX12) { ReleaseBuffers12(); ImGui_ImplDX12_Shutdown(); }
        else { ImGui_ImplDX11_Shutdown(); ReleaseRTV(); }
        ImGui_ImplWin32_Shutdown(); ImGui::DestroyContext();
    }
    MH_Uninitialize();
    SaveConfig();
    FreeLibraryAndExitThread(g_self, 0);
    return 0;
}

BOOL APIENTRY DllMain(HMODULE h, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_self = h;
        DisableThreadLibraryCalls(h);
        CreateThread(nullptr, 0, MainThread, nullptr, 0, nullptr);
    }
    return TRUE;
}
