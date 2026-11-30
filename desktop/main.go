// PhotoDraw.exe — lanceur autonome.
// Embarque l'interface (dossier app/), la sert sur 127.0.0.1 et l'ouvre
// dans une fenêtre d'application Edge/Chrome. Fournit les dialogues de fichiers natifs.
package main

import (
	"crypto/rand"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed app
var appFS embed.FS

var (
	token    string
	mu       sync.Mutex
	lastPing = time.Now()
	byeAt    time.Time
	argsUsed bool
)

type filter struct {
	Name       string   `json:"name"`
	Extensions []string `json:"extensions"`
}

type fileResult struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Ext    string `json:"ext"`
	Base64 string `json:"base64"`
}

func readResult(p string) (*fileResult, error) {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	return &fileResult{
		Path:   p,
		Name:   filepath.Base(p),
		Ext:    strings.TrimPrefix(strings.ToLower(filepath.Ext(p)), "."),
		Base64: base64.StdEncoding.EncodeToString(b),
	}, nil
}

// "Images|*.png;*.jpg|Tous les fichiers|*.*"
func filterString(fs []filter) string {
	var parts []string
	for _, f := range fs {
		var pats []string
		for _, e := range f.Extensions {
			if e == "*" {
				pats = append(pats, "*.*")
			} else {
				pats = append(pats, "*."+e)
			}
		}
		if len(pats) == 0 {
			pats = []string{"*.*"}
		}
		parts = append(parts, strings.ReplaceAll(f.Name, "|", " ")+"|"+strings.Join(pats, ";"))
	}
	if len(parts) == 0 {
		return "Tous les fichiers|*.*"
	}
	return strings.Join(parts, "|")
}

func writeJSON(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func apiHandler(w http.ResponseWriter, r *http.Request) {
	t := r.Header.Get("X-PF-Token")
	if t == "" {
		t = r.URL.Query().Get("t")
	}
	if t != token {
		http.Error(w, "jeton invalide", http.StatusForbidden)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/api/")
	body, _ := io.ReadAll(io.LimitReader(r.Body, 2<<30))

	switch name {
	case "ping":
		mu.Lock()
		lastPing = time.Now()
		mu.Unlock()
		writeJSON(w, map[string]bool{"ok": true})

	case "bye":
		mu.Lock()
		byeAt = time.Now()
		mu.Unlock()
		writeJSON(w, map[string]bool{"ok": true})

	case "args":
		var list []string
		mu.Lock()
		if !argsUsed {
			argsUsed = true
			for _, a := range os.Args[1:] {
				if p := ednidResumePath(a); p != "" { // « Reprendre » depuis le launcher Ednid Factory
					a = p
				}
				if st, err := os.Stat(a); err == nil && !st.IsDir() {
					list = append(list, a)
				}
			}
		}
		mu.Unlock()
		if list == nil {
			list = []string{}
		}
		writeJSON(w, list)

	case "open":
		var req struct {
			Title   string   `json:"title"`
			Filters []filter `json:"filters"`
		}
		json.Unmarshal(body, &req)
		paths, err := openDialog(req.Title, filterString(req.Filters))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		out := []*fileResult{}
		for _, p := range paths {
			if res, err := readResult(p); err == nil {
				out = append(out, res)
			}
		}
		writeJSON(w, out)

	case "read":
		var req struct {
			Path string `json:"path"`
		}
		json.Unmarshal(body, &req)
		res, err := readResult(req.Path)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, res)

	case "save":
		var req struct {
			Path        string   `json:"path"`
			Title       string   `json:"title"`
			DefaultPath string   `json:"defaultPath"`
			Filters     []filter `json:"filters"`
			Data        string   `json:"data"`
			Encoding    string   `json:"encoding"`
		}
		if err := json.Unmarshal(body, &req); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		target := req.Path
		if target == "" {
			p, err := saveDialog(req.Title, filterString(req.Filters), req.DefaultPath)
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			if p == "" {
				writeJSON(w, map[string]interface{}{"path": nil})
				return
			}
			target = p
			// ajoute l'extension si l'utilisateur l'a oubliée
			if filepath.Ext(target) == "" && len(req.Filters) > 0 && len(req.Filters[0].Extensions) > 0 && req.Filters[0].Extensions[0] != "*" {
				target += "." + req.Filters[0].Extensions[0]
			}
		}
		var data []byte
		if req.Encoding == "utf8" {
			data = []byte(req.Data)
		} else {
			d, err := base64.StdEncoding.DecodeString(req.Data)
			if err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			data = d
		}
		os.MkdirAll(filepath.Dir(target), 0755)
		tmp := target + ".tmp-pf"
		if err := os.WriteFile(tmp, data, 0644); err != nil {
			http.Error(w, "Impossible d'écrire le fichier : "+err.Error(), 500)
			return
		}
		if err := os.Rename(tmp, target); err != nil {
			os.Remove(target)
			if err2 := os.Rename(tmp, target); err2 != nil {
				os.Remove(tmp)
				http.Error(w, "Impossible d'écrire le fichier : "+err2.Error(), 500)
				return
			}
		}
		writeJSON(w, map[string]string{"path": target})

	case "pickFolder":
		var req struct {
			Title string `json:"title"`
		}
		json.Unmarshal(body, &req)
		p, err := folderDialog(req.Title)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if p == "" {
			writeJSON(w, map[string]interface{}{"path": nil})
			return
		}
		writeJSON(w, map[string]string{"path": p})

	case "list":
		var req struct {
			Dir       string `json:"dir"`
			Recursive bool   `json:"recursive"`
		}
		json.Unmarshal(body, &req)
		exts := map[string]bool{".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true, ".bmp": true}
		out := []string{}
		filepath.WalkDir(req.Dir, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != req.Dir && !req.Recursive {
					return filepath.SkipDir
				}
				return nil
			}
			if exts[strings.ToLower(filepath.Ext(p))] {
				out = append(out, p)
			}
			return nil
		})
		writeJSON(w, out)

	case "dataGet", "dataSet":
		var req struct {
			Name    string `json:"name"`
			Content string `json:"content"`
		}
		json.Unmarshal(body, &req)
		ok := req.Name != ""
		for _, c := range req.Name {
			if !(c >= 'a' && c <= 'z') {
				ok = false
			}
		}
		if !ok {
			http.Error(w, "nom invalide", 400)
			return
		}
		p := filepath.Join(dataDir(), req.Name+".json")
		if name == "dataGet" {
			b, err := os.ReadFile(p)
			if err != nil {
				writeJSON(w, map[string]interface{}{"content": nil})
				return
			}
			writeJSON(w, map[string]string{"content": string(b)})
			return
		}
		os.MkdirAll(dataDir(), 0755)
		if err := os.WriteFile(p, []byte(req.Content), 0644); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, map[string]bool{"ok": true})

	default:
		if strings.HasPrefix(name, "ednid") { // launcher Ednid Factory (ednid.go)
			ednidAPI(w, name, body)
			return
		}
		http.NotFound(w, r)
	}
}

// Reprend les actions enregistrées sous les anciens noms du logiciel
func migrateData() {
	dir := dataDir()
	if _, err := os.Stat(filepath.Join(dir, "actions.json")); err == nil {
		return
	}
	base := filepath.Dir(dir)
	for _, old := range []string{"Photo Ednid", "PhotoEditor", "PixelForge"} {
		b, err := os.ReadFile(filepath.Join(base, old, "actions.json"))
		if err == nil {
			os.MkdirAll(dir, 0755)
			os.WriteFile(filepath.Join(dir, "actions.json"), b, 0644)
			return
		}
	}
}

func dataDir() string {
	if d := os.Getenv("PF_DATA_DIR"); d != "" {
		return d
	}
	if d := os.Getenv("LOCALAPPDATA"); d != "" {
		return filepath.Join(d, "PhotoDraw")
	}
	d, err := os.UserConfigDir()
	if err != nil {
		d = os.TempDir()
	}
	return filepath.Join(d, "PhotoDraw")
}

func main() {
	b := make([]byte, 16)
	rand.Read(b)
	token = hex.EncodeToString(b)

	migrateData()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fatal("Impossible de démarrer PhotoDraw : " + err.Error())
	}
	host := ln.Addr().String()

	sub, _ := fs.Sub(appFS, "app")
	static := http.FileServer(http.FS(sub))
	mux := http.NewServeMux()
	mux.HandleFunc("/api/", apiHandler)
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		static.ServeHTTP(w, r)
	}))
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host { // protège contre les sites web malveillants (DNS rebinding)
			http.Error(w, "hôte refusé", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})}
	go srv.Serve(ln)

	url := fmt.Sprintf("http://%s/index.html?t=%s", host, token)
	if os.Getenv("PF_NO_BROWSER") != "" {
		fmt.Println(url)
	} else {
		openWindow(url)
	}

	// Se ferme quand la fenêtre est fermée (signal "bye" ou plus de battement de cœur)
	for {
		time.Sleep(time.Second)
		mu.Lock()
		idle := time.Since(lastPing)
		bye := !byeAt.IsZero() && lastPing.Before(byeAt) && time.Since(byeAt) > 6*time.Second
		mu.Unlock()
		if bye || idle > 6*time.Minute {
			os.Exit(0)
		}
	}
}
