@echo off
rem Compile PhotoDraw.exe sous Windows (necessite Go : https://go.dev/dl/)
cd /d "%~dp0"
if exist app rmdir /s /q app
xcopy /e /i /q ..\app app >nul
if not exist go.mod go mod init photodraw
set GOOS=windows
set GOARCH=amd64
set CGO_ENABLED=0
go build -trimpath -ldflags "-s -w -H windowsgui" -o ..\PhotoDraw.exe .
echo PhotoDraw.exe cree
pause
