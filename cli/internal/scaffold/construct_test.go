package scaffold

import (
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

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

	// --dry-run must not write files or invoke bun add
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
	if len(installedDeps) != 0 || len(installedDevDeps) != 0 {
		t.Fatalf("dry-run should not invoke bun add, got deps=%v devDeps=%v", installedDeps, installedDevDeps)
	}

	// Normal run installs runtime + dev peer deps and creates .env.example without duplicating REDIS_URL (shared by cache & queue)
	if err := CmdConstruct(core.ParseArgs([]string{"construct"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}
	if installedRoot != tmpDir {
		t.Fatalf("installedRoot = %q, want %q", installedRoot, tmpDir)
	}
	wantDeps := []string{"@dex/adapter-db", "drizzle-orm", "better-auth", "bullmq"}
	if !reflect.DeepEqual(installedDeps, wantDeps) {
		t.Fatalf("installedDeps = %v, want %v", installedDeps, wantDeps)
	}
	wantDevDeps := []string{"drizzle-kit"}
	if !reflect.DeepEqual(installedDevDeps, wantDevDeps) {
		t.Fatalf("installedDevDeps = %v, want %v", installedDevDeps, wantDevDeps)
	}
	assertFileContains(t, filepath.Join(tmpDir, "drizzle.config.ts"), "@dex/adapter-db", "createDrizzleConfig(", "./db/schema.ts")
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
	if bunAddCalled {
		t.Fatal("dry-run should not invoke bun add")
	}

	// Real construct scaffolds vercel.ts and preserves docker.ts
	if err := CmdConstruct(core.ParseArgs([]string{"construct"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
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

func TestCmdConstructMissingConfigsPrintsHint(t *testing.T) {
	tmpDir := t.TempDir()
	coreDir := filepath.Join(tmpDir, "config", "core")
	if err := os.MkdirAll(coreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreDir, "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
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
		t.Fatalf("expected nil error when no index configs exist, got %v", err)
	}
	if !strings.Contains(out, "config/adapters/index.ts") || !strings.Contains(out, "config/deploy/index.ts") {
		t.Fatalf("expected hint mentioning both config/adapters/index.ts and config/deploy/index.ts, got:\n%s", out)
	}
}

func TestCmdConstructCombinedAdaptersAndDeploy(t *testing.T) {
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
