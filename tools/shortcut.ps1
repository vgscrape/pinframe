# Puts a "Pinframe" shortcut in the Start menu (the desktop is kept to a few icons) that starts the widget with this folder's Electron.
# Run it again (npm run shortcut) if you move this folder.
$project = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $project 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) { throw "Electron isn't installed in $project yet. Run npm install there first." }

$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Pinframe.lnk'
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath = $electron
$shortcut.Arguments = "`"$project`""
$shortcut.WorkingDirectory = $project
$shortcut.IconLocation = (Join-Path $project 'pinframe.ico') + ',0'
$shortcut.Description = 'Pinterest photo frame and live feed'
$shortcut.Save()
Write-Output $link
