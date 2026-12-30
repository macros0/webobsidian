# Windows PowerShell 5.1. No service access here. Only these files can ship.
$agentRuntime = @(
    'activation.mjs','agent.mjs','codex.mjs','folders.mjs','recovery-policy.mjs',
    'recovery-store.mjs','recovery.mjs','release-desktop.ps1','release.mjs',
    'relocate.mjs','resume-move.mjs','sap-skills.mjs','scheduler.mjs',
    'sidebar-db.mjs','sidebar.mjs','supervisor.mjs','windows.mjs','worker.mjs'
) | ForEach-Object { 'packages/codex-agent/' + $_ }
$agentRuntime += 'scripts/codex-stage0/queue-policy.mjs'
$agentFiles = $agentRuntime + @(
    'packages/codex-agent/AgentService.cs','packages/codex-agent/SessionHost.cs',
    'packages/codex-agent/distribution.ps1','packages/codex-agent/service.ps1'
)

function Assert-AgentPath([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:\\[^:"\r\n]+$' -or
        $Path -ne [IO.Path]::GetFullPath($Path) -or $Path -match '[. ](\\|$)') {
        throw 'Expected a canonical local path'
    }
    for ($p=$Path; $p; $p=[IO.Path]::GetDirectoryName($p)) {
        if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Unexpected link in agent path'
        }
    }
}

function Get-AgentManifest([string]$Root, [string[]]$Files=$agentFiles) {
    $lines = foreach ($relative in $Files) {
        $path = [IO.Path]::Combine($Root,$relative.Replace('/','\'))
        Assert-AgentPath $path
        $hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
        $hash + '  ' + $relative
    }
    return ($lines -join "`n") + "`n"
}

function Get-AgentReleaseId([string]$Manifest) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($Manifest))
        return [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

function Assert-AgentRelease([string]$Root, [string]$Id) {
    if ($Id -cnotmatch '^[a-f0-9]{64}\z') { throw 'Invalid release ID' }
    Assert-AgentPath $Root
    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($Root)
    while ($pending.Count) {
        foreach ($entry in Get-ChildItem -LiteralPath $pending.Pop() -Force) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Link in release' }
            $rel = $entry.FullName.Substring($Root.Length+1).Replace('\','/')
            if ($entry.PSIsContainer) {
                if ($rel -cnotin @('packages','packages/codex-agent','scripts','scripts/codex-stage0')) {
                    throw 'Unexpected directory in release'
                }
                $pending.Push($entry.FullName)
            } elseif ($rel -cne 'SHA256SUMS' -and $rel -cnotin $agentFiles) {
                throw 'Unexpected file in release'
            }
        }
    }
    $manifest = Get-AgentManifest $Root
    if ((Get-AgentReleaseId $manifest) -cne $Id -or
        (Get-FileHash -LiteralPath (Join-Path $Root 'SHA256SUMS') -Algorithm SHA256).Hash -ne $Id) {
        throw 'Release checksum mismatch'
    }
}

function Publish-AgentRelease([string]$Source, [string]$Parent, [string]$Id) {
    $manifest = Get-AgentManifest $Source
    if ($Id -cne (Get-AgentReleaseId $manifest)) { throw 'Source changed during packaging' }
    Assert-AgentPath ([IO.Path]::GetDirectoryName($Parent))
    [void][IO.Directory]::CreateDirectory($Parent)
    Assert-AgentPath $Parent
    $dest = Join-Path $Parent $Id
    if (!(Test-Path -LiteralPath $dest)) {
        # Stage on the same volume. A partially copied directory is never a release.
        $temp = Join-Path $Parent ('.staging-'+[guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($temp)
        foreach ($name in $agentFiles) {
            $target = Join-Path $temp $name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.File]::Copy((Join-Path $Source $name),$target,$false)
        }
        [IO.File]::WriteAllText((Join-Path $temp 'SHA256SUMS'),$manifest,[Text.Encoding]::ASCII)
        Assert-AgentRelease $temp $Id
        [IO.Directory]::Move($temp,$dest)
    }
    Assert-AgentRelease $dest $Id
    return $dest
}

function Get-AgentArguments([string]$Node, [string]$Script, [string]$State) {
    return '"{0}" "{1}" run "{2}" --service' -f $Node,$Script,$State
}

function Get-AgentTarget([string]$Base, [string]$Node, [string]$State, [string]$Arguments) {
    if ($Arguments -notmatch '^"[^"]+" "([^"]+)" run "[^"]+" --service\z') { throw 'Unexpected task arguments' }
    $scriptFile = $Matches[1]
    if ($Arguments -ne (Get-AgentArguments $Node $scriptFile $State) -or
        !$scriptFile.EndsWith('\packages\codex-agent\supervisor.mjs',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Unexpected runtime, supervisor or state directory'
    }
    Assert-AgentPath $scriptFile
    $root = $scriptFile.Substring(0,$scriptFile.Length-'\packages\codex-agent\supervisor.mjs'.Length)
    $version = 'legacy'
    if ($root -eq $Base) { throw 'Unexpected installed path' }
    if ($root.StartsWith($Base+'\',[StringComparison]::OrdinalIgnoreCase)) {
        $version = [IO.Path]::GetFileName($root)
        if ([IO.Path]::GetDirectoryName($root) -ne (Join-Path $Base 'releases')) { throw 'Unexpected installed path' }
        Assert-AgentRelease $root $version
    }
    return [pscustomobject]@{Version=$version;Root=$root;Supervisor=$scriptFile}
}

function Assert-AgentRegistration($Service, $Definition, [string]$Base, [string]$OwnerSid) {
    $who = $Definition.Principal.UserId
    if ($who -notmatch '^S-1-') {
        $who = ([Security.Principal.NTAccount]$who).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($Service.PathName -ne ('"'+(Join-Path $Base 'AgentService.exe')+'"') -or
        $Service.StartName -ne 'NT AUTHORITY\LocalService' -or $Service.StartMode -ne 'Auto' -or
        $who -ne $OwnerSid -or $Definition.Principal.LogonType -ne 3 -or $Definition.Principal.RunLevel -ne 0 -or
        $Definition.Triggers.Count -ne 0 -or $Definition.Actions.Count -ne 1 -or
        $Definition.Settings.MultipleInstances -ne 2 -or !$Definition.Settings.Enabled -or
        !$Definition.Settings.AllowDemandStart -or $Definition.Settings.ExecutionTimeLimit -ne 'PT0S' -or
        $Definition.Actions.Item(1).Type -ne 0 -or
        $Definition.Actions.Item(1).Path -ne (Join-Path $Base 'SessionHost.exe') -or
        $Definition.Actions.Item(1).WorkingDirectory -ne $Base) { throw 'Unexpected service or task configuration' }
}

function Get-AgentNextTarget([string]$Base, [string]$Node, [string]$State, $Current,
    [string]$Action, [string]$Id, [string]$Source) {
    $parent = Join-Path $Base 'releases'
    $legacy = Join-Path $Base 'legacy.json'
    if ($Action -eq 'Update') {
        Assert-AgentRelease $Source $Id
        if ($Current.Version -eq 'legacy') {
            # First switch is a relocation of known working code, never a hidden upgrade.
            $manifest = Get-AgentManifest $Current.Root $agentRuntime
            if ($manifest -cne (Get-AgentManifest $Source $agentRuntime)) { throw 'Legacy code differs' }
            $record = [pscustomobject]@{Script=$Current.Supervisor;Hash=(Get-AgentReleaseId $manifest)}
            if (Test-Path -LiteralPath $legacy) {
                Assert-AgentPath $legacy
                $saved = Get-Content -LiteralPath $legacy -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($saved.Script -ne $record.Script -or $saved.Hash -ne $record.Hash) { throw 'Legacy backup differs' }
            } else {
                $text = $record | ConvertTo-Json -Compress
                [IO.File]::WriteAllText($legacy,$text,[Text.Encoding]::UTF8)
            }
        } else {
            foreach ($part in @('AgentService.cs','SessionHost.cs')) {
                $relative = 'packages\codex-agent\'+$part
                if ((Get-FileHash -LiteralPath (Join-Path $Source $relative)).Hash -ne
                    (Get-FileHash -LiteralPath (Join-Path $Current.Root $relative)).Hash) {
                    throw 'Service binaries require a separate installation'
                }
            }
        }
        $dest = Publish-AgentRelease $Source $parent $Id
    } elseif ($Action -eq 'Rollback' -and $Id -ceq 'legacy') {
        Assert-AgentPath $legacy
        $saved = Get-Content -LiteralPath $legacy -Raw -Encoding UTF8 | ConvertFrom-Json
        $target = Get-AgentTarget $Base $Node $State (Get-AgentArguments $Node $saved.Script $State)
        if ($target.Version -ne 'legacy' -or $saved.Hash -cne (Get-AgentReleaseId (Get-AgentManifest $target.Root $agentRuntime))) {
            throw 'Legacy code has changed'
        }
        return $target
    } elseif ($Action -eq 'Rollback' -and $Id -cmatch '^[0-9a-f]{64}\z') {
        $dest = Join-Path $parent $Id
        Assert-AgentRelease $dest $Id
    } else { throw 'Invalid release switch' }
    $scriptFile = Join-Path $dest 'packages\codex-agent\supervisor.mjs'
    return Get-AgentTarget $Base $Node $State (Get-AgentArguments $Node $scriptFile $State)
}

function Invoke-AgentSwitch([string]$Before, [string]$After, [scriptblock]$StopAndDrain,
    [scriptblock]$Register, [scriptblock]$Start, [scriptblock]$Read, [scriptblock]$Verify={}) {
    if ((& $Read) -cne $Before) { throw 'Task changed before switch' }
    & $Verify
    if ($Before -ceq $After) { return }
    $switching = $false
    try {
        & $StopAndDrain
        if ((& $Read) -cne $Before) { throw 'Task changed during stop' }
        & $Verify
        $switching = $true
        & $Register $After
        if ((& $Read) -cne $After) { throw 'Task verification failed' }
        & $Verify
        & $Start
    } catch {
        $problem = $_
        # Roll back only our own change. Never overwrite another administrator's target.
        $actual = & $Read
        if ($switching -and $actual -ceq $After) { & $Register $Before }
        if ((& $Read) -cne $Before) { throw 'Unexpected task after failure. Manual review required' }
        & $Verify
        & $Start
        throw $problem
    }
}
