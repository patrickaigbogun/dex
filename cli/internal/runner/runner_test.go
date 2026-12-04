package runner

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestResolveBunCmd(t *testing.T) {
	t.Run("finds bun in PATH or home", func(t *testing.T) {
		tmpBin := t.TempDir()
		fakeBun := filepath.Join(tmpBin, "bun")
		if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create fake bun: %v", err)
		}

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
		fakeBun := filepath.Join(bunDir, "bun")
		if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatalf("failed to create fake bun: %v", err)
		}

		t.Setenv("HOME", tmpHome)
		t.Setenv("PATH", "/nonexistent-dir")
		cmd, env := ResolveBunCmd()
		if cmd != fakeBun {
			t.Fatalf("expected %q, got %q", fakeBun, cmd)
		}

		foundPath := false
		for _, e := range env {
			if strings.HasPrefix(e, "PATH=") && strings.Contains(e, bunDir) {
				foundPath = true
				break
			}
		}
		if !foundPath {
			t.Fatalf("expected returned env PATH to include %q", bunDir)
		}
	})
}

func TestSpawnGroup(t *testing.T) {
	t.Run("clean exit for multiple tasks", func(t *testing.T) {
		tmpDir := t.TempDir()
		err := SpawnGroup(tmpDir, []Task{
			{Name: "alpha", Cmd: []string{"sh", "-c", "echo hello-alpha"}},
			{Name: "beta", Cmd: []string{"sh", "-c", "echo hello-beta >&2"}},
		})
		if err != nil {
			t.Fatalf("expected nil error on clean exit, got %v", err)
		}
	})

	t.Run("terminates group when a task exits non-zero", func(t *testing.T) {
		tmpDir := t.TempDir()
		err := SpawnGroup(tmpDir, []Task{
			{Name: "failer", Cmd: []string{"sh", "-c", "echo failing; exit 2"}},
			{Name: "sleeper", Cmd: []string{"sh", "-c", "sleep 30"}},
		})
		if err == nil {
			t.Fatalf("expected non-nil error when a task fails")
		}
		if !strings.Contains(err.Error(), "failer") {
			t.Fatalf("expected error to mention failing task, got %v", err)
		}
	})
}

func TestCmdBuildAndStart_DexCore(t *testing.T) {
	tmpBin := t.TempDir()
	logFile := filepath.Join(tmpBin, "bun-args.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"" + logFile + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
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

	if err := CmdBuild(projectDir); err != nil {
		t.Fatalf("CmdBuild failed: %v", err)
	}
	out, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "@dex/core/build") || !strings.Contains(string(out), "runBuild()") {
		t.Fatalf("expected @dex/core/build invocation, got %q", string(out))
	}

	if err := CmdStart(projectDir, false, 7990); err != nil {
		t.Fatalf("CmdStart failed: %v", err)
	}
	out, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "@dex/core/dev") || !strings.Contains(string(out), "runDev()") {
		t.Fatalf("expected @dex/core/dev invocation, got %q", string(out))
	}
}

func TestCmdStartWithOptions_NoWatchAndCustomOutDir(t *testing.T) {
	tmpBin := t.TempDir()
	envLog := filepath.Join(tmpBin, "env.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	script := "#!/bin/sh\nprintf 'DEX_NO_WATCH=%s\\nPORT=%s\\n' \"$DEX_NO_WATCH\" \"$PORT\" > \"" + envLog + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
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

func TestSpawnGroup_StartupFailureCleansUpRunningTasks(t *testing.T) {
	var sleeperPID int
	origHook := onTaskStarted
	onTaskStarted = func(name string, pid int) {
		if name == "sleeper" {
			sleeperPID = pid
		}
	}
	t.Cleanup(func() { onTaskStarted = origHook })

	err := SpawnGroup(t.TempDir(), []Task{
		{Name: "sleeper", Cmd: []string{"sleep", "30"}},
		{Name: "broken", Cmd: []string{"/nonexistent-binary"}},
	})
	if err == nil {
		t.Fatalf("expected SpawnGroup to return error when task 1 fails to start")
	}
	if !strings.Contains(err.Error(), "broken") {
		t.Fatalf("expected error to mention failing task %q, got %v", "broken", err)
	}
	if sleeperPID <= 0 {
		t.Fatalf("expected task 0 PID to be recorded, got %d", sleeperPID)
	}
	if killErr := syscall.Kill(sleeperPID, 0); !errors.Is(killErr, syscall.ESRCH) {
		_ = syscall.Kill(-sleeperPID, syscall.SIGKILL)
		t.Fatalf("expected task 0 PID %d to be dead and reaped (ESRCH), got %v", sleeperPID, killErr)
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

	if err := CmdStart(projectDir, false, 8123); err != nil {
		t.Fatalf("CmdStart dev fallback failed: %v", err)
	}
	out, err = os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "ARGS=run dev") || !strings.Contains(string(out), "PORT=9090") {
		t.Fatalf("expected fallback `bun run dev` with preserved PORT=9090, got %q", string(out))
	}

	if err := CmdStart(projectDir, true, 8123); err != nil {
		t.Fatalf("CmdStart prod fallback failed: %v", err)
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
