package scaffold

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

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

	// Enabled stubs db.ts and mail.ts should be created
	if !fileExists(filepath.Join(adaptersDir, "db.ts")) {
		t.Fatal("expected config/adapters/db.ts to be created")
	}
	if !fileExists(filepath.Join(adaptersDir, "mail.ts")) {
		t.Fatal("expected config/adapters/mail.ts to be created")
	}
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
	origRunBunAdd := runBunAddFunc
	runBunAddFunc = func(root string, deps []string) error {
		installedRoot = root
		installedDeps = append([]string(nil), deps...)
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
	if fileExists(filepath.Join(tmpDir, ".env.example")) {
		t.Fatal("dry-run should not create .env.example")
	}
	if len(installedDeps) != 0 {
		t.Fatalf("dry-run should not invoke bun add, got %v", installedDeps)
	}

	// Normal run installs peer deps and creates .env.example without duplicating REDIS_URL (shared by cache & queue)
	if err := CmdConstruct(core.ParseArgs([]string{"construct"})); err != nil {
		t.Fatalf("CmdConstruct failed: %v", err)
	}
	if installedRoot != tmpDir {
		t.Fatalf("installedRoot = %q, want %q", installedRoot, tmpDir)
	}
	wantDeps := []string{"drizzle-orm", "drizzle-kit", "better-auth", "bullmq"}
	if !reflect.DeepEqual(installedDeps, wantDeps) {
		t.Fatalf("installedDeps = %v, want %v", installedDeps, wantDeps)
	}

	envBytes, err := os.ReadFile(filepath.Join(tmpDir, ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(envBytes), "REDIS_URL=") != 1 {
		t.Fatalf("expected exactly one REDIS_URL in .env.example:\n%s", string(envBytes))
	}
}
