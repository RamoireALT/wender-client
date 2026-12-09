<#
  Starts Minecraft Bedrock with the Wender Client loaded into it.

  The launcher runs this with PowerShell, hidden. It does two things:
    1. starts the game through its app protocol (minecraft:), as a launcher does;
    2. waits for the game's process, then loads Wender.dll into it with
       CreateRemoteThread(LoadLibraryW) - the standard, minimal injection.

  Everything it does is written to -LogPath, because a hidden helper has no
  console to print to. If anything fails, the game still starts; only the
  component is missing, and the log says why.
#>
param(
  [Parameter(Mandatory = $true)][string]$DllPath,
  [Parameter(Mandatory = $true)][string]$LogPath,
  [string]$ReadyPath = '',
  [string]$PackageName = 'Microsoft.MinecraftUWP_8wekyb3d8bbwe',
  [int]$TimeoutSeconds = 45,
  # 1 when the DLL answers on the launcher's pipe, 0 when it does not.
  # The shipped client (WenderClient.dll) has no pipe: it draws its own overlay
  # and says nothing, so asking it would only ever time out.
  [string]$ExpectHandshake = '1',
  # 1 when the client is to be loaded only once the game is up (its window is
  # there), 0 when it is loaded as soon as the process exists. Loading during
  # the game's start-up is what makes some PCs stop on a white screen, because
  # the client hooks the renderer while the game is still building it.
  [string]$WaitForWindow = '1'
)

$ErrorActionPreference = 'Stop'

function Write-Log([string]$line) {
  $stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  Add-Content -LiteralPath $LogPath -Value "$stamp $line" -Encoding UTF8
}

# --------------------------------------------------------------------- native
$signature = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class WenderInjector
{
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr GetModuleHandleW(string name);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Ansi)]
    static extern IntPtr GetProcAddress(IntPtr module, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr VirtualAllocEx(IntPtr process, IntPtr address, IntPtr size, uint type, uint protect);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool WriteProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr written);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateRemoteThread(IntPtr process, IntPtr attributes, IntPtr stackSize,
                                            IntPtr start, IntPtr parameter, uint flags, out IntPtr threadId);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsWow64Process(IntPtr process, out bool wow64);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    const uint PROCESS_ALL_ACCESS = 0x1F0FFF;
    const uint MEM_COMMIT = 0x1000;
    const uint MEM_RESERVE = 0x2000;
    const uint PAGE_READWRITE = 0x04;

    /// <summary>The process id of the game, or 0 when it is not running.</summary>
    public static int FindGame()
    {
        Process[] all = Process.GetProcessesByName("Minecraft.Windows");
        if (all.Length == 0) return 0;
        // the newest one: a relaunch starts a new process
        int pid = 0;
        DateTime newest = DateTime.MinValue;
        foreach (Process p in all)
        {
            try
            {
                if (p.StartTime > newest) { newest = p.StartTime; pid = p.Id; }
            }
            catch { pid = p.Id; }
        }
        return pid;
    }

    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    /// <summary>
    /// Has the game drawn a real window yet? The process exists long before
    /// this is true: Minecraft's window appears with the splash and only grows
    /// to the game's size once it has started. A visible window bigger than the
    /// splash is the game being up.
    /// </summary>
    public static bool WindowIsUp(int pid)
    {
        Process p;
        try { p = Process.GetProcessById(pid); } catch { return false; }
        IntPtr hwnd = p.MainWindowHandle;
        if (hwnd == IntPtr.Zero) return false;
        if (!IsWindowVisible(hwnd)) return false;
        RECT r;
        if (!GetWindowRect(hwnd, out r)) return false;
        int w = r.Right - r.Left, h = r.Bottom - r.Top;
        // the splash is small; the game's own window is at least this big
        return w >= 640 && h >= 360;
    }

    public static string Inject(int pid, string dllPath)
    {
        IntPtr process = OpenProcess(PROCESS_ALL_ACCESS, false, pid);
        if (process == IntPtr.Zero) return "OpenProcess failed: " + Marshal.GetLastWin32Error();

        try
        {
            // a 64-bit injector cannot load a DLL into a 32-bit game
            bool wow64;
            if (IsWow64Process(process, out wow64) && wow64)
                return "the game is 32-bit and this helper is 64-bit";

            byte[] path = Encoding.Unicode.GetBytes(dllPath + "\0");
            IntPtr size = (IntPtr)path.Length;
            IntPtr remote = VirtualAllocEx(process, IntPtr.Zero, size, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
            if (remote == IntPtr.Zero) return "VirtualAllocEx failed: " + Marshal.GetLastWin32Error();

            IntPtr written;
            if (!WriteProcessMemory(process, remote, path, size, out written))
                return "WriteProcessMemory failed: " + Marshal.GetLastWin32Error();

            IntPtr kernel32 = GetModuleHandleW("kernel32.dll");
            IntPtr loadLibrary = GetProcAddress(kernel32, "LoadLibraryW");
            if (loadLibrary == IntPtr.Zero) return "GetProcAddress(LoadLibraryW) failed";

            IntPtr threadId;
            IntPtr thread = CreateRemoteThread(process, IntPtr.Zero, IntPtr.Zero, loadLibrary, remote, 0, out threadId);
            if (thread == IntPtr.Zero) return "CreateRemoteThread failed: " + Marshal.GetLastWin32Error();

            WaitForSingleObject(thread, 10000);
            CloseHandle(thread);
            return null; // loaded
        }
        finally
        {
            CloseHandle(process);
        }
    }
}
'@

try {
  Add-Type -TypeDefinition $signature -Language CSharp | Out-Null
} catch {
  Write-Log "could not build the injector: $($_.Exception.Message)"
  exit 2
}

# ------------------------------------------------------------------- the game
if (-not (Test-Path -LiteralPath $DllPath)) {
  Write-Log "the component is missing: $DllPath"
  exit 3
}

Write-Log 'starting Minecraft'
try {
  Start-Process -FilePath "shell:AppsFolder\$PackageName!App" | Out-Null
} catch {
  # the plain protocol still starts the game; the shell form needs the identity
  Start-Process 'minecraft:' | Out-Null
}

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$pidGame = 0
while ((Get-Date) -lt $deadline) {
  $pidGame = [WenderInjector]::FindGame()
  if ($pidGame -ne 0) { break }
  Start-Sleep -Milliseconds 400
}

if ($pidGame -eq 0) {
  Write-Log "the game did not start within $TimeoutSeconds s; nothing was injected"
  exit 4
}

Write-Log "game process $pidGame found"

if ($WaitForWindow -eq '1') {
  # The game builds its renderer and its first frames during start-up. A hook
  # taken then can be drawn before the frame is ready - the game stops on a
  # white screen - so the client is loaded once the window is really up.
  Write-Log 'waiting for the game window before loading the component'
  $windowDeadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $windowDeadline) {
    if ([WenderInjector]::WindowIsUp($pidGame)) { break }
    Start-Sleep -Milliseconds 500
  }
  if (-not [WenderInjector]::WindowIsUp($pidGame)) {
    Write-Log "the game window did not appear within $TimeoutSeconds s; loading anyway"
  } else {
    # one more moment, so the frame that follows the window is already drawn
    Start-Sleep -Milliseconds 1500
    Write-Log 'game window is up; loading the component'
  }
}

Write-Log 'loading the component'

# the game is still loading its own DLLs at this point; a retry costs nothing
$attempt = 0
# NOT named $error: PowerShell already owns $Error as a read-only automatic
# variable, and assigning to it throws "Cannot overwrite variable Error" and
# stops the script before the DLL is ever loaded.
$injectError = $null
while ($attempt -lt 6) {
  $attempt++
  $injectError = [WenderInjector]::Inject($pidGame, $DllPath)
  if (-not $injectError) { break }
  Write-Log "attempt $attempt failed: $injectError"
  Start-Sleep -Milliseconds 1500
}

if ($injectError) {
  Write-Log 'the component was not loaded'
  exit 5
}

if ($ExpectHandshake -ne '1') {
  # The shipped client draws its own overlay and has no pipe to answer on.
  # Loaded is as much as this DLL will ever tell us, and it is enough.
  Write-Log 'component loaded (no handshake: this DLL draws its own overlay)'
  if ($ReadyPath) {
    Set-Content -LiteralPath $ReadyPath -Value (Get-Date).ToUniversalTime().ToString('o') -Encoding UTF8
    Write-Log "ready marker written: $ReadyPath"
  }
  Write-Log 'component ready; press L in game to toggle the menu'
  exit 0
}

# Say it only when the component itself answers: the DLL writes READY to the
# launcher's pipe, so a loaded-but-silent DLL is not reported as ready.
Write-Log 'component loaded; waiting for it to answer'
# The component keeps ONE pipe instance and serves one knock at a time, so
# this must connect, ask, read and let go - never retry in a tight loop, and
# never leave a half-open client behind. Each attempt gets a fresh instance.
$answered = $false
$deadline = (Get-Date).AddSeconds(20)
$attemptNo = 0
while (-not $answered -and (Get-Date) -lt $deadline) {
  $attemptNo++
  $client = $null
  try {
    $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', 'wender-client-overlay', [System.IO.Pipes.PipeDirection]::InOut)
    $client.Connect(2000)
    $bytes = [System.Text.Encoding]::ASCII.GetBytes('WENDER-CLIENT')
    $client.Write($bytes, 0, $bytes.Length)
    $client.Flush()
    $buffer = New-Object byte[] 128
    $read = $client.Read($buffer, 0, $buffer.Length)
    $answer = [System.Text.Encoding]::ASCII.GetString($buffer, 0, [Math]::Max(0, $read)).Trim()
    if ($answer -like 'READY*') {
      Write-Log "the component answered: $answer"
      $answered = $true
    } else {
      Write-Log ("attempt {0}: answer was '{1}'" -f $attemptNo, $answer)
    }
  } catch {
    Write-Log ("attempt {0}: {1}" -f $attemptNo, $_.Exception.Message)
  } finally {
    if ($client) { $client.Dispose() }
  }
  if (-not $answered) { Start-Sleep -Milliseconds 800 }
}

if (-not $answered) {
  Write-Log 'the component loaded but did not answer; the overlay may not be there'
  exit 6
}

if ($ReadyPath) {
  # the launcher watches this file: its appearance means "the game is up with Wender Client in it"
  Set-Content -LiteralPath $ReadyPath -Value (Get-Date).ToUniversalTime().ToString('o') -Encoding UTF8
  Write-Log "ready marker written: $ReadyPath"
}

Write-Log 'component ready; press L in game to toggle the overlay'
exit 0
