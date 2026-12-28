@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem DSH Desktop ships Python, Pillow and Node together. No global installs.
if not defined DSH_HOME set "DSH_HOME=%USERPROFILE%\.dsh"
set "deps=%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies"
for %%I in (dsh.cmd) do set "cli=%%~dp$PATH:I"
if defined cli if exist "%cli%..\..\primary-runtime\dependencies\python\python.exe" set "deps=%cli%..\..\primary-runtime\dependencies"
if exist "%deps%\node\bin\node.exe" set "PATH=%deps%\node\bin;%PATH%"
if exist "%deps%\python\python.exe" (
    "%deps%\python\python.exe" -I -B -X utf8 "%~dp0prepare.py" --setup
) else (
    python -B -X utf8 "%~dp0prepare.py" --setup
)
exit /b %errorlevel%
