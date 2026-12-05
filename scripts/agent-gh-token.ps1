# Print a 1-hour Astrid Agent Coder app token on Windows (ADEV-563). Twin of agent-gh-token.ts.
#
#   $env:GH_TOKEN = (pwsh ./scripts/agent-gh-token.ps1)
#   pwsh ./scripts/agent-gh-token.ps1 -Check            # mint, print "ok", no token
#   pwsh ./scripts/agent-gh-token.ps1 -GitCredential get
#
# Reads the key from Credential Manager (generic credentials `astrid-agent-coder-key` and
# `astrid-agent-coder-app-id`, stored by bootstrap-agent-machine.ps1). The key is handed to the
# node child through its own environment only; it is never printed or written to disk.
param([string]$Repos = '', [switch]$Check, [string]$GitCredential = '')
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
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
  public static string Read(string target) {
    IntPtr p; if (!CredRead(target, 1, 0, out p)) return null;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      return Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
    } finally { CredFree(p); }
  }
}
'@

if ($GitCredential -and $GitCredential -ne 'get') { exit 0 }
$key = [AstridCred]::Read('astrid-agent-coder-key')
$appId = if ($env:CODER_APP_ID) { $env:CODER_APP_ID } else { [AstridCred]::Read('astrid-agent-coder-app-id') }
if (-not $key) { [Console]::Error.WriteLine('agent-gh-token: no coder key in Credential Manager (run bootstrap-agent-machine.ps1)'); exit 1 }
if (-not $appId) { [Console]::Error.WriteLine('agent-gh-token: no coder app id (run bootstrap-agent-machine.ps1)'); exit 1 }

$tsArgs = @()
if ($Repos) { $tsArgs += @('--repos', $Repos) }
if ($Check) { $tsArgs += '--check' }
if ($GitCredential) { $tsArgs += @('--git-credential', $GitCredential) }

$env:ASTRID_AGENT_CODER_KEY = $key
$env:CODER_APP_ID = $appId
try {
  & node (Join-Path $Root 'node_modules/tsx/dist/cli.mjs') (Join-Path $PSScriptRoot 'agent-gh-token.ts') @tsArgs
  exit $LASTEXITCODE
} finally {
  Remove-Item Env:ASTRID_AGENT_CODER_KEY -ErrorAction SilentlyContinue
}
