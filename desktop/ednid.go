// Lien avec le launcher Ednid Factory : thème commun, compte, présence (« Édite … »),
// carte « Reprendre » et compteurs pour les succès Ednid.
// Le launcher écoute sur 127.0.0.1 (port dans %APPDATA%\Ednid Factory\presence.json).
// Sans launcher, tout échoue en silence : PhotoDraw marche comme avant.
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var ednidClient = &http.Client{Timeout: 3 * time.Second}

func ednidPort() int {
	if p, err := strconv.Atoi(os.Getenv("EDNID_API_PORT")); err == nil && p > 0 {
		return p
	}
	if dir := os.Getenv("APPDATA"); dir != "" {
		for _, folder := range []string{"Ednid Factory", "ednid-factory"} {
			b, err := os.ReadFile(filepath.Join(dir, folder, "presence.json"))
			if err != nil {
				continue
			}
			var j struct {
				Port int `json:"port"`
			}
			if json.Unmarshal(b, &j) == nil && j.Port > 0 {
				return j.Port
			}
		}
	}
	return 47615
}

// Appelle le launcher. body == nil : GET.
func ednidCall(method, route string, body map[string]interface{}, key string) (map[string]interface{}, bool) {
	port := strconv.Itoa(ednidPort())
	var rd io.Reader
	if body != nil {
		if exe, err := os.Executable(); err == nil {
			body["exe"] = exe
		}
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, "http://127.0.0.1:"+port+route, rd)
	if err != nil {
		return nil, false
	}
	req.Host = "127.0.0.1:" + port
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		req.Header.Set("X-Ednid-Key", key)
	}
	res, err := ednidClient.Do(req)
	if err != nil {
		return nil, false
	}
	defer res.Body.Close()
	var out map[string]interface{}
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out) != nil {
		return nil, false
	}
	ok, _ := out["ok"].(bool)
	return out, ok
}

// Préférences données au lancement par le launcher (si l'API ne répond pas)
func ednidEnvPrefs() map[string]interface{} {
	theme := os.Getenv("EDNID_THEME")
	if theme != "light" && theme != "dark" {
		return nil
	}
	return map[string]interface{}{"theme": theme, "accent": os.Getenv("EDNID_ACCENT"), "language": "fr"}
}

func ednidAPI(w http.ResponseWriter, name string, body []byte) {
	var req map[string]interface{}
	json.Unmarshal(body, &req)
	if req == nil {
		req = map[string]interface{}{}
	}
	str := func(k string, max int) string {
		s, _ := req[k].(string)
		if len(s) > max {
			s = s[:max]
		}
		return s
	}
	switch name {
	case "ednidPrefs":
		if out, ok := ednidCall("GET", "/v1/preferences", nil, ""); ok {
			writeJSON(w, map[string]interface{}{"theme": out["theme"], "accent": out["accent"], "language": out["language"]})
			return
		}
		writeJSON(w, ednidEnvPrefs())

	case "ednidAccount":
		// Seulement le nom et l'avatar : PhotoDraw n'a pas besoin du jeton
		key := os.Getenv("EDNID_LAUNCHER_KEY")
		if key == "" {
			writeJSON(w, nil)
			return
		}
		out, ok := ednidCall("GET", "/v1/account", nil, key)
		if !ok {
			writeJSON(w, nil)
			return
		}
		writeJSON(w, map[string]interface{}{"signedIn": out["signedIn"], "user": out["user"]})

	case "ednidPresence":
		details := str("details", 128)
		if details == "" {
			ednidCall("POST", "/v1/activity/clear", map[string]interface{}{}, "")
		} else {
			ednidCall("POST", "/v1/activity", map[string]interface{}{"details": details, "state": str("state", 128), "startedAt": req["startedAt"]}, "")
		}
		writeJSON(w, map[string]bool{"ok": true})

	case "ednidResume":
		p := str("path", 1000)
		if p == "" || !filepath.IsAbs(p) {
			http.Error(w, "chemin invalide", 400)
			return
		}
		img := str("image", 300*1024)
		if !strings.HasPrefix(img, "data:image/") {
			img = ""
		}
		ednidCall("POST", "/v1/resume", map[string]interface{}{
			"title": str("title", 100), "subtitle": str("subtitle", 140), "image": img, "resume": "file:" + p,
		}, "")
		writeJSON(w, map[string]bool{"ok": true})

	case "ednidStat":
		key := str("key", 40)
		n, _ := req["add"].(float64)
		if key != "" && n > 0 {
			ednidCall("POST", "/v1/stat", map[string]interface{}{"key": key, "add": n}, "")
		}
		writeJSON(w, map[string]bool{"ok": true})

	default:
		http.NotFound(w, nil)
	}
}

// « Reprendre » depuis le launcher : --ednid-resume=file:C:\…\projet.pforge
func ednidResumePath(arg string) string {
	const prefix = "--ednid-resume=file:"
	if strings.HasPrefix(arg, prefix) {
		return strings.TrimPrefix(arg, prefix)
	}
	return ""
}
