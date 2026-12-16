package saviour

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestRunSaviour_Index(t *testing.T) {
	t.Setenv("DEX_HOME", t.TempDir())

	for _, args := range [][]string{nil, {}, {"--helpme"}, {"--help"}, {"-h"}, {"list"}} {
		var buf bytes.Buffer
		if err := RunSaviour(&buf, args, "0.6.9"); err != nil {
			t.Fatalf("RunSaviour(%v) failed: %v", args, err)
		}
		out := buf.String()
		for _, topic := range Topics() {
			if !strings.Contains(out, topic.Name) {
				t.Errorf("index output for args %v missing topic %q", args, topic.Name)
			}
		}
		for _, want := range []string{
			"dex saviour --router",
			"dex saviour routing",
			"dex saviour --update",
			"Web: https://framework.dexx.systems/docs",
			"Docs version: v0.6.9 (embedded)",
		} {
			if !strings.Contains(out, want) {
				t.Errorf("index output for args %v missing %q\nOutput:\n%s", args, want, out)
			}
		}
	}
}

func TestRunSaviour_AllTopicsAndAliases(t *testing.T) {
	t.Setenv("DEX_HOME", t.TempDir())

	for _, topic := range Topics() {
		lookups := []string{topic.Name, "--" + topic.Name}
		for _, alias := range topic.Aliases {
			lookups = append(lookups, alias, "--"+alias)
		}

		for _, arg := range lookups {
			var buf bytes.Buffer
			if err := RunSaviour(&buf, []string{arg}, "0.6.9"); err != nil {
				t.Fatalf("RunSaviour([%q]) failed: %v", arg, err)
			}
			out := buf.String()
			if len(strings.TrimSpace(out)) == 0 {
				t.Fatalf("RunSaviour([%q]) returned empty output", arg)
			}
			wantWeb := "Web: https://framework.dexx.systems/docs/" + topic.WebPath
			if !strings.Contains(out, wantWeb) {
				t.Errorf("RunSaviour([%q]) missing %q\nOutput:\n%s", arg, wantWeb, out)
			}
			if !strings.Contains(out, "Docs version: v0.6.9 (embedded)") {
				t.Errorf("RunSaviour([%q]) missing embedded version footer\nOutput:\n%s", arg, out)
			}
		}
	}
}

func TestRunSaviour_UnknownTopic(t *testing.T) {
	t.Setenv("DEX_HOME", t.TempDir())

	for _, arg := range []string{"nonexistent", "--nonexistent"} {
		var buf bytes.Buffer
		err := RunSaviour(&buf, []string{arg}, "0.6.9")
		if err == nil {
			t.Fatalf("expected error for unknown topic %q, got nil", arg)
		}
		errMsg := err.Error()
		for _, topic := range Topics() {
			if !strings.Contains(errMsg, topic.Name) {
				t.Errorf("unknown topic error %q missing available topic %q", errMsg, topic.Name)
			}
		}
	}
}

func TestRunSaviour_UpdateAndCachedLookup(t *testing.T) {
	dexHome := t.TempDir()
	t.Setenv("DEX_HOME", dexHome)

	const updatedRouting = "# Updated Routing Guide\n\nFreshly fetched routing docs from server.\n"
	const updatedLogging = "# Updated Logging Guide\n\nFreshly fetched logging docs.\n"

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"version": "0.6.9",
				"topics": []map[string]string{
					{"name": "routing", "file": "routing.md"},
					{"name": "logging", "file": "logging.md"},
				},
			})
		case "/routing.md":
			_, _ = w.Write([]byte(updatedRouting))
		case "/logging.md":
			_, _ = w.Write([]byte(updatedLogging))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	origBaseURL := SaviourDocsBaseURL
	SaviourDocsBaseURL = srv.URL
	t.Cleanup(func() { SaviourDocsBaseURL = origBaseURL })

	var updateOut bytes.Buffer
	if err := RunSaviour(&updateOut, []string{"--update"}, "0.6.9"); err != nil {
		t.Fatalf("--update failed: %v", err)
	}
	if !strings.Contains(updateOut.String(), "Refreshed 2 docs topic(s)") {
		t.Fatalf("unexpected --update output: %q", updateOut.String())
	}

	cachedPath := filepath.Join(dexHome, "cache", "saviour", "v0.6.9", "routing.md")
	raw, err := os.ReadFile(cachedPath)
	if err != nil {
		t.Fatalf("expected cached file at %s: %v", cachedPath, err)
	}
	if string(raw) != updatedRouting {
		t.Fatalf("cached file content = %q, want %q", string(raw), updatedRouting)
	}

	var topicOut bytes.Buffer
	if err := RunSaviour(&topicOut, []string{"--router"}, "0.6.9"); err != nil {
		t.Fatalf("lookup after --update failed: %v", err)
	}
	got := topicOut.String()
	if !strings.Contains(got, "Freshly fetched routing docs from server.") {
		t.Errorf("expected cached content in output, got:\n%s", got)
	}
	if !strings.Contains(got, "Web: https://framework.dexx.systems/docs/router") {
		t.Errorf("expected router web URL in output, got:\n%s", got)
	}
	if !strings.Contains(got, "Docs version: v0.6.9 (cached)") {
		t.Errorf("expected cached footer in output, got:\n%s", got)
	}

	// Non-updated topic should still fall back to embedded docs.
	var configOut bytes.Buffer
	if err := RunSaviour(&configOut, []string{"config"}, "0.6.9"); err != nil {
		t.Fatalf("fallback lookup failed: %v", err)
	}
	if !strings.Contains(configOut.String(), "Docs version: v0.6.9 (embedded)") {
		t.Errorf("expected embedded fallback for uncached topic, got:\n%s", configOut.String())
	}
}

func TestRunSaviour_UpdateRejectsPathTraversalAndSymlinks(t *testing.T) {
	t.Run("rejects path traversal in manifest", func(t *testing.T) {
		t.Setenv("DEX_HOME", t.TempDir())
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/manifest.json" {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"topics": []map[string]string{
						{"name": "evil", "file": "../../etc/passwd"},
					},
				})
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		origBaseURL := SaviourDocsBaseURL
		SaviourDocsBaseURL = srv.URL
		t.Cleanup(func() { SaviourDocsBaseURL = origBaseURL })

		var buf bytes.Buffer
		err := RunSaviour(&buf, []string{"--update"}, "0.6.9")
		if err == nil {
			t.Fatal("expected error for path traversal in manifest, got nil")
		}
	})

	t.Run("rejects symlinked cache directory", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)

		outside := t.TempDir()
		cacheParent := filepath.Join(dexHome, "cache")
		if err := os.MkdirAll(cacheParent, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(cacheParent, "saviour")); err != nil {
			if runtime.GOOS == "windows" {
				t.Skipf("symlinks unsupported on Windows: %v", err)
			}
			t.Fatal(err)
		}

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/manifest.json" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"files": map[string]string{"routing.md": "# hijacked\n"},
				})
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		origBaseURL := SaviourDocsBaseURL
		SaviourDocsBaseURL = srv.URL
		t.Cleanup(func() { SaviourDocsBaseURL = origBaseURL })

		var buf bytes.Buffer
		err := RunSaviour(&buf, []string{"--update"}, "0.6.9")
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error, got %v", err)
		}
	})

	t.Run("offline error includes web docs URL", func(t *testing.T) {
		t.Setenv("DEX_HOME", t.TempDir())
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "service unavailable", http.StatusServiceUnavailable)
		}))
		defer srv.Close()

		origBaseURL := SaviourDocsBaseURL
		SaviourDocsBaseURL = srv.URL
		t.Cleanup(func() { SaviourDocsBaseURL = origBaseURL })

		var buf bytes.Buffer
		err := RunSaviour(&buf, []string{"--update"}, "0.6.9")
		if err == nil {
			t.Fatal("expected error on 503 response")
		}
		if !strings.Contains(err.Error(), webDocsBaseURL()) {
			t.Errorf("expected actionable error with %s, got: %v", webDocsBaseURL(), err)
		}
	})

	t.Run("serves cached remote topic not in embedded topicLookup", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)

		const remoteGuide = "# Migrations Guide\n\nRemote-only topic fetched via --update.\n"
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/manifest.json" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"files": map[string]string{
						"migrations.md": remoteGuide,
					},
				})
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		origBaseURL := SaviourDocsBaseURL
		SaviourDocsBaseURL = srv.URL
		t.Cleanup(func() { SaviourDocsBaseURL = origBaseURL })

		var updateOut bytes.Buffer
		if err := RunSaviour(&updateOut, []string{"--update"}, "0.6.9"); err != nil {
			t.Fatalf("--update failed: %v", err)
		}

		var out bytes.Buffer
		if err := RunSaviour(&out, []string{"migrations"}, "0.6.9"); err != nil {
			t.Fatalf("expected cached remote topic lookup to succeed, got %v", err)
		}
		if !strings.Contains(out.String(), "Remote-only topic fetched via --update.") ||
			!strings.Contains(out.String(), "Docs version: v0.6.9 (cached)") {
			t.Fatalf("unexpected remote topic output:\n%s", out.String())
		}

		// Path traversal tokens must still be rejected.
		var badOut bytes.Buffer
		if err := RunSaviour(&badOut, []string{"../../etc/passwd"}, "0.6.9"); err == nil {
			t.Fatalf("expected traversal topic token to be rejected")
		}
	})
}
