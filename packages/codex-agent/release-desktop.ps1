# Static helper. The title is JSON on stdin, never PowerShell source.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$target = [Console]::ReadLine() | ConvertFrom-Json
$package = Get-AppxPackage -Name OpenAI.Codex
if (!$package -or $package.Version -ne $target.version -or $package.IsDevelopmentMode -or
    [string]$package.Status -ne 'Ok' -or [string]$package.SignatureKind -ne 'Store' -or
    $package.PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0') { throw 'version' }
$exe = Join-Path $package.InstallLocation 'app\ChatGPT.exe'
$windows = @(Get-Process -Name ChatGPT | Where-Object {
  $_.MainWindowHandle -ne 0 -and $_.SessionId -eq (Get-Process -Id $PID).SessionId -and $_.Path -eq $exe
})
if ($windows.Count -ne 1) { throw 'window' }
$desktop = $windows[0]
$window = [Windows.Automation.AutomationElement]::FromHandle($desktop.MainWindowHandle)
if ($window.Current.ProcessId -ne $desktop.Id -or $window.Current.ClassName -ne 'Chrome_WidgetWin_1') { throw 'window' }
$scope = [Windows.Automation.TreeScope]::Descendants
$title = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $target.name)
$buttons = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
function Find-OpenControl {
  $docs = @($window.FindAll($scope,$title) | Where-Object {
    $_.Current.ControlType -eq [Windows.Automation.ControlType]::Document
  })
  if ($docs.Count -ne 1) { return }
  $children = $docs[0].FindAll($scope,[Windows.Automation.Condition]::TrueCondition)
  $notice = @($children | Where-Object {
    $_.Current.ControlType -eq [Windows.Automation.ControlType]::Text -and
    $_.Current.Name -cin @('Этот чат архивирован','This chat is archived','This thread is archived')
  })
  $actions = @($children | Where-Object {
    $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and
    $_.Current.Name -cin @('Разархивировать и открыть','Unarchive and open')
  })
  if ($notice.Count -ne 1 -or $actions.Count -ne 1) { return }
  $button = $actions[0].Current
  if ($button.ProcessId -eq $desktop.Id -and $button.IsEnabled -and !$button.IsOffscreen) { return $actions[0] }
}
function Find-ChatRow {
  $found = @($window.FindAll($scope,$title) | Where-Object {
    $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and
    $_.Current.ClassName -match '\bsidebar-item\b' -and $_.Current.ProcessId -eq $desktop.Id -and
    $_.Current.Name -ceq $target.name
  })
  if ($found.Count -eq 1) { return $found[0] }
  if ($found.Count -ne 2 -or !$target.project) { return }
  # A duplicate in Recents has no folder ancestor. Never pick the first,
  # focused or visible occurrence. Require exactly one verified project row.
  $selected = $null
  $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
  foreach ($candidate in $found) {
    $item = $candidate
    $listItems = 0
    for ($i=0; $i -lt 7; $i++) {
      $item = $walker.GetParent($item)
      if (!$item -or $item.Current.ProcessId -ne $desktop.Id) { return }
      if ($item.Current.ControlType -ne [Windows.Automation.ControlType]::ListItem) { continue }
      $listItems++
      if ($listItems -eq 1) { continue }
      $folders = @($item.FindAll($scope,$buttons) | Where-Object {
        $_.Current.ClassName -match '\bgroup/folder-row\b' -and $_.Current.ProcessId -eq $desktop.Id
      })
      if ($selected -or $folders.Count -ne 1 -or $folders[0].Current.Name -cne $target.project) { return }
      $selected = $candidate
      break
    }
    if (!$listItems) { return }
  }
  return $selected
}
function Test-SidebarRow {
  return $null -ne (Find-ChatRow)
}
if ($target.refresh -eq $true) {
  for ($i=0; $i -lt 28; $i++) {
    $current = Find-OpenControl
    if ($current) {
      $open = $current.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
      [Console]::WriteLine('ready')
      if ([Console]::ReadLine() -cne 'refresh') { return }
      $again = Find-OpenControl
      if (!$again -or ![Windows.Automation.Automation]::Compare($current,$again)) { throw 'changed' }
      $open.Invoke()
      for ($j=0; $j -lt 20; $j++) {
        Start-Sleep -Milliseconds 250
        if (Test-SidebarRow) {
          [Console]::WriteLine('invoked')
          return
        }
      }
      [Console]::WriteLine('absent')
      return
    }
    if (Test-SidebarRow) {
      [Console]::WriteLine('visible')
      return
    }
    Start-Sleep -Milliseconds 250
  }
  [Console]::WriteLine('absent')
  return
}
function Find-ArchiveControl {
  $item = Find-ChatRow
  if (!$item) { throw 'ambiguous' }
  for ($i=0; $i -lt 3; $i++) {
    $item = [Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($item)
    if (!$item -or $item.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem) { break }
  }
  $items = @($item | Where-Object { $_ -and $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem })
  if ($items.Count -ne 1) { throw 'ambiguous' }
  $children = $items[0].FindAll($scope,$buttons)
  $row = @($children | Where-Object { $_.Current.Name -ceq $target.name -and $_.Current.ClassName -match '\bsidebar-item\b' })
  $archive = @($children | Where-Object { $_.Current.Name -cin @('Архивировать чат','Archive chat','Archive thread') })
  $pin = @($children | Where-Object { $_.Current.Name -cin @('Закрепить чат','Pin chat','Pin thread') })
  if ($row.Count -ne 1 -or $archive.Count -ne 1 -or $pin.Count -ne 1) { throw 'controls' }
  foreach ($button in $children) {
    $v = $button.Current
    if ($v.ProcessId -ne $desktop.Id -or !$v.IsEnabled -or $v.HasKeyboardFocus) { throw 'unavailable' }
  }
  return $archive[0]
}
$control = Find-ArchiveControl
$invoke = $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
[Console]::WriteLine('ready')
if ([Console]::ReadLine() -ceq 'archive') {
  $again = Find-ArchiveControl
  if (![Windows.Automation.Automation]::Compare($control,$again)) { throw 'changed' }
  $invoke.Invoke()
  [Console]::WriteLine('invoked')
}
