package runner

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func envLookup(env []string, key string) (string, bool) {
	prefix := key + "="
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return strings.TrimPrefix(entry, prefix), true
		}
	}
	return "", false
}

func TestResolveBunCmd(t *testing.T) {
	t.Run("prefers $DEX_HOME/runtime/bun/bin/bun over PATH and $HOME/.bun/bin", func(t *testing.T) {
		dexHome := t.TempDir()
		dexBunDir := filepath.Join(dexHome, "runtime", "bun", "bin")
		if err := os.MkdirAll(dexBunDir, 0o755); err != nil {
			t.Fatalf("failed to mkdir dex bun dir: %v", err)
		}
		dexBun := filepath.Join(dexBunDir, platformExeName("bun"))
		if err := os.WriteFile(dexBun, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create isolated bun: %v", err)
		}

		tmpPathBin := t.TempDir()
		if err := os.WriteFile(filepath.Join(tmpPathBin, platformExeName("bun")), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create PATH bun: %v", err)
		}

		tmpHome := t.TempDir()
		homeBunDir := filepath.Join(tmpHome, ".bun", "bin")
		if err := os.MkdirAll(homeBunDir, 0o755); err != nil {
			t.Fatalf("failed to mkdir .bun/bin: %v", err)
		}
		if err := os.WriteFile(filepath.Join(homeBunDir, platformExeName("bun")), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create home bun: %v", err)
		}

		t.Setenv("DEX_HOME", dexHome)
		t.Setenv("HOME", tmpHome)
		t.Setenv("PATH", tmpPathBin)
		cmd, env := ResolveBunCmd()
		if cmd != dexBun {
			t.Fatalf("expected isolated bun %q, got %q", dexBun, cmd)
		}
		pathVal, ok := envLookup(env, "PATH")
		if !ok || !strings.HasPrefix(pathVal, dexBunDir) {
			t.Fatalf("expected returned env PATH to prepend %q, got %q", dexBunDir, pathVal)
		}
	})

	t.Run("finds bun in PATH when isolated runtime absent", func(t *testing.T) {
		tmpBin := t.TempDir()
		fakeBun := filepath.Join(tmpBin, platformExeName("bun"))
		if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create fake bun: %v", err)
		}

		t.Setenv("DEX_HOME", t.TempDir())
		t.Setenv("PATH", tmpBin)
		cmd, env := ResolveBunCmd()
		if cmd != fakeBun {
			t.Fatalf("expected %q, got %q", fakeBun, cmd)
		}
		if len(env) == 0 {
			t.Fatalf("expected non-empty env")
		}
	})

	t.Run("falls back to $HOME/.bun/bin/bun", func(t *testing.T) {
		tmpHome := t.TempDir()
		bunDir := filepath.Join(tmpHome, ".bun", "bin")
		if err := os.MkdirAll(bunDir, 0o755); err != nil {
			t.Fatalf("failed to mkdir .bun/bin: %v", err)
		}
		fakeBun := filepath.Join(bunDir, platformExeName("bun"))
		if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create fake bun: %v", err)
		}

		t.Setenv("DEX_HOME", t.TempDir())
		t.Setenv("HOME", tmpHome)
		t.Setenv("PATH", "/nonexistent-dir")
		cmd, env := ResolveBunCmd()
		if cmd != fakeBun {
			t.Fatalf("expected %q, got %q", fakeBun, cmd)
		}

		pathVal, ok := envLookup(env, "PATH")
		if !ok || !strings.Contains(pathVal, bunDir) {
			t.Fatalf("expected returned env PATH to include %q, got %q", bunDir, pathVal)
		}
	})

	t.Run("injects DO_NOT_TRACK=1 by default and respects explicit DO_NOT_TRACK=0", func(t *testing.T) {
		t.Setenv("DEX_HOME", t.TempDir())
		t.Setenv("PATH", "/nonexistent-dir")
		t.Setenv("DO_NOT_TRACK", "")

		_, env := ResolveBunCmd()
		val, ok := envLookup(env, "DO_NOT_TRACK")
		if !ok || val != "1" {
			t.Fatalf("expected default DO_NOT_TRACK=1, got ok=%v val=%q", ok, val)
		}

		t.Setenv("DO_NOT_TRACK", "0")
		_, envExplicit := ResolveBunCmd()
		valExplicit, okExplicit := envLookup(envExplicit, "DO_NOT_TRACK")
		if !okExplicit || valExplicit != "0" {
			t.Fatalf("expected explicit DO_NOT_TRACK=0 to be preserved, got ok=%v val=%q", okExplicit, valExplicit)
		}
	})
}

func TestRunCommand_DoNotTrack(t *testing.T) {
	tmpBin := t.TempDir()
	envLog := filepath.Join(tmpBin, "dnt.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\nprintf 'DO_NOT_TRACK=%s\\n' \"$DO_NOT_TRACK\" > \"" + envLog + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	t.Setenv("DO_NOT_TRACK", "")

	if err := RunCommand("bun", []string{"--version"}, t.TempDir(), nil); err != nil {
		t.Fatalf("RunCommand failed: %v", err)
	}
	out, err := os.ReadFile(envLog)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(out)) != "DO_NOT_TRACK=1" {
		t.Fatalf("expected child process DO_NOT_TRACK=1, got %q", string(out))
	}

	t.Setenv("DO_NOT_TRACK", "0")
	if err := RunCommand("bun", []string{"--version"}, t.TempDir(), nil); err != nil {
		t.Fatalf("RunCommand with DO_NOT_TRACK=0 failed: %v", err)
	}
	out, err = os.ReadFile(envLog)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(out)) != "DO_NOT_TRACK=0" {
		t.Fatalf("expected child process DO_NOT_TRACK=0, got %q", string(out))
	}
}

func TestCmdBuildAndStart_DexCore(t *testing.T) {
	tmpBin := t.TempDir()
	logFile := filepath.Join(tmpBin, "bun-args.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\npwd > \"" + logFile + "\"\nprintf '%s\\n' \"$@\" >> \"" + logFile + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)

	projectDir := t.TempDir()
	coreSrcDir := filepath.Join(projectDir, "packages", "core", "src")
	if err := os.MkdirAll(coreSrcDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreSrcDir, "build.ts"), []byte("export async function runBuild() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreSrcDir, "dev.ts"), []byte("export async function runDev() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	assertInvocation := func(wantArgs []string) {
		t.Helper()
		raw, err := os.ReadFile(logFile)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
		if len(lines) < 2 {
			t.Fatalf("expected cwd + args in log, got %q", string(raw))
		}
		if evalDir(lines[0]) != evalDir(projectDir) {
			t.Fatalf("bun cwd = %q, want %q", lines[0], projectDir)
		}
		if !reflect.DeepEqual(lines[1:], wantArgs) {
			t.Fatalf("bun argv = %v, want %v", lines[1:], wantArgs)
		}
	}

	if err := CmdBuild(projectDir); err != nil {
		t.Fatalf("CmdBuild failed: %v", err)
	}
	assertInvocation([]string{"-e", "import { runBuild } from '@dex/core/build'; await runBuild()"})

	_ = os.Remove(logFile)
	if err := CmdStartWithOptions(projectDir, StartOptions{Prod: false, ConfiguredPort: 7990}); err != nil {
		t.Fatalf("CmdStartWithOptions failed: %v", err)
	}
	assertInvocation([]string{"-e", "import { runDev } from '@dex/core/dev'; await runDev()"})
}

func TestCmdStartWithOptions_NoWatchAndCustomOutDir(t *testing.T) {
	tmpBin := t.TempDir()
	envLog := filepath.Join(tmpBin, "env.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\nprintf 'DEX_NO_WATCH=%s\\nPORT=%s\\n' \"$DEX_NO_WATCH\" \"$PORT\" > \"" + envLog + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	t.Setenv("PORT", "")

	projectDir := t.TempDir()
	coreSrcDir := filepath.Join(projectDir, "packages", "core", "src")
	if err := os.MkdirAll(coreSrcDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreSrcDir, "dev.ts"), []byte("export async function runDev() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := CmdStartWithOptions(projectDir, StartOptions{
		Prod:           false,
		ConfiguredPort: 8123,
		NoWatch:        true,
	}); err != nil {
		t.Fatalf("CmdStartWithOptions dev failed: %v", err)
	}
	out, err := os.ReadFile(envLog)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "DEX_NO_WATCH=1") || !strings.Contains(string(out), "PORT=8123") {
		t.Fatalf("expected DEX_NO_WATCH=1 and PORT=8123, got %q", string(out))
	}

	// Production mode with custom outDir
	distDir := filepath.Join(projectDir, "dist")
	if err := os.MkdirAll(distDir, 0o755); err != nil {
		t.Fatal(err)
	}
	prodLog := filepath.Join(tmpBin, "prod.log")
	fakeSrv := filepath.Join(distDir, "server")
	if err := os.WriteFile(fakeSrv, []byte("#!/bin/sh\nprintf 'NODE_ENV=%s\\n' \"$NODE_ENV\" > \""+prodLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := CmdStartWithOptions(projectDir, StartOptions{
		Prod:        true,
		BuildOutDir: "dist",
	}); err != nil {
		t.Fatalf("CmdStartWithOptions prod failed: %v", err)
	}
	prodOut, err := os.ReadFile(prodLog)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(prodOut), "NODE_ENV=production") {
		t.Fatalf("expected NODE_ENV=production from custom dist/server, got %q", string(prodOut))
	}
}

func TestCmdStartWithOptions_RejectsEscapingOutDir(t *testing.T) {
	projectDir := t.TempDir()
	for _, bad := range []string{"../evil", "../../usr/bin", "a/../../escape", "/etc", `a\b`, ".", "./", "C:dist"} {
		err := CmdStartWithOptions(projectDir, StartOptions{
			Prod:        true,
			BuildOutDir: bad,
		})
		if err == nil || !strings.Contains(err.Error(), "unsafe path") {
			t.Fatalf("expected unsafe path error for BuildOutDir=%q, got %v", bad, err)
		}
	}
}

func TestCmdStartWithOptions_NormalizesDotSlashOutDir(t *testing.T) {
	tmpBin := t.TempDir()
	prodLog := filepath.Join(tmpBin, "prod.log")
	projectDir := t.TempDir()
	distDir := filepath.Join(projectDir, "dist")
	if err := os.MkdirAll(distDir, 0o755); err != nil {
		t.Fatal(err)
	}
	fakeSrv := filepath.Join(distDir, "server")
	if err := os.WriteFile(fakeSrv, []byte("#!/bin/sh\nprintf 'NODE_ENV=%s\\n' \"$NODE_ENV\" > \""+prodLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)

	if err := CmdStartWithOptions(projectDir, StartOptions{
		Prod:        true,
		BuildOutDir: "./dist",
	}); err != nil {
		t.Fatalf("CmdStartWithOptions with ./dist failed: %v", err)
	}
	prodOut, err := os.ReadFile(prodLog)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(prodOut), "NODE_ENV=production") {
		t.Fatalf("expected NODE_ENV=production from ./dist/server, got %q", string(prodOut))
	}
}

func TestMergeEnv_CaseInsensitiveOnWindows(t *testing.T) {
	base := []string{"PATH=C:\\bin", "node_env=development", "KEEP=1"}
	extra := map[string]string{"NODE_ENV": "production", "PORT": "3000"}

	winEnv := mergeEnvWithFold(base, extra, true)
	nodeEnvCount := 0
	var nodeEnvVal string
	for _, entry := range winEnv {
		k, v, ok := strings.Cut(entry, "=")
		if ok && strings.EqualFold(k, "NODE_ENV") {
			nodeEnvCount++
			nodeEnvVal = v
		}
	}
	if nodeEnvCount != 1 || nodeEnvVal != "production" {
		t.Fatalf("expected single NODE_ENV=production on windows, got count=%d val=%q env=%v", nodeEnvCount, nodeEnvVal, winEnv)
	}
	if port, ok := envLookup(winEnv, "PORT"); !ok || port != "3000" {
		t.Fatalf("expected PORT=3000 in merged env, got %v", winEnv)
	}
	if keep, ok := envLookup(winEnv, "KEEP"); !ok || keep != "1" {
		t.Fatalf("expected KEEP=1 preserved in merged env, got %v", winEnv)
	}

	unixEnv := mergeEnvWithFold(base, extra, false)
	if v, ok := envLookup(unixEnv, "node_env"); !ok || v != "development" {
		t.Fatalf("expected case-sensitive unix merge to preserve node_env=development, got %v", unixEnv)
	}
	if v, ok := envLookup(unixEnv, "NODE_ENV"); !ok || v != "production" {
		t.Fatalf("expected case-sensitive unix merge to add NODE_ENV=production, got %v", unixEnv)
	}
}

func TestCmdStartWithOptions_RejectsSymlinkOutDirAndProdSkipsNoWatch(t *testing.T) {
	tmpBin := t.TempDir()
	envLog := filepath.Join(tmpBin, "prod-env.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\nprintf 'DEX_NO_WATCH=%s\\nNODE_ENV=%s\\n' \"$DEX_NO_WATCH\" \"$NODE_ENV\" > \"" + envLog + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	t.Setenv("DEX_NO_WATCH", "")

	projectDir := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(projectDir, "symbuild")); err == nil {
		err := CmdStartWithOptions(projectDir, StartOptions{
			Prod:        true,
			BuildOutDir: "symbuild",
		})
		if err == nil || !strings.Contains(err.Error(), "symlink") {
			t.Fatalf("expected symlink error for BuildOutDir=symbuild, got %v", err)
		}
	}

	if err := CmdStartWithOptions(projectDir, StartOptions{
		Prod:    true,
		NoWatch: true,
	}); err != nil {
		t.Fatalf("CmdStartWithOptions prod failed: %v", err)
	}
	out, err := os.ReadFile(envLog)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "DEX_NO_WATCH=1") || !strings.Contains(string(out), "NODE_ENV=production") {
		t.Fatalf("expected prod mode NOT to inject DEX_NO_WATCH=1, got %q", string(out))
	}
}

func TestCmdBuildAndStart_FallbackAndPortEnv(t *testing.T) {
	tmpBin := t.TempDir()
	logFile := filepath.Join(tmpBin, "bun-fallback.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\nprintf 'ARGS=%s\\nPORT=%s\\nNODE_ENV=%s\\n' \"$*\" \"$PORT\" \"$NODE_ENV\" > \"" + logFile + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)
	t.Setenv("PORT", "9090")

	projectDir := t.TempDir()

	if err := CmdBuild(projectDir); err != nil {
		t.Fatalf("CmdBuild fallback failed: %v", err)
	}
	out, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "ARGS=run build") {
		t.Fatalf("expected fallback `bun run build`, got %q", string(out))
	}

	if err := CmdStartWithOptions(projectDir, StartOptions{Prod: false, ConfiguredPort: 8123}); err != nil {
		t.Fatalf("CmdStartWithOptions dev fallback failed: %v", err)
	}
	out, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "ARGS=run dev") || !strings.Contains(string(out), "PORT=9090") {
		t.Fatalf("expected fallback `bun run dev` with preserved PORT=9090, got %q", string(out))
	}

	if err := CmdStartWithOptions(projectDir, StartOptions{Prod: true, ConfiguredPort: 8123}); err != nil {
		t.Fatalf("CmdStartWithOptions prod fallback failed: %v", err)
	}
	out, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "ARGS=run start") ||
		!strings.Contains(string(out), "PORT=9090") ||
		!strings.Contains(string(out), "NODE_ENV=production") {
		t.Fatalf("expected fallback `bun run start` with preserved PORT=9090 and NODE_ENV=production, got %q", string(out))
	}
}

func TestCmdBuildAndStart_IgnoresLegacyBootstrap(t *testing.T) {
	tmpBin := t.TempDir()
	logFile := filepath.Join(tmpBin, "bun.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nprintf '%s\\n' \"$*\" > \""+logFile+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEX_HOME", t.TempDir())
	t.Setenv("PATH", tmpBin)

	projectDir := t.TempDir()
	bootstrapDir := filepath.Join(projectDir, "core", "bootstrap")
	if err := os.MkdirAll(bootstrapDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"build.ts", "dev.ts", "scripts.ts"} {
		if err := os.WriteFile(filepath.Join(bootstrapDir, f), []byte("// legacy\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	if err := CmdBuild(projectDir); err != nil {
		t.Fatalf("CmdBuild failed: %v", err)
	}
	out, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(out)) != "run build" {
		t.Fatalf("expected legacy core/bootstrap to be ignored and fall back to `run build`, got %q", string(out))
	}

	if err := CmdStartWithOptions(projectDir, StartOptions{Prod: false}); err != nil {
		t.Fatalf("CmdStartWithOptions failed: %v", err)
	}
	out, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(out)) != "run dev" {
		t.Fatalf("expected legacy core/bootstrap to be ignored and fall back to `run dev`, got %q", string(out))
	}
}
