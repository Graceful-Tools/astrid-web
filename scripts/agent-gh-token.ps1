# Print a 1-hour Astrid Agent Coder app token on Windows (ADEV-563). Twin of agent-gh-token.ts.
#
#   $env:GH_TOKEN = (pwsh ./scripts/agent-gh-token.ps1)
#   pwsh ./scripts/agent-gh-token.ps1 -Check            # mint, print "ok", no token
#   pwsh ./scripts/agent-gh-token.ps1 -GitCredential get
#   pwsh ./scripts/agent-gh-token.ps1 -StoreKey <app.pem> -AppId <id>   # store once per machine
#   pwsh ./scripts/agent-gh-token.ps1 -HasKey           # "yes" or "no"
#
# Reads the key from Credential Manager (generic credentials `astrid-agent-coder-key` and
# `astrid-agent-coder-app-id`). The key is handed to the node child through its own environment
# only; it is never printed or written to disk.
#
# Credential Manager caps a secret at 2,560 bytes (ADEV-651). A GitHub App RSA key is about 1,700
# characters, so as UTF-16 (cmdkey's encoding) it never fits: Win32 error 1783. -StoreKey writes
# the key's UTF-8 bytes with CredWrite instead, reading the .pem itself so the key is never on a
# command line. The blob goes to node as hex, and normalizeKeychainKey decodes UTF-8 or UTF-16LE.
param([string]$Repos = '', [switch]$Check, [string]$GitCredential = '',
  [string]$StoreKey = '', [string]$AppId = '', [switch]$HasKey)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AstridCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref CREDENTIAL cred, int flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
  public static byte[] ReadBytes(string target) {
    IntPtr p; if (!CredRead(target, 1, 0, out p)) return null;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      var bytes = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, bytes, 0, bytes.Length);
      return bytes;
    } finally { CredFree(p); }
  }
  public static string Read(string target) {
    var b = ReadBytes(target); return b == null ? null : System.Text.Encoding.Unicode.GetString(b);
  }
  // 0 on success, else the Win32 error (1783 = larger than the 2,560-byte cap).
  public static int Write(string target, byte[] blob) {
    IntPtr p = Marshal.AllocHGlobal(blob.Length);
    try {
      Marshal.Copy(blob, 0, p, blob.Length);
      var c = new CREDENTIAL { Type = 1, TargetName = target, CredentialBlobSize = blob.Length,
        CredentialBlob = p, Persist = 2, UserName = "astrid" };
      return CredWrite(ref c, 0) ? 0 : Marshal.GetLastWin32Error();
    } finally { Marshal.FreeHGlobal(p); }
  }
}
'@

if ($HasKey) {
  if ([AstridCred]::ReadBytes('astrid-agent-coder-key')) { 'yes' } else { 'no' }
  exit 0
}

if ($StoreKey) {
  if (-not (Test-Path $StoreKey)) { [Console]::Error.WriteLine("agent-gh-token: no file at $StoreKey"); exit 1 }
  if ($AppId -notmatch '^\d+$') { [Console]::Error.WriteLine('agent-gh-token: -AppId must be the numeric app id'); exit 1 }
  $pem = [System.IO.File]::ReadAllText((Resolve-Path $StoreKey).Path)
  if ($pem -notmatch '-----BEGIN [A-Z ]*PRIVATE KEY-----') { [Console]::Error.WriteLine("agent-gh-token: $StoreKey is not a PEM private key"); exit 1 }
  $err = [AstridCred]::Write('astrid-agent-coder-key', [System.Text.Encoding]::UTF8.GetBytes($pem))
  if ($err -ne 0) { [Console]::Error.WriteLine("agent-gh-token: Credential Manager refused the key (Win32 error $err)"); exit 1 }
  $err = [AstridCred]::Write('astrid-agent-coder-app-id', [System.Text.Encoding]::Unicode.GetBytes($AppId))
  if ($err -ne 0) { [Console]::Error.WriteLine("agent-gh-token: Credential Manager refused the app id (Win32 error $err)"); exit 1 }
  'stored the coder key and app id in Credential Manager; check with -Check, then delete the .pem'
  exit 0
}

if ($GitCredential -and $GitCredential -ne 'get') { exit 0 }
$keyBytes = [AstridCred]::ReadBytes('astrid-agent-coder-key')
$appId = if ($env:CODER_APP_ID) { $env:CODER_APP_ID } else { [AstridCred]::Read('astrid-agent-coder-app-id') }
if (-not $keyBytes) { [Console]::Error.WriteLine('agent-gh-token: no coder key in Credential Manager (store it: agent-gh-token.ps1 -StoreKey <app.pem> -AppId <id>)'); exit 1 }
if (-not $appId) { [Console]::Error.WriteLine('agent-gh-token: no coder app id (store it: agent-gh-token.ps1 -StoreKey <app.pem> -AppId <id>)'); exit 1 }

$tsArgs = @()
if ($Repos) { $tsArgs += @('--repos', $Repos) }
if ($Check) { $tsArgs += '--check' }
if ($GitCredential) { $tsArgs += @('--git-credential', $GitCredential) }

# Hex of the raw blob, so the encoding it was stored in survives the hand-over (ADEV-651).
$env:ASTRID_AGENT_CODER_KEY = -join ($keyBytes | ForEach-Object { $_.ToString('x2') })
$env:CODER_APP_ID = $appId
try {
  & node (Join-Path $Root 'node_modules/tsx/dist/cli.mjs') (Join-Path $PSScriptRoot 'agent-gh-token.ts') @tsArgs
  exit $LASTEXITCODE
} finally {
  Remove-Item Env:ASTRID_AGENT_CODER_KEY -ErrorAction SilentlyContinue
}
