# No elevation, real service, enrollment, Codex session or network access required.
[CmdletBinding()]
param([switch]$Full)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'distribution.ps1')
$scratch = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$work = Join-Path $scratch ('wo-test-'+[guid]::NewGuid().ToString('N'))
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$state = Join-Path $work 'private data'
$base = Join-Path $work 'Program Files\WebObsidian Agent'
$source = [IO.Directory]::GetParent($PSScriptRoot).Parent.FullName
$counter = @{passed=0}
function Confirm-AgentTest([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
    $counter.passed++
    Write-Output "ok $Message"
}
function Confirm-AgentRejected([scriptblock]$Operation,[string]$Message) {
    $blocked = $false
    try { $null = & $Operation } catch { $blocked = $true }
    Confirm-AgentTest $blocked $Message
}
try {
    [void][IO.Directory]::CreateDirectory($base)
    [void][IO.Directory]::CreateDirectory($state)
    $status = Join-Path $state 'supervisor-status.json'
    [IO.File]::WriteAllText($status,('{"state":"fixture","pid":'+$PID+'}'))
    $id = Get-AgentReleaseId (Get-AgentManifest $source)
    $old = Publish-AgentRelease $source (Join-Path $work 'checkout') $id
    [IO.File]::WriteAllText((Join-Path $old 'device.dpapi'),'fixture')
    $build = & (Join-Path $PSScriptRoot 'build-release.ps1') -OutputDirectory (Join-Path $work 'bundles')
    $bundle = Publish-AgentRelease $old (Join-Path $work 'bundles') $id
    Confirm-AgentTest ($build.Id -ceq $id -and $bundle -eq $build.Root) 'same input gives the same release'
    Confirm-AgentTest (!(Test-Path -LiteralPath (Join-Path $bundle 'device.dpapi'))) 'unlisted material excluded'
    if ($Full) {
        # Test a copy of the exact payload without modifying the release or using node_modules.
        $suite = Publish-AgentRelease $bundle (Join-Path $work 'suite') $id
        $driver = Join-Path $suite 'packages\codex-agent'
        $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
        foreach ($part in @('AgentService','SessionHost')) {
            $dest = Join-Path $work ($part+'.exe')
            & $compiler /nologo /target:winexe /optimize+ /reference:System.ServiceProcess.dll /reference:Microsoft.CSharp.dll "/out:$dest" (Join-Path $driver ($part+'.cs'))
            Confirm-AgentTest ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $dest)) "compile $part"
        }
        $tests = @(Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.test.mjs')
        foreach ($test in $tests) {
            [IO.File]::Copy($test.FullName,(Join-Path $driver $test.Name))
        }
        $policy = 'scripts\codex-stage0\queue-policy.test.mjs'
        [IO.File]::Copy((Join-Path $source $policy),(Join-Path $suite $policy))
        # windows.test.mjs also tests the legacy shortcut as a separate launcher.
        [IO.File]::Copy((Join-Path $PSScriptRoot 'startup.ps1'),(Join-Path $driver 'startup.ps1'))
        Push-Location -LiteralPath $suite
        try {
            $testPaths = @($tests | ForEach-Object {Join-Path $driver $_.Name}) + @($policy)
            & $node --test --test-reporter=spec --test-concurrency=2 @testPaths
            Confirm-AgentTest ($LASTEXITCODE -eq 0) 'complete standalone agent suite'
        } finally { Pop-Location }
        Confirm-AgentTest ((Get-AgentReleaseId (Get-AgentManifest $suite)) -ceq $id) 'tested payload immutable'
    }
    $oldScript = Join-Path $old 'packages\codex-agent\supervisor.mjs'
    $original = Get-AgentArguments $node $oldScript $state
    $legacy = Get-AgentTarget $base $node $state $original
    $v1 = Get-AgentNextTarget $base $node $state $legacy Update $id $bundle
    $arg1 = Get-AgentArguments $node $v1.Supervisor $state
    $copy = Get-AgentNextTarget $base $node $state $v1 Rollback legacy ''
    Confirm-AgentTest ($copy.Supervisor -eq $oldScript) 'restore recorded legacy location'
    Confirm-AgentRejected { Get-AgentTarget $base $node ($state+'x') $arg1 } 'state directory cannot change'
    Confirm-AgentRejected { Get-AgentTarget $base $node $state ($arg1+' --extra') } 'extra arguments rejected'
    Confirm-AgentRejected { Get-AgentNextTarget $base $node $state $v1 Rollback '..\outside' '' } 'invalid release ID'

    [IO.File]::AppendAllText($oldScript,"`n// fixture v2`n")
    $id2 = Get-AgentReleaseId (Get-AgentManifest $old)
    $bundle2 = Publish-AgentRelease $old (Join-Path $work 'bundles') $id2
    Confirm-AgentRejected { Get-AgentNextTarget $base $node $state $v1 Rollback legacy '' } 'modified checkout cannot be restored'
    Confirm-AgentRejected { Get-AgentNextTarget $base $node $state $legacy Update $id $bundle } 'migration rejects runtime change'
    $v2 = Get-AgentNextTarget $base $node $state $v1 Update $id2 $bundle2
    $arg2 = Get-AgentArguments $node $v2.Supervisor $state
    Confirm-AgentTest ($v2.Version -ne $v1.Version -and $v1.Root -ne $v2.Root) 'update keeps both releases'
    $back = Get-AgentNextTarget $base $node $state $v2 Rollback $id ''
    Confirm-AgentTest ($back.Supervisor -ceq $v1.Supervisor) 'select installed rollback release'
    foreach ($candidate in @($v1,$v2,$back)) {
        $check = & $node $candidate.Supervisor status $state | ConvertFrom-Json
        Confirm-AgentTest ($LASTEXITCODE -eq 0 -and $check.state -eq 'fixture') 'load standalone supervisor and dependencies'
    }

    $task = @{value=$original;running=$true;writes=0}
    $stop = {$task.running=$false}
    $write = {param($value) if ($task.running) {throw 'still live'}; $task.value=$value; $task.writes++}
    $start = {$task.running=$true}
    $read = {$task.value}
    Invoke-AgentSwitch $original $arg1 $stop $write $start $read
    Invoke-AgentSwitch $arg1 $arg2 $stop $write $start $read
    Invoke-AgentSwitch $arg2 $arg1 $stop $write $start $read
    Invoke-AgentSwitch $arg1 $arg1 $stop $write $start $read
    Confirm-AgentTest ($task.running -and $task.value -ceq $arg1 -and $task.writes -eq 3) 'switch, update, rollback, idempotency'
    Confirm-AgentRejected {
        Invoke-AgentSwitch $arg1 $arg2 {$task.running=$false;throw 'drain timeout'} $write $start $read
    } 'timeout blocks switch'
    Confirm-AgentTest ($task.running -and $task.value -ceq $arg1 -and $task.writes -eq 3) 'restart unchanged target after timeout'
    Confirm-AgentRejected {
        Invoke-AgentSwitch $arg1 $arg2 $stop $write {if ($task.value -eq $arg2) {throw 'startup'}; $task.running=$true} $read
    } 'failed service start'
    Confirm-AgentTest ($task.running -and $task.value -ceq $arg1 -and $task.writes -eq 5) 'automatic restore on start failure'
    Confirm-AgentRejected {
        Invoke-AgentSwitch $arg1 $arg2 $stop {param($value) $task.value=$value; if ($value -eq $arg2) {throw 'lost result'}} $start $read
    } 'registration wrote target but lost reply'
    Confirm-AgentTest ($task.running -and $task.value -ceq $arg1) 'restore after ambiguous registration'
    Confirm-AgentRejected {
        Invoke-AgentSwitch $arg1 $arg2 $stop $write $start $read {if ($task.value -eq $arg2) {throw 'invalid ACL'}}
    } 'incorrect task permissions block startup'
    Confirm-AgentTest ($task.running -and $task.value -ceq $arg1) 'restore after task verification failure'
    Confirm-AgentRejected { Invoke-AgentSwitch $arg2 $arg1 $stop $write $start $read } 'stale preflight'
    Confirm-AgentTest ($task.running -and (Get-Content -Raw -LiteralPath $status | ConvertFrom-Json).state -eq 'fixture') 'enrollment state untouched'

    [IO.File]::WriteAllText((Join-Path $bundle 'unexpected.txt'),'x')
    Confirm-AgentRejected { Assert-AgentRelease $bundle $id } 'unexpected files fail verification'
    [IO.File]::AppendAllText($v2.Supervisor,'changed')
    Confirm-AgentRejected { Get-AgentNextTarget $base $node $state $v1 Rollback $id2 '' } 'corrupt rollback denied'
    Confirm-AgentRejected { Publish-AgentRelease $bundle2 (Join-Path $base releases) $id2 } 'no overwrite of existing release'
    [IO.File]::AppendAllText((Join-Path $v1.Root SHA256SUMS),'x')
    Confirm-AgentRejected { Get-AgentTarget $base $node $state $arg1 } 'changed manifest rejected'
    "Passed=$($counter.passed) Release=$id"
} finally {
    if (Test-Path -LiteralPath $work) {
        $actual = (Resolve-Path -LiteralPath $work).Path
        if ($actual -ne $work -or [IO.Path]::GetDirectoryName($actual) -ne $scratch -or
            [IO.Path]::GetFileName($actual) -notmatch '^wo-test-[a-f0-9]{32}$') { throw 'Unexpected scratch path' }
        Assert-AgentPath $actual
        Remove-Item -LiteralPath $actual -Recurse -Force
    }
}
