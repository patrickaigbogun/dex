package scaffold

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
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
	if !strings.Contains(string(idxRaw), "export * as router from './router/src/index'") || strings.Contains(string(idxRaw), "export * from") {
		t.Fatalf("unexpected packages/index.ts: %s", string(idxRaw))
	}

	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || meta.Version != "unknown" {
		t.Fatalf("unexpected metadata: %+v err=%v", meta, err)
	}
	if len(meta.PackageHashes) != len(core.DefaultPackages) {
		t.Fatalf("expected %d packageHashes in metadata, got %d: %v", len(core.DefaultPackages), len(meta.PackageHashes), meta.PackageHashes)
	}
	for _, pkg := range core.DefaultPackages {
		if len(meta.PackageHashes[pkg]) != 64 {
			t.Fatalf("expected 64-hex PackageHashes[%q], got %q", pkg, meta.PackageHashes[pkg])
		}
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
}

func TestCmdScaffoldLocalTemplateFallsBackToDefaultRepo(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	tmplPath := filepath.Join(tmpDir, "local.tgz")
	tmplBytes := createTestTgz(t, "dex-template-spa", map[string]string{
		"package.json":         `{"name":"dex-starter"}`,
		"config/core/index.ts": "export default { port: 7990 }\n",
	})
	if err := os.WriteFile(tmplPath, tmplBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	const defaultRepo = "patrickaigbogun/dex"
	const tag = "v0.7.0"
	sums := make(map[string]string)
	for _, pkg := range core.DefaultPackages {
		asset := "dex-package-" + pkg + ".tgz"
		dest := core.CachePathForTemplate(defaultRepo, tag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
			"package.json": `{"name":"@dex/` + pkg + `","version":"0.7.0"}`,
			"src/index.ts": "export const pkg = '" + pkg + "'\n",
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
	}

	origResolve := resolveReleaseTag
	t.Cleanup(func() { resolveReleaseTag = origResolve })
	resolveReleaseTag = func(repo string, prerelease bool) (string, error) {
		if repo != defaultRepo {
			t.Fatalf("expected fallback repo %q, got %q", defaultRepo, repo)
		}
		return tag, nil
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}

	destDir := filepath.Join(tmpDir, "app")
	if err := CmdScaffold(destDir, core.ParseArgs([]string{"scaffold", destDir, "--template", tmplPath, "--no-install"})); err != nil {
		t.Fatalf("CmdScaffold --template without --packages-repo failed: %v", err)
	}
	if !fileExists(filepath.Join(destDir, "packages", "core", "package.json")) {
		t.Fatalf("expected packages/core to be installed via fallback repo")
	}
}

func TestCmdSyncHelp(t *testing.T) {
	out, err := captureStdout(t, func() error {
		return CmdSync(core.ParseArgs([]string{"sync", "--help"}))
	})
	if err != nil {
		t.Fatalf("CmdSync --help failed: %v", err)
	}
	for _, want := range []string{"Usage: dex sync", "--dry-run", "--force"} {
		if !strings.Contains(out, want) {
			t.Fatalf("CmdSync --help output missing %q:\n%s", want, out)
		}
	}
	for _, unwanted := range []string{"--include-template", "--interactive"} {
		if strings.Contains(out, unwanted) {
			t.Fatalf("CmdSync --help output should not contain %q:\n%s", unwanted, out)
		}
	}
}

func TestCmdScaffoldAndTemplateHelp(t *testing.T) {
	scOut, err := captureStdout(t, func() error {
		return CmdScaffold("", core.ParseArgs([]string{"scaffold", "--help"}))
	})
	if err != nil {
		t.Fatalf("CmdScaffold --help failed: %v", err)
	}
	if !strings.Contains(scOut, "Usage: dex scaffold") {
		t.Fatalf("unexpected CmdScaffold --help output:\n%s", scOut)
	}

	tmplOut, err := captureStdout(t, func() error {
		return CmdTemplate([]string{"template"}, core.ParseArgs([]string{"template", "-h"}))
	})
	if err != nil {
		t.Fatalf("CmdTemplate -h failed: %v", err)
	}
	if !strings.Contains(tmplOut, "Usage: dex template") {
		t.Fatalf("unexpected CmdTemplate -h output:\n%s", tmplOut)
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

func TestCmdConstruct_CoreReconcilesWithoutOverwritingUserFiles(t *testing.T) {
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

	args := core.ParseArgs([]string{"construct", "--repo", repo, "--tag", tag, "--no-install"})
	if err := CmdConstruct(args); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}

	// Verify existing web/pages/index.tsx was NOT overwritten
	gotPage, err := os.ReadFile(existingPagePath)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotPage) != customPage {
		t.Fatalf("web/pages/index.tsx was overwritten! got %q, want %q", string(gotPage), customPage)
	}

	// Verify web/public/index.html is NOT generated, while starter files ARE created
	if fileExists(filepath.Join(projectDir, "web", "public", "index.html")) {
		t.Fatalf("did NOT expect web/public/index.html to be generated")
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

	// Verify .dex/metadata.json records PackageHashes
	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || len(meta.PackageHashes) != len(pkgs) {
		t.Fatalf("expected PackageHashes for %d packages, got %+v err=%v", len(pkgs), meta, err)
	}

	// Verify packages/index.ts and package.json dependencies + packageVersions
	idxRaw, err := os.ReadFile(filepath.Join(projectDir, "packages", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(idxRaw), "export * as core from './core/src/index'") || strings.Contains(string(idxRaw), "export * from") || strings.Contains(string(idxRaw), "./dev/") {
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
	versions, hashes, err := downloadAndExtractPackages(projectDir, "testowner/dex", "v0.5.0", pkgs, true)
	if err != nil {
		t.Fatalf("downloadAndExtractPackages failed: %v", err)
	}
	if len(hashes) != len(pkgs) {
		t.Fatalf("expected %d dir hashes, got %d", len(pkgs), len(hashes))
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

func TestCmdSync_SHA256CustomizationProtectionAndStickyChannelFix(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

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
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"sync-protect"}`), 0o644); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	pkgs := []string{"shared", "core", "router"}
	sumsV1 := make(map[string]string)
	sumsV2 := make(map[string]string)
	for _, pkg := range pkgs {
		asset := "dex-package-" + pkg + ".tgz"
		for _, spec := range []struct {
			tag string
			ver string
			sum map[string]string
		}{
			{"v0.3.0-rc.1", "0.3.0-rc.1", sumsV1},
			{"v0.4.0", "0.4.0", sumsV2},
		} {
			dest := core.CachePathForTemplate(repo, spec.tag, asset)
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
				"package.json": `{"name":"@dex/` + pkg + `","version":"` + spec.ver + `"}`,
				"src/index.ts": "export const ver = '" + spec.ver + "'\n",
			})
			if err := os.WriteFile(dest, tgz, 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(tgz)
			spec.sum[asset] = hex.EncodeToString(sum[:])
		}
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		if tg == "v0.3.0-rc.1" {
			return sumsV1, nil
		}
		return sumsV2, nil
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	// 1. Install initial v0.3.0-rc.1 via construct (records PackageHashes and prerelease channel)
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", "v0.3.0-rc.1", "--prerelease", "--no-install"})); err != nil {
		t.Fatalf("initial CmdConstruct failed: %v", err)
	}

	// 2. Locally modify packages/core/src/index.ts
	customCode := "export const ver = 'custom-local'\n"
	if err := os.WriteFile(filepath.Join(projectDir, "packages", "core", "src", "index.ts"), []byte(customCode), 0o644); err != nil {
		t.Fatal(err)
	}

	// 3. Sync to explicit --tag v0.4.0 without --prerelease and without --force:
	//    - packages/core MUST be skipped with warning on stderr
	//    - packages/router MUST be upgraded to 0.4.0
	//    - sticky prerelease channel MUST switch to "latest"
	origErr := os.Stderr
	rErr, wErr, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = wErr
	syncErr := CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--tag", "v0.4.0", "--no-install"}))
	_ = wErr.Close()
	os.Stderr = origErr
	var errBuf bytes.Buffer
	_, _ = errBuf.ReadFrom(rErr)
	_ = rErr.Close()
	if syncErr != nil {
		t.Fatalf("CmdSync failed: %v", syncErr)
	}

	if !strings.Contains(errBuf.String(), "Skipping packages/core: local modifications detected. Pass --force to overwrite.") {
		t.Fatalf("expected stderr customization warning for packages/core, got:\n%s", errBuf.String())
	}
	gotCore, err := os.ReadFile(filepath.Join(projectDir, "packages", "core", "src", "index.ts"))
	if err != nil || string(gotCore) != customCode {
		t.Fatalf("expected modified packages/core to be preserved, got %q err=%v", string(gotCore), err)
	}
	gotRouter, err := os.ReadFile(filepath.Join(projectDir, "packages", "router", "package.json"))
	if err != nil || !strings.Contains(string(gotRouter), `"0.4.0"`) {
		t.Fatalf("expected unmodified packages/router to upgrade to 0.4.0, got %q err=%v", string(gotRouter), err)
	}
	meta, err := core.GetTemplateMetadata(projectDir)
	if err != nil || meta == nil || meta.Channel != "latest" {
		t.Fatalf("expected sticky prerelease channel reset to 'latest', got %+v err=%v", meta, err)
	}

	// 4. Sync with --force overwrites modified packages/core
	if err := CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--tag", "v0.4.0", "--force", "--no-install"})); err != nil {
		t.Fatalf("CmdSync --force failed: %v", err)
	}
	gotCoreForced, err := os.ReadFile(filepath.Join(projectDir, "packages", "core", "package.json"))
	if err != nil || !strings.Contains(string(gotCoreForced), `"0.4.0"`) {
		t.Fatalf("expected packages/core to be overwritten to 0.4.0 with --force, got %q err=%v", string(gotCoreForced), err)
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

	_, _, err := downloadAndExtractPackages(projectDir, repo, tag, []string{"core"}, false)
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
	versions, _, err := downloadAndExtractPackages(projectDir, repo, tag, []string{"core"}, false)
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
		for _, pkg := range core.DefaultPackages {
			pkgDir := filepath.Join(projectDir, "packages", pkg)
			if err := os.MkdirAll(pkgDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@dex/`+pkg+`","version":"0.4.0"}`), 0o644); err != nil {
				t.Fatal(err)
			}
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

func TestCmdSync_MissingPackageNotSkippedLabelsAndEnvPackageTag(t *testing.T) {
	t.Run("does not early-exit at matching tag when an enabled package is missing on disk", func(t *testing.T) {
		tmpDir := t.TempDir()
		t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

		projectDir := filepath.Join(tmpDir, "app")
		coreDir := filepath.Join(projectDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		for _, f := range []string{"index.ts", "router.ts", "api.ts"} {
			if err := os.WriteFile(filepath.Join(coreDir, f), []byte("export default {}\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"missing-pkg-app"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		// Install shared, core, router on disk at v0.4.0, leaving newly enabled pie missing.
		for _, pkg := range []string{"shared", "core", "router"} {
			pkgDir := filepath.Join(projectDir, "packages", pkg)
			if err := os.MkdirAll(pkgDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@dex/`+pkg+`","version":"0.4.0"}`), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if err := core.WriteDexMetadataWithChannel(projectDir, "v0.4.0", "v0.4.0", "latest"); err != nil {
			t.Fatal(err)
		}

		repo := "testowner/dex"
		tag := "v0.4.0"
		pieAsset := "dex-package-pie.tgz"
		dest := core.CachePathForTemplate(repo, tag, pieAsset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		pieTgz := createTestTgz(t, "pkg-pie", map[string]string{
			"package.json": `{"name":"@dex/pie","version":"0.4.0"}`,
			"src/index.ts": "export const pie = true\n",
		})
		if err := os.WriteFile(dest, pieTgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(pieTgz)

		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
			return map[string]string{pieAsset: hex.EncodeToString(sum[:])}, nil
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
			return CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--tag", tag, "--no-install"}))
		})
		if err != nil {
			t.Fatalf("CmdSync failed: %v", err)
		}
		if strings.Contains(out, "already up to date") {
			t.Fatalf("did not expect early-exit when packages/pie is missing, got:\n%s", out)
		}
		if !fileExists(filepath.Join(projectDir, "packages", "pie", "package.json")) {
			t.Fatalf("expected missing packages/pie to be installed")
		}
	})

	t.Run("prints actual channel or tag label on up-to-date exit", func(t *testing.T) {
		projectDir := t.TempDir()
		if err := os.MkdirAll(filepath.Join(projectDir, "config", "core"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		for _, pkg := range core.DefaultPackages {
			pkgDir := filepath.Join(projectDir, "packages", pkg)
			if err := os.MkdirAll(pkgDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@dex/`+pkg+`","version":"0.6.0-rc.1"}`), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if err := core.WriteDexMetadataWithChannel(projectDir, "v0.6.0-rc.1", "v0.6.0-rc.1", "prerelease"); err != nil {
			t.Fatal(err)
		}

		origResolve := resolveReleaseTag
		t.Cleanup(func() { resolveReleaseTag = origResolve })
		resolveReleaseTag = func(repo string, prerelease bool) (string, error) {
			if prerelease {
				return "v0.6.0-rc.1", nil
			}
			return "v0.6.0-rc.1", nil
		}

		origWD, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(projectDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWD) })

		preOut, err := captureStdout(t, func() error {
			return CmdSync(core.ParseArgs([]string{"sync", "--repo", "testowner/dex"}))
		})
		if err != nil {
			t.Fatalf("CmdSync prerelease failed: %v", err)
		}
		if !strings.Contains(preOut, "already up to date with v0.6.0-rc.1 (prerelease)") {
			t.Fatalf("expected (prerelease) label in stdout, got %q", preOut)
		}

		explicitOut, err := captureStdout(t, func() error {
			return CmdSync(core.ParseArgs([]string{"sync", "--repo", "testowner/dex", "--tag", "0.6.0-rc.1"}))
		})
		if err != nil {
			t.Fatalf("CmdSync explicit tag failed: %v", err)
		}
		if !strings.Contains(explicitOut, "already up to date with v0.6.0-rc.1 (v0.6.0-rc.1)") {
			t.Fatalf("expected explicit tag label in stdout, got %q", explicitOut)
		}
	})

	t.Run("DEX_PACKAGE_TAG clears sticky prerelease channel in sync", func(t *testing.T) {
		tmpDir := t.TempDir()
		t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

		projectDir := filepath.Join(tmpDir, "app")
		if err := os.MkdirAll(filepath.Join(projectDir, "config", "core"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "config", "core", "router.ts"), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"env-tag-sync"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := core.WriteDexMetadataWithChannel(projectDir, "v0.6.0-rc.1", "v0.6.0-rc.1", "prerelease"); err != nil {
			t.Fatal(err)
		}

		repo := "testowner/dex"
		tag := "v0.7.0"
		sums := make(map[string]string)
		for _, pkg := range []string{"shared", "core", "router"} {
			asset := "dex-package-" + pkg + ".tgz"
			dest := core.CachePathForTemplate(repo, tag, asset)
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
				"package.json": `{"name":"@dex/` + pkg + `","version":"0.7.0"}`,
				"src/index.ts": "export const ver = '0.7.0'\n",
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

		origResolve := resolveReleaseTag
		t.Cleanup(func() { resolveReleaseTag = origResolve })
		var gotPrerelease bool
		resolveReleaseTag = func(r string, prerelease bool) (string, error) {
			gotPrerelease = prerelease
			if prerelease {
				return "v0.8.0-rc.1", nil
			}
			return "v0.7.0", nil
		}

		origWD, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(projectDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWD) })

		t.Setenv("DEX_PACKAGE_TAG", "latest")
		if err := CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--no-install"})); err != nil {
			t.Fatalf("CmdSync with DEX_PACKAGE_TAG=latest failed: %v", err)
		}
		if gotPrerelease {
			t.Fatalf("expected DEX_PACKAGE_TAG=latest to resolve stable release, not prerelease")
		}
		meta, err := core.GetTemplateMetadata(projectDir)
		if err != nil || meta == nil || meta.Channel != "latest" || meta.Version != "v0.7.0" {
			t.Fatalf("expected metadata channel reset to latest at v0.7.0, got %+v err=%v", meta, err)
		}
	})
}

func TestCmdScaffold_TemplateHonorsAndNormalizesTag(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	tmplPath := filepath.Join(tmpDir, "dex-template-spa.tgz")
	tmplBytes := createTestTgz(t, "dex-template-spa", map[string]string{
		"package.json":        `{"name":"dex-starter","private":true}`,
		"config/core/index.ts": "export default { mode: 'spa' }\n",
	})
	if err := os.WriteFile(tmplPath, tmplBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	tmplSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(tmplBytes)
	}))
	defer tmplSrv.Close()

	repo := "testowner/dex"
	sumsByTag := map[string]map[string]string{}
	for _, spec := range []struct {
		tag string
		ver string
	}{
		{"v0.7.0", "0.7.0"},
		{"v0.7.1", "0.7.1"},
		{"v0.8.0-rc.1", "0.8.0-rc.1"},
	} {
		sums := make(map[string]string)
		for _, pkg := range core.DefaultPackages {
			asset := "dex-package-" + pkg + ".tgz"
			dest := core.CachePathForTemplate(repo, spec.tag, asset)
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
				"package.json": `{"name":"@dex/` + pkg + `","version":"` + spec.ver + `"}`,
				"src/index.ts": "export const ver = '" + spec.ver + "'\n",
			})
			if err := os.WriteFile(dest, tgz, 0o644); err != nil {
				t.Fatal(err)
			}
			s := sha256.Sum256(tgz)
			sums[asset] = hex.EncodeToString(s[:])
		}
		sumsByTag[spec.tag] = sums
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		if s, ok := sumsByTag[tg]; ok {
			return s, nil
		}
		return nil, fmt.Errorf("unexpected tag %q", tg)
	}

	origResolve := resolveReleaseTag
	t.Cleanup(func() { resolveReleaseTag = origResolve })
	resolveReleaseTag = func(r string, prerelease bool) (string, error) {
		if prerelease {
			return "v0.8.0-rc.1", nil
		}
		return "v0.7.0", nil
	}

	// 1. --template with --tag 0.7.0 normalizes to v0.7.0 and uses it for packages.
	app1 := filepath.Join(tmpDir, "app1")
	if err := CmdScaffold(app1, core.ParseArgs([]string{
		"scaffold", app1, "--template", tmplPath, "--repo", repo, "--tag", "0.7.0", "--no-install",
	})); err != nil {
		t.Fatalf("CmdScaffold --template --tag 0.7.0 failed: %v", err)
	}
	meta1, err := core.GetTemplateMetadata(app1)
	if err != nil || meta1 == nil || meta1.ReleaseTag != "v0.7.0" || meta1.Channel != "latest" {
		t.Fatalf("unexpected metadata for --template --tag 0.7.0: %+v err=%v", meta1, err)
	}

	// 2. --template-url with --tag 0.7.0 honors and normalizes --tag.
	app2 := filepath.Join(tmpDir, "app2")
	if err := CmdScaffold(app2, core.ParseArgs([]string{
		"scaffold", app2, "--template-url", tmplSrv.URL + "/dex-template-spa.tgz", "--repo", repo, "--tag", "0.7.0", "--no-install",
	})); err != nil {
		t.Fatalf("CmdScaffold --template-url --tag 0.7.0 failed: %v", err)
	}
	meta2, err := core.GetTemplateMetadata(app2)
	if err != nil || meta2 == nil || meta2.ReleaseTag != "v0.7.0" {
		t.Fatalf("unexpected metadata for --template-url --tag 0.7.0: %+v err=%v", meta2, err)
	}

	// 3. --template with --tag prerelease resolves prerelease channel.
	app3 := filepath.Join(tmpDir, "app3")
	if err := CmdScaffold(app3, core.ParseArgs([]string{
		"scaffold", app3, "--template", tmplPath, "--repo", repo, "--tag", "prerelease", "--no-install",
	})); err != nil {
		t.Fatalf("CmdScaffold --template --tag prerelease failed: %v", err)
	}
	meta3, err := core.GetTemplateMetadata(app3)
	if err != nil || meta3 == nil || meta3.ReleaseTag != "v0.8.0-rc.1" || meta3.Channel != "prerelease" {
		t.Fatalf("unexpected metadata for --template --tag prerelease: %+v err=%v", meta3, err)
	}

	// 4. --packages-tag overrides --tag and normalizes 0.7.1 -> v0.7.1.
	app4 := filepath.Join(tmpDir, "app4")
	if err := CmdScaffold(app4, core.ParseArgs([]string{
		"scaffold", app4, "--template", tmplPath, "--repo", repo, "--tag", "0.7.0", "--packages-tag", "0.7.1", "--no-install",
	})); err != nil {
		t.Fatalf("CmdScaffold --packages-tag override failed: %v", err)
	}
	meta4, err := core.GetTemplateMetadata(app4)
	if err != nil || meta4 == nil || meta4.ReleaseTag != "v0.7.1" {
		t.Fatalf("unexpected metadata for --packages-tag 0.7.1: %+v err=%v", meta4, err)
	}

	// 5. Invalid --tag and --packages-tag rejected even with --template.
	for _, badArgs := range [][]string{
		{"scaffold", filepath.Join(tmpDir, "bad1"), "--template", tmplPath, "--tag", "../evil", "--no-install"},
		{"scaffold", filepath.Join(tmpDir, "bad2"), "--template", tmplPath, "--packages-tag", "../evil", "--no-install"},
	} {
		if err := CmdScaffold(badArgs[1], core.ParseArgs(badArgs)); err == nil || !strings.Contains(err.Error(), "invalid release tag") {
			t.Fatalf("expected invalid release tag error for %v, got %v", badArgs, err)
		}
	}
}

func TestWritePackagesIndex_NamespacedExports(t *testing.T) {
	dir := t.TempDir()
	if err := writePackagesIndex(dir, []string{"core", "server", "foo-bar", "my-pkg-2"}); err != nil {
		t.Fatalf("writePackagesIndex failed: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "packages", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	got := string(raw)
	if strings.Contains(got, "export * from") {
		t.Fatalf("expected zero bare `export * from` re-exports, got:\n%s", got)
	}
	want := strings.Join([]string{
		"export * as core from './core/src/index'",
		"export * as server from './server/src/index'",
		"export * as fooBar from './foo-bar/src/index'",
		"export * as myPkg2 from './my-pkg-2/src/index'",
	}, "\n") + "\n"
	if got != want {
		t.Fatalf("packages/index.ts mismatch:\ngot:\n%s\nwant:\n%s", got, want)
	}
}

func TestDetectInstalledPackages_IgnoresAdapters(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "config", "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "config", "core", "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "config", "core", "router.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{
		filepath.Join("packages", "core"),
		filepath.Join("packages", "adapters"),
		filepath.Join("packages", "adapters", "db"),
		filepath.Join("packages", "adapters", "deploy-vercel"),
	} {
		if err := os.MkdirAll(filepath.Join(dir, rel), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, rel, "package.json"), []byte(`{"name":"test"}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	pkgs := detectInstalledPackages(dir)
	for _, p := range pkgs {
		if p == "adapters" {
			t.Fatalf("detectInstalledPackages must not treat packages/adapters as a core package: %v", pkgs)
		}
	}
	adapters := detectInstalledAdapters(dir)
	wantAdapters := []string{"db", "deploy-vercel"}
	if !reflect.DeepEqual(adapters, wantAdapters) {
		t.Fatalf("detectInstalledAdapters = %v, want %v", adapters, wantAdapters)
	}
}

func TestCmdSync_UpgradesAdaptersWithSHA256Protection(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	projectDir := filepath.Join(tmpDir, "app")
	coreDir := filepath.Join(projectDir, "config", "core")
	adaptersCfgDir := filepath.Join(projectDir, "config", "adapters")
	deployCfgDir := filepath.Join(projectDir, "config", "deploy")
	for _, d := range []string{coreDir, adaptersCfgDir, deployCfgDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(coreDir, "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreDir, "router.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(adaptersCfgDir, "index.ts"), []byte("export default { db: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(deployCfgDir, "index.ts"), []byte("export default { vercel: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"sync-adapters","workspaces":["packages/*"]}`), 0o644); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	pkgs := []string{"shared", "core", "router"}
	adapters := []string{"db", "deploy-vercel"}
	sumsByTag := map[string]map[string]string{}
	for _, spec := range []struct {
		tag string
		ver string
	}{
		{"v0.3.0", "0.3.0"},
		{"v0.4.0", "0.4.0"},
	} {
		sums := make(map[string]string)
		for _, pkg := range pkgs {
			asset := "dex-package-" + pkg + ".tgz"
			dest := core.CachePathForTemplate(repo, spec.tag, asset)
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			tgz := createTestTgz(t, "pkg-"+pkg, map[string]string{
				"package.json": `{"name":"@dex/` + pkg + `","version":"` + spec.ver + `"}`,
				"src/index.ts": "export const ver = '" + spec.ver + "'\n",
			})
			if err := os.WriteFile(dest, tgz, 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(tgz)
			sums[asset] = hex.EncodeToString(sum[:])
		}
		for _, adapter := range adapters {
			pkgName := "@dex/adapter-" + adapter
			if strings.HasPrefix(adapter, "deploy-") {
				pkgName = "@dex/" + adapter
			}
			asset := "dex-adapter-" + adapter + ".tgz"
			dest := core.CachePathForTemplate(repo, spec.tag, asset)
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			tgz := createTestTgz(t, adapter, map[string]string{
				"package.json": `{"name":"` + pkgName + `","version":"` + spec.ver + `"}`,
				"src/index.ts": "export const adapterVer = '" + spec.ver + "'\n",
			})
			if err := os.WriteFile(dest, tgz, 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(tgz)
			sums[asset] = hex.EncodeToString(sum[:])
		}
		sumsByTag[spec.tag] = sums
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sumsByTag[tg], nil
	}

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", "v0.3.0", "--no-install"})); err != nil {
		t.Fatalf("initial CmdConstruct failed: %v", err)
	}

	// Locally modify packages/adapters/db/src/index.ts
	customDB := "export const adapterVer = 'custom-db'\n"
	if err := os.WriteFile(filepath.Join(projectDir, "packages", "adapters", "db", "src", "index.ts"), []byte(customDB), 0o644); err != nil {
		t.Fatal(err)
	}

	// Sync to v0.4.0 without --force: db is skipped, deploy-vercel and core packages upgrade.
	origErr := os.Stderr
	rErr, wErr, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = wErr
	syncErr := CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--tag", "v0.4.0", "--no-install"}))
	_ = wErr.Close()
	os.Stderr = origErr
	var errBuf bytes.Buffer
	_, _ = errBuf.ReadFrom(rErr)
	_ = rErr.Close()
	if syncErr != nil {
		t.Fatalf("CmdSync failed: %v", syncErr)
	}
	if !strings.Contains(errBuf.String(), "Skipping packages/adapters/db: local modifications detected. Pass --force to overwrite.") {
		t.Fatalf("expected stderr customization warning for packages/adapters/db, got:\n%s", errBuf.String())
	}

	gotDB, err := os.ReadFile(filepath.Join(projectDir, "packages", "adapters", "db", "src", "index.ts"))
	if err != nil || string(gotDB) != customDB {
		t.Fatalf("expected modified packages/adapters/db to be preserved, got %q err=%v", string(gotDB), err)
	}
	gotVercel, err := os.ReadFile(filepath.Join(projectDir, "packages", "adapters", "deploy-vercel", "package.json"))
	if err != nil || !strings.Contains(string(gotVercel), `"0.4.0"`) {
		t.Fatalf("expected packages/adapters/deploy-vercel to upgrade to 0.4.0, got %q err=%v", string(gotVercel), err)
	}

	// Ensure packages/index.ts does not include adapters
	idxRaw, err := os.ReadFile(filepath.Join(projectDir, "packages", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(idxRaw), "adapters") || strings.Contains(string(idxRaw), "deploy") {
		t.Fatalf("packages/index.ts should not reference adapters: %s", string(idxRaw))
	}

	// Sync with --force overwrites locally modified packages/adapters/db
	if err := CmdSync(core.ParseArgs([]string{"sync", "--repo", repo, "--tag", "v0.4.0", "--force", "--no-install"})); err != nil {
		t.Fatalf("CmdSync --force failed: %v", err)
	}
	gotDBForced, err := os.ReadFile(filepath.Join(projectDir, "packages", "adapters", "db", "package.json"))
	if err != nil || !strings.Contains(string(gotDBForced), `"0.4.0"`) {
		t.Fatalf("expected packages/adapters/db to be overwritten to 0.4.0 with --force, got %q err=%v", string(gotDBForced), err)
	}
}
