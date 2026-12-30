[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidateSet('Status','Enable','Disable')]
    [string] $Action = 'Status',
    [string] $State = (Join-Path $env:LOCALAPPDATA 'WebObsidian\Codex\device.dpapi'),
    [switch] $Supervise
)
$ErrorActionPreference = 'Stop'
$shortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'WebObsidian Codex Agent.lnk'
$agentPath = Join-Path $PSScriptRoot 'agent.mjs'
$group = Split-Path -LiteralPath ([IO.Path]::GetFullPath($State))
$baseline = Join-Path $group 'supervisor.dpapi'
if ($Supervise) { $agentPath = Join-Path $PSScriptRoot 'supervisor.mjs' }

function New-WebObsidianSessionHost {
    param([string] $Directory)
    $source = Join-Path $PSScriptRoot 'SessionHost.cs'
    $name = 'WebObsidianSession-' + (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.Substring(0,16) + '.exe'
    $target = Join-Path $Directory $name
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
        $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
        & $compiler /nologo /target:winexe /optimize+ /reference:System.ServiceProcess.dll "/out:$target" $source
        if ($LASTEXITCODE -ne 0) { throw 'Session host build failed.' }
    }
    return $target
}

function New-WebObsidianAgentShortcut {
    param([string] $File, [string] $State)
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $statePath = [IO.Path]::GetFullPath($State)
    if ($Supervise) { $statePath = $group }
    if ($statePath.Contains('"')) { throw 'Invalid state file' }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($File)
    $shortcut.TargetPath = New-WebObsidianSessionHost -Directory (Split-Path -LiteralPath $statePath)
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.Description = 'WebObsidian Codex Agent'
    $shortcut.Arguments = '"{0}" "{1}" run "{2}"' -f $node,$agentPath,$statePath
    $shortcut.Save()
}

switch ($Action) {
    'Enable' {
        if (-not (Test-Path -LiteralPath $State -PathType Leaf)) { throw 'Pair the agent first.' }
        if ($Supervise.IsPresent -ne (Test-Path -LiteralPath $baseline -PathType Leaf)) {
            throw 'The startup mode must match the enrolled supervisor.'
        }
        if (Test-Path -LiteralPath $shortcutPath) { throw 'Startup shortcut already exists.' }
        if ($PSCmdlet.ShouldProcess($shortcutPath,'Enable login startup')) {
            New-WebObsidianAgentShortcut -File $shortcutPath -State $State
        }
    }
    'Disable' {
        if (Test-Path -LiteralPath $shortcutPath) {
            $current = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
            if ($current.Description -ne 'WebObsidian Codex Agent') { throw 'Unrecognized shortcut.' }
            if ($PSCmdlet.ShouldProcess($shortcutPath,'Disable login startup')) {
                Remove-Item -LiteralPath $shortcutPath
            }
        }
    }
}
[PSCustomObject]@{ Enabled = (Test-Path -LiteralPath $shortcutPath); StateExists = (Test-Path -LiteralPath $State) }
