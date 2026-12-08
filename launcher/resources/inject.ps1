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
  [int]$TimeoutSeconds = 45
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

Write-Log "game process $pidGame found; loading the component"

# the game is still loading its own DLLs at this point; a retry costs nothing
$attempt = 0
$error = $null
while ($attempt -lt 6) {
  $attempt++
  $error = [WenderInjector]::Inject($pidGame, $DllPath)
  if (-not $error) { break }
  Write-Log "attempt $attempt failed: $error"
  Start-Sleep -Milliseconds 1500
}

if ($error) {
  Write-Log 'the component was not loaded'
  exit 5
}

# Say it only when the component itself answers: the DLL writes READY to the
# launcher's pipe, so a loaded-but-silent DLL is not reported as ready.
Write-Log 'component loaded; waiting for it to answer'
$pipe = '\\.\pipe\wender-client-overlay'
$answered = $false
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  try {
    $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', 'wender-client-overlay', [System.IO.Pipes.PipeDirection]::InOut)
    $client.Connect(1000)
    $writer = New-Object System.IO.StreamWriter($client)
    $writer.AutoFlush = $true
    $writer.WriteLine('WENDER-CLIENT')
    $reader = New-Object System.IO.StreamReader($client)
    $answer = $reader.ReadLine()
    $writer.Dispose(); $reader.Dispose(); $client.Dispose()
    if ($answer -and $answer -like 'READY*') {
      Write-Log "the component answered: $answer"
      $answered = $true
      break
    }
    Write-Log "unexpected answer: $answer"
  } catch {
    Start-Sleep -Milliseconds 500
  }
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
