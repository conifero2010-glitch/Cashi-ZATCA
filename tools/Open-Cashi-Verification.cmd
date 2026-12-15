@echo off
setlocal
set "CASHI_VERIFY_RELEASE=%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_EXTRA_LAUNCH_ARGS="
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $name=-join (0x0643,0x0627,0x0634,0x064A | ForEach-Object {[char]$_}); $folder=Join-Path $env:CASHI_VERIFY_RELEASE 'win-unpacked'; $exe=Join-Path $folder ($name+'.exe'); $resources=Join-Path $folder 'resources'; if(!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $resources 'app.asar') -PathType Leaf)){throw 'Verified Cashi package is missing'}; $logs=Join-Path ([IO.Path]::GetTempPath()) ('Cashi-diagnostic-'+[guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $logs | Out-Null; Write-Host ('Isolated test only. Diagnostic files: '+$logs); $p=Start-Process -FilePath $exe -WorkingDirectory $folder -ArgumentList '--verification-profile=8d42d4faa5a448318dcfba2500fe24ec','--enable-logging=stderr' -RedirectStandardOutput (Join-Path $logs 'stdout.log') -RedirectStandardError (Join-Path $logs 'stderr.log') -Wait -PassThru; Write-Host ('Exit code: '+$p.ExitCode); exit $p.ExitCode"
set "CASHI_VERIFY_EXIT=%ERRORLEVEL%"
echo Capture the path and exit code above before closing this window.
pause
exit /b %CASHI_VERIFY_EXIT%
