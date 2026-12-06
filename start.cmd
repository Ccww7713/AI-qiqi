@echo off
setlocal
cd /d "%~dp0"
set "NODE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%NODE%" set "NODE=node"
echo Qiqi starting at http://127.0.0.1:5288 ...
"%NODE%" server\index.js
pause
