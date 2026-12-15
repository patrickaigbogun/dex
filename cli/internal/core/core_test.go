package core

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestParseArgs(t *testing.T) {
	args := ParseArgs([]string{
		"scaffold",
		"my-app",
		"--repo", "owner/repo",
		"--no-install",
		"--fresh",
		"-p",
		"--flag-at-end",
	})

	wantPos := []string{"scaffold", "my-app"}
	if !reflect.DeepEqual(args.Positional, wantPos) {
		t.Fatalf("Positional = %v, want %v", args.Positional, wantPos)
	}
	if args.GetFlag("repo") != "owner/repo" {
		t.Fatalf("repo = %q, want owner/repo", args.GetFlag("repo"))
	}
	if !args.HasFlag("no-install") || !args.BoolFlags["no-install"] {
		t.Fatalf("expected no-install bool flag to be true")
	}
	if !args.HasFlag("fresh") || !args.HasFlag("p") || !args.HasFlag("flag-at-end") {
		t.Fatalf("expected fresh, p, flag-at-end bool flags to be true")
	}

	// Boolean flag before positional arg must NOT consume the positional arg.
	args2 := ParseArgs([]string{"--no-install", "my-app", "--verbose", "true", "--other", "--next"})
	if !reflect.DeepEqual(args2.Positional, []string{"my-app"}) {
		t.Fatalf("Positional = %v, want [my-app]", args2.Positional)
	}
	if !args2.BoolFlags["verbose"] || args2.Flags["verbose"] != "true" {
		t.Fatalf("expected verbose flag=true and boolFlag=true, got %+v", args2)
	}
	if !args2.BoolFlags["other"] || !args2.BoolFlags["next"] {
		t.Fatalf("expected --other followed by --next to both be bool flags, got %+v", args2)
	}
	if got := args2.GetFlag("missing", "verbose"); got != "true" {
		t.Fatalf("GetFlag returned %q, want true", got)
	}
}

func TestSafeJoin(t *testing.T) {
	root := filepath.Join(string(filepath.Separator), "tmp", "dex-root")

	got, err := SafeJoin(root, "src/index.ts")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := filepath.Join(root, "src", "index.ts")
	if got != want {
		t.Fatalf("SafeJoin = %q, want %q", got, want)
	}

	badPaths := []string{
		"../secret",
		"a/../../b",
		"C:foo/bar",
		`a\..\b`,
	}
	for _, p := range badPaths {
		if _, err := SafeJoin(root, p); err == nil {
			t.Errorf("expected error for unsafe path %q, got nil", p)
		}
	}
}

func TestSafeJoinRel(t *testing.T) {
	root := filepath.Join(string(filepath.Separator), "tmp", "dex-root")

	goodCases := []struct {
		raw  string
		want string
	}{
		{"openapi.json", filepath.Join(root, "openapi.json")},
		{"./openapi.json", filepath.Join(root, "openapi.json")},
		{"././build", filepath.Join(root, "build")},
		{"./.dex/generated/api.ts", filepath.Join(root, ".dex", "generated", "api.ts")},
		{"dist/", filepath.Join(root, "dist")},
	}
	for _, tc := range goodCases {
		got, err := SafeJoinRel(root, tc.raw)
		if err != nil {
			t.Errorf("SafeJoinRel(%q) unexpected error: %v", tc.raw, err)
			continue
		}
		if got != tc.want {
			t.Errorf("SafeJoinRel(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	badPaths := []string{
		"",
		".",
		"./",
		"./.",
		"../secret",
		"./../secret",
		"a/../b",
		"a/./b",
		"/etc/passwd",
		"/./etc/passwd",
		"a\x00b",
		"\x00",
		`a\b`,
		`.\openapi.json`,
		"C:foo",
		`C:\foo`,
		"foo:bar",
	}
	for _, p := range badPaths {
		if _, err := SafeJoinRel(root, p); err == nil {
			t.Errorf("SafeJoinRel(%q) expected error, got nil", p)
		}
	}
}

func TestExtractTemplate(t *testing.T) {
	tmpDir := t.TempDir()
	tgzPath := filepath.Join(tmpDir, "template.tgz")

	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)

	entries := []struct {
		name string
		body string
		mode int64
		dir  bool
	}{
		{name: "dex-template-spa/", mode: 0o755, dir: true},
		{name: "dex-template-spa/package.json", body: `{"name":"dex-starter"}`, mode: 0o644},
		{name: "dex-template-spa/bin/", mode: 0o755, dir: true},
		{name: "dex-template-spa/bin/run.sh", body: "#!/bin/sh\necho hi\n", mode: 0o755},
	}

	for _, e := range entries {
		if e.dir {
			if err := tw.WriteHeader(&tar.Header{
				Name:     e.name,
				Mode:     e.mode,
				Typeflag: tar.TypeDir,
			}); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err := tw.WriteHeader(&tar.Header{
			Name:     e.name,
			Mode:     e.mode,
			Size:     int64(len(e.body)),
			Typeflag: tar.TypeReg,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(e.body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tgzPath, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}

	destDir := filepath.Join(tmpDir, "out")
	if err := ExtractTemplate(tgzPath, destDir); err != nil {
		t.Fatalf("ExtractTemplate failed: %v", err)
	}

	pkgBytes, err := os.ReadFile(filepath.Join(destDir, "package.json"))
	if err != nil {
		t.Fatalf("missing package.json: %v", err)
	}
	if string(pkgBytes) != `{"name":"dex-starter"}` {
		t.Fatalf("unexpected package.json content: %q", string(pkgBytes))
	}

	shPath := filepath.Join(destDir, "bin", "run.sh")
	info, err := os.Stat(shPath)
	if err != nil {
		t.Fatalf("missing bin/run.sh: %v", err)
	}
	if info.Mode()&0o100 == 0 {
		t.Fatalf("expected executable bit to be preserved on %s, mode=%v", shPath, info.Mode())
	}
}

func TestCachePathForTemplate(t *testing.T) {
	t.Setenv("DEX_CACHE_DIR", "/tmp/dex-test-cache")
	got := CachePathForTemplate("patrickaigbogun/dex", "v0.2.0", "dex-template-spa.tgz")
	want := filepath.Join("/tmp/dex-test-cache", "templates", "patrickaigbogun__dex", "v0.2.0", "dex-template-spa.tgz")
	if got != want {
		t.Fatalf("CachePathForTemplate = %q, want %q", got, want)
	}

	urlPath := CachePathForTemplateURL("https://example.com/template.tgz")
	if !strings.HasPrefix(urlPath, filepath.Join("/tmp/dex-test-cache", "templates", "url")+string(filepath.Separator)) || !strings.HasSuffix(urlPath, ".tgz") {
		t.Fatalf("unexpected CachePathForTemplateURL: %q", urlPath)
	}
}

func TestLoadDexConfig(t *testing.T) {
	tmpDir := t.TempDir()

	// 1. TypeScript config under config/core/index.ts
	tsCoreDir := filepath.Join(tmpDir, "tsproj", "config", "core")
	if err := os.MkdirAll(tsCoreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	tsPath := filepath.Join(tsCoreDir, "index.ts")
	tsContent := `export default {
	// port: 9999,
	mode: 'spa',
	renderStrategy: "ssr",
	port: 7990,
	apiSpec: 'https://api.example.com/openapi.json',
	apiUrl: "http://localhost:8080",
	outApiTs: 'core/api/client.ts',
	apiPrefix: '/v1',
}
`
	if err := os.WriteFile(tsPath, []byte(tsContent), 0o644); err != nil {
		t.Fatal(err)
	}
	loc, err := FindProjectRoot(filepath.Join(tmpDir, "tsproj"))
	if err != nil || loc == nil || loc.ConfigPath != tsPath {
		t.Fatalf("FindProjectRoot ts failed: loc=%+v err=%v", loc, err)
	}
	cfg, err := LoadDexConfig(loc)
	if err != nil {
		t.Fatalf("LoadDexConfig ts failed: %v", err)
	}
	if cfg.Port != 7990 ||
		cfg.APISpec != "https://api.example.com/openapi.json" || cfg.APIURL != "http://localhost:8080" ||
		cfg.OutAPITs != "core/api/client.ts" || cfg.APIPrefix != "/v1" {
		t.Fatalf("unexpected ts config: %+v", cfg)
	}

	// 2. JSON config under config/core/index.json
	jsonCoreDir := filepath.Join(tmpDir, "jsonproj", "config", "core")
	if err := os.MkdirAll(jsonCoreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	jsonPath := filepath.Join(jsonCoreDir, "index.json")
	if err := os.WriteFile(jsonPath, []byte(`{"port":4000,"apiPrefix":"/api"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	jloc, err := FindProjectRoot(filepath.Join(tmpDir, "jsonproj"))
	if err != nil || jloc == nil || jloc.ConfigPath != jsonPath {
		t.Fatalf("FindProjectRoot json failed: loc=%+v err=%v", jloc, err)
	}
	jcfg, err := LoadDexConfig(jloc)
	if err != nil {
		t.Fatalf("LoadDexConfig json failed: %v", err)
	}
	if jcfg.Port != 4000 || jcfg.APIPrefix != "/api" {
		t.Fatalf("unexpected json config: %+v", jcfg)
	}

	// 3. Legacy dex.config.*, config/dex.config.*, and package.json#dex are NOT discovered
	for _, legacyCase := range []struct {
		name  string
		files map[string]string
	}{
		{
			name:  "root dex.config.ts",
			files: map[string]string{"dex.config.ts": "export default { mode: 'spa', port: 3001 }\n"},
		},
		{
			name:  "root dex.config.json",
			files: map[string]string{"dex.config.json": `{"mode":"spa","port":3001}`},
		},
		{
			name:  "config/dex.config.ts",
			files: map[string]string{filepath.Join("config", "dex.config.ts"): "export default { mode: 'spa' }\n"},
		},
		{
			name:  "package.json#dex",
			files: map[string]string{"package.json": `{"name":"app","dex":{"mode":"spa","port":3001}}`},
		},
	} {
		t.Run("ignores "+legacyCase.name, func(t *testing.T) {
			legacyDir := t.TempDir()
			for rel, body := range legacyCase.files {
				full := filepath.Join(legacyDir, rel)
				if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			got, err := FindProjectRoot(legacyDir)
			if err != nil {
				t.Fatalf("FindProjectRoot unexpected error: %v", err)
			}
			if got != nil {
				t.Fatalf("expected FindProjectRoot to ignore %s, but discovered %+v", legacyCase.name, got)
			}
		})
	}
}

func TestValidateTagAndRepo(t *testing.T) {
	validTags := []string{"v0.2.0", "latest", "v1.0.0-alpha.1", "release_2026.1"}
	for _, tag := range validTags {
		if err := ValidateTag(tag); err != nil {
			t.Errorf("ValidateTag(%q) unexpected error: %v", tag, err)
		}
	}

	invalidTags := []string{
		"",
		"../",
		"../v1.0.0",
		"v1..2",
		".hidden",
		"-leading-dash",
		"a/b",
		"tag with space",
		strings.Repeat("a", 129),
	}
	for _, tag := range invalidTags {
		if err := ValidateTag(tag); err == nil {
			t.Errorf("ValidateTag(%q) expected error, got nil", tag)
		}
	}

	badRepos := []string{"../repo", "owner/..", "./repo", "owner/a..b", "owner/repo name"}
	for _, r := range badRepos {
		args := ParseArgs([]string{"--repo", r})
		if _, err := RepoFromEnvOrFlag(args); err == nil {
			t.Errorf("RepoFromEnvOrFlag(%q) expected error, got nil", r)
		}
	}
}

func writeTestArchive(t *testing.T, path string, entries []tar.Header) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for i := range entries {
		h := entries[i]
		if err := tw.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestExtractTemplate_Security(t *testing.T) {
	tmpDir := t.TempDir()

	// 1. Symlink rejected
	symlinkTgz := filepath.Join(tmpDir, "symlink.tgz")
	writeTestArchive(t, symlinkTgz, []tar.Header{
		{Name: "root/evil-link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"},
	})
	if err := ExtractTemplate(symlinkTgz, filepath.Join(tmpDir, "out-sym")); err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("expected symlink error, got %v", err)
	}

	// 2. Hardlink rejected
	hardlinkTgz := filepath.Join(tmpDir, "hardlink.tgz")
	writeTestArchive(t, hardlinkTgz, []tar.Header{
		{Name: "root/evil-hard", Typeflag: tar.TypeLink, Linkname: "/etc/passwd"},
	})
	if err := ExtractTemplate(hardlinkTgz, filepath.Join(tmpDir, "out-hard")); err == nil || !strings.Contains(err.Error(), "hardlink") {
		t.Fatalf("expected hardlink error, got %v", err)
	}

	// 3. Leading .. rejected
	traversalTgz := filepath.Join(tmpDir, "traversal.tgz")
	writeTestArchive(t, traversalTgz, []tar.Header{
		{Name: "../evil.txt", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(traversalTgz, filepath.Join(tmpDir, "out-trav")); err == nil {
		t.Fatalf("expected error for leading .. in archive")
	}

	// 4. Leading / rejected
	absTgz := filepath.Join(tmpDir, "abs.tgz")
	writeTestArchive(t, absTgz, []tar.Header{
		{Name: "/etc/passwd", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(absTgz, filepath.Join(tmpDir, "out-abs")); err == nil {
		t.Fatalf("expected error for leading / in archive")
	}

	// 5. Refusing to overwrite existing symlink
	destSymlink := filepath.Join(tmpDir, "out-existing-sym")
	if err := os.MkdirAll(destSymlink, 0o755); err != nil {
		t.Fatal(err)
	}
	targetFile := filepath.Join(tmpDir, "outside.txt")
	if err := os.WriteFile(targetFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(targetFile, filepath.Join(destSymlink, "pkg.json")); err != nil {
		t.Fatal(err)
	}
	normalTgz := filepath.Join(tmpDir, "normal.tgz")
	writeTestArchive(t, normalTgz, []tar.Header{
		{Name: "root/pkg.json", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(normalTgz, destSymlink); err == nil || !strings.Contains(err.Error(), "refusing to overwrite symlink") {
		t.Fatalf("expected refusing to overwrite symlink error, got %v", err)
	}
}

func TestGitHubTokenScoping(t *testing.T) {
	t.Setenv("GITHUB_TOKEN", "super-secret-token")

	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	resp, err := doRequestWithTimeout(srv.URL, nil)
	if err != nil {
		t.Fatalf("doRequestWithTimeout failed: %v", err)
	}
	resp.Body.Close()

	if gotAuth != "" {
		t.Fatalf("expected Authorization header NOT to be sent to %s, got %q", srv.URL, gotAuth)
	}
}

func TestFindProjectRoot_ConfigCoreIndex(t *testing.T) {
	tmpDir := t.TempDir()
	coreDir := filepath.Join(tmpDir, "config", "core")
	if err := os.MkdirAll(coreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	indexPath := filepath.Join(coreDir, "index.ts")
	if err := os.WriteFile(indexPath, []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	subDir := filepath.Join(tmpDir, "web", "pages")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	loc, err := FindProjectRoot(subDir)
	if err != nil {
		t.Fatalf("FindProjectRoot failed: %v", err)
	}
	if loc == nil || loc.Root != tmpDir || loc.ConfigPath != indexPath {
		t.Fatalf("FindProjectRoot = %+v, want root=%s config=%s", loc, tmpDir, indexPath)
	}
}

func TestParseSHA256Sums(t *testing.T) {
	raw := `
# comment line
a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90  dex-package-core.tgz
00112233445566778899AABBCCDDEEFF00112233445566778899AABBCCDDEEFF *./dex-linux-x64
badhash  ignored.tgz
`
	sums := ParseSHA256Sums(raw)
	if len(sums) != 2 {
		t.Fatalf("expected 2 entries, got %d: %v", len(sums), sums)
	}
	if sums["dex-package-core.tgz"] != "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90" {
		t.Fatalf("unexpected hash for core: %s", sums["dex-package-core.tgz"])
	}
	if sums["dex-linux-x64"] != "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff" {
		t.Fatalf("unexpected hash for binary: %s", sums["dex-linux-x64"])
	}
}

func TestParseArgs_NewBoolFlags(t *testing.T) {
	args := ParseArgs([]string{"sync", "--dry-run", "--force", "--no-watch", "--tag=v0.3.0", "--repo=owner/repo"})
	if !args.HasFlag("dry-run") || !args.HasFlag("force") || !args.HasFlag("no-watch") {
		t.Fatalf("expected dry-run, force, and no-watch bool flags")
	}
	if args.GetFlag("tag") != "v0.3.0" {
		t.Fatalf("expected tag=v0.3.0, got %q", args.GetFlag("tag"))
	}
	if args.GetFlag("repo") != "owner/repo" {
		t.Fatalf("expected repo=owner/repo, got %q", args.GetFlag("repo"))
	}
}

func TestLoadDexConfig_SplitConfigCore(t *testing.T) {
	tmpDir := t.TempDir()
	coreDir := filepath.Join(tmpDir, "config", "core")
	if err := os.MkdirAll(coreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"index.ts": `import server from './server'
import build from './build'
import api from './api'
export default { ...server, ...build, ...api }
`,
		"server.ts": `export default {
	port: 8123,
}
`,
		"build.ts": `export default {
	mode: 'spa',
	renderStrategy: 'ssg',
	outDir: 'dist',
}
`,
		"api.ts": `export default {
	spec: 'https://api.example.com/openapi.yaml',
	url: 'https://api.example.com',
	outTs: '.dex/generated/api.ts',
	prefix: '/v1',
}
`,
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(coreDir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	loc, err := FindProjectRoot(tmpDir)
	if err != nil || loc == nil {
		t.Fatalf("FindProjectRoot failed: loc=%+v err=%v", loc, err)
	}
	cfg, err := LoadDexConfig(loc)
	if err != nil {
		t.Fatalf("LoadDexConfig split config failed: %v", err)
	}
	if cfg.Port != 8123 || cfg.BuildOutDir != "dist" ||
		cfg.APISpec != "https://api.example.com/openapi.yaml" || cfg.APIURL != "https://api.example.com" ||
		cfg.OutAPITs != ".dex/generated/api.ts" || cfg.APIPrefix != "/v1" {
		t.Fatalf("unexpected split config: %+v", cfg)
	}
}

func TestFetchReleaseSHA256Sums_MissingReturnsError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/owner/dex/releases/download/v0.5.7/SHA256SUMS":
			http.NotFound(w, r)
		case "/owner/dex/releases/download/v0.5.8/SHA256SUMS":
			_, _ = w.Write([]byte("a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90  dex-template-spa.tgz\n"))
		default:
			http.Error(w, "unexpected path: "+r.URL.Path, http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	origWebBase := GitHubWebBaseURL
	GitHubWebBaseURL = srv.URL
	t.Cleanup(func() { GitHubWebBaseURL = origWebBase })

	sums, err := FetchReleaseSHA256Sums("owner/dex", "v0.5.7")
	if err == nil {
		t.Fatalf("expected error on HTTP 404, got nil (sums=%v)", sums)
	}
	if !strings.Contains(err.Error(), "404") || !strings.Contains(err.Error(), "SHA256SUMS") {
		t.Fatalf("expected 404 SHA256SUMS error, got: %v", err)
	}

	okSums, err := FetchReleaseSHA256Sums("owner/dex", "v0.5.8")
	if err != nil {
		t.Fatalf("expected valid SHA256SUMS fetch to succeed, got %v", err)
	}
	if okSums["dex-template-spa.tgz"] != "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90" {
		t.Fatalf("unexpected parsed sums: %v", okSums)
	}
}

func TestFetchReleaseSHA256Sums_LatestUsesLatestDownloadPath(t *testing.T) {
	var requestedPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestedPath = r.URL.Path
		if r.URL.Path == "/owner/dex/releases/latest/download/SHA256SUMS" {
			_, _ = w.Write([]byte("a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90  dex-template-spa.tgz\n"))
			return
		}
		http.Error(w, "unexpected path: "+r.URL.Path, http.StatusNotFound)
	}))
	defer srv.Close()

	origWebBase := GitHubWebBaseURL
	GitHubWebBaseURL = srv.URL
	t.Cleanup(func() { GitHubWebBaseURL = origWebBase })

	sums, err := FetchReleaseSHA256Sums("owner/dex", "latest")
	if err != nil {
		t.Fatalf("expected latest SHA256SUMS fetch to succeed, got %v", err)
	}
	if requestedPath != "/owner/dex/releases/latest/download/SHA256SUMS" {
		t.Fatalf("requested path = %q, want /owner/dex/releases/latest/download/SHA256SUMS", requestedPath)
	}
	if sums["dex-template-spa.tgz"] != "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90" {
		t.Fatalf("unexpected parsed sums: %v", sums)
	}
}

func TestLoadDexConfig_SplitSiblingMalformedJSONReturnsError(t *testing.T) {
	tmpDir := t.TempDir()
	coreDir := filepath.Join(tmpDir, "config", "core")
	if err := os.MkdirAll(coreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	indexPath := filepath.Join(coreDir, "index.json")
	if err := os.WriteFile(indexPath, []byte(`{"mode":"spa"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	serverPath := filepath.Join(coreDir, "server.json")
	if err := os.WriteFile(serverPath, []byte(`{"port": `), 0o644); err != nil {
		t.Fatal(err)
	}

	_, err := LoadDexConfig(&ProjectLocation{Root: tmpDir, ConfigPath: indexPath})
	if err == nil {
		t.Fatalf("expected LoadDexConfig to return error on malformed sibling JSON, got nil")
	}
	if !strings.Contains(err.Error(), serverPath) {
		t.Fatalf("expected error to reference %s, got: %v", serverPath, err)
	}
}

func TestParseArgs_BoolFalseAndZero(t *testing.T) {
	args := ParseArgs([]string{
		"deploy",
		"vercel",
		"--force=false",
		"--prod=false",
		"--dry-run=0",
		"--no-install=FALSE",
	})
	if args.HasFlag("force") {
		t.Fatalf("expected --force=false to evaluate HasFlag to false")
	}
	if args.HasFlag("prod") {
		t.Fatalf("expected --prod=false to evaluate HasFlag to false")
	}
	if args.HasFlag("dry-run") {
		t.Fatalf("expected --dry-run=0 to evaluate HasFlag to false")
	}
	if args.HasFlag("no-install") {
		t.Fatalf("expected --no-install=FALSE to evaluate HasFlag to false")
	}

	argsTrue := ParseArgs([]string{"deploy", "vercel", "--force=true", "--prod"})
	if !argsTrue.HasFlag("force") {
		t.Fatalf("expected --force=true to evaluate HasFlag to true")
	}
	if !argsTrue.HasFlag("prod") {
		t.Fatalf("expected --prod to evaluate HasFlag to true")
	}

	argsOverrideFalse := ParseArgs([]string{"--force", "--force=false"})
	if argsOverrideFalse.HasFlag("force") {
		t.Fatalf("expected --force followed by --force=false to evaluate HasFlag to false")
	}
	argsOverrideTrue := ParseArgs([]string{"--force=false", "--force"})
	if !argsOverrideTrue.HasFlag("force") {
		t.Fatalf("expected --force=false followed by --force to evaluate HasFlag to true")
	}
}

func TestExtractTemplate_RejectsSymlinkedSubdir(t *testing.T) {
	tmpDir := t.TempDir()
	outsideDir := filepath.Join(tmpDir, "outside")
	if err := os.MkdirAll(outsideDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// 1. Regular file extraction through a symlinked subdirectory
	destDir := filepath.Join(tmpDir, "dest-reg")
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, filepath.Join(destDir, "sub")); err != nil {
		t.Fatal(err)
	}

	regTgz := filepath.Join(tmpDir, "reg-subdir.tgz")
	writeTestArchive(t, regTgz, []tar.Header{
		{Name: "root/sub/nested/evil.txt", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(regTgz, destDir); err == nil {
		t.Fatalf("expected ExtractTemplate to reject extraction through symlinked subdirectory")
	}
	if _, err := os.Stat(filepath.Join(outsideDir, "nested", "evil.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected evil.txt not to be created outside destDir, stat err=%v", err)
	}

	// 2. Directory entry matching a symlinked subdirectory
	dirTgz := filepath.Join(tmpDir, "dir-subdir.tgz")
	writeTestArchive(t, dirTgz, []tar.Header{
		{Name: "root/sub/", Typeflag: tar.TypeDir, Mode: 0o755},
	})
	if err := ExtractTemplate(dirTgz, destDir); err == nil {
		t.Fatalf("expected ExtractTemplate to reject directory entry matching symlinked subdirectory")
	}
}

func TestFetchTimeout(t *testing.T) {
	cases := []struct {
		env  string
		want time.Duration
	}{
		{"", 30 * time.Second},
		{"0", 30 * time.Second},
		{"-100", 30 * time.Second},
		{"not-a-number", 30 * time.Second},
		{"1500", 1500 * time.Millisecond},
	}
	for _, tc := range cases {
		t.Setenv("DEX_FETCH_TIMEOUT_MS", tc.env)
		if got := FetchTimeout(); got != tc.want {
			t.Errorf("FetchTimeout() with DEX_FETCH_TIMEOUT_MS=%q = %v, want %v", tc.env, got, tc.want)
		}
	}
}

func TestDoRequestWithTimeout_RejectsHTTPSDowngradeRedirect(t *testing.T) {
	hitHTTP := false
	httpTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitHTTP = true
		w.WriteHeader(http.StatusOK)
	}))
	defer httpTarget.Close()

	httpsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, httpTarget.URL+"/asset", http.StatusFound)
	}))
	defer httpsSrv.Close()

	origTLS := sharedTransport.TLSClientConfig
	sharedTransport.TLSClientConfig = httpsSrv.Client().Transport.(*http.Transport).TLSClientConfig
	t.Cleanup(func() {
		sharedTransport.TLSClientConfig = origTLS
		sharedTransport.CloseIdleConnections()
	})

	resp, err := doRequestWithTimeout(httpsSrv.URL, nil)
	if resp != nil {
		resp.Body.Close()
	}
	if err == nil {
		t.Fatalf("expected HTTPS->HTTP redirect to be rejected, got nil error")
	}
	if !strings.Contains(err.Error(), "insecure redirect") {
		t.Fatalf("expected insecure redirect error, got: %v", err)
	}
	if hitHTTP {
		t.Fatalf("expected HTTP target not to be requested after HTTPS->HTTP redirect rejection")
	}
}

func TestDownloadReleaseAsset_RejectsHTTPWhenAPIHTTPS(t *testing.T) {
	t.Setenv("DEX_CACHE_DIR", t.TempDir())
	origAPIBase := GitHubAPIBaseURL
	GitHubAPIBaseURL = "https://api.github.com"
	t.Cleanup(func() { GitHubAPIBaseURL = origAPIBase })

	rel := &ReleaseInfo{
		TagName: "v0.6.5",
		Assets: []ReleaseAsset{
			{Name: "dex-template-spa.tgz", BrowserDownloadURL: "http://evil.example.com/dex-template-spa.tgz"},
		},
	}
	if _, err := DownloadReleaseAsset(rel, "owner/dex", "v0.6.5", "dex-template-spa.tgz", false); err == nil {
		t.Fatalf("expected DownloadReleaseAsset to reject non-HTTPS download URL")
	}
}

func TestFetchTemplateDiff_UsesGitHubWebBaseURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/owner/dex/releases/download/v0.6.5/dex-diff-v0.6.5.json" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"version":"v0.6.5","changedFiles":["src/app.ts"]}`))
	}))
	defer srv.Close()

	origWebBase := GitHubWebBaseURL
	GitHubWebBaseURL = srv.URL
	t.Cleanup(func() { GitHubWebBaseURL = origWebBase })

	diff, err := FetchTemplateDiff("owner/dex", "v0.6.5")
	if err != nil {
		t.Fatalf("FetchTemplateDiff failed: %v", err)
	}
	if diff.Version != "v0.6.5" || len(diff.ChangedFiles) != 1 || diff.ChangedFiles[0] != "src/app.ts" {
		t.Fatalf("unexpected diff: %+v", diff)
	}
}

func TestExtractTemplate_SymlinkedDestDirAndMidPathTraversal(t *testing.T) {
	tmpDir := t.TempDir()

	// 1. destDir itself is a symlink -> must return error and leave target untouched.
	realTarget := filepath.Join(tmpDir, "real-target")
	if err := os.MkdirAll(realTarget, 0o755); err != nil {
		t.Fatal(err)
	}
	symDest := filepath.Join(tmpDir, "sym-dest")
	if err := os.Symlink(realTarget, symDest); err != nil {
		t.Fatal(err)
	}

	normalTgz := filepath.Join(tmpDir, "normal.tgz")
	writeTestArchive(t, normalTgz, []tar.Header{
		{Name: "root/hello.txt", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(normalTgz, symDest); err == nil || !strings.Contains(err.Error(), "symlinked directory") {
		t.Fatalf("expected symlinked destDir error, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(realTarget, "hello.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected hello.txt not to be written into symlink target, stat err=%v", err)
	}

	// 2. Mid-path traversal, NUL byte, and drive-colon segments must be rejected.
	makeTarHeader := func(name string, typeflag byte, size int64) []byte {
		hdr := make([]byte, 512)
		copy(hdr[0:100], name)
		copy(hdr[100:108], "0000644\x00")
		copy(hdr[108:116], "0000000\x00")
		copy(hdr[116:124], "0000000\x00")
		copy(hdr[124:136], []byte("00000000000\x00"))
		if size > 0 {
			copy(hdr[124:136], []byte(strings.ReplaceAll(
				func() string {
					s := ""
					for v := size; v > 0; v /= 8 {
						s = string(rune('0'+v%8)) + s
					}
					for len(s) < 11 {
						s = "0" + s
					}
					return s + "\x00"
				}(), "", "")))
		}
		copy(hdr[136:148], "00000000000\x00")
		for i := 148; i < 156; i++ {
			hdr[i] = ' '
		}
		hdr[156] = typeflag
		copy(hdr[257:263], "ustar\x00")
		copy(hdr[263:265], "00")
		var sum int
		for _, b := range hdr {
			sum += int(b)
		}
		chk := []byte{
			byte('0' + (sum>>15)&7),
			byte('0' + (sum>>12)&7),
			byte('0' + (sum>>9)&7),
			byte('0' + (sum>>6)&7),
			byte('0' + (sum>>3)&7),
			byte('0' + sum&7),
			0,
			' ',
		}
		copy(hdr[148:156], chk)
		return hdr
	}

	writeRawPAXNulTgz := func(path string) {
		t.Helper()
		paxLine := "17 path=root/a\x00b\n"
		var rawTar bytes.Buffer
		rawTar.Write(makeTarHeader("PaxHeader/nul", tar.TypeXHeader, int64(len(paxLine))))
		paxBlock := make([]byte, 512)
		copy(paxBlock, paxLine)
		rawTar.Write(paxBlock)
		rawTar.Write(makeTarHeader("root/placeholder", tar.TypeReg, 0))
		rawTar.Write(make([]byte, 1024))

		var gzBuf bytes.Buffer
		gz := gzip.NewWriter(&gzBuf)
		if _, err := gz.Write(rawTar.Bytes()); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, gzBuf.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	travTgz := filepath.Join(tmpDir, "mid_path_traversal.tgz")
	writeTestArchive(t, travTgz, []tar.Header{
		{Name: "root/a/../../outside.txt", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(travTgz, filepath.Join(tmpDir, "out-mid-trav")); err == nil {
		t.Fatalf("expected ExtractTemplate to reject %q, got nil", "root/a/../../outside.txt")
	}

	nulTgz := filepath.Join(tmpDir, "nul_byte.tgz")
	writeRawPAXNulTgz(nulTgz)
	if err := ExtractTemplate(nulTgz, filepath.Join(tmpDir, "out-nul")); err == nil {
		t.Fatalf("expected ExtractTemplate to reject NUL byte entry, got nil")
	}
	if _, err := SafeJoin(tmpDir, "a\x00b"); err == nil {
		t.Fatalf("expected SafeJoin to reject NUL byte path")
	}

	colonTgz := filepath.Join(tmpDir, "colon_segment.tgz")
	writeTestArchive(t, colonTgz, []tar.Header{
		{Name: "root/C:evil", Typeflag: tar.TypeReg, Mode: 0o644, Size: 0},
	})
	if err := ExtractTemplate(colonTgz, filepath.Join(tmpDir, "out-colon")); err == nil {
		t.Fatalf("expected ExtractTemplate to reject %q, got nil", "root/C:evil")
	}
}

func TestDoRequestWithTimeout_EnforcesTimeout(t *testing.T) {
	t.Setenv("DEX_FETCH_TIMEOUT_MS", "50")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(250 * time.Millisecond):
			w.WriteHeader(http.StatusOK)
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()

	resp, err := doRequestWithTimeout(srv.URL, nil)
	if resp != nil {
		resp.Body.Close()
	}
	if err == nil {
		t.Fatalf("expected timeout error, got nil")
	}
	if !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("expected error containing %q, got %v", "timed out", err)
	}
}

func TestDownloadToFile_CleansUpPartialOnError(t *testing.T) {
	tmpDir := t.TempDir()

	t.Run("HTTP 500 removes dest file", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "internal error", http.StatusInternalServerError)
		}))
		defer srv.Close()

		dest := filepath.Join(tmpDir, "err500.bin")
		if err := DownloadToFile(srv.URL, dest); err == nil {
			t.Fatalf("expected error on HTTP 500")
		}
		if _, err := os.Stat(dest); !os.IsNotExist(err) {
			t.Fatalf("expected dest file %s not to exist after HTTP 500, stat err=%v", dest, err)
		}
	})

		t.Run("truncated response removes partial file", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "1024")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("partial-payload"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			if hj, ok := w.(http.Hijacker); ok {
				conn, _, err := hj.Hijack()
				if err == nil {
					_ = conn.Close()
				}
			}
		}))
		defer srv.Close()

		dest := filepath.Join(tmpDir, "truncated.bin")
		if err := DownloadToFile(srv.URL, dest); err == nil {
			t.Fatalf("expected error on truncated response body")
		}
		if _, err := os.Stat(dest); !os.IsNotExist(err) {
			t.Fatalf("expected partial dest file %s to be removed on error, stat err=%v", dest, err)
		}
	})
}

func TestParseArgs_DoubleDashAndIndices(t *testing.T) {
	args := ParseArgs([]string{"--tag", "db", "db", "generate", "--", "--help", "-v", "extra"})
	wantPos := []string{"db", "generate", "--help", "-v", "extra"}
	if !reflect.DeepEqual(args.Positional, wantPos) {
		t.Fatalf("Positional = %v, want %v", args.Positional, wantPos)
	}
	if args.HasFlag("help") || args.HasFlag("v") {
		t.Fatalf("expected flags after -- not to be parsed as flags")
	}
	if args.PositionalIndex(0) != 2 || args.PositionalIndex(1) != 3 {
		t.Fatalf("unexpected positional indices: pos0=%d pos1=%d", args.PositionalIndex(0), args.PositionalIndex(1))
	}
}

func TestGetTemplateTgzPathFromURL_SecurityAndCache(t *testing.T) {
	t.Setenv("DEX_CACHE_DIR", t.TempDir())

	// 1. Reject non-HTTPS non-loopback URLs
	if _, _, err := GetTemplateTgzPathFromURLWithSHA256("http://example.com/template.tgz", "", false); err == nil {
		t.Fatalf("expected non-loopback http:// URL to be rejected")
	}
	if _, _, err := GetTemplateTgzPathFromURLWithSHA256("file:///tmp/template.tgz", "", false); err == nil {
		t.Fatalf("expected file:// URL to be rejected")
	}

	payload := []byte("fake-tgz-payload")
	sum := sha256.Sum256(payload)
	validHash := hex.EncodeToString(sum[:])

	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write(payload)
	}))
	defer srv.Close()

	// 2. Loopback 127.0.0.1 works and rejects mismatched --template-sha256
	if _, _, err := GetTemplateTgzPathFromURLWithSHA256(srv.URL+"/t.tgz", strings.Repeat("0", 64), true); err == nil {
		t.Fatalf("expected mismatched template-sha256 to fail")
	}

	// 3. Matching --template-sha256 succeeds and writes .sha256 sidecar
	p, cacheState, err := GetTemplateTgzPathFromURLWithSHA256(srv.URL+"/t.tgz", validHash, false)
	if err != nil {
		t.Fatalf("expected valid template URL fetch to succeed: %v", err)
	}
	if cacheState != "miss" {
		t.Fatalf("expected miss on first fetch, got %q", cacheState)
	}
	sidecar, err := ReadCacheSHA256(p)
	if err != nil || sidecar != validHash {
		t.Fatalf("expected sidecar %s, got %q err=%v", validHash, sidecar, err)
	}

	// 4. Valid cache hit within TTL succeeds without network hit
	prevHits := hits
	_, cacheState, err = GetTemplateTgzPathFromURLWithSHA256(srv.URL+"/t.tgz", validHash, false)
	if err != nil || cacheState != "hit" || hits != prevHits {
		t.Fatalf("expected cache hit without download, got state=%q err=%v hits=%d/%d", cacheState, err, hits, prevHits)
	}

	// 5. Missing/tampered sidecar invalidates cache hit and re-downloads
	if err := os.Remove(CacheSHA256SidecarPath(p)); err != nil {
		t.Fatal(err)
	}
	_, cacheState, err = GetTemplateTgzPathFromURLWithSHA256(srv.URL+"/t.tgz", "", false)
	if err != nil || cacheState != "miss" || hits != prevHits+1 {
		t.Fatalf("expected missing sidecar to force re-download, got state=%q err=%v hits=%d", cacheState, err, hits)
	}

	// 6. Expired TTL does not serve indefinite cache hit
	t.Setenv("DEX_TEMPLATE_CACHE_TTL_MS", "1")
	time.Sleep(10 * time.Millisecond)
	_, cacheState, err = GetTemplateTgzPathFromURLWithSHA256(srv.URL+"/t.tgz", "", false)
	if err != nil || cacheState != "miss" {
		t.Fatalf("expected expired TTL to re-download, got state=%q err=%v", cacheState, err)
	}
}

func TestLoadDexConfig_NestedBuildOutDirAndCoreVariants(t *testing.T) {
	t.Run("nested build.outDir in config/core/index.json", func(t *testing.T) {
		tmpDir := t.TempDir()
		coreDir := filepath.Join(tmpDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		cfgPath := filepath.Join(coreDir, "index.json")
		if err := os.WriteFile(cfgPath, []byte(`{"outDir":"legacy","build":{"outDir":"dist"}}`), 0o644); err != nil {
			t.Fatal(err)
		}
		cfg, err := LoadDexConfig(&ProjectLocation{Root: tmpDir, ConfigPath: cfgPath})
		if err != nil {
			t.Fatalf("LoadDexConfig failed: %v", err)
		}
		if cfg.BuildOutDir != "dist" {
			t.Fatalf("BuildOutDir = %q, want %q", cfg.BuildOutDir, "dist")
		}
	})

	t.Run("falls back to top-level outDir when nested build.outDir is empty", func(t *testing.T) {
		tmpDir := t.TempDir()
		coreDir := filepath.Join(tmpDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		cfgPath := filepath.Join(coreDir, "index.json")
		if err := os.WriteFile(cfgPath, []byte(`{"outDir":"legacy","build":{"outDir":""}}`), 0o644); err != nil {
			t.Fatal(err)
		}
		cfg, err := LoadDexConfig(&ProjectLocation{Root: tmpDir, ConfigPath: cfgPath})
		if err != nil {
			t.Fatalf("LoadDexConfig failed: %v", err)
		}
		if cfg.BuildOutDir != "legacy" {
			t.Fatalf("BuildOutDir = %q, want %q", cfg.BuildOutDir, "legacy")
		}
	})

	t.Run("discovers config/core/index.mjs and merges split build.json", func(t *testing.T) {
		tmpDir := t.TempDir()
		coreDir := filepath.Join(tmpDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		mjsPath := filepath.Join(coreDir, "index.mjs")
		if err := os.WriteFile(mjsPath, []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "build.json"), []byte(`{"build":{"outDir":"dist-mjs"}}`), 0o644); err != nil {
			t.Fatal(err)
		}
		loc, err := FindProjectRoot(tmpDir)
		if err != nil || loc == nil || loc.ConfigPath != mjsPath {
			t.Fatalf("FindProjectRoot = %+v, err=%v; want ConfigPath=%q", loc, err, mjsPath)
		}
		cfg, err := LoadDexConfig(loc)
		if err != nil {
			t.Fatalf("LoadDexConfig failed: %v", err)
		}
		if cfg.BuildOutDir != "dist-mjs" {
			t.Fatalf("unexpected config: %+v", cfg)
		}
	})
}

func TestComputeDirSHA256(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"name":"@dex/core"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "src", "index.ts"), []byte("export const a = 1\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	h1, err := ComputeDirSHA256(dir)
	if err != nil {
		t.Fatalf("ComputeDirSHA256 failed: %v", err)
	}
	h2, err := ComputeDirSHA256(dir)
	if err != nil || h1 != h2 || len(h1) != 64 {
		t.Fatalf("expected deterministic 64-hex hash, got h1=%q h2=%q err=%v", h1, h2, err)
	}

	// Modifying a file changes the hash
	if err := os.WriteFile(filepath.Join(dir, "src", "index.ts"), []byte("export const a = 2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	h3, err := ComputeDirSHA256(dir)
	if err != nil || h3 == h1 {
		t.Fatalf("expected hash to change after file edit, h1=%q h3=%q err=%v", h1, h3, err)
	}
}
