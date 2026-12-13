package main

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func captureOutput(t *testing.T, fn func() error) (string, string, error) {
	t.Helper()
	origOut := os.Stdout
	origErr := os.Stderr
	rOut, wOut, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	rErr, wErr, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = wOut
	os.Stderr = wErr
	defer func() {
		os.Stdout = origOut
		os.Stderr = origErr
	}()

	runErr := fn()
	_ = wOut.Close()
	_ = wErr.Close()

	var outBuf, errBuf bytes.Buffer
	_, _ = io.Copy(&outBuf, rOut)
	_, _ = io.Copy(&errBuf, rErr)
	_ = rOut.Close()
	_ = rErr.Close()
	return outBuf.String(), errBuf.String(), runErr
}

func TestRunHelpAndVersion(t *testing.T) {
	out, _, err := captureOutput(t, func() error {
		return run([]string{"--version"})
	})
	if err != nil {
		t.Fatalf("expected --version to succeed, got %v", err)
	}
	if strings.TrimSpace(out) != "dex "+Version {
		t.Fatalf("expected --version stdout %q, got %q", "dex "+Version, strings.TrimSpace(out))
	}

	for _, args := range [][]string{{"--help"}, {"pie", "--help"}, {"api", "-h"}} {
		helpOut, _, helpErr := captureOutput(t, func() error {
			return run(args)
		})
		if helpErr != nil {
			t.Fatalf("expected %v to succeed, got %v", args, helpErr)
		}
		if !strings.Contains(helpOut, "Usage:") || !strings.Contains(helpOut, "dex pie") {
			t.Fatalf("expected usage text in stdout for %v, got:\n%s", args, helpOut)
		}
	}

	_, errOut, unknownErr := captureOutput(t, func() error {
		return run([]string{"unknown-cmd"})
	})
	if unknownErr == nil || !strings.Contains(unknownErr.Error(), "Unknown command: unknown-cmd") {
		t.Fatalf("expected 'Unknown command: unknown-cmd' error, got %v", unknownErr)
	}
	if !strings.Contains(errOut, "Usage:") {
		t.Fatalf("expected usage text on stderr for unknown command, got:\n%s", errOut)
	}
}

func TestCmdDB_PassthroughAndValidation(t *testing.T) {
	tmpBin := t.TempDir()
	logFile := filepath.Join(tmpBin, "bun.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\npwd > \"" + logFile + "\"\nprintf '%s\\n' \"$@\" >> \"" + logFile + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatalf("failed to create fake bun: %v", err)
	}

	origPath := os.Getenv("PATH")
	t.Setenv("PATH", tmpBin+string(os.PathListSeparator)+origPath)
	t.Setenv("DEX_HOME", t.TempDir())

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

	wantArgs := []string{"x", "drizzle-kit", "generate", "--name=init", "--custom", "--config", "drizzle.config.ts"}
	if !reflect.DeepEqual(lines[1:], wantArgs) {
		t.Fatalf("bun args = %v, want %v", lines[1:], wantArgs)
	}

	if err := run([]string{"db"}); err == nil {
		t.Fatalf("expected `dex db` without subcommand to return error")
	}
	if err := run([]string{"db", "drop"}); err == nil {
		t.Fatalf("expected `dex db drop` to return error")
	}
	_ = os.Remove(logFile)
	dbHelpOut, _, dbHelpErr := captureOutput(t, func() error {
		return run([]string{"db", "--help"})
	})
	if dbHelpErr != nil {
		t.Fatalf("expected `dex db --help` to return nil, got %v", dbHelpErr)
	}
	if !strings.Contains(dbHelpOut, "Usage: dex db") {
		t.Fatalf("expected `dex db --help` stdout to contain 'Usage: dex db', got:\n%s", dbHelpOut)
	}
	if _, statErr := os.Stat(logFile); !os.IsNotExist(statErr) {
		t.Fatalf("expected `dex db --help` NOT to invoke bunx, but %s exists", logFile)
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
	if !reflect.DeepEqual(lines[1:], []string{"x", "drizzle-kit", "generate", "--help"}) {
		t.Fatalf("expected x drizzle-kit generate --help passthrough, got %v", lines[1:])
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
	if !reflect.DeepEqual(lines[1:], []string{"x", "drizzle-kit", "push", "--force"}) {
		t.Fatalf("expected x drizzle-kit push --force passthrough, got %v", lines[1:])
	}
}

func TestPiePositionalSpecDispatch(t *testing.T) {
	projectDir := t.TempDir()
	coreDir := filepath.Join(projectDir, "config", "core")
	if err := os.MkdirAll(coreDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreDir, "index.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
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
	apiBytes, err := os.ReadFile(defaultOut)
	if err != nil {
		t.Fatalf("expected generated API at %s, got %v", defaultOut, err)
	}
	apiCode := string(apiBytes)
	if !strings.Contains(apiCode, `prefix: "/api"`) || !strings.Contains(apiCode, "ping: {") || !strings.Contains(apiCode, "get:") {
		t.Fatalf("expected generated api.ts to contain /api/ping GET route, got:\n%s", apiCode)
	}
}

func TestLegacyDexConfigRejected(t *testing.T) {
	legacyDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(legacyDir, "dex.config.ts"), []byte("export default { mode: 'spa' }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	origWd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(legacyDir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	for _, argv := range [][]string{{"build"}, {"start"}, {"pie", "openapi.json"}} {
		err := run(argv)
		if err == nil || !strings.Contains(err.Error(), "missing config/core/index.*") {
			t.Fatalf("run(%v) expected missing config/core/index.* error, got %v", argv, err)
		}
	}
}
