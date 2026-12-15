package runner

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestIsValidDeployProvider(t *testing.T) {
	for _, provider := range []string{"vercel", "netlify", "cloudflare", "railway", "render", "docker"} {
		if !IsValidDeployProvider(provider) {
			t.Errorf("expected IsValidDeployProvider(%q) = true", provider)
		}
	}

	for _, invalid := range []string{"", "heroku", "aws", "VERCEL", "fly"} {
		if IsValidDeployProvider(invalid) {
			t.Errorf("expected IsValidDeployProvider(%q) = false", invalid)
		}
	}
}

func TestDeployCommandHint(t *testing.T) {
	cases := []struct {
		provider string
		prod     bool
		want     string
	}{
		{provider: "vercel", prod: false, want: "vercel deploy --prebuilt"},
		{provider: "vercel", prod: true, want: "vercel deploy --prebuilt --prod"},
		{provider: "netlify", prod: false, want: "netlify deploy --dir=build"},
		{provider: "netlify", prod: true, want: "netlify deploy --prod --dir=build"},
		{provider: "cloudflare", prod: false, want: "wrangler deploy"},
		{provider: "cloudflare", prod: true, want: "wrangler deploy"},
		{provider: "railway", prod: false, want: "railway up"},
		{provider: "railway", prod: true, want: "railway up"},
		{provider: "render", prod: false, want: "render blueprint apply"},
		{provider: "render", prod: true, want: "render blueprint apply"},
		{provider: "docker", prod: false, want: "docker compose up --build -d"},
		{provider: "docker", prod: true, want: "docker compose up --build -d"},
		{provider: "unknown", prod: false, want: ""},
	}

	for _, tc := range cases {
		got := deployCommandHintForOutDir(tc.provider, tc.prod, "build")
		if got != tc.want {
			t.Errorf("deployCommandHintForOutDir(%q, %v, %q) = %q, want %q", tc.provider, tc.prod, "build", got, tc.want)
		}
	}
}

func TestCmdDeploy_RejectsUnsupportedProvider(t *testing.T) {
	err := CmdDeploy(t.TempDir(), "heroku", false, false)
	if err == nil {
		t.Fatal("expected error for unsupported provider")
	}
	if !strings.Contains(err.Error(), "unsupported deploy provider") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func evalDir(dir string) string {
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		return resolved
	}
	return dir
}

func assertDeployBunLog(t *testing.T, bunLog, wantProjectDir, wantProvider string) {
	t.Helper()
	raw, err := os.ReadFile(bunLog)
	if err != nil {
		t.Fatalf("expected bun log %s to exist: %v", bunLog, err)
	}
	lines := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	if len(lines) < 3 {
		t.Fatalf("expected CWD, PROVIDER, ARGS in bun log, got %q", string(raw))
	}
	gotCwd := strings.TrimPrefix(lines[0], "CWD=")
	if evalDir(gotCwd) != evalDir(wantProjectDir) {
		t.Fatalf("bun cwd = %q, want %q", gotCwd, wantProjectDir)
	}
	gotProvider := strings.TrimPrefix(lines[1], "PROVIDER=")
	if gotProvider != wantProvider {
		t.Fatalf("bun DEX_DEPLOY_PROVIDER = %q, want %q", gotProvider, wantProvider)
	}
	gotArgs := strings.TrimPrefix(lines[2], "ARGS=")
	if !strings.Contains(gotArgs, "dexPrepareProvider") {
		t.Fatalf("expected bun args to invoke dexPrepareProvider, got %q", gotArgs)
	}
	if !strings.Contains(gotArgs, "silentWarnings: true") {
		t.Fatalf("expected bun args to pass silentWarnings: true, got %q", gotArgs)
	}
	if !strings.Contains(gotArgs, "Array.isArray(res.warnings) && res.warnings.length > 0") {
		t.Fatalf("expected bun args to check and print res.warnings, got %q", gotArgs)
	}
}

func TestCmdDeploy_AllProvidersDryRunMissingCLIAndExec(t *testing.T) {
	tmpBin := t.TempDir()
	bunLog := filepath.Join(tmpBin, "bun-env.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	bunScript := "#!/bin/sh\nprintf 'CWD=%s\\nPROVIDER=%s\\nARGS=%s\\n' \"$(pwd)\" \"$DEX_DEPLOY_PROVIDER\" \"$*\" > \"" + bunLog + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(bunScript), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	projectDir := t.TempDir()

	cases := []struct {
		provider string
		bin      string
		prod     bool
		wantArgs string
		wantHint string
	}{
		{provider: "vercel", bin: "vercel", prod: false, wantArgs: "deploy --prebuilt", wantHint: "vercel deploy --prebuilt"},
		{provider: "vercel", bin: "vercel", prod: true, wantArgs: "deploy --prebuilt --prod", wantHint: "vercel deploy --prebuilt --prod"},
		{provider: "netlify", bin: "netlify", prod: false, wantArgs: "deploy --dir=build", wantHint: "netlify deploy --dir=build"},
		{provider: "netlify", bin: "netlify", prod: true, wantArgs: "deploy --prod --dir=build", wantHint: "netlify deploy --prod --dir=build"},
		{provider: "cloudflare", bin: "wrangler", prod: false, wantArgs: "deploy", wantHint: "wrangler deploy"},
		{provider: "railway", bin: "railway", prod: false, wantArgs: "up", wantHint: "railway up"},
		{provider: "render", bin: "render", prod: false, wantArgs: "blueprint apply", wantHint: "render blueprint apply"},
		{provider: "docker", bin: "docker", prod: false, wantArgs: "compose up --build -d", wantHint: "docker compose up --build -d"},
	}

	// 1. Missing provider CLI fails with non-zero error unless --dry-run
	for _, tc := range cases {
		_ = os.Remove(bunLog)
		var dryOut bytes.Buffer
		if err := cmdDeploy(&dryOut, projectDir, tc.provider, true, tc.prod); err != nil {
			t.Fatalf("dry-run for %s (prod=%v) failed: %v", tc.provider, tc.prod, err)
		}
		assertDeployBunLog(t, bunLog, projectDir, tc.provider)
		if !strings.Contains(dryOut.String(), "Prepared "+tc.provider+" deployment config") ||
			!strings.Contains(dryOut.String(), tc.wantHint) {
			t.Fatalf("unexpected dry-run output for %s: %q", tc.provider, dryOut.String())
		}

		_ = os.Remove(bunLog)
		var missingOut bytes.Buffer
		err := cmdDeploy(&missingOut, projectDir, tc.provider, false, tc.prod)
		if err == nil || !strings.Contains(err.Error(), "not found in PATH") {
			t.Fatalf("expected missing CLI error for %s, got %v", tc.provider, err)
		}
		assertDeployBunLog(t, bunLog, projectDir, tc.provider)
	}

	// 2. When provider CLIs exist in PATH, invoke them with exact args and cwd == projectDir
	for _, tc := range cases {
		cliLog := filepath.Join(tmpBin, tc.bin+".log")
		_ = os.Remove(cliLog)
		_ = os.Remove(bunLog)
		fakeCLI := filepath.Join(tmpBin, tc.bin)
		if err := os.WriteFile(fakeCLI, []byte("#!/bin/sh\nprintf '%s\\n%s\\n' \"$(pwd)\" \"$*\" > \""+cliLog+"\"\n"), 0o755); err != nil {
			t.Fatal(err)
		}

		var out bytes.Buffer
		if err := cmdDeploy(&out, projectDir, tc.provider, false, tc.prod); err != nil {
			t.Fatalf("cmdDeploy(%s, prod=%v) failed: %v", tc.provider, tc.prod, err)
		}
		assertDeployBunLog(t, bunLog, projectDir, tc.provider)

		loggedRaw, err := os.ReadFile(cliLog)
		if err != nil {
			t.Fatalf("expected %s CLI to be invoked for %s: %v", tc.bin, tc.provider, err)
		}
		lines := strings.Split(strings.TrimSuffix(string(loggedRaw), "\n"), "\n")
		if len(lines) != 2 {
			t.Fatalf("%s log = %q, want 2 lines (cwd + args)", tc.bin, string(loggedRaw))
		}
		if evalDir(lines[0]) != evalDir(projectDir) {
			t.Fatalf("%s cwd = %q, want %q", tc.bin, lines[0], projectDir)
		}
		if strings.TrimSpace(lines[1]) != tc.wantArgs {
			t.Fatalf("%s args = %q, want %q", tc.bin, strings.TrimSpace(lines[1]), tc.wantArgs)
		}
	}
}

func TestCmdDeploy_VercelDryRunAndRealCli(t *testing.T) {
	tmpBin := t.TempDir()
	bunLog := filepath.Join(tmpBin, "bun.log")
	vercelLog := filepath.Join(tmpBin, "vercel.log")

	fakeBun := filepath.Join(tmpBin, "bun")
	if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nprintf 'CWD=%s\\nPROVIDER=%s\\nARGS=%s\\n' \"$(pwd)\" \"$DEX_DEPLOY_PROVIDER\" \"$*\" > \""+bunLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeVercel := filepath.Join(tmpBin, "vercel")
	if err := os.WriteFile(fakeVercel, []byte("#!/bin/sh\nprintf '%s\\n%s\\n' \"$(pwd)\" \"$*\" > \""+vercelLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	projectDir := t.TempDir()

	// Dry-run must NOT invoke vercel CLI and must print honest status with --prod hint.
	var dryOut bytes.Buffer
	if err := cmdDeploy(&dryOut, projectDir, "vercel", true, true); err != nil {
		t.Fatalf("cmdDeploy vercel dry-run failed: %v", err)
	}
	assertDeployBunLog(t, bunLog, projectDir, "vercel")
	if _, err := os.Stat(vercelLog); !os.IsNotExist(err) {
		t.Fatalf("expected vercel CLI not to be invoked on --dry-run")
	}
	if !strings.Contains(dryOut.String(), "Prepared vercel deployment config") ||
		!strings.Contains(dryOut.String(), "vercel deploy --prebuilt --prod") {
		t.Fatalf("unexpected dry-run output: %q", dryOut.String())
	}

	// Non-dry-run with vercel CLI installed MUST invoke vercel deploy --prebuilt --prod in projectDir.
	_ = os.Remove(bunLog)
	var realOut bytes.Buffer
	if err := cmdDeploy(&realOut, projectDir, "vercel", false, true); err != nil {
		t.Fatalf("cmdDeploy vercel real failed: %v", err)
	}
	assertDeployBunLog(t, bunLog, projectDir, "vercel")
	vercelRaw, err := os.ReadFile(vercelLog)
	if err != nil {
		t.Fatalf("expected vercel CLI to be invoked: %v", err)
	}
	vercelLines := strings.Split(strings.TrimSuffix(string(vercelRaw), "\n"), "\n")
	if len(vercelLines) != 2 {
		t.Fatalf("vercel log = %q, want 2 lines (cwd + args)", string(vercelRaw))
	}
	if evalDir(vercelLines[0]) != evalDir(projectDir) {
		t.Fatalf("vercel cwd = %q, want %q", vercelLines[0], projectDir)
	}
	if strings.TrimSpace(vercelLines[1]) != "deploy --prebuilt --prod" {
		t.Fatalf("expected vercel args 'deploy --prebuilt --prod', got %q", vercelLines[1])
	}
}

func TestCmdDeploy_BunFailureAbortsBeforeVercel(t *testing.T) {
	tmpBin := t.TempDir()
	vercelLog := filepath.Join(tmpBin, "vercel.log")

	fakeBun := filepath.Join(tmpBin, "bun")
	if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeVercel := filepath.Join(tmpBin, "vercel")
	if err := os.WriteFile(fakeVercel, []byte("#!/bin/sh\nprintf '%s\\n' \"$*\" > \""+vercelLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	if err := CmdDeploy(t.TempDir(), "vercel", false, false); err == nil {
		t.Fatalf("expected CmdDeploy to return error when bun fails")
	}
	if _, err := os.Stat(vercelLog); !os.IsNotExist(err) {
		t.Fatalf("expected vercel CLI NOT to be invoked after bun failure, stat err=%v", err)
	}
}

func TestCmdDeploy_NetlifyRespectsCustomOutDir(t *testing.T) {
	tmpBin := t.TempDir()
	bunLog := filepath.Join(tmpBin, "bun.log")
	netlifyLog := filepath.Join(tmpBin, "netlify.log")

	fakeBun := filepath.Join(tmpBin, "bun")
	if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nprintf 'CWD=%s\\nPROVIDER=%s\\nARGS=%s\\n' \"$(pwd)\" \"$DEX_DEPLOY_PROVIDER\" \"$*\" > \""+bunLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeNetlify := filepath.Join(tmpBin, "netlify")
	if err := os.WriteFile(fakeNetlify, []byte("#!/bin/sh\nprintf '%s\\n%s\\n' \"$(pwd)\" \"$*\" > \""+netlifyLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)

	t.Run("config/core/build.ts custom outDir", func(t *testing.T) {
		projectDir := t.TempDir()
		coreDir := filepath.Join(projectDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "index.ts"), []byte("import build from './build'\nexport default { ...build, build }\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "build.ts"), []byte("export default {\n  mode: 'spa',\n  outDir: 'dist',\n}\n"), 0o644); err != nil {
			t.Fatal(err)
		}

		_ = os.Remove(bunLog)
		_ = os.Remove(netlifyLog)
		var dryOut bytes.Buffer
		if err := cmdDeploy(&dryOut, projectDir, "netlify", true, false); err != nil {
			t.Fatalf("cmdDeploy netlify dry-run failed: %v", err)
		}
		assertDeployBunLog(t, bunLog, projectDir, "netlify")
		if !strings.Contains(dryOut.String(), "netlify deploy --dir=dist") {
			t.Fatalf("expected dry-run hint to contain 'netlify deploy --dir=dist', got %q", dryOut.String())
		}
		if _, err := os.Stat(netlifyLog); !os.IsNotExist(err) {
			t.Fatalf("expected netlify CLI not to be invoked on --dry-run")
		}

		_ = os.Remove(bunLog)
		_ = os.Remove(netlifyLog)
		var prodOut bytes.Buffer
		if err := cmdDeploy(&prodOut, projectDir, "netlify", false, true); err != nil {
			t.Fatalf("cmdDeploy netlify prod failed: %v", err)
		}
		assertDeployBunLog(t, bunLog, projectDir, "netlify")
		raw, err := os.ReadFile(netlifyLog)
		if err != nil {
			t.Fatalf("expected netlify CLI to be invoked: %v", err)
		}
		lines := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
		if len(lines) != 2 || strings.TrimSpace(lines[1]) != "deploy --prod --dir=dist" {
			t.Fatalf("unexpected netlify invocation: %q", string(raw))
		}
	})

	t.Run("config/core/index.json custom outDir", func(t *testing.T) {
		projectDir := t.TempDir()
		coreDir := filepath.Join(projectDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "index.json"), []byte(`{"outDir":"custom/out"}`), 0o644); err != nil {
			t.Fatal(err)
		}

		_ = os.Remove(bunLog)
		var dryOut bytes.Buffer
		if err := cmdDeploy(&dryOut, projectDir, "netlify", true, false); err != nil {
			t.Fatalf("cmdDeploy netlify dry-run failed: %v", err)
		}
		assertDeployBunLog(t, bunLog, projectDir, "netlify")
		if !strings.Contains(dryOut.String(), "netlify deploy --dir=custom/out") {
			t.Fatalf("expected dry-run hint to contain 'netlify deploy --dir=custom/out', got %q", dryOut.String())
		}
	})

	t.Run("normalizes ./dist outDir", func(t *testing.T) {
		projectDir := t.TempDir()
		coreDir := filepath.Join(projectDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "index.json"), []byte(`{"outDir":"./dist"}`), 0o644); err != nil {
			t.Fatal(err)
		}

		_ = os.Remove(bunLog)
		var dryOut bytes.Buffer
		if err := cmdDeploy(&dryOut, projectDir, "netlify", true, false); err != nil {
			t.Fatalf("cmdDeploy netlify dry-run failed: %v", err)
		}
		assertDeployBunLog(t, bunLog, projectDir, "netlify")
		if !strings.Contains(dryOut.String(), "netlify deploy --dir=dist") {
			t.Fatalf("expected dry-run hint to contain 'netlify deploy --dir=dist', got %q", dryOut.String())
		}
	})

	t.Run("nested build.outDir in config/core/index.json", func(t *testing.T) {
		projectDir := t.TempDir()
		coreDir := filepath.Join(projectDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "index.json"), []byte(`{"build":{"outDir":"dist"}}`), 0o644); err != nil {
			t.Fatal(err)
		}

		_ = os.Remove(bunLog)
		var dryOut bytes.Buffer
		if err := cmdDeploy(&dryOut, projectDir, "netlify", true, false); err != nil {
			t.Fatalf("cmdDeploy netlify dry-run failed: %v", err)
		}
		assertDeployBunLog(t, bunLog, projectDir, "netlify")
		if !strings.Contains(dryOut.String(), "netlify deploy --dir=dist") {
			t.Fatalf("expected dry-run hint to contain 'netlify deploy --dir=dist', got %q", dryOut.String())
		}
	})

	t.Run("rejects unsafe outDir values before invoking bun", func(t *testing.T) {
		badOutDirs := []string{
			`../escape`,
			`/etc/passwd`,
			`a\\b`,
			`.`,
			`./`,
			`a\u0000b`,
			`a/../b`,
		}
		for _, outDirJSON := range badOutDirs {
			projectDir := t.TempDir()
			coreDir := filepath.Join(projectDir, "config", "core")
			if err := os.MkdirAll(coreDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(coreDir, "index.json"), []byte(`{"outDir":"`+outDirJSON+`"}`), 0o644); err != nil {
				t.Fatal(err)
			}

			_ = os.Remove(bunLog)
			var dryOut bytes.Buffer
			err := cmdDeploy(&dryOut, projectDir, "netlify", true, false)
			if err == nil || !strings.Contains(err.Error(), "unsafe path") {
				t.Fatalf("outDir=%q: expected unsafe path error, got %v", outDirJSON, err)
			}
			if _, statErr := os.Stat(bunLog); !os.IsNotExist(statErr) {
				t.Fatalf("outDir=%q: expected bun NOT to be invoked when outDir is unsafe, stat err=%v", outDirJSON, statErr)
			}
		}
	})

	t.Run("rejects symlinked outDir before invoking bun", func(t *testing.T) {
		projectDir := t.TempDir()
		outsideDir := t.TempDir()
		if err := os.Symlink(outsideDir, filepath.Join(projectDir, "dist")); err != nil {
			if runtime.GOOS == "windows" {
				t.Skipf("symlink creation unavailable on windows: %v", err)
			}
			t.Fatal(err)
		}
		coreDir := filepath.Join(projectDir, "config", "core")
		if err := os.MkdirAll(coreDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(coreDir, "index.json"), []byte(`{"outDir":"dist"}`), 0o644); err != nil {
			t.Fatal(err)
		}

		_ = os.Remove(bunLog)
		var dryOut bytes.Buffer
		err := cmdDeploy(&dryOut, projectDir, "netlify", true, false)
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error, got %v", err)
		}
		if _, statErr := os.Stat(bunLog); !os.IsNotExist(statErr) {
			t.Fatalf("expected bun NOT to be invoked when outDir is a symlink, stat err=%v", statErr)
		}
	})
}
