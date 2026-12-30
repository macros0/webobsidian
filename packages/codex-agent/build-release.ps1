[CmdletBinding()]
param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist'))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'distribution.ps1')
$source = [IO.Directory]::GetParent($PSScriptRoot).Parent.FullName
$id = Get-AgentReleaseId (Get-AgentManifest $source)
$bundle = Publish-AgentRelease $source $OutputDirectory $id
[pscustomobject]@{Id=$id;Root=$bundle;Files=$agentFiles.Count
    Installer=(Join-Path $bundle 'packages\codex-agent\service.ps1')}
