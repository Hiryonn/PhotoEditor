//go:build !windows

package main

// Version de test (Linux/macOS) : dialogues simulés via variables d'environnement.

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func fatal(msg string) { fmt.Fprintln(os.Stderr, msg); os.Exit(1) }

func openWindow(url string) { fmt.Println("Ouvrir :", url) }

func openDialog(title, filter string) ([]string, error) {
	v := os.Getenv("PF_TEST_OPEN")
	if v == "" {
		return nil, nil
	}
	return strings.Split(v, ";"), nil
}

func saveDialog(title, filter, defaultName string) (string, error) {
	return filepath.Join(os.Getenv("PF_TEST_SAVE"), defaultName), nil
}

func folderDialog(title string) (string, error) {
	if strings.Contains(title, "enregistrer") {
		return os.Getenv("PF_TEST_DEST"), nil
	}
	return os.Getenv("PF_TEST_SRC"), nil
}
