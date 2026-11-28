//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

const createNoWindow = 0x08000000

func hidden(cmd *exec.Cmd) *exec.Cmd {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	return cmd
}

func fatal(msg string) {
	user32 := syscall.NewLazyDLL("user32.dll")
	box := user32.NewProc("MessageBoxW")
	t, _ := syscall.UTF16PtrFromString("PhotoEditor")
	m, _ := syscall.UTF16PtrFromString(msg)
	box.Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x10)
	os.Exit(1)
}

func openWindow(url string) {
	local := os.Getenv("LOCALAPPDATA")
	pf := os.Getenv("ProgramFiles")
	pf86 := os.Getenv("ProgramFiles(x86)")
	profile := filepath.Join(local, "PhotoEditor", "WebProfile")
	os.MkdirAll(profile, 0755)

	candidates := []string{
		filepath.Join(pf86, `Microsoft\Edge\Application\msedge.exe`),
		filepath.Join(pf, `Microsoft\Edge\Application\msedge.exe`),
		filepath.Join(local, `Microsoft\Edge\Application\msedge.exe`),
		filepath.Join(pf, `Google\Chrome\Application\chrome.exe`),
		filepath.Join(pf86, `Google\Chrome\Application\chrome.exe`),
		filepath.Join(local, `Google\Chrome\Application\chrome.exe`),
		filepath.Join(pf, `BraveSoftware\Brave-Browser\Application\brave.exe`),
	}
	args := []string{
		"--app=" + url,
		"--user-data-dir=" + profile,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-features=Translate,msEdgeTranslate,msUndersideButton,msHubApps",
		"--start-maximized",
	}
	for _, c := range candidates {
		if c == "" {
			continue
		}
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			if exec.Command(c, args...).Start() == nil {
				return
			}
		}
	}
	// Repli : navigateur par défaut
	exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

const psHeader = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.StartPosition = 'CenterScreen'
$owner.Size = New-Object System.Drawing.Size(1,1)
$owner.Opacity = 0
$owner.Show()
$owner.Activate()
`

func runPS(script string, env ...string) (string, error) {
	cmd := hidden(exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", "-"))
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdin = strings.NewReader(psHeader + script)
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && len(ee.Stderr) > 0 {
			return "", &psError{string(ee.Stderr)}
		}
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

type psError struct{ msg string }

func (e *psError) Error() string { return "PowerShell : " + e.msg }

func openDialog(title, filter string) ([]string, error) {
	out, err := runPS(`
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Filter = $env:PF_FILTER
$d.Title = $env:PF_TITLE
$d.Multiselect = $true
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $d.FileNames -join "`+"`n"+`" }
$owner.Close()
`, "PF_FILTER="+filter, "PF_TITLE="+title)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, l := range strings.Split(out, "\n") {
		l = strings.TrimSpace(l)
		if l != "" {
			paths = append(paths, l)
		}
	}
	return paths, nil
}

func saveDialog(title, filter, defaultName string) (string, error) {
	return runPS(`
$d = New-Object System.Windows.Forms.SaveFileDialog
$d.Filter = $env:PF_FILTER
$d.Title = $env:PF_TITLE
$d.FileName = $env:PF_NAME
$d.OverwritePrompt = $true
$d.AddExtension = $true
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $d.FileName }
$owner.Close()
`, "PF_FILTER="+filter, "PF_TITLE="+title, "PF_NAME="+defaultName)
}

func folderDialog(title string) (string, error) {
	return runPS(`
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = $env:PF_TITLE
$d.ShowNewFolderButton = $true
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }
$owner.Close()
`, "PF_TITLE="+title)
}
