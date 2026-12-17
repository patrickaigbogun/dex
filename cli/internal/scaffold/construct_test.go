package scaffold

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

func stubAdapterReleaseAssets(t *testing.T, adapters ...string) {
	t.Helper()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(t.TempDir(), "cache"))

	const repo = "patrickaigbogun/dex"
	const tag = "v0.7.0"
	sums := make(map[string]string, len(adapters))
	for _, adapter := range adapters {
		pkgName := "@dex/adapter-" + adapter
		if strings.HasPrefix(adapter, "deploy-") {
			pkgName = "@dex/" + adapter
		}
		asset := "dex-adapter-" + adapter + ".tgz"
		dest := core.CachePathForTemplate(repo, tag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, adapter, map[string]string{
			"package.json": `{"name":"` + pkgName + `","version":"0.7.0"}`,
			"src/index.ts": "export const adapter = '" + adapter + "'\n",
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sums[asset] = hex.EncodeToString(sum[:])
	}

	origResolve := resolveReleaseTag
	t.Cleanup(func() { resolveReleaseTag = origResolve })
	resolveReleaseTag = func(r string, prerelease bool) (string, error) {
		return tag, nil
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}
}

func assertFileContains(t *testing.T, path string, wants ...string) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("expected %s to exist: %v", path, err)
	}
	text := string(raw)
	for _, want := range wants {
		if !strings.Contains(text, want) {
			t.Fatalf("%s missing %q:\n%s", path, want, text)
		}
	}
}

func TestCmdConstructScaffoldsStubsAndEnvWithoutOverwriting(t *testing.T) {
	stubAdapterReleaseAssets(t, "db", "auth", "mail")
	tmpDir := t.TempDir()
	adaptersDir := filepath.Join(tmpDir, "config", "adapters")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatal(err)
	}

	indexContent := `import { defineAdaptersConfig } from '@dex/core'

export default defineAdaptersConfig({
	db: { driver: 'sqlite', url: () => process.env.DATABASE_URL },
	auth: { provider: 'better-auth', cache: false },
	storage: false,
	mail: true,
	// cache: true,
})
`
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte(indexContent), 0o644); err != nil {
		t.Fatal(err)
	}

	// Pre-populate .env.example with one existing key (DATABASE_URL) and a custom key
	initialEnv := "CUSTOM_VAR=hello\nDATABASE_URL=postgres://custom/mydb\n"
	if err := os.WriteFile(filepath.Join(tmpDir, ".env.example"), []byte(initialEnv), 0o644); err != nil {
		t.Fatal(err)
	}

	// Pre-populate config/adapters/auth.ts to verify user edits are never overwritten
	customAuthStub := "export default { provider: 'better-auth', basePath: '/custom-auth' }\n"
	if err := os.WriteFile(filepath.Join(adaptersDir, "auth.ts"), []byte(customAuthStub), 0o644); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	args := core.ParseArgs([]string{"construct", "--no-install"})
	if err := CmdConstruct(args); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}

	// Enabled stubs db.ts and mail.ts should be created with expected typed config content
	assertFileContains(t, filepath.Join(adaptersDir, "db.ts"), "@dex/core", "DexAdaptersConfig['db']", "driver: 'sqlite'", "DATABASE_URL")
	assertFileContains(t, filepath.Join(adaptersDir, "mail.ts"), "@dex/core", "DexAdaptersConfig['mail']", "transport: 'smtp'", "SMTP_HOST")
	// Disabled storage.ts and commented cache.ts must not be created
	if fileExists(filepath.Join(adaptersDir, "storage.ts")) {
		t.Fatal("did not expect disabled config/adapters/storage.ts to be created")
	}
	if fileExists(filepath.Join(adaptersDir, "cache.ts")) {
		t.Fatal("did not expect commented config/adapters/cache.ts to be created")
	}

	// Existing auth.ts must not be overwritten
	authBytes, err := os.ReadFile(filepath.Join(adaptersDir, "auth.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if string(authBytes) != customAuthStub {
		t.Fatalf("auth.ts was overwritten: got %q, want %q", string(authBytes), customAuthStub)
	}

	// Verify .env.example preserves existing values and adds missing ones without duplicating DATABASE_URL
	envBytes, err := os.ReadFile(filepath.Join(tmpDir, ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	envText := string(envBytes)
	if !strings.Contains(envText, "CUSTOM_VAR=hello\n") {
		t.Fatalf("missing CUSTOM_VAR in .env.example:\n%s", envText)
	}
	if !strings.Contains(envText, "DATABASE_URL=postgres://custom/mydb\n") {
		t.Fatalf("existing DATABASE_URL was altered in .env.example:\n%s", envText)
	}
	if strings.Count(envText, "DATABASE_URL=") != 1 {
		t.Fatalf("DATABASE_URL was duplicated in .env.example:\n%s", envText)
	}
	for _, expectedKey := range []string{
		"BETTER_AUTH_SECRET=",
		"BETTER_AUTH_URL=",
		"SMTP_HOST=",
		"SMTP_PORT=",
		"SMTP_USER=",
		"SMTP_PASS=",
		"MAIL_FROM=",
	} {
		if !strings.Contains(envText, expectedKey) {
			t.Fatalf("expected %q in .env.example:\n%s", expectedKey, envText)
		}
	}

	// Running CmdConstruct again must be idempotent (no duplicate env vars)
	if err := CmdConstruct(args); err != nil {
		t.Fatalf("second CmdConstruct failed: %v", err)
	}
	envBytesAfter, err := os.ReadFile(filepath.Join(tmpDir, ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	if string(envBytesAfter) != envText {
		t.Fatalf("second CmdConstruct modified .env.example:\nbefore:\n%s\nafter:\n%s", envText, string(envBytesAfter))
	}
}

func TestCmdConstructDryRunAndInstallHook(t *testing.T) {
	stubAdapterReleaseAssets(t, "db", "auth", "cache", "queue")
	tmpDir := t.TempDir()
	adaptersDir := filepath.Join(tmpDir, "config", "adapters")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(adaptersDir, "index.json"),
		[]byte(`{"db": true, "auth": {"provider": "better-auth"}, "cache": true, "queue": true}`),
		0o644,
	); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	var installedRoot string
	var installedDeps []string
	var installedDevDeps []string
	var bunInstallCalled bool
	origRunBunInstall := runBunInstallFunc
	runBunInstallFunc = func(root string) error {
		bunInstallCalled = true
		return nil
	}
	t.Cleanup(func() { runBunInstallFunc = origRunBunInstall })

	origRunBunAdd := runBunAddFunc
	runBunAddFunc = func(root string, deps []string, dev bool) error {
		installedRoot = root
		if dev {
			installedDevDeps = append(installedDevDeps, deps...)
		} else {
			installedDeps = append(installedDeps, deps...)
		}
		return nil
	}
	t.Cleanup(func() { runBunAddFunc = origRunBunAdd })

	// --dry-run must not write files or invoke bun install / bun add
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--dry-run"})); err != nil {
		t.Fatalf("CmdConstruct --dry-run failed: %v", err)
	}
	if fileExists(filepath.Join(adaptersDir, "db.ts")) {
		t.Fatal("dry-run should not create config/adapters/db.ts")
	}
	if fileExists(filepath.Join(tmpDir, "drizzle.config.ts")) {
		t.Fatal("dry-run should not create drizzle.config.ts")
	}
	if fileExists(filepath.Join(tmpDir, ".env.example")) {
		t.Fatal("dry-run should not create .env.example")
	}
	if bunInstallCalled || len(installedDeps) != 0 || len(installedDevDeps) != 0 {
		t.Fatalf("dry-run should not invoke bun install/add, got install=%v deps=%v devDeps=%v", bunInstallCalled, installedDeps, installedDevDeps)
	}

	// Normal run installs runtime + dev peer deps and creates .env.example without duplicating REDIS_URL (shared by cache & queue)
	if err := CmdConstruct(core.ParseArgs([]string{"construct"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}
	if !bunInstallCalled {
		t.Fatal("expected bun install to be called when adapters are installed")
	}
	if installedRoot != tmpDir {
		t.Fatalf("installedRoot = %q, want %q", installedRoot, tmpDir)
	}
	wantDeps := []string{"drizzle-orm", "better-auth", "bullmq"}
	if !reflect.DeepEqual(installedDeps, wantDeps) {
		t.Fatalf("installedDeps = %v, want %v", installedDeps, wantDeps)
	}
	wantDevDeps := []string{"drizzle-kit"}
	if !reflect.DeepEqual(installedDevDeps, wantDevDeps) {
		t.Fatalf("installedDevDeps = %v, want %v", installedDevDeps, wantDevDeps)
	}
	assertFileContains(t, filepath.Join(tmpDir, "drizzle.config.ts"), "@dex/adapter-db", "createDrizzleConfig(", "./db/schema.ts")
	assertFileContains(t, filepath.Join(tmpDir, "db", "schema.ts"), "drizzle-orm/sqlite-core", "sqliteTable")
	assertFileContains(t, filepath.Join(adaptersDir, "db.ts"), "DexAdaptersConfig['db']", "driver: 'sqlite'")
	assertFileContains(t, filepath.Join(adaptersDir, "auth.ts"), "DexAdaptersConfig['auth']", "provider: 'better-auth'")
	assertFileContains(t, filepath.Join(adaptersDir, "cache.ts"), "DexAdaptersConfig['cache']", "driver: 'redis'")
	assertFileContains(t, filepath.Join(adaptersDir, "queue.ts"), "DexAdaptersConfig['queue']", "driver: 'bullmq'")

	envBytes, err := os.ReadFile(filepath.Join(tmpDir, ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(envBytes), "REDIS_URL=") != 1 {
		t.Fatalf("expected exactly one REDIS_URL in .env.example:\n%s", string(envBytes))
	}
}

func TestCmdConstructParsesHelperExportsAndTruthyValues(t *testing.T) {
	stubAdapterReleaseAssets(t, "db", "cache", "storage")
	tmpDir := t.TempDir()
	adaptersDir := filepath.Join(tmpDir, "config", "adapters")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatal(err)
	}

	indexContent := `import { defineAdaptersConfig } from '@dex/core'

export type Helper = { x: string }
export interface ConfigHint { y: number }
export const helper = { a: 1 }

export default defineAdaptersConfig({
	db: true,
	cache: true,
	storage: false || true,
	mail: !true,
	queue: 0,
})
`
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte(indexContent), 0o644); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}

	assertFileContains(t, filepath.Join(adaptersDir, "db.ts"), "DexAdaptersConfig['db']", "driver: 'sqlite'")
	assertFileContains(t, filepath.Join(adaptersDir, "cache.ts"), "DexAdaptersConfig['cache']", "driver: 'redis'")
	assertFileContains(t, filepath.Join(adaptersDir, "storage.ts"), "DexAdaptersConfig['storage']", "driver: 's3'")
	for _, name := range []string{"mail.ts", "queue.ts"} {
		if fileExists(filepath.Join(adaptersDir, name)) {
			t.Fatalf("did not expect falsy config/adapters/%s to be created", name)
		}
	}
	assertFileContains(t, filepath.Join(tmpDir, "drizzle.config.ts"), "@dex/adapter-db", "createDrizzleConfig(")
}

func TestCmdConstructDrizzleConfigScaffoldingAndPreserveExisting(t *testing.T) {
	t.Run("scaffolds drizzle.config.ts when db enabled and preserves existing", func(t *testing.T) {
		stubAdapterReleaseAssets(t, "db")
		tmpDir := t.TempDir()
		adaptersDir := filepath.Join(tmpDir, "config", "adapters")
		if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(
			filepath.Join(adaptersDir, "index.ts"),
			[]byte("export default { db: true }\n"),
			0o644,
		); err != nil {
			t.Fatal(err)
		}

		origWd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(tmpDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWd) })

		if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
			t.Fatalf("CmdConstruct failed: %v", err)
		}

		drizzlePath := filepath.Join(tmpDir, "drizzle.config.ts")
		gotBytes, err := os.ReadFile(drizzlePath)
		if err != nil {
			t.Fatalf("failed to read drizzle.config.ts: %v", err)
		}
		got := string(gotBytes)
		if !strings.Contains(got, "@dex/adapter-db") || !strings.Contains(got, "createDrizzleConfig(") {
			t.Fatalf("unexpected drizzle.config.ts contents:\n%s", got)
		}

		customDrizzle := "export default { schema: './custom/schema.ts' }\n"
		if err := os.WriteFile(drizzlePath, []byte(customDrizzle), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
			t.Fatalf("second CmdConstruct failed: %v", err)
		}
		afterBytes, err := os.ReadFile(drizzlePath)
		if err != nil {
			t.Fatal(err)
		}
		if string(afterBytes) != customDrizzle {
			t.Fatalf("drizzle.config.ts was overwritten: got %q, want %q", string(afterBytes), customDrizzle)
		}
	})

	t.Run("does not scaffold drizzle.config.ts when db is disabled", func(t *testing.T) {
		stubAdapterReleaseAssets(t, "cache")
		tmpDir := t.TempDir()
		adaptersDir := filepath.Join(tmpDir, "config", "adapters")
		if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(
			filepath.Join(adaptersDir, "index.ts"),
			[]byte("export default { cache: true }\n"),
			0o644,
		); err != nil {
			t.Fatal(err)
		}

		origWd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(tmpDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWd) })

		if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
			t.Fatalf("CmdConstruct failed: %v", err)
		}
		if fileExists(filepath.Join(tmpDir, "drizzle.config.ts")) {
			t.Fatal("did not expect drizzle.config.ts when db adapter is disabled")
		}
	})
}

func TestWriteFileIfMissingAndCopyFileRejectSymlinks(t *testing.T) {
	t.Run("writeFileIfMissing rejects dangling symlink", func(t *testing.T) {
		tmpDir := t.TempDir()
		outsideTarget := filepath.Join(t.TempDir(), "pwned.txt")
		danglingPath := filepath.Join(tmpDir, "drizzle.config.ts")
		if err := os.Symlink(outsideTarget, danglingPath); err != nil {
			t.Fatal(err)
		}

		err := writeFileIfMissing(tmpDir, danglingPath, "secret")
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error, got %v", err)
		}
		if _, statErr := os.Stat(outsideTarget); !os.IsNotExist(statErr) {
			t.Fatalf("expected dangling symlink target not to be created")
		}
	})

	t.Run("writeFileIfMissing rejects symlinked parent directory", func(t *testing.T) {
		tmpDir := t.TempDir()
		outsideDir := t.TempDir()
		if err := os.MkdirAll(filepath.Join(tmpDir, "config"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outsideDir, filepath.Join(tmpDir, "config", "adapters")); err != nil {
			t.Fatal(err)
		}

		target := filepath.Join(tmpDir, "config", "adapters", "db.ts")
		err := writeFileIfMissing(tmpDir, target, "content")
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error for symlinked parent dir, got %v", err)
		}
		if _, statErr := os.Stat(filepath.Join(outsideDir, "db.ts")); !os.IsNotExist(statErr) {
			t.Fatalf("expected file not to be written through symlinked directory")
		}
	})

	t.Run("writeFileIfMissing preserves existing regular file", func(t *testing.T) {
		tmpDir := t.TempDir()
		target := filepath.Join(tmpDir, "keep.txt")
		if err := os.WriteFile(target, []byte("original"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := writeFileIfMissing(tmpDir, target, "replaced"); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		got, err := os.ReadFile(target)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != "original" {
			t.Fatalf("got %q, want %q", string(got), "original")
		}
	})

	t.Run("copyFile rejects dangling symlink under root", func(t *testing.T) {
		srcDir := t.TempDir()
		srcFile := filepath.Join(srcDir, "app.ts")
		if err := os.WriteFile(srcFile, []byte("console.log(1)\n"), 0o644); err != nil {
			t.Fatal(err)
		}

		dstRoot := t.TempDir()
		outsideTarget := filepath.Join(t.TempDir(), "escape.ts")
		dstFile := filepath.Join(dstRoot, "src", "app.ts")
		if err := os.MkdirAll(filepath.Dir(dstFile), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outsideTarget, dstFile); err != nil {
			t.Fatal(err)
		}

		err := copyFile(dstRoot, srcFile, dstFile)
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error from copyFile, got %v", err)
		}
		if _, statErr := os.Stat(outsideTarget); !os.IsNotExist(statErr) {
			t.Fatalf("expected copyFile not to create dangling symlink target")
		}
	})
}

func TestVerifyAssetSHA256RemovesPoisonedCacheHit(t *testing.T) {
	tmpDir := t.TempDir()
	cachedFile := filepath.Join(tmpDir, "dex-package-core.tgz")
	if err := os.WriteFile(cachedFile, []byte("poisoned-bytes"), 0o644); err != nil {
		t.Fatal(err)
	}

	sums := map[string]string{
		"dex-package-core.tgz": strings.Repeat("0", 64),
	}
	err := verifyAssetSHA256("owner/dex", "v0.6.5", "dex-package-core.tgz", cachedFile, "hit", sums, nil)
	if err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
		t.Fatalf("expected checksum verification error, got %v", err)
	}
	if _, statErr := os.Stat(cachedFile); !os.IsNotExist(statErr) {
		t.Fatalf("expected poisoned cache hit file to be removed, statErr=%v", statErr)
	}
}

func captureStdout(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	origStdout := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = w
	defer func() {
		os.Stdout = origStdout
	}()

	runErr := fn()
	_ = w.Close()
	outBytes, readErr := io.ReadAll(r)
	_ = r.Close()
	if readErr != nil {
		t.Fatal(readErr)
	}
	return string(outBytes), runErr
}

func TestCmdConstructDeployTargetsDryRunScaffoldsAndPreservesExisting(t *testing.T) {
	stubAdapterReleaseAssets(t, "deploy-vercel", "deploy-docker")
	tmpDir := t.TempDir()
	deployDir := filepath.Join(tmpDir, "config", "deploy")
	if err := os.MkdirAll(deployDir, 0o755); err != nil {
		t.Fatal(err)
	}

	deployIndex := `import { defineDeployConfig } from '@dex/core'

export default defineDeployConfig({
	vercel: true,
	docker: { port: 7990 },
	cloudflare: false,
	// netlify: true,
})
`
	if err := os.WriteFile(filepath.Join(deployDir, "index.ts"), []byte(deployIndex), 0o644); err != nil {
		t.Fatal(err)
	}

	// Pre-populate docker.ts to verify existing override files are never overwritten
	customDocker := "import type {} from '@dex/deploy-docker'\n\nexport default { port: 8080 }\n"
	if err := os.WriteFile(filepath.Join(deployDir, "docker.ts"), []byte(customDocker), 0o644); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	bunInstallCalled := false
	origRunBunInstall := runBunInstallFunc
	runBunInstallFunc = func(root string) error {
		bunInstallCalled = true
		return nil
	}
	t.Cleanup(func() { runBunInstallFunc = origRunBunInstall })

	bunAddCalled := false
	origRunBunAdd := runBunAddFunc
	runBunAddFunc = func(root string, deps []string, dev bool) error {
		bunAddCalled = true
		return nil
	}
	t.Cleanup(func() { runBunAddFunc = origRunBunAdd })

	// --dry-run must preview deploy stubs without writing files or running bun add
	dryOut, err := captureStdout(t, func() error {
		return CmdConstruct(core.ParseArgs([]string{"construct", "--dry-run"}))
	})
	if err != nil {
		t.Fatalf("CmdConstruct --dry-run failed: %v", err)
	}
	wantCreate := "create " + filepath.Join("config", "deploy", "vercel.ts")
	wantSkip := "skip  " + filepath.Join("config", "deploy", "docker.ts")
	if !strings.Contains(dryOut, wantCreate) {
		t.Fatalf("dry-run output missing %q:\n%s", wantCreate, dryOut)
	}
	if !strings.Contains(dryOut, wantSkip) {
		t.Fatalf("dry-run output missing %q:\n%s", wantSkip, dryOut)
	}
	if fileExists(filepath.Join(deployDir, "vercel.ts")) {
		t.Fatal("dry-run should not create config/deploy/vercel.ts")
	}
	if bunInstallCalled || bunAddCalled {
		t.Fatal("dry-run should not invoke bun install or bun add")
	}

	// Real construct scaffolds vercel.ts and preserves docker.ts
	if err := CmdConstruct(core.ParseArgs([]string{"construct"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}
	if !bunInstallCalled {
		t.Fatal("expected bun install to be called for deploy adapter tarballs")
	}
	if bunAddCalled {
		t.Fatal("deploy-only construct should not invoke bun add")
	}

	vercelBytes, err := os.ReadFile(filepath.Join(deployDir, "vercel.ts"))
	if err != nil {
		t.Fatalf("expected config/deploy/vercel.ts to be created: %v", err)
	}
	vercelStub := string(vercelBytes)
	if !strings.Contains(vercelStub, "@dex/core") || !strings.Contains(vercelStub, "DexDeployConfig['vercel']") {
		t.Fatalf("unexpected config/deploy/vercel.ts content:\n%s", vercelStub)
	}

	dockerBytes, err := os.ReadFile(filepath.Join(deployDir, "docker.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if string(dockerBytes) != customDocker {
		t.Fatalf("docker.ts was overwritten: got %q, want %q", string(dockerBytes), customDocker)
	}

	for _, disabled := range []string{"cloudflare.ts", "netlify.ts", "railway.ts", "render.ts"} {
		if fileExists(filepath.Join(deployDir, disabled)) {
			t.Fatalf("did not expect disabled/unconfigured config/deploy/%s to be created", disabled)
		}
	}
	if fileExists(filepath.Join(tmpDir, ".env.example")) {
		t.Fatal("did not expect .env.example to be created for deploy-only construct")
	}
}

func TestCmdConstructDeployAllTargetsAndSymlinkRejection(t *testing.T) {
	t.Run("scaffolds all 6 deploy targets from index.json", func(t *testing.T) {
		stubAdapterReleaseAssets(t, "deploy-vercel", "deploy-docker", "deploy-cloudflare", "deploy-netlify", "deploy-railway", "deploy-render")
		tmpDir := t.TempDir()
		deployDir := filepath.Join(tmpDir, "config", "deploy")
		if err := os.MkdirAll(deployDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(
			filepath.Join(deployDir, "index.json"),
			[]byte(`{"vercel":true,"docker":true,"cloudflare":true,"netlify":true,"railway":true,"render":true}`),
			0o644,
		); err != nil {
			t.Fatal(err)
		}

		origWd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(tmpDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWd) })

		if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
			t.Fatalf("CmdConstruct failed: %v", err)
		}

		for _, target := range []string{"vercel", "docker", "cloudflare", "netlify", "railway", "render"} {
			stubPath := filepath.Join(deployDir, target+".ts")
			got, err := os.ReadFile(stubPath)
			if err != nil {
				t.Fatalf("expected %s to be created: %v", stubPath, err)
			}
			wantType := "DexDeployConfig['" + target + "']"
			if !strings.Contains(string(got), "@dex/core") || !strings.Contains(string(got), wantType) {
				t.Fatalf("expected %s to use %s from @dex/core, got:\n%s", stubPath, wantType, string(got))
			}
		}
	})

	t.Run("rejects dangling symlink for deploy stub", func(t *testing.T) {
		stubAdapterReleaseAssets(t, "deploy-vercel")
		tmpDir := t.TempDir()
		deployDir := filepath.Join(tmpDir, "config", "deploy")
		if err := os.MkdirAll(deployDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(deployDir, "index.ts"), []byte("export default { vercel: true }\n"), 0o644); err != nil {
			t.Fatal(err)
		}

		outsideTarget := filepath.Join(t.TempDir(), "escape.ts")
		if err := os.Symlink(outsideTarget, filepath.Join(deployDir, "vercel.ts")); err != nil {
			t.Fatal(err)
		}

		origWd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(tmpDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWd) })

		err = CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"}))
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error, got %v", err)
		}
		if _, statErr := os.Stat(outsideTarget); !os.IsNotExist(statErr) {
			t.Fatal("expected symlink target outside project not to be created")
		}
	})
}

func TestCmdConstructEmptyAdaptersAndUnifiedConfig(t *testing.T) {
	t.Run("no enabled adapters prints hint", func(t *testing.T) {
		tmpDir := t.TempDir()
		adaptersDir := filepath.Join(tmpDir, "config", "adapters")
		if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}

		origWd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(tmpDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWd) })

		out, err := captureStdout(t, func() error {
			return CmdConstruct(core.ParseArgs([]string{"construct"}))
		})
		if err != nil {
			t.Fatalf("expected nil error when no adapters enabled, got %v", err)
		}
		if !strings.Contains(out, "nothing to construct") {
			t.Fatalf("expected nothing to construct hint, got:\n%s", out)
		}
	})

	t.Run("reconciles config/core + config/adapters + config/deploy + db/schema.ts together", func(t *testing.T) {
		tmpDir := t.TempDir()
		t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

		projectDir := filepath.Join(tmpDir, "fullapp")
		coreDir := filepath.Join(projectDir, "config", "core")
		adaptersDir := filepath.Join(projectDir, "config", "adapters")
		deployDir := filepath.Join(projectDir, "config", "deploy")
		for _, d := range []string{coreDir, adaptersDir, deployDir} {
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
		if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte("export default { db: true }\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(deployDir, "index.ts"), []byte("export default { vercel: true }\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"fullapp"}`), 0o644); err != nil {
			t.Fatal(err)
		}

		// Pre-populate db/schema.ts to verify custom schema is preserved when existing, and also test fresh creation separately
		// Here let's let construct create db/schema.ts fresh.
		repo := "testowner/dex"
		tag := "v0.7.0"
		pkgs := []string{"shared", "core", "router"}
		adapters := []string{"db", "deploy-vercel"}
		sums := make(map[string]string)
		for _, pkg := range pkgs {
			asset := "dex-package-" + pkg + ".tgz"
			dest := core.CachePathForTemplate(repo, tag, asset)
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
			// Compute SHA256 using core helper
			h, err := core.ComputeFileSHA256(dest)
			if err != nil {
				t.Fatal(err)
			}
			sums[asset] = h
		}
		for _, adapter := range adapters {
			pkgName := "@dex/adapter-" + adapter
			if strings.HasPrefix(adapter, "deploy-") {
				pkgName = "@dex/" + adapter
			}
			asset := "dex-adapter-" + adapter + ".tgz"
			dest := core.CachePathForTemplate(repo, tag, asset)
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			tgz := createTestTgz(t, adapter, map[string]string{
				"package.json": `{"name":"` + pkgName + `","version":"0.7.0"}`,
				"src/index.ts": "export const adapter = '" + adapter + "'\n",
			})
			if err := os.WriteFile(dest, tgz, 0o644); err != nil {
				t.Fatal(err)
			}
			h, err := core.ComputeFileSHA256(dest)
			if err != nil {
				t.Fatal(err)
			}
			sums[asset] = h
		}

		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
			return sums, nil
		}

		origWd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(projectDir); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWd) })

		// Dry-run first: must preview everything without writing anything
		dryOut, err := captureStdout(t, func() error {
			return CmdConstruct(core.ParseArgs([]string{"construct", "--dry-run", "--repo", repo, "--tag", tag}))
		})
		if err != nil {
			t.Fatalf("CmdConstruct --dry-run failed: %v", err)
		}
		for _, want := range []string{
			"packages/core",
			"add   packages/adapters/db (v0.7.0)",
			"add   packages/adapters/deploy-vercel (v0.7.0)",
			"run   bun install",
			filepath.Join("web", "pages", "index.tsx"),
			filepath.Join("web", "styles", "index.css"),
			filepath.Join("config", "adapters", "db.ts"),
			filepath.Join("db", "schema.ts"),
			filepath.Join("config", "deploy", "vercel.ts"),
			"bun add drizzle-orm",
			"bun add -d drizzle-kit",
		} {
			if !strings.Contains(dryOut, want) {
				t.Fatalf("dry-run output missing %q:\n%s", want, dryOut)
			}
		}
		if fileExists(filepath.Join(projectDir, "packages", "core")) || fileExists(filepath.Join(projectDir, "packages", "adapters", "db")) || fileExists(filepath.Join(projectDir, "db", "schema.ts")) {
			t.Fatalf("dry-run should not write packages/core, packages/adapters/db, or db/schema.ts")
		}

		// Real run (--no-install)
		if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", tag, "--no-install"})); err != nil {
			t.Fatalf("CmdConstruct failed: %v", err)
		}
		for _, pkg := range pkgs {
			if !fileExists(filepath.Join(projectDir, "packages", pkg, "package.json")) {
				t.Fatalf("expected packages/%s/package.json", pkg)
			}
		}
		for _, adapter := range adapters {
			if !fileExists(filepath.Join(projectDir, "packages", "adapters", adapter, "package.json")) {
				t.Fatalf("expected packages/adapters/%s/package.json", adapter)
			}
		}
		if fileExists(filepath.Join(projectDir, "web", "public", "index.html")) {
			t.Fatalf("did NOT expect web/public/index.html to be generated")
		}
		assertFileContains(t, filepath.Join(projectDir, "web", "pages", "index.tsx"), "Dex App")
		assertFileContains(t, filepath.Join(projectDir, "web", "styles", "index.css"), `@import "tailwindcss";`)
		assertFileContains(t, filepath.Join(projectDir, "config", "adapters", "db.ts"), "DexAdaptersConfig['db']")
		assertFileContains(t, filepath.Join(projectDir, "drizzle.config.ts"), "createDrizzleConfig(")
		assertFileContains(t, filepath.Join(projectDir, "db", "schema.ts"), "sqliteTable")
		assertFileContains(t, filepath.Join(projectDir, "config", "deploy", "vercel.ts"), "DexDeployConfig['vercel']")
		assertFileContains(t, filepath.Join(projectDir, ".env.example"), "DATABASE_URL=file:./dex.db")

		meta, err := core.GetTemplateMetadata(projectDir)
		if err != nil || meta == nil || len(meta.PackageHashes) != len(pkgs)+len(adapters) {
			t.Fatalf("expected PackageHashes recorded in metadata, got %+v err=%v", meta, err)
		}
	})
}

func TestCmdConstructCombinedAdaptersAndDeploy(t *testing.T) {
	stubAdapterReleaseAssets(t, "db", "deploy-render")
	tmpDir := t.TempDir()
	adaptersDir := filepath.Join(tmpDir, "config", "adapters")
	deployDir := filepath.Join(tmpDir, "config", "deploy")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(deployDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte("export default { db: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(deployDir, "index.ts"), []byte("export default { render: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}

	assertFileContains(t, filepath.Join(tmpDir, "config", "adapters", "db.ts"), "@dex/core", "DexAdaptersConfig['db']", "driver: 'sqlite'")
	assertFileContains(t, filepath.Join(tmpDir, "drizzle.config.ts"), "@dex/adapter-db", "createDrizzleConfig(")
	assertFileContains(t, filepath.Join(tmpDir, ".env.example"), "DATABASE_URL=file:./dex.db")
	assertFileContains(t, filepath.Join(tmpDir, "config", "deploy", "render.ts"), "@dex/core", "DexDeployConfig['render']")
}

func TestCmdConstructMatchesJSConfigExtension(t *testing.T) {
	stubAdapterReleaseAssets(t, "db", "cache", "deploy-vercel")
	tmpDir := t.TempDir()
	adaptersDir := filepath.Join(tmpDir, "config", "adapters")
	deployDir := filepath.Join(tmpDir, "config", "deploy")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(deployDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.js"), []byte("export default { db: true, cache: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(deployDir, "index.js"), []byte("export default { vercel: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--no-install"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}

	for _, rel := range []string{
		filepath.Join("config", "adapters", "db.js"),
		filepath.Join("config", "adapters", "cache.js"),
		"drizzle.config.js",
		filepath.Join("config", "deploy", "vercel.js"),
	} {
		full := filepath.Join(tmpDir, rel)
		data, err := os.ReadFile(full)
		if err != nil {
			t.Fatalf("expected %s to be created: %v", rel, err)
		}
		text := string(data)
		if strings.Contains(text, "import type") || strings.Contains(text, "satisfies") {
			t.Fatalf("expected JS stub %s not to contain TypeScript syntax, got:\n%s", rel, text)
		}
	}
	for _, tsRel := range []string{
		filepath.Join("config", "adapters", "db.ts"),
		"drizzle.config.ts",
		filepath.Join("config", "deploy", "vercel.ts"),
	} {
		if fileExists(filepath.Join(tmpDir, tsRel)) {
			t.Fatalf("did not expect TS stub %s for .js project config", tsRel)
		}
	}
}

func TestCmdConstruct_SHA256ProtectionAndEnvTagClearsPrerelease(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	projectDir := filepath.Join(tmpDir, "app")
	coreDir := filepath.Join(projectDir, "config", "core")
	if err := os.MkdirAll(coreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"index.ts", "router.ts"} {
		if err := os.WriteFile(filepath.Join(coreDir, f), []byte("export default {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"construct-protect"}`), 0o644); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	pkgs := []string{"shared", "core", "router"}
	sumsV1 := make(map[string]string)
	sumsV2 := make(map[string]string)
	sumsV3 := make(map[string]string)
	for _, pkg := range pkgs {
		asset := "dex-package-" + pkg + ".tgz"
		for _, spec := range []struct {
			tag string
			ver string
			sum map[string]string
		}{
			{"v0.3.0-rc.1", "0.3.0-rc.1", sumsV1},
			{"v0.4.0", "0.4.0", sumsV2},
			{"v0.7.0", "0.7.0", sumsV3},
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
		switch tg {
		case "v0.3.0-rc.1":
			return sumsV1, nil
		case "v0.4.0":
			return sumsV2, nil
		default:
			return sumsV3, nil
		}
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

	// 1. Install v0.3.0-rc.1 on prerelease channel.
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", "v0.3.0-rc.1", "--prerelease", "--no-install"})); err != nil {
		t.Fatalf("initial CmdConstruct failed: %v", err)
	}
	metaBefore, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaBefore == nil {
		t.Fatalf("failed to read metadata: %v", err)
	}
	origCoreHash := metaBefore.PackageHashes["core"]
	if origCoreHash == "" {
		t.Fatal("expected initial core hash to be recorded")
	}

	// 2. Locally modify packages/core/src/index.ts.
	customCode := "export const ver = 'custom-local'\n"
	if err := os.WriteFile(filepath.Join(projectDir, "packages", "core", "src", "index.ts"), []byte(customCode), 0o644); err != nil {
		t.Fatal(err)
	}

	// 3. --dry-run must report skipping modified packages/core.
	dryOut, err := captureStdout(t, func() error {
		return CmdConstruct(core.ParseArgs([]string{"construct", "--dry-run", "--repo", repo, "--tag", "v0.4.0"}))
	})
	if err != nil {
		t.Fatalf("CmdConstruct --dry-run failed: %v", err)
	}
	if !strings.Contains(dryOut, "skip  packages/core (local modifications; pass --force to overwrite)") {
		t.Fatalf("expected dry-run skip line for modified packages/core, got:\n%s", dryOut)
	}

	// 4. Construct with DEX_PACKAGE_TAG=v0.4.0 (without --force):
	//    - packages/core MUST be skipped with stderr warning and its PackageHashes entry preserved
	//    - packages/router MUST be updated to 0.4.0
	//    - sticky prerelease channel MUST be cleared to "latest"
	t.Setenv("DEX_PACKAGE_TAG", "v0.4.0")
	origErr := os.Stderr
	rErr, wErr, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = wErr
	runErr := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--no-install"}))
	_ = wErr.Close()
	os.Stderr = origErr
	var errBuf bytes.Buffer
	_, _ = errBuf.ReadFrom(rErr)
	_ = rErr.Close()
	if runErr != nil {
		t.Fatalf("CmdConstruct with DEX_PACKAGE_TAG=v0.4.0 failed: %v", runErr)
	}
	if !strings.Contains(errBuf.String(), "Skipping packages/core: local modifications detected. Pass --force to overwrite.") {
		t.Fatalf("expected stderr warning for packages/core, got:\n%s", errBuf.String())
	}
	gotCore, err := os.ReadFile(filepath.Join(projectDir, "packages", "core", "src", "index.ts"))
	if err != nil || string(gotCore) != customCode {
		t.Fatalf("expected modified packages/core to be preserved, got %q err=%v", string(gotCore), err)
	}
	assertFileContains(t, filepath.Join(projectDir, "packages", "router", "package.json"), `"0.4.0"`)
	metaAfter, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaAfter == nil {
		t.Fatalf("failed to read metadata after construct: %v", err)
	}
	if metaAfter.Channel != "latest" {
		t.Fatalf("expected DEX_PACKAGE_TAG=v0.4.0 to clear sticky prerelease channel to 'latest', got %q", metaAfter.Channel)
	}
	if metaAfter.PackageHashes["core"] != origCoreHash {
		t.Fatalf("expected preserved core hash %q, got %q", origCoreHash, metaAfter.PackageHashes["core"])
	}

	// 5. Re-set channel to prerelease and verify DEX_PACKAGE_TAG=latest resolves stable (not prerelease) and clears channel.
	if err := core.WriteDexMetadataWithHashes(projectDir, "v0.4.0", "v0.4.0", "prerelease", metaAfter.PackageHashes); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_PACKAGE_TAG", "latest")
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--no-install"})); err != nil {
		t.Fatalf("CmdConstruct with DEX_PACKAGE_TAG=latest failed: %v", err)
	}
	if gotPrerelease {
		t.Fatalf("expected DEX_PACKAGE_TAG=latest to resolve stable release, not prerelease")
	}
	metaLatest, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaLatest == nil || metaLatest.Channel != "latest" || metaLatest.Version != "v0.7.0" {
		t.Fatalf("expected channel='latest' and version='v0.7.0', got %+v err=%v", metaLatest, err)
	}
	if metaLatest.PackageHashes["core"] != origCoreHash {
		t.Fatalf("expected core hash still preserved, got %q", metaLatest.PackageHashes["core"])
	}

	// 6. --force overwrites locally modified packages/core and updates its hash.
	t.Setenv("DEX_PACKAGE_TAG", "")
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", "v0.4.0", "--force", "--no-install"})); err != nil {
		t.Fatalf("CmdConstruct --force failed: %v", err)
	}
	assertFileContains(t, filepath.Join(projectDir, "packages", "core", "package.json"), `"0.4.0"`)
	metaForced, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaForced == nil || metaForced.PackageHashes["core"] == origCoreHash {
		t.Fatalf("expected core hash to be updated after --force, got %+v err=%v", metaForced, err)
	}
}

func TestCmdConstruct_DownloadsAndLinksAdapterAndDeployTarballs(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	projectDir := filepath.Join(tmpDir, "app")
	adaptersDir := filepath.Join(projectDir, "config", "adapters")
	deployDir := filepath.Join(projectDir, "config", "deploy")
	for _, d := range []string{adaptersDir, deployDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte("export default { db: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(deployDir, "index.ts"), []byte("export default { vercel: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{
  "name": "adapter-app",
  "private": true,
  "workspaces": ["packages/*"],
  "dependencies": {"react": "^19.0.0"}
}`), 0o644); err != nil {
		t.Fatal(err)
	}

	tarballs := map[string][]byte{
		"dex-adapter-db.tgz": createTestTgz(t, "db", map[string]string{
			"package.json": `{"name":"@dex/adapter-db","version":"0.6.3"}`,
			"src/index.ts": "export const createDrizzleConfig = () => ({})\n",
		}),
		"dex-adapter-deploy-vercel.tgz": createTestTgz(t, "deploy-vercel", map[string]string{
			"package.json": `{"name":"@dex/deploy-vercel","version":"0.6.7"}`,
			"src/index.ts": "export const deployVercel = () => ({})\n",
		}),
	}
	sums := make(map[string]string, len(tarballs))
	var assets []core.ReleaseAsset
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/repos/testowner/dex/releases/tags/v0.7.0":
			_ = json.NewEncoder(w).Encode(core.ReleaseInfo{
				TagName: "v0.7.0",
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

	for name, data := range tarballs {
		sum := sha256.Sum256(data)
		sums[name] = hex.EncodeToString(sum[:])
		assets = append(assets, core.ReleaseAsset{
			Name:               name,
			BrowserDownloadURL: srvURL + "/assets/" + name,
		})
	}

	origBase := core.GitHubAPIBaseURL
	core.GitHubAPIBaseURL = srv.URL
	t.Cleanup(func() { core.GitHubAPIBaseURL = origBase })

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })

	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })

	// 1. Verify SHA-256 mismatch is rejected before extracting.
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return map[string]string{
			"dex-adapter-db.tgz":            strings.Repeat("0", 64),
			"dex-adapter-deploy-vercel.tgz": sums["dex-adapter-deploy-vercel.tgz"],
		}, nil
	}
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", "testowner/dex", "--tag", "v0.7.0", "--no-install"})); err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
		t.Fatalf("expected SHA-256 mismatch error, got %v", err)
	}
	if fileExists(filepath.Join(projectDir, "packages", "adapters", "db")) {
		t.Fatal("expected failed checksum not to extract packages/adapters/db")
	}

	// 2. Valid SHA-256 downloads, extracts, updates workspaces & dependencies, and invokes bun install.
	fetchReleaseSHA256Sums = func(r, tg string) (map[string]string, error) {
		return sums, nil
	}
	var bunInstallCalls int
	origRunBunInstall := runBunInstallFunc
	runBunInstallFunc = func(root string) error {
		bunInstallCalls++
		return nil
	}
	t.Cleanup(func() { runBunInstallFunc = origRunBunInstall })

	origRunBunAdd := runBunAddFunc
	runBunAddFunc = func(root string, deps []string, dev bool) error {
		return nil
	}
	t.Cleanup(func() { runBunAddFunc = origRunBunAdd })

	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", "testowner/dex", "--tag", "v0.7.0"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}
	if bunInstallCalls != 1 {
		t.Fatalf("expected runBunInstall to be called once, got %d", bunInstallCalls)
	}

	assertFileContains(t, filepath.Join(projectDir, "packages", "adapters", "db", "package.json"), `"@dex/adapter-db"`)
	assertFileContains(t, filepath.Join(projectDir, "packages", "adapters", "deploy-vercel", "package.json"), `"@dex/deploy-vercel"`)

	pkgRaw, err := os.ReadFile(filepath.Join(projectDir, "package.json"))
	if err != nil {
		t.Fatal(err)
	}
	var pkgData map[string]any
	if err := json.Unmarshal(pkgRaw, &pkgData); err != nil {
		t.Fatal(err)
	}
	wsList, ok := pkgData["workspaces"].([]any)
	if !ok {
		t.Fatalf("expected workspaces array in package.json, got %T", pkgData["workspaces"])
	}
	var hasPackagesWS, hasAdaptersWS bool
	for _, w := range wsList {
		if w == "packages/*" {
			hasPackagesWS = true
		}
		if w == "packages/adapters/*" {
			hasAdaptersWS = true
		}
	}
	if !hasPackagesWS || !hasAdaptersWS {
		t.Fatalf("expected packages/* and packages/adapters/* in workspaces, got %v", wsList)
	}

	deps := pkgData["dependencies"].(map[string]any)
	if deps["@dex/adapter-db"] != "workspace:*" || deps["@dex/deploy-vercel"] != "workspace:*" || deps["react"] != "^19.0.0" {
		t.Fatalf("unexpected dependencies in package.json: %v", deps)
	}
	dexField := pkgData["dex"].(map[string]any)
	pkgVersions := dexField["packageVersions"].(map[string]any)
	if pkgVersions["@dex/adapter-db"] != "0.6.3" || pkgVersions["@dex/deploy-vercel"] != "0.6.7" {
		t.Fatalf("unexpected packageVersions in package.json: %v", pkgVersions)
	}
}

func TestCmdConstruct_SkipsLocallyModifiedAdapterUnlessForced(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("DEX_CACHE_DIR", filepath.Join(tmpDir, "cache"))

	projectDir := filepath.Join(tmpDir, "app")
	adaptersDir := filepath.Join(projectDir, "config", "adapters")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte("export default { db: true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "package.json"), []byte(`{"name":"adapter-protect"}`), 0o644); err != nil {
		t.Fatal(err)
	}

	repo := "testowner/dex"
	sumsByTag := map[string]map[string]string{}
	for _, spec := range []struct {
		tag string
		ver string
	}{
		{"v0.3.0", "0.3.0"},
		{"v0.4.0", "0.4.0"},
	} {
		asset := "dex-adapter-db.tgz"
		dest := core.CachePathForTemplate(repo, spec.tag, asset)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		tgz := createTestTgz(t, "db", map[string]string{
			"package.json": `{"name":"@dex/adapter-db","version":"` + spec.ver + `"}`,
			"src/index.ts": "export const ver = '" + spec.ver + "'\n",
		})
		if err := os.WriteFile(dest, tgz, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(tgz)
		sumsByTag[spec.tag] = map[string]string{asset: hex.EncodeToString(sum[:])}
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
	metaBefore, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaBefore == nil {
		t.Fatalf("failed to read metadata: %v", err)
	}
	origDBHash := metaBefore.PackageHashes["adapters/db"]
	if origDBHash == "" {
		t.Fatal("expected adapters/db hash to be recorded in metadata")
	}

	// Locally modify packages/adapters/db/src/index.ts.
	customCode := "export const ver = 'custom-local-db'\n"
	if err := os.WriteFile(filepath.Join(projectDir, "packages", "adapters", "db", "src", "index.ts"), []byte(customCode), 0o644); err != nil {
		t.Fatal(err)
	}

	// --dry-run must report skipping modified packages/adapters/db.
	dryOut, err := captureStdout(t, func() error {
		return CmdConstruct(core.ParseArgs([]string{"construct", "--dry-run", "--repo", repo, "--tag", "v0.4.0"}))
	})
	if err != nil {
		t.Fatalf("CmdConstruct --dry-run failed: %v", err)
	}
	if !strings.Contains(dryOut, "skip  packages/adapters/db (local modifications; pass --force to overwrite)") {
		t.Fatalf("expected dry-run skip line for modified packages/adapters/db, got:\n%s", dryOut)
	}

	// Construct without --force skips modified packages/adapters/db with warning and preserves local edits + hash.
	origErr := os.Stderr
	rErr, wErr, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = wErr
	runErr := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", "v0.4.0", "--no-install"}))
	_ = wErr.Close()
	os.Stderr = origErr
	var errBuf bytes.Buffer
	_, _ = errBuf.ReadFrom(rErr)
	_ = rErr.Close()
	if runErr != nil {
		t.Fatalf("CmdConstruct without --force failed: %v", runErr)
	}
	if !strings.Contains(errBuf.String(), "Skipping packages/adapters/db: local modifications detected. Pass --force to overwrite.") {
		t.Fatalf("expected stderr warning for packages/adapters/db, got:\n%s", errBuf.String())
	}
	gotDB, err := os.ReadFile(filepath.Join(projectDir, "packages", "adapters", "db", "src", "index.ts"))
	if err != nil || string(gotDB) != customCode {
		t.Fatalf("expected modified packages/adapters/db to be preserved, got %q err=%v", string(gotDB), err)
	}
	metaAfter, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaAfter == nil || metaAfter.PackageHashes["adapters/db"] != origDBHash {
		t.Fatalf("expected preserved adapters/db hash %q, got %+v err=%v", origDBHash, metaAfter, err)
	}

	// --force overwrites locally modified packages/adapters/db and updates its hash.
	if err := CmdConstruct(core.ParseArgs([]string{"construct", "--repo", repo, "--tag", "v0.4.0", "--force", "--no-install"})); err != nil {
		t.Fatalf("CmdConstruct --force failed: %v", err)
	}
	assertFileContains(t, filepath.Join(projectDir, "packages", "adapters", "db", "package.json"), `"0.4.0"`)
	metaForced, err := core.GetTemplateMetadata(projectDir)
	if err != nil || metaForced == nil || metaForced.PackageHashes["adapters/db"] == origDBHash {
		t.Fatalf("expected adapters/db hash to be updated after --force, got %+v err=%v", metaForced, err)
	}
}
