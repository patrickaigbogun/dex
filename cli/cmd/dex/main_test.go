package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestRunHelpAndVersion(t *testing.T) {
	if err := run([]string{"--version"}); err != nil {
		t.Fatalf("expected --version to succeed, got %v", err)
	}
	if err := run([]string{"--help"}); err != nil {
		t.Fatalf("expected --help to succeed, got %v", err)
	}
	if err := run([]string{"pie", "--help"}); err != nil {
		t.Fatalf("expected pie --help to succeed, got %v", err)
	}
	if err := run([]string{"api", "-h"}); err != nil {
		t.Fatalf("expected api -h to succeed, got %v", err)
	}
	if err := run([]string{"unknown-cmd"}); err == nil {
		t.Fatalf("expected unknown command to return error")
	}
}

func TestCmdDB_PassthroughAndValidation(t *testing.T) {
	tmpBin := t.TempDir()
	logFile := filepath.Join(tmpBin, "bunx.log")
	fakeBunx := filepath.Join(tmpBin, "bunx")
	script := "#!/bin/sh\npwd > \"" + logFile + "\"\nprintf '%s\\n' \"$@\" >> \"" + logFile + "\"\n"
	if err := os.WriteFile(fakeBunx, []byte(script), 0o755); err != nil {
		t.Fatalf("failed to create fake bunx: %v", err)
	}

	origPath := os.Getenv("PATH")
	t.Setenv("PATH", tmpBin+string(os.PathListSeparator)+origPath)

	projectDir := t.TempDir()
	adaptersDir := filepath.Join(projectDir, "config", "adapters")
	if err := os.MkdirAll(adaptersDir, 0o755); err != nil {
		t.Fatalf("failed to create adapters dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(adaptersDir, "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatalf("failed to write config/adapters/index.ts: %v", err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatalf("failed to get cwd: %v", err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatalf("failed to chdir to %s: %v", projectDir, err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	if err := run([]string{"db", "generate", "--name=init", "--custom", "--config", "drizzle.config.ts"}); err != nil {
		t.Fatalf("expected db generate to succeed, got %v", err)
	}

	raw, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatalf("expected bunx log file to exist: %v", err)
	}
	lines := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	if len(lines) < 2 {
		t.Fatalf("expected cwd + args in bunx log, got %q", string(raw))
	}

	wantRoot, err := filepath.EvalSymlinks(projectDir)
	if err != nil {
		wantRoot = projectDir
	}
	gotCwd, err := filepath.EvalSymlinks(lines[0])
	if err != nil {
		gotCwd = lines[0]
	}
	if gotCwd != wantRoot {
		t.Fatalf("bunx cwd = %q, want %q", gotCwd, wantRoot)
	}

	wantArgs := []string{"drizzle-kit", "generate", "--name=init", "--custom", "--config", "drizzle.config.ts"}
	if !reflect.DeepEqual(lines[1:], wantArgs) {
		t.Fatalf("bunx args = %v, want %v", lines[1:], wantArgs)
	}

	if err := run([]string{"db"}); err == nil {
		t.Fatalf("expected `dex db` without subcommand to return error")
	}
	if err := run([]string{"db", "drop"}); err == nil {
		t.Fatalf("expected `dex db drop` to return error")
	}
	if err := run([]string{"db", "--help"}); err != nil {
		t.Fatalf("expected `dex db --help` to return nil, got %v", err)
	}

	// `dex db <subcmd> --help` must forward --help to drizzle-kit
	_ = os.Remove(logFile)
	if err := run([]string{"db", "generate", "--help"}); err != nil {
		t.Fatalf("expected `dex db generate --help` to succeed, got %v", err)
	}
	raw, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatalf("expected drizzle-kit to be invoked for `dex db generate --help`: %v", err)
	}
	lines = strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	if !reflect.DeepEqual(lines[1:], []string{"drizzle-kit", "generate", "--help"}) {
		t.Fatalf("expected drizzle-kit generate --help passthrough, got %v", lines[1:])
	}

	// Flag value equal to "db" before the subcommand must not confuse dbPassthroughArgs
	_ = os.Remove(logFile)
	if err := run([]string{"--tag", "db", "db", "push", "--force"}); err != nil {
		t.Fatalf("expected `--tag db db push --force` to succeed, got %v", err)
	}
	raw, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	lines = strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	if !reflect.DeepEqual(lines[1:], []string{"drizzle-kit", "push", "--force"}) {
		t.Fatalf("expected drizzle-kit push --force passthrough, got %v", lines[1:])
	}
}

func TestPiePositionalSpecDispatch(t *testing.T) {
	projectDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(projectDir, "dex.config.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	spec := `{"openapi":"3.0.3","info":{"title":"Test","version":"1.0.0"},"paths":{"/api/ping":{"get":{"responses":{"200":{"description":"ok"}}}}}}`
	if err := os.WriteFile(filepath.Join(projectDir, "openapi.json"), []byte(spec), 0o644); err != nil {
		t.Fatal(err)
	}

	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(projectDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	if err := run([]string{"pie", "openapi.json"}); err != nil {
		t.Fatalf("expected `dex pie openapi.json` to succeed, got %v", err)
	}
	defaultOut := filepath.Join(projectDir, ".dex", "generated", "api.ts")
	if _, err := os.Stat(defaultOut); err != nil {
		t.Fatalf("expected generated API at %s, got %v", defaultOut, err)
	}
}
