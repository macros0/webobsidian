[CmdletBinding()]
param(
    [ValidateSet('Check','Install','Update','Rollback','Remove')]
    [string] $Action = 'Check',
    [string] $ReleaseId,
    [string] $OwnerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
    [string] $StateDirectory = (Join-Path $env:LOCALAPPDATA 'WebObsidian\Codex\CT102-pilot'),
    [string] $NodePath = (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    [switch] $RequestElevation
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'distribution.ps1')
$sourceRoot = [IO.Directory]::GetParent($PSScriptRoot).Parent.FullName
$serviceName = 'WebObsidianAgent'
$taskName = 'WebObsidianAgentSession'
$base = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WebObsidian Agent'
$serviceExe = Join-Path $base 'AgentService.exe'
$sessionExe = Join-Path $base 'SessionHost.exe'
$releases = Join-Path $base 'releases'
$sc = Join-Path $env:SystemRoot 'System32\sc.exe'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$who = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($OwnerSid -notmatch '^S-1-5-21-(\d+-){3}\d+\z') { throw 'Expected an interactive user SID' }
if (!$StateDirectory -or !$NodePath -or @($StateDirectory,$NodePath).Where({ $_ -notmatch '^[A-Za-z]:\\' -or $_ -match '["\r\n]' }).Count) {
    throw 'Expected absolute local paths'
}
$StateDirectory = [IO.Path]::GetFullPath($StateDirectory).TrimEnd('\')
$NodePath = [IO.Path]::GetFullPath($NodePath)
if ($Action -in @('Install','Update')) {
    if ($ReleaseId -cne [IO.Path]::GetFileName($sourceRoot)) { throw 'Use build-release.ps1 and the matching release ID' }
    Assert-AgentRelease $sourceRoot $ReleaseId
} elseif ($Action -eq 'Rollback' -and $ReleaseId -cnotmatch '^(legacy|[0-9a-f]{64})\z') {
    throw 'Select an installed release ID or legacy'
}
if ($Action -ne 'Remove') {
    Assert-AgentPath $NodePath
    Assert-AgentPath (Join-Path $StateDirectory 'supervisor.dpapi')
    if ([IO.Path]::GetFileName($NodePath) -ne 'node.exe') { throw 'Expected node.exe' }
}
if ($Action -ne 'Check' -and !$who.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    if (!$RequestElevation) { throw 'Windows administrator approval required' }
    if ($OwnerSid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { throw 'Expected current user' }
    # Keep the original desktop user even if an administrator must approve
    # from a different account. No credentials enter this process.
    $pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $options = '-NoProfile -NonInteractive -File "{0}" -Action {1} -OwnerSid "{2}" -StateDirectory "{3}" -NodePath "{4}"' -f $PSCommandPath,$Action,$OwnerSid,$StateDirectory,$NodePath
    if ($Action -in @('Update','Install','Rollback')) { $options += ' -ReleaseId '+$ReleaseId }
    $install = Start-Process -FilePath $pwsh -Verb RunAs -ArgumentList $options -WindowStyle Hidden -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw 'Administrator operation failed' }
    return
}
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$tasks = $scheduler.GetFolder('\')
$service = Get-CimInstance Win32_Service -Filter "Name='WebObsidianAgent'"
$registered = @($tasks.GetTasks(1) | Where-Object { $_.Name -eq $taskName })
if ($service -or $registered.Count -or $Action -in @('Remove','Update','Rollback')) {
    if (!$service -or $registered.Count -ne 1 -or $Action -eq 'Install') { throw 'Missing, partial or existing installation' }
    Assert-AgentPath $serviceExe
    Assert-AgentPath $sessionExe
    $definition = $registered[0].Definition
    Assert-AgentRegistration $service $definition $base $OwnerSid
    $arguments = $definition.Actions.Item(1).Arguments
    $current = Get-AgentTarget $base $NodePath $StateDirectory $arguments
    if ($Action -eq 'Check') {
        [pscustomobject]@{Installed=$true;Service=$service.State;Task=$registered[0].State
            Version=$current.Version;Supervisor=$current.Supervisor;Verified=($current.Version -ne 'legacy')
            Interactive=$true;Limited=$true;Single=$true;Target=$true}
        return
    }
}
if ($Action -in @('Update','Rollback')) {
    # Keep SCM, both executables, the task principal and its ACL intact.
    $acl = $registered[0].GetSecurityDescriptor(4)
    if ($service.State -ne 'Running' -or $registered[0].State -notin @(3,4) -or !$acl) {
        throw 'Expected an active installation'
    }
    $target = Get-AgentNextTarget $base $NodePath $StateDirectory $current $Action $ReleaseId $sourceRoot
    $next = Get-AgentArguments $NodePath $target.Supervisor $StateDirectory
    $read = { $tasks.GetTask($taskName).Definition.Actions.Item(1).Arguments }
    $verify = {
        $job = $tasks.GetTask($taskName)
        Assert-AgentRegistration $service $job.Definition $base $OwnerSid
        if ($job.GetSecurityDescriptor(4) -cne $acl) { throw 'Task permissions changed' }
    }
    $drain = {
        Stop-Service -Name $serviceName
        foreach ($attempt in 1..90) {
            if ($tasks.GetTask($taskName).State -eq 3) { return }
            Start-Sleep -Seconds 1
        }
        throw 'Session is still draining'
    }
    $register = {
        param($value)
        if ((Get-Service -Name $serviceName).Status -ne 'Stopped' -or $tasks.GetTask($taskName).State -ne 3) {
            throw 'Service or session still running'
        }
        $definition.Actions.Item(1).Arguments = $value
        # TASK_UPDATE | TASK_DONT_ADD_PRINCIPAL_ACE
        $null = $tasks.RegisterTaskDefinition($taskName,$definition,20,$OwnerSid,$null,3,$acl)
    }
    $startService = {
        if ((Get-Service -Name $serviceName).Status -ne 'Running') { Start-Service -Name $serviceName }
        (Get-Service -Name $serviceName).WaitForStatus('Running',[TimeSpan]::FromSeconds(15))
    }
    Invoke-AgentSwitch $arguments $next $drain $register $startService $read $verify
    [pscustomobject]@{Previous=$current.Version;Version=$target.Version}
    return
}
if ($Action -eq 'Remove') {
    Stop-Service -Name $serviceName
    foreach ($attempt in 1..90) {
        if ($tasks.GetTask($taskName).State -ne 4) { break }
        Start-Sleep -Seconds 1
    }
    if ($tasks.GetTask($taskName).State -eq 4) { throw 'Session is still draining' }
    $tasks.DeleteTask($taskName,0)
    & $sc delete $serviceName
    if ($LASTEXITCODE) { throw 'SCM delete failed' }
    foreach ($file in @($serviceExe,$sessionExe)) { Remove-Item -LiteralPath $file }
    if (!(Get-ChildItem -LiteralPath $base -Force)) { Remove-Item -LiteralPath $base }
    return
}
if (Test-Path -LiteralPath $base) {
    Assert-AgentPath $base
    if (Get-ChildItem -LiteralPath $base -Force | Where-Object { $_.Name -notin @('releases','legacy.json') }) {
        throw 'Unexpected files in service directory'
    }
}
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Missing compiler' }
$supervisor = Join-Path $PSScriptRoot 'supervisor.mjs'
if ($Action -eq 'Install') {
    $supervisor = Join-Path (Join-Path $releases $ReleaseId) 'packages\codex-agent\supervisor.mjs'
}
$arguments = Get-AgentArguments $NodePath $supervisor $StateDirectory

# The service has a fixed target. The interactive worker never receives
# admin rights, a saved password or the service account's credentials.
$definition = $scheduler.NewTask(0)
$definition.RegistrationInfo.Description = 'WebObsidian user session for the local Codex agent'
$definition.Principal.UserId = $OwnerSid
$definition.Principal.LogonType = 3
$definition.Principal.RunLevel = 0
$definition.Settings.MultipleInstances = 2
$definition.Settings.DisallowStartIfOnBatteries = $false
$definition.Settings.StopIfGoingOnBatteries = $false
$definition.Settings.ExecutionTimeLimit = 'PT0S'
$definition.Settings.AllowDemandStart = $true
$definition.Settings.Enabled = $true
$program = $definition.Actions.Create(0)
$program.Path = $sessionExe
$program.Arguments = $arguments
$program.WorkingDirectory = $base
if ($Action -eq 'Check') {
    [pscustomobject]@{ Installed=$false; Interactive=($definition.Principal.LogonType -eq 3); Limited=($definition.Principal.RunLevel -eq 0);
        Single=($definition.Settings.MultipleInstances -eq 2); Target=($definition.Actions.Item(1).Arguments -eq $arguments) }
    return
}
$created = $false
$registeredHere = $false
$serviceHere = $false
try {
    [void][IO.Directory]::CreateDirectory($base)
    $installedRoot = Publish-AgentRelease $sourceRoot $releases $ReleaseId
    $created = $true
    foreach ($part in @('SessionHost','AgentService')) {
        $source = Join-Path $installedRoot ('packages\codex-agent\'+$part+'.cs')
        $dest = Join-Path $base ($part+'.exe')
        & $compiler /nologo /target:winexe /optimize+ /reference:System.ServiceProcess.dll /reference:Microsoft.CSharp.dll "/out:$dest" $source
        if ($LASTEXITCODE) { throw 'Compilation failed' }
    }
    # Grant the local service account read/run only. No logon trigger, and
    # only the named interactive user can be the execution principal.
    $acl = 'D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGX;;;LS)(A;;GRGX;;;'+$OwnerSid+')'
    $task = $tasks.RegisterTaskDefinition($taskName,$definition,2,$OwnerSid,$null,3,$acl)
    $registeredHere = $true
    if ($task.Definition.Principal.LogonType -ne 3 -or $task.Definition.Principal.RunLevel -ne 0) { throw 'Unexpected task principal' }
    $result = Invoke-CimMethod -ClassName Win32_Service -MethodName Create -Arguments @{
        Name=$serviceName;DisplayName='WebObsidian Agent';PathName=('"'+$serviceExe+'"')
        ServiceType=[byte]16;ErrorControl=[byte]1;StartMode='Automatic'
        DesktopInteract=$false;StartName='NT AUTHORITY\LocalService';ServiceDependencies=[string[]]@('Schedule')
    }
    if ($result.ReturnValue -ne 0) { throw ('SCM creation failed '+$result.ReturnValue) }
    $serviceHere = $true
    Start-Service -Name $serviceName
    Get-Service -Name $serviceName | Select-Object Name,Status
} catch {
    if ($serviceHere) {
        Stop-Service -Name $serviceName -ErrorAction SilentlyContinue
        & $sc delete $serviceName
    }
    if ($registeredHere) { $tasks.DeleteTask($taskName,0) }
    if ($created) {
        foreach ($file in @($serviceExe,$sessionExe)) {
            if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file }
        }
        if (!(Get-ChildItem -LiteralPath $base -Force)) { Remove-Item -LiteralPath $base }
    }
    throw
}
