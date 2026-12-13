package scaffold

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

func createTestTgz(t *testing.T, rootDir string, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)

	for rel, content := range files {
		name := rootDir + "/" + rel
		if err := tw.WriteHeader(&tar.Header{
			Name:     name,
			Mode:     0o644,
			Size:     int64(len(content)),
			Typeflag: tar.TypeReg,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestCmdScaffoldLocalTemplateAndCache(t *testing.T) {
	tmpDir := t.TempDir()
	cacheDir := filepath.Join(tmpDir, "cache")
	t.Setenv("DEX_CACHE_DIR", cacheDir)

	// Prepare local template tgz
	tmplPath := filepath.Join(tmpDir, "dex-template-spa.tgz")
	tmplBytes := createTestTgz(t, "dex-template-spa", map[string]string{
		"package.json":         `{"name":"dex-starter"}`,
		"config/core/index.ts": "export default { mode: 'spa', port: 7990 }\n",
	})
	if err := os.WriteFile(tmplPath, tmplBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	// Pre-populate cached packages so no network access is needed
	pkgRepo := "testowner/dex"
	pkgTag := "v0.1.0"
	sums := make(map[string]string)
	for _, pkg := range core.DefaultPackages {
		asset := "dex-package-" + pkg + ".tgz"
		dest := core.CachePathForTemplate(pkgRepo, pkgTag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.1.0"}`,
			"src/index.ts": "export const pkg = '" + pkg + "'\n",
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}

	projectDir := filepath.Join(tmpDir, "my-app")
	args := core.ParseArgs([]string{
		"scaffold",
		projectDir,
		"--mode", "spa",
		"--template", tmplPath,
		"--packages-repo", pkgRepo,
		"--packages-tag", pkgTag,
		"--no-install",
	})

	if err := CmdScaffold(projectDir, args); err != nil {
		t.Fatalf("CmdScaffold failed: %v", err)
	}

	// Verify package.json updated
	pkgRaw, err := os.ReadFile(filepath.Join(projectDir, "package.json"))
	if err != nil {
		t.Fatal(err)
	}
	var pkgData map[string]any
	if err := json.Unmarshal(pkgRaw, &pkgData); err != nil {
		t.Fatal(err)
	}
	if pkgData["name"] != "my-app" {
		t.Fatalf("package.json name = %v, want my-app", pkgData["name"])
	}
	dexField := pkgData["dex"].(map[string]any)
	pkgVersions := dexField["packageVersions"].(map[string]any)
	if pkgVersions["@dex/router"] != "0.1.0" || pkgVersions["@dex/pie"] != "0.1.0" {
		t.Fatalf("unexpected packageVersions: %v", pkgVersions)
	}

	// Verify extracted config/core/index.ts and packages/<pkg>/package.json on disk
	cfgRaw, err := os.ReadFile(filepath.Join(projectDir, "config", "core", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if string(cfgRaw) != "export default { mode: 'spa', port: 7990 }\n" {
		t.Fatalf("unexpected config/core/index.ts: %q", string(cfgRaw))
	}
	for _, pkg := range core.DefaultPackages {
		pRaw, err := os.ReadFile(filepath.Join(projectDir, "packages", pkg, "package.json"))
		if err != nil {
			t.Fatalf("missing packages/%s/package.json: %v", pkg, err)
		}
		if !strings.Contains(string(pRaw), `"@dex/`+pkg+`"`) {
			t.Fatalf("unexpected packages/%s/package.json: %s", pkg, string(pRaw))
		}
	}

	// Verify packages/index.ts and .dex/metadata.json
	idxRaw, err := os.ReadFile(filepath.Join(projectDir, "packages", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(idxRaw), "export * from './router/src/index'") {
		t.Fatalf("unexpected packages/index.ts: %s", string(idxRaw))
	}

	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || meta.Version != "unknown" {
		t.Fatalf("unexpected metadata: %+v err=%v", meta, err)
	}

	// Test CmdTemplate list / cache list / cache clean
	listOut, err := captureStdout(t, func() error {
		return CmdTemplate([]string{"template", "list"}, core.ParseArgs(nil))
	})
	if err != nil {
		t.Fatalf("CmdTemplate list failed: %v", err)
	}
	if !strings.Contains(listOut, "Official templates:") || !strings.Contains(listOut, "- spa") || !strings.Contains(listOut, "testowner/dex@v0.1.0") {
		t.Fatalf("unexpected CmdTemplate list output:\n%s", listOut)
	}

	cacheListOut, err := captureStdout(t, func() error {
		return CmdTemplate([]string{"template", "cache", "list"}, core.ParseArgs(nil))
	})
	if err != nil {
		t.Fatalf("CmdTemplate cache list failed: %v", err)
	}
	if !strings.Contains(cacheListOut, "Cached template assets") || !strings.Contains(cacheListOut, "dex-package-core.tgz") {
		t.Fatalf("unexpected CmdTemplate cache list output:\n%s", cacheListOut)
	}

	if err := CmdTemplate([]string{"template", "cache", "clean", pkgTag}, core.ParseArgs(nil)); err != nil {
		t.Fatalf("CmdTemplate cache clean tag failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(cacheDir, "templates", "testowner__dex", pkgTag)); !os.IsNotExist(err) {
		t.Fatalf("expected tag cache dir to be removed")
	}
}

func TestCmdScaffoldFromURL(t *testing.T) {
	tmpDir := t.TempDir()
	cacheDir := filepath.Join(tmpDir, "cache")
	t.Setenv("DEX_CACHE_DIR", cacheDir)

	tmplBytes := createTestTgz(t, "dex-template-spa", map[string]string{
		"package.json":         `{"name":"dex-starter"}`,
		"config/core/index.ts": "export default { mode: 'spa', port: 3000 }\n",
	})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(tmplBytes)
	}))
	defer srv.Close()

	pkgRepo := "testowner/dex"
	pkgTag := "v0.2.0"
	sums := make(map[string]string)
	for _, pkg := range core.DefaultPackages {
		asset := "dex-package-" + pkg + ".tgz"
		dest := core.CachePathForTemplate(pkgRepo, pkgTag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.2.0"}`,
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}

	projectDir := filepath.Join(tmpDir, "spa-app")
	args := core.ParseArgs([]string{
		"scaffold",
		projectDir,
		"--template-url", srv.URL + "/dex-template-spa.tgz",
		"--packages-repo", pkgRepo,
		"--packages-tag", pkgTag,
		"--no-install",
	})

	if err := CmdScaffold(projectDir, args); err != nil {
		t.Fatalf("CmdScaffold from URL failed: %v", err)
	}

	cfgRaw, err := os.ReadFile(filepath.Join(projectDir, "config", "core", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if string(cfgRaw) != "export default { mode: 'spa', port: 3000 }\n" {
		t.Fatalf("unexpected config/core/index.ts: %q", string(cfgRaw))
	}
	for _, pkg := range core.DefaultPackages {
		pRaw, err := os.ReadFile(filepath.Join(projectDir, "packages", pkg, "package.json"))
		if err != nil {
			t.Fatalf("missing packages/%s/package.json: %v", pkg, err)
		}
		if !strings.Contains(string(pRaw), `"@dex/`+pkg+`"`) || !strings.Contains(string(pRaw), `"0.2.0"`) {
			t.Fatalf("unexpected packages/%s/package.json: %s", pkg, string(pRaw))
		}
	}

	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || meta.Channel != "latest" {
		t.Fatalf("expected metadata channel 'latest', got %+v err=%v", meta, err)
	}

	// Reject obsolete --mode mpa cleanly
	mpaDir := filepath.Join(tmpDir, "mpa-rejected")
	if err := CmdScaffold(mpaDir, core.ParseArgs([]string{"scaffold", mpaDir, "--mode", "mpa"})); err == nil {
		t.Fatalf("expected CmdScaffold --mode mpa to return an error")
	}
}

func TestCmdSyncHelp(t *testing.T) {
	out, err := captureStdout(t, func() error {
		return CmdSync(core.ParseArgs([]string{"sync", "--help"}))
	})
	if err != nil {
		t.Fatalf("CmdSync --help failed: %v", err)
	}
	for _, want := range []string{"Usage: dex sync", "--include-template", "--dry-run"} {
		if !strings.Contains(out, want) {
			t.Fatalf("CmdSync --help output missing %q:\n%s", want, out)
		}
	}
}

func TestCmdSync_ChecksumMismatch(t *testing.T) {
	tmpDir := t.TempDir()
	cacheDir := filepath.Join(tmpDir, "cache")
	t.Setenv("DEX_CACHE_DIR", cacheDir)

	projectDir := filepath.Join(tmpDir, "proj")
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(projectDir, "config", "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "index.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := core.WriteDexMetadataWithChannel(projectDir, "v0.1.0", "v0.1.0", ""); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	targetTag := "v0.2.0"
	cachePath := core.CachePathForTemplate(repo, targetTag, "dex-template-spa.tgz")
	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		t.Fatal(err)
	}
	tgz := createTestTgz(t, "dex-template-spa", map[string]string{
		"src/app.ts": "console.log('tampered')\n",
	})
	if err := os.WriteFile(cachePath, tgz, 0o644); err != nil {
		t.Fatal(err)
	}
	tgzSum := sha256.Sum256(tgz)

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return map[string]string{
			"dex-template-spa.tgz": hex.EncodeToString(tgzSum[:]),
		}, nil
	}

	origFetch := fetchTemplateDiff
	t.Cleanup(func() { fetchTemplateDiff = origFetch })
	fetchTemplateDiff = func(r, tag string) (*core.TemplateDiff, error) {
		return &core.TemplateDiff{
			Version:      tag,
			ChangedFiles: []string{"src/app.ts"},
			Checksums: map[string]string{
				"src/app.ts": "0000000000000000000000000000000000000000000000000000000000000000",
			},
		}, nil
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	err = CmdSync(core.ParseArgs([]string{"sync", "--include-template", "--repo", repo, "--tag", targetTag}))
	if err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
		t.Fatalf("expected checksum verification failure error, got %v", err)
	}

	if _, statErr := os.Stat(filepath.Join(projectDir, "src", "app.ts")); !os.IsNotExist(statErr) {
		t.Fatalf("expected tampered file NOT to be written to destination")
	}
}

func TestCmdTemplateCacheClean_RejectsInvalidTag(t *testing.T) {
	if err := CmdTemplate([]string{"template", "cache", "clean", "../../etc"}, core.ParseArgs(nil)); err == nil {
		t.Fatalf("expected error for invalid tag in cache clean")
	}
}

func TestResolveEnabledPackages(t *testing.T) {
	t.Run("project without split files returns DefaultPackages", func(t *testing.T) {
		dir := t.TempDir()
		coreDir := filepath.Join(dir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		got := core.ResolveEnabledPackages(dir)
		if !reflect.DeepEqual(got, core.DefaultPackages) {
			t.Fatalf("ResolveEnabledPackages = %v, want %v", got, core.DefaultPackages)
		}
	})

	t.Run("split config files resolve enabled packages plus core", func(t *testing.T) {
		dir := t.TempDir()
		coreDir := filepath.Join(dir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, f := range []string{"index.ts", "router.ts", "server.js", "api.json", "validation.ts"} {
			if err := os.WriteFile(filepath.Join(coreDir, f), []byte("{}\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		got := core.ResolveEnabledPackages(dir)
		want := []string{"shared", "core", "router", "server", "pie", "validation"}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("ResolveEnabledPackages = %v, want %v", got, want)
		}
	})
}

func TestCmdInstall_ReconcilesWithoutOverwritingUserFiles(t *testing.T) {
	tmpDir := t.TempDir()
	cacheDir := filepath.Join(tmpDir, "cache")
	t.Setenv("DEX_CACHE_DIR", cacheDir)

	projectDir := filepath.Join(tmpDir, "app")
	coreConfigDir := filepath.Join(projectDir, "config", "core")
	if err := os.MkdirAll(coreConfigDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"index.ts", "router.ts", "server.ts", "api.ts"} {
		if err := os.WriteFile(filepath.Join(coreConfigDir, f), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"my-dex-app","dependencies":{"react":"^19.0.0"}}`), 0o644); err != nil {
		t.Fatal(err)
	}

	// Pre-create web/pages/index.tsx with custom content to verify it is NEVER overwritten.
	existingPagePath := filepath.Join(projectDir, "web", "pages", "index.tsx")
	if err := os.MkdirAll(filepath.Dir(existingPagePath), 0o755); err != nil {
		t.Fatal(err)
	}
	customPage := "export default function CustomHome() { return <div>Keep Me</div> }\n"
	if err := os.WriteFile(existingPagePath, []byte(customPage), 0o644); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	tag := "v0.4.0"
	pkgs := []string{"shared", "core", "router", "server", "pie"}
	sums := make(map[string]string)
	for _, pkg := range pkgs {
		asset := "dex-package-" + pkg + ".tgz"
		dest := core.CachePathForTemplate(repo, tag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.4.0"}`,
			"src/index.ts": "export const pkg = '" + pkg + "'\n",
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	args := core.ParseArgs([]string{"install", "--repo", repo, "--tag", tag, "--no-install"})
	if err := CmdInstall(args); err != nil {
		t.Fatalf("CmdInstall failed: %v", err)
	}

	// Verify existing web/pages/index.tsx was NOT overwritten
	gotPage, err := os.ReadFile(existingPagePath)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotPage) != customPage {
		t.Fatalf("web/pages/index.tsx was overwritten! got %q, want %q", string(gotPage), customPage)
	}

	// Verify missing starter files for router, server, and pie WERE created
	if !fileExists(filepath.Join(projectDir, "web", "public", "index.html")) {
		t.Fatalf("expected web/public/index.html to be scaffolded")
	}
	cssRaw, err := os.ReadFile(filepath.Join(projectDir, "web", "styles", "index.css"))
	if err != nil {
		t.Fatalf("expected web/styles/index.css to be scaffolded: %v", err)
	}
	if !strings.Contains(string(cssRaw), `@import "tailwindcss";`) {
		t.Fatalf("unexpected web/styles/index.css content: %q", string(cssRaw))
	}
	if !fileExists(filepath.Join(projectDir, "routes", "api", "index.ts")) {
		t.Fatalf("expected routes/api/index.ts to be scaffolded")
	}
	apiRaw, err := os.ReadFile(filepath.Join(projectDir, "lib", "api.ts"))
	if err != nil {
		t.Fatalf("expected lib/api.ts to be scaffolded: %v", err)
	}
	if strings.Contains(string(apiRaw), "@core/api/generated") {
		t.Fatalf("lib/api.ts still contains stale @core/api/generated import: %s", string(apiRaw))
	}
	if !strings.Contains(string(apiRaw), "../.dex/generated/api") {
		t.Fatalf("lib/api.ts missing expected ../.dex/generated/api import: %s", string(apiRaw))
	}

	// Verify packages/index.ts and package.json dependencies + packageVersions
	idxRaw, err := os.ReadFile(filepath.Join(projectDir, "packages", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(idxRaw), "export * from './core/src/index'") || strings.Contains(string(idxRaw), "./dev/") {
		t.Fatalf("unexpected packages/index.ts: %s", string(idxRaw))
	}

	pkgRaw, err := os.ReadFile(filepath.Join(projectDir, "package.json"))
	if err != nil {
		t.Fatal(err)
	}
	var pkgData map[string]any
	if err := json.Unmarshal(pkgRaw, &pkgData); err != nil {
		t.Fatal(err)
	}
	deps := pkgData["dependencies"].(map[string]any)
	if deps["@dex/core"] != "workspace:*" || deps["@dex/router"] != "workspace:*" || deps["react"] != "^19.0.0" {
		t.Fatalf("unexpected dependencies: %v", deps)
	}
	dexField := pkgData["dex"].(map[string]any)
	pkgVersions := dexField["packageVersions"].(map[string]any)
	if pkgVersions["@dex/core"] != "0.4.0" || pkgVersions["@dex/pie"] != "0.4.0" {
		t.Fatalf("unexpected packageVersions: %v", pkgVersions)
	}
}

func TestCmdSync_DryRunDoesNotModifyDisk(t *testing.T) {
	tmpDir := t.TempDir()
	projectDir := filepath.Join(tmpDir, "app")
	coreConfigDir := filepath.Join(projectDir, "config", "core")
	if err := os.MkdirAll(coreConfigDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreConfigDir, "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreConfigDir, "router.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(projectDir, "packages", "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "packages", "core", "package.json"), []byte(`{"name":"@dex/core","version":"0.3.0"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := core.WriteDexMetadataWithChannel(projectDir, "v0.3.0", "v0.3.0", ""); err != nil {
		t.Fatal(err)
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	out, err := captureStdout(t, func() error {
		return CmdSync(core.ParseArgs([]string{"sync", "--dry-run", "--repo", "testowner/dex", "--tag", "v0.4.0"}))
	})
	if err != nil {
		t.Fatalf("CmdSync --dry-run failed: %v", err)
	}
	for _, want := range []string{
		"Dry run: packages for",
		"(v0.3.0 -> v0.4.0)",
		"- core: v0.3.0 -> v0.4.0 (upgrade)",
		"- router: (not installed) -> v0.4.0 (add)",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("CmdSync --dry-run output missing %q:\n%s", want, out)
		}
	}

	// Verify metadata was NOT updated and packages/router was NOT created
	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || meta.Version != "v0.3.0" {
		t.Fatalf("expected metadata to remain at v0.3.0 after --dry-run, got %+v err=%v", meta, err)
	}
	if fileExists(filepath.Join(projectDir, "packages", "router")) {
		t.Fatalf("expected packages/router NOT to be created during --dry-run")
	}
}

func TestCmdSync_PackageUpgradeHappyPath(t *testing.T) {
	tmpDir := t.TempDir()
	cacheDir := filepath.Join(tmpDir, "cache")
	t.Setenv("DEX_CACHE_DIR", cacheDir)

	projectDir := filepath.Join(tmpDir, "app")
	coreConfigDir := filepath.Join(projectDir, "config", "core")
	if err := os.MkdirAll(coreConfigDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"index.ts", "router.ts"} {
		if err := os.WriteFile(filepath.Join(coreConfigDir, f), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{
  "name": "sync-app",
  "dependencies": {
    "@dex/core": "workspace:*"
  },
  "dex": {
    "packageVersions": {
      "@dex/core": "0.3.0"
    }
  }
}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(projectDir, "packages", "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "packages", "core", "package.json"), []byte(`{"name":"@dex/core","version":"0.3.0"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := core.WriteDexMetadataWithChannel(projectDir, "v0.3.0", "v0.3.0", "latest"); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	targetTag := "v0.4.0"
	pkgs := []string{"shared", "core", "router"}
	sums := make(map[string]string)
	for _, pkg := range pkgs {
		asset := "dex-package-" + pkg + ".tgz"
		dest := core.CachePathForTemplate(repo, targetTag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.4.0"}`,
			"src/index.ts": "export const version = '0.4.0'\n",
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	if err := CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--tag", targetTag, "--no-install"})); err != nil {
		t.Fatalf("CmdSync failed: %v", err)
	}

	// Verify packages/core upgraded and packages/router added
	for _, pkg := range pkgs {
		raw, err := os.ReadFile(filepath.Join(projectDir, "packages", pkg, "package.json"))
		if err != nil {
			t.Fatalf("missing packages/%s/package.json: %v", pkg, err)
		}
		if !strings.Contains(string(raw), `"0.4.0"`) {
			t.Fatalf("expected packages/%s to be at 0.4.0, got %s", pkg, string(raw))
		}
	}

	// Verify package.json dependencies wired for newly added packages & versions updated
	pkgRaw, err := os.ReadFile(filepath.Join(projectDir, "package.json"))
	if err != nil {
		t.Fatal(err)
	}
	var pkgData map[string]any
	if err := json.Unmarshal(pkgRaw, &pkgData); err != nil {
		t.Fatal(err)
	}
	deps := pkgData["dependencies"].(map[string]any)
	if deps["@dex/core"] != "workspace:*" || deps["@dex/router"] != "workspace:*" {
		t.Fatalf("expected @dex/core and @dex/router workspace deps, got %v", deps)
	}
	dexField := pkgData["dex"].(map[string]any)
	pkgVersions := dexField["packageVersions"].(map[string]any)
	if pkgVersions["@dex/core"] != "0.4.0" || pkgVersions["@dex/router"] != "0.4.0" {
		t.Fatalf("unexpected packageVersions after sync: %v", pkgVersions)
	}

	// Verify .dex/metadata.json updated
	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || meta.Version != targetTag || meta.ReleaseTag != targetTag {
		t.Fatalf("unexpected metadata after sync: %+v err=%v", meta, err)
	}
}

func TestGetLatestPrereleaseTagAndResolveReleaseTag(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/testowner/dex/releases":
			if r.URL.Query().Get("per_page") != "20" {
				t.Errorf("expected per_page=20, got %q", r.URL.RawQuery)
			}
			_ = json.NewEncoder(w).Encode([]core.ReleaseInfo{
				{TagName: "v0.7.0-draft", Draft: true, Prerelease: true},
				{TagName: "v0.5.4", Draft: false, Prerelease: false},
				{TagName: "v0.6.0-rc.1", Draft: false, Prerelease: true},
				{TagName: "v0.6.0-alpha.1", Draft: false, Prerelease: true},
			})
		case "/repos/testowner/dex/releases/latest":
			_ = json.NewEncoder(w).Encode(core.ReleaseInfo{
				TagName:    "v0.5.4",
				Draft:      false,
				Prerelease: false,
			})
		case "/repos/nopre/dex/releases":
			_ = json.NewEncoder(w).Encode([]core.ReleaseInfo{
				{TagName: "v0.1.0-draft", Draft: true, Prerelease: true},
				{TagName: "v0.1.0", Draft: false, Prerelease: false},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	origBase := core.GitHubAPIBaseURL
	core.GitHubAPIBaseURL = srv.URL
	t.Cleanup(func() { core.GitHubAPIBaseURL = origBase })

	tag, err := core.GetLatestPrereleaseTag("testowner/dex")
	if err != nil {
		t.Fatalf("GetLatestPrereleaseTag failed: %v", err)
	}
	if tag != "v0.6.0-rc.1" {
		t.Fatalf("GetLatestPrereleaseTag = %q, want v0.6.0-rc.1", tag)
	}

	preTag, err := core.ResolveReleaseTag("testowner/dex", true)
	if err != nil || preTag != "v0.6.0-rc.1" {
		t.Fatalf("ResolveReleaseTag(true) = %q err=%v, want v0.6.0-rc.1", preTag, err)
	}

	stableTag, err := core.ResolveReleaseTag("testowner/dex", false)
	if err != nil || stableTag != "v0.5.4" {
		t.Fatalf("ResolveReleaseTag(false) = %q err=%v, want v0.5.4", stableTag, err)
	}

	if _, err := core.GetLatestPrereleaseTag("nopre/dex"); err == nil {
		t.Fatalf("expected error when no non-draft prerelease exists")
	}
}

func TestDownloadAndExtractPackages_ConcurrentSingleReleaseFetch(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	pkgs := []string{"core", "router", "server", "pie", "validation"}
	tarballs := make(map[string][]byte)
	sums := make(map[string]string)
	var assets []core.ReleaseAsset

	var srvURL string
	var releaseHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/repos/testowner/dex/releases/tags/v0.5.0":
			releaseHits.Add(1)
			_ = json.NewEncoder(w).Encode(core.ReleaseInfo{
				TagName: "v0.5.0",
				Assets:  assets,
			})
		case strings.HasPrefix(r.URL.Path, "/assets/"):
			name := strings.TrimPrefix(r.URL.Path, "/assets/")
			data, ok := tarballs[name]
			if !ok {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write(data)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	for _, pkg := range pkgs {
		asset := "dex-package-" + pkg + ".tgz"
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.5.0"}`,
			"src/index.ts": "export const pkg = '" + pkg + "'\n",
		})
		tarballs[asset] = tgz
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
		assets = append(assets, core.ReleaseAsset{
			Name:               asset,
			BrowserDownloadURL: srvURL + "/assets/" + asset,
		})
	}

	origBase := core.GitHubAPIBaseURL
	core.GitHubAPIBaseURL = srv.URL
	t.Cleanup(func() { core.GitHubAPIBaseURL = origBase })

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}

	projectDir := filepath.Join(tmpDir, "proj")
	versions, err := downloadAndExtractPackages(projectDir, "testowner/dex", "v0.5.0", pkgs, true)
	if err != nil {
		t.Fatalf("downloadAndExtractPackages failed: %v", err)
	}
	if hits := releaseHits.Load(); hits != 1 {
		t.Fatalf("expected GitHubRelease to be called exactly once, got %d", hits)
	}
	for _, pkg := range pkgs {
		if versions["@dex/"+pkg] != "0.5.0" {
			t.Fatalf("expected @dex/%s version 0.5.0, got %v", pkg, versions)
		}
	}
}

func TestCmdScaffold_TemplateSHA256MismatchAndPrereleaseSync(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	tmplTgz := createTestTgz(t, "dex-template-spa", map[string]string{
		"package.json":         `{"name":"dex-starter"}`,
		"config/core/index.ts": "export default { mode: 'spa', port: 7990 }\n",
	})
	tmplSum := sha256.Sum256(tmplTgz)

	tarballs := map[string][]byte{
		"dex-template-spa.tgz": tmplTgz,
	}
	validSums := map[string]string{
		"dex-template-spa.tgz": hex.EncodeToString(tmplSum[:]),
	}

	var assets []core.ReleaseAsset
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/testowner/dex/releases":
			_ = json.NewEncoder(w).Encode([]core.ReleaseInfo{
				{TagName: "v0.6.0-rc.1", Draft: false, Prerelease: true},
			})
		case "/repos/testowner/dex/releases/tags/v0.6.0-rc.1":
			_ = json.NewEncoder(w).Encode(core.ReleaseInfo{
				TagName:    "v0.6.0-rc.1",
				Prerelease: true,
				Assets:     assets,
			})
		default:
			if strings.HasPrefix(r.URL.Path, "/assets/") {
				name := strings.TrimPrefix(r.URL.Path, "/assets/")
				if data, ok := tarballs[name]; ok {
					_, _ = w.Write(data)
					return
				}
			}
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	assets = append(assets, core.ReleaseAsset{
		Name:               "dex-template-spa.tgz",
		BrowserDownloadURL: srvURL + "/assets/dex-template-spa.tgz",
	})
	for _, pkg := range core.DefaultPackages {
		asset := "dex-package-" + pkg + ".tgz"
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.6.0-rc.1"}`,
			"src/index.ts": "export const pkg = '" + pkg + "'\n",
		})
		tarballs[asset] = tgz
		s := sha256.Sum256(tgz)
		validSums[asset] = hex.EncodeToString(s[:])
		assets = append(assets, core.ReleaseAsset{
			Name:               asset,
			BrowserDownloadURL: srvURL + "/assets/" + asset,
		})
	}

	origBase := core.GitHubAPIBaseURL
	core.GitHubAPIBaseURL = srv.URL
	t.Cleanup(func() { core.GitHubAPIBaseURL = origBase })

	// 1. Verify template SHA256 mismatch is rejected
	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return map[string]string{
			"dex-template-spa.tgz": strings.Repeat("f", 64),
		}, nil
	}

	badDir := filepath.Join(tmpDir, "bad-app")
	err := CmdScaffold(badDir, core.ParseArgs([]string{
		"scaffold", badDir, "--repo", "testowner/dex", "--prerelease", "--no-install",
	}))
	if err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
		t.Fatalf("expected checksum verification failure for template, got %v", err)
	}

	// 2. Verify CmdScaffold with --prerelease succeeds and persists channel: "prerelease"
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return validSums, nil
	}
	goodDir := filepath.Join(tmpDir, "pre-app")
	if err := CmdScaffold(goodDir, core.ParseArgs([]string{
		"scaffold", goodDir, "--repo", "testowner/dex", "--prerelease", "--no-install",
	})); err != nil {
		t.Fatalf("CmdScaffold --prerelease failed: %v", err)
	}
	meta, err := core.GetTemplateMetadata(goodDir)
	if err != nil || meta == nil || meta.Channel != "prerelease" || meta.Version != "v0.6.0-rc.1" {
		t.Fatalf("unexpected prerelease metadata: %+v err=%v", meta, err)
	}

	// 3. Downgrade metadata version to v0.6.0-alpha.1 (keeping channel: prerelease) and verify
	// CmdSync without --prerelease or --tag honors meta.Channel == "prerelease" and resolves v0.6.0-rc.1.
	if err := core.WriteDexMetadataWithChannel(goodDir, "v0.6.0-alpha.1", "v0.6.0-alpha.1", "prerelease"); err != nil {
		t.Fatal(err)
	}
	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(goodDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	if err := CmdSync(core.ParseArgs([]string{"sync", "--repo", "testowner/dex", "--no-install"})); err != nil {
		t.Fatalf("CmdSync honoring prerelease channel failed: %v", err)
	}
	meta, err = core.GetTemplateMetadata(goodDir)
	if err != nil || meta == nil || meta.Version != "v0.6.0-rc.1" || meta.Channel != "prerelease" {
		t.Fatalf("expected metadata updated to v0.6.0-rc.1 on prerelease channel, got %+v err=%v", meta, err)
	}
}

func TestUpdateProjectPackageJSON_MalformedDoesNotOverwrite(t *testing.T) {
	dir := t.TempDir()
	pkgPath := filepath.Join(dir, "package.json")
	malformed := `{ "name": "broken", `
	if err := os.WriteFile(pkgPath, []byte(malformed), 0o644); err != nil {
		t.Fatal(err)
	}

	err := updateProjectPackageJSON(dir, []string{"core"}, map[string]string{"@dex/core": "0.5.7"}, true)
	if err == nil {
		t.Fatalf("expected error for malformed package.json, got nil")
	}

	got, readErr := os.ReadFile(pkgPath)
	if readErr != nil {
		t.Fatalf("failed to read package.json after error: %v", readErr)
	}
	if string(got) != malformed {
		t.Fatalf("malformed package.json was overwritten! got %q, want %q", string(got), malformed)
	}

	// "null" JSON must also fail instead of silently overwriting with defaults.
	if err := os.WriteFile(pkgPath, []byte("null\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := updateProjectPackageJSON(dir, []string{"core"}, map[string]string{"@dex/core": "0.5.7"}, true); err == nil {
		t.Fatalf("expected error for null package.json, got nil")
	}
	gotNull, readErr := os.ReadFile(pkgPath)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if string(gotNull) != "null\n" {
		t.Fatalf("null package.json was overwritten! got %q", string(gotNull))
	}

	// setPackageName must also return an error on malformed JSON without overwriting.
	if err := os.WriteFile(pkgPath, []byte(malformed), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := setPackageName(dir); err == nil {
		t.Fatalf("expected setPackageName to return error for malformed package.json")
	}
	gotAfterSet, readErr := os.ReadFile(pkgPath)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if string(gotAfterSet) != malformed {
		t.Fatalf("setPackageName overwrote malformed package.json! got %q, want %q", string(gotAfterSet), malformed)
	}
}

func TestSyncWithTemplate_TemplateSHA256Mismatch(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	projectDir := filepath.Join(tmpDir, "proj")
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(projectDir, "config", "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "index.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := core.WriteDexMetadataWithChannel(projectDir, "v0.1.0", "v0.1.0", ""); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	targetTag := "v0.2.0"
	tmplTgz := createTestTgz(t, "dex-template-spa", map[string]string{
		"src/app.ts": "console.log('fresh')\n",
	})
	tmplSum := sha256.Sum256(tmplTgz)

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/testowner/dex/releases/tags/v0.2.0":
			_ = json.NewEncoder(w).Encode(core.ReleaseInfo{
				TagName: targetTag,
				Assets: []core.ReleaseAsset{
					{
						Name:               "dex-template-spa.tgz",
						BrowserDownloadURL: srvURL + "/assets/dex-template-spa.tgz",
					},
				},
			})
		case "/assets/dex-template-spa.tgz":
			_, _ = w.Write(tmplTgz)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	origBase := core.GitHubAPIBaseURL
	core.GitHubAPIBaseURL = srv.URL
	t.Cleanup(func() { core.GitHubAPIBaseURL = origBase })

	origFetch := fetchTemplateDiff
	t.Cleanup(func() { fetchTemplateDiff = origFetch })
	fetchTemplateDiff = func(r, tag string) (*core.TemplateDiff, error) {
		return &core.TemplateDiff{
			Version:      tag,
			ChangedFiles: []string{"src/app.ts"},
		}, nil
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return map[string]string{
			"dex-template-spa.tgz": strings.Repeat("a", 64),
		}, nil
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	err = CmdSync(core.ParseArgs([]string{"sync", "--include-template", "--repo", repo, "--tag", targetTag}))
	if err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
		t.Fatalf("expected checksum verification failure for template tarball, got %v", err)
	}
	cachePath := core.CachePathForTemplate(repo, targetTag, "dex-template-spa.tgz")
	if _, statErr := os.Stat(cachePath); !os.IsNotExist(statErr) {
		t.Fatalf("expected unverified template tarball to be removed from cache on miss")
	}
	if _, statErr := os.Stat(filepath.Join(projectDir, "src", "app.ts")); !os.IsNotExist(statErr) {
		t.Fatalf("expected unverified template NOT to extract files to project")
	}

	// Verify valid SHA256SUMS succeeds
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return map[string]string{
			"dex-template-spa.tgz": hex.EncodeToString(tmplSum[:]),
		}, nil
	}
	if err := CmdSync(core.ParseArgs([]string{"sync", "--include-template", "--no-install", "--repo", repo, "--tag", targetTag})); err != nil {
		t.Fatalf("expected CmdSync with matching template SHA256 to succeed, got %v", err)
	}
	got, err := os.ReadFile(filepath.Join(projectDir, "src", "app.ts"))
	if err != nil || string(got) != "console.log('fresh')\n" {
		t.Fatalf("expected synced file content, got %q err=%v", string(got), err)
	}
}

func TestDownloadAndExtractPackages_BackupAndRestoreOnSwapFailure(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	projectDir := filepath.Join(tmpDir, "proj")
	existingPkgDir := filepath.Join(projectDir, "packages", "core")
	if err := os.MkdirAll(existingPkgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	origPkgJSON := `{"name":"@dex/core","version":"0.1.0"}`
	if err := os.WriteFile(filepath.Join(existingPkgDir, "package.json"), []byte(origPkgJSON), 0o644); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	tag := "v0.2.0"
	asset := "dex-package-core.tgz"
	cachePath := core.CachePathForTemplate(repo, tag, asset)
	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		t.Fatal(err)
	}
	newTgz := createTestTgz(t, "pkg-core", map[string]string{
		"package.json": `{"name":"@dex/core","version":"0.2.0"}`,
	})
	if err := os.WriteFile(cachePath, newTgz, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(newTgz)

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return map[string]string{asset: hex.EncodeToString(sum[:])}, nil
	}

	// Simulate failure on the second rename (tmpExtract -> outDir)
	origRename := osRename
	t.Cleanup(func() { osRename = origRename })
	osRename = func(oldpath, newpath string) error {
		if strings.Contains(filepath.Base(oldpath), ".tmp-") && newpath == existingPkgDir {
			return errors.New("simulated swap failure")
		}
		return origRename(oldpath, newpath)
	}

	_, err := downloadAndExtractPackages(projectDir, repo, tag, []string{"core"}, false)
	if err == nil || !strings.Contains(err.Error(), "simulated swap failure") {
		t.Fatalf("expected simulated swap failure, got %v", err)
	}

	// Original package directory must be restored and backup removed
	got, readErr := os.ReadFile(filepath.Join(existingPkgDir, "package.json"))
	if readErr != nil {
		t.Fatalf("expected restored package.json after failed swap, got %v", readErr)
	}
	if string(got) != origPkgJSON {
		t.Fatalf("expected original package.json %q, got %q", origPkgJSON, string(got))
	}
	if _, statErr := os.Stat(existingPkgDir + ".bak"); !os.IsNotExist(statErr) {
		t.Fatalf("expected backup dir to be restored, not left behind")
	}

	// Now allow swap to succeed and verify backup dir is cleaned up
	osRename = origRename
	versions, err := downloadAndExtractPackages(projectDir, repo, tag, []string{"core"}, false)
	if err != nil {
		t.Fatalf("expected downloadAndExtractPackages to succeed, got %v", err)
	}
	if versions["@dex/core"] != "0.2.0" {
		t.Fatalf("expected @dex/core 0.2.0, got %v", versions)
	}
	if _, statErr := os.Stat(existingPkgDir + ".bak"); !os.IsNotExist(statErr) {
		t.Fatalf("expected backup dir to be removed after successful swap")
	}
}

func TestVerifyAssetSHA256_CacheHitOfflineAndMissingDigest(t *testing.T) {
	tmpDir := t.TempDir()
	cachedFile := filepath.Join(tmpDir, "dex-package-core.tgz")
	payload := []byte("verified-tarball")
	if err := os.WriteFile(cachedFile, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(payload)
	validHash := hex.EncodeToString(sum[:])

	// 1. Offline cache hit WITHOUT .sha256 sidecar MUST fail (no bypass!)
	if err := verifyAssetSHA256("owner/dex", "v0.6.5", "dex-package-core.tgz", cachedFile, "hit", nil, errors.New("offline")); err == nil {
		t.Fatalf("expected offline cache hit without .sha256 sidecar to fail")
	}

	// 2. Offline cache hit WITH valid .sha256 sidecar succeeds safely
	if err := core.WriteCacheSHA256(cachedFile, validHash); err != nil {
		t.Fatal(err)
	}
	if err := verifyAssetSHA256("owner/dex", "v0.6.5", "dex-package-core.tgz", cachedFile, "hit", nil, errors.New("offline")); err != nil {
		t.Fatalf("expected offline cache hit with valid sidecar to succeed, got %v", err)
	}

	// 3. Tampered cached file with .sha256 sidecar fails and purges cache even when offline
	if err := os.WriteFile(cachedFile, []byte("tampered"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := verifyAssetSHA256("owner/dex", "v0.6.5", "dex-package-core.tgz", cachedFile, "hit", nil, errors.New("offline")); err == nil {
		t.Fatalf("expected tampered cached file to fail verification")
	}
	if _, err := os.Stat(cachedFile); !os.IsNotExist(err) {
		t.Fatalf("expected tampered cached file to be removed")
	}
}

func TestCmdTemplate_CacheCleanAndUnknownSubAction(t *testing.T) {
	cacheDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", cacheDir)

	if err := CmdTemplate([]string{"template", "cache", "clean"}, core.ParseArgs(nil)); err == nil {
		t.Fatalf("expected template cache clean without --all or <tag> to fail")
	}
	if err := CmdTemplate([]string{"template", "cache", "bogus"}, core.ParseArgs(nil)); err == nil || !strings.Contains(err.Error(), "unknown template cache action") {
		t.Fatalf("expected unknown template cache action error, got %v", err)
	}

	cachedA := core.CachePathForTemplate("testowner/dex", "v0.1.0", "dex-template-spa.tgz")
	cachedB := core.CachePathForTemplate("testowner/dex", "v0.2.0", "dex-package-core.tgz")
	for _, p := range []string{cachedA, cachedB} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("cached-data"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	out, err := captureStdout(t, func() error {
		return CmdTemplate([]string{"template", "cache", "clean"}, core.ParseArgs([]string{"--all"}))
	})
	if err != nil {
		t.Fatalf("expected template cache clean --all to succeed, got %v", err)
	}
	if !strings.Contains(out, "Removed all cached templates") {
		t.Fatalf("expected removal confirmation in stdout, got %q", out)
	}
	for _, p := range []string{cachedA, cachedB, filepath.Join(cacheDir, "templates")} {
		if _, statErr := os.Stat(p); !os.IsNotExist(statErr) {
			t.Fatalf("expected %s to be deleted by clean --all, statErr=%v", p, statErr)
		}
	}
}

func TestCmdSync_NormalizesVPrefixAndTemplateSyncRunsBunInstallAndGuardsDeletes(t *testing.T) {
	t.Run("normalizes v-prefix in currentTag == targetTag", func(t *testing.T) {
		projectDir := t.TempDir()
		if err := os.MkdirAll(filepath.Join(projectDir, "config", "core"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "index.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := core.WriteDexMetadataWithChannel(projectDir, "0.4.0", "0.4.0", "latest"); err != nil {
			t.Fatal(err)
		}
		origWD, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(projectDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWD) })

		// Trap network/fetch helpers to prove early exit without network calls.
		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
			t.Fatalf("unexpected fetchReleaseSHA256Sums(%q, %q) call", r, tg)
			return nil, nil
		}
		trapSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Fatalf("unexpected HTTP request to GitHubAPIBaseURL: %s %s", r.Method, r.URL.String())
		}))
		defer trapSrv.Close()
		origBase := core.GitHubAPIBaseURL
		core.GitHubAPIBaseURL = trapSrv.URL
		t.Cleanup(func() { core.GitHubAPIBaseURL = origBase })

		// Without --force, metadata "0.4.0" matches targetTag "v0.4.0" and exits early without network
		out, err := captureStdout(t, func() error {
			return CmdSync(core.ParseArgs([]string{"sync", "--tag", "v0.4.0"}))
		})
		if err != nil {
			t.Fatalf("expected normalized tag match to short-circuit cleanly, got %v", err)
		}
		if !strings.Contains(out, "already up to date with v0.4.0") {
			t.Fatalf("expected 'already up to date with v0.4.0' in stdout, got %q", out)
		}
	})

	t.Run("syncWithTemplate rejects symlinked DeletedFiles and runs bun install", func(t *testing.T) {
		tmpDir := t.TempDir()
		t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

		tmpBin := filepath.Join(tmpDir, "bin")
		if err := os.MkdirAll(tmpBin, 0o755); err != nil {
			t.Fatal(err)
		}
		bunLog := filepath.Join(tmpDir, "bun.log")
		if err := os.WriteFile(filepath.Join(tmpBin, "bun"), []byte("#!/bin/sh\necho \"$*\" >> \""+bunLog+"\"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		t.Setenv("DEX_HOME", filepath.Join(tmpDir, "dex-home"))
		t.Setenv("PATH", tmpBin)

		projectDir := filepath.Join(tmpDir, "proj")
		if err := os.MkdirAll(projectDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(projectDir, "config", "core"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "index.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := core.WriteDexMetadataWithChannel(projectDir, "v0.1.0", "v0.1.0", "latest"); err != nil {
			t.Fatal(err)
		}

		// Create a symlink at obsolete.ts pointing outside project
		outsideFile := filepath.Join(tmpDir, "outside.txt")
		if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outsideFile, filepath.Join(projectDir, "obsolete.ts")); err != nil {
			t.Fatal(err)
		}

		repo := "testowner/dex"
		targetTag := "v0.2.0"
		tmplTgz := createTestTgz(t, "dex-template-spa", map[string]string{
			"src/app.ts": "console.log('ok')\n",
		})
		sum := sha256.Sum256(tmplTgz)
		cachePath := core.CachePathForTemplate(repo, targetTag, "dex-template-spa.tgz")
		if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(cachePath, tmplTgz, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := core.WriteCacheSHA256(cachePath, hex.EncodeToString(sum[:])); err != nil {
			t.Fatal(err)
		}

		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
			return map[string]string{"dex-template-spa.tgz": hex.EncodeToString(sum[:])}, nil
		}

		origFetch := fetchTemplateDiff
		t.Cleanup(func() { fetchTemplateDiff = origFetch })
		fetchTemplateDiff = func(r, tag string) (*core.TemplateDiff, error) {
			return &core.TemplateDiff{
				Version:      tag,
				ChangedFiles: []string{"src/app.ts"},
				DeletedFiles: []string{"obsolete.ts"},
			}, nil
		}

		origWD, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(projectDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWD) })

		err = CmdSync(core.ParseArgs([]string{"sync", "--include-template", "--force", "--repo", repo, "--tag", targetTag}))
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink refusal on DeletedFiles, got %v", err)
		}

		// Remove symlink and replace with regular file; sync should remove obsolete.ts and run bun install
		_ = os.Remove(filepath.Join(projectDir, "obsolete.ts"))
		if err := os.WriteFile(filepath.Join(projectDir, "obsolete.ts"), []byte("old"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := CmdSync(core.ParseArgs([]string{"sync", "--include-template", "--force", "--repo", repo, "--tag", targetTag})); err != nil {
			t.Fatalf("CmdSync --include-template failed: %v", err)
		}
		if _, statErr := os.Stat(filepath.Join(projectDir, "obsolete.ts")); !os.IsNotExist(statErr) {
			t.Fatalf("expected obsolete.ts to be removed")
		}
		bunOut, err := os.ReadFile(bunLog)
		if err != nil || strings.TrimSpace(string(bunOut)) != "install" {
			t.Fatalf("expected `bun install` to run after syncWithTemplate, got %q err=%v", string(bunOut), err)
		}
	})
}

func TestCmdScaffold_PropagatesResolveReleaseTagErrors(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	origResolve := resolveReleaseTag
	t.Cleanup(func() { resolveReleaseTag = origResolve })
	resolveReleaseTag = func(repo string, prerelease bool) (string, error) {
		return "", errors.New("api rate limit exceeded")
	}

	dest := filepath.Join(tmpDir, "app")
	err := CmdScaffold(dest, core.ParseArgs([]string{"scaffold", dest, "--repo", "owner/dex", "--no-install"}))
	if err == nil || !strings.Contains(err.Error(), "api rate limit exceeded") {
		t.Fatalf("expected resolveReleaseTag error to propagate, got %v", err)
	}
}
