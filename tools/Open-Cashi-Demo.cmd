@echo off
setlocal
set "CASHI_DEMO_PACKAGE=%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_EXTRA_LAUNCH_ARGS="
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $name=-join (0x0643,0x0627,0x0634,0x064A | ForEach-Object {[char]$_}); $folder=Join-Path $env:CASHI_DEMO_PACKAGE 'win-unpacked'; $exe=Join-Path $folder ($name+'.exe'); if(!(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'The unpacked Cashi build is missing'}; Start-Process -FilePath $exe -WorkingDirectory $folder -ArgumentList '--demo'"
exit /b %ERRORLEVEL%
