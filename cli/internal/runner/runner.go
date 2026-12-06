package runner

import (
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

func platformExeName(name string) string {
	if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(name), ".exe") {
		return name + ".exe"
	}
	return name
}

// ResolveBunCmd finds the bun executable via PATH or $HOME/.bun/bin/bun and returns an environment slice.
func ResolveBunCmd() (cmd string, env []string) {
	env = os.Environ()
	if p, err := exec.LookPath("bun"); err == nil {
		return p, env
	}

	if home, err := os.UserHomeDir(); err == nil && home != "" {
		bunBinDir := filepath.Join(home, ".bun", "bin")
		candidate := filepath.Join(bunBinDir, platformExeName("bun"))
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
			return candidate, prependPathEnv(env, bunBinDir)
		}
	}

	return "bun", env
}

func resolveExecutable(name string) (string, []string) {
	if name == "bun" {
		return ResolveBunCmd()
	}
	_, env := ResolveBunCmd()
	if p, err := exec.LookPath(name); err == nil {
		return p, env
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		bunBinDir := filepath.Join(home, ".bun", "bin")
		candidate := filepath.Join(bunBinDir, platformExeName(name))
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
			return candidate, prependPathEnv(env, bunBinDir)
		}
	}
	return name, env
}

func prependPathEnv(env []string, dir string) []string {
	out := make([]string, 0, len(env)+1)
	pathUpdated := false
	for _, entry := range env {
		if strings.HasPrefix(entry, "PATH=") {
			cur := strings.TrimPrefix(entry, "PATH=")
			if cur == "" {
				out = append(out, "PATH="+dir)
			} else if !containsPathDir(cur, dir) {
				out = append(out, "PATH="+dir+string(os.PathListSeparator)+cur)
			} else {
				out = append(out, entry)
			}
			pathUpdated = true
			continue
		}
		out = append(out, entry)
	}
	if !pathUpdated {
		out = append(out, "PATH="+dir)
	}
	return out
}

func containsPathDir(pathEnv, dir string) bool {
	for _, p := range filepath.SplitList(pathEnv) {
		if p == dir {
			return true
		}
	}
	return false
}

func mergeEnv(base []string, extra map[string]string) []string {
	if len(extra) == 0 {
		return base
	}
	result := make([]string, 0, len(base)+len(extra))
	seen := make(map[string]bool, len(extra))
	for _, entry := range base {
		if k, _, ok := strings.Cut(entry, "="); ok {
			if val, override := extra[k]; override {
				result = append(result, k+"="+val)
				seen[k] = true
				continue
			}
		}
		result = append(result, entry)
	}
	for k, v := range extra {
		if !seen[k] {
			result = append(result, k+"="+v)
		}
	}
	return result
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// RunCommand executes an external command attached to stdio and terminates its process group on SIGINT/SIGTERM.
func RunCommand(cmd string, args []string, cwd string, extraEnv map[string]string) error {
	resolvedCmd, baseEnv := resolveExecutable(cmd)
	c := exec.Command(resolvedCmd, args...)
	if cwd != "" {
		c.Dir = cwd
	}
	c.Env = mergeEnv(baseEnv, extraEnv)
	c.Stdin = os.Stdin
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	setProcessGroup(c)

	if err := c.Start(); err != nil {
		return err
	}

	var (
		mu       sync.Mutex
		exited   bool
		signaled bool
		timer    *time.Timer
	)
	sigCh := make(chan os.Signal, 2)
	doneCh := make(chan struct{})
	var wg sync.WaitGroup
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-sigCh:
				mu.Lock()
				if !exited {
					if !signaled {
						signaled = true
						terminateProcessGroup(c, false)
						timer = time.AfterFunc(2*time.Second, func() {
							mu.Lock()
							defer mu.Unlock()
							if !exited {
								terminateProcessGroup(c, true)
							}
						})
					} else {
						terminateProcessGroup(c, true)
					}
				}
				mu.Unlock()
			case <-doneCh:
				return
			}
		}
	}()

	waitErr := c.Wait()
	mu.Lock()
	exited = true
	if timer != nil {
		timer.Stop()
	}
	mu.Unlock()
	signal.Stop(sigCh)
	close(doneCh)
	wg.Wait()

	return waitErr
}

// CmdBuild runs the project build via core/bootstrap/build.ts, @dex/core/build, core/bootstrap/scripts.ts, or `bun run build`.
func CmdBuild(projectRoot string) error {
	buildTS := filepath.Join(projectRoot, "core", "bootstrap", "build.ts")
	if fileExists(buildTS) {
		return RunCommand("bun", []string{"core/bootstrap/build.ts"}, projectRoot, nil)
	}

	coreBuildTS := filepath.Join(projectRoot, "packages", "core", "src", "build.ts")
	if fileExists(coreBuildTS) {
		return RunCommand("bun", []string{"-e", "import { runBuild } from '@dex/core/build'; await runBuild()"}, projectRoot, nil)
	}

	scriptsTS := filepath.Join(projectRoot, "core", "bootstrap", "scripts.ts")
	if fileExists(scriptsTS) {
		return RunCommand("bun", []string{"-e", "import * as m from './core/bootstrap/scripts.ts'; if (typeof m.runBuild === 'function') await m.runBuild();"}, projectRoot, nil)
	}

	return RunCommand("bun", []string{"run", "build"}, projectRoot, nil)
}

// StartOptions configures `dex start` execution.
type StartOptions struct {
	Prod           bool
	ConfiguredPort int
	NoWatch        bool
	BuildOutDir    string
}

// CmdStartWithOptions starts the app in production or development mode with extended options.
func CmdStartWithOptions(projectRoot string, opts StartOptions) error {
	extraEnv := make(map[string]string)
	if opts.Prod {
		extraEnv["NODE_ENV"] = "production"
	}
	if opts.NoWatch {
		extraEnv["DEX_NO_WATCH"] = "1"
	}
	if os.Getenv("PORT") == "" && opts.ConfiguredPort > 0 {
		extraEnv["PORT"] = strconv.Itoa(opts.ConfiguredPort)
	}

	outDir := strings.TrimSpace(opts.BuildOutDir)
	if outDir == "" {
		outDir = "build"
	}
	resolvedOutDir, err := core.SafeJoin(projectRoot, outDir)
	if err != nil {
		return err
	}

	if opts.Prod {
		if runtime.GOOS == "windows" {
			serverExe := filepath.Join(resolvedOutDir, "server.exe")
			if fileExists(serverExe) {
				return RunCommand(serverExe, nil, projectRoot, extraEnv)
			}
		}
		serverBin := filepath.Join(resolvedOutDir, "server")
		if fileExists(serverBin) {
			return RunCommand(serverBin, nil, projectRoot, extraEnv)
		}
		return RunCommand("bun", []string{"run", "start"}, projectRoot, extraEnv)
	}

	devTS := filepath.Join(projectRoot, "core", "bootstrap", "dev.ts")
	if fileExists(devTS) {
		return RunCommand("bun", []string{"core/bootstrap/dev.ts"}, projectRoot, extraEnv)
	}

	coreDevTS := filepath.Join(projectRoot, "packages", "core", "src", "dev.ts")
	if fileExists(coreDevTS) {
		return RunCommand("bun", []string{"-e", "import { runDev } from '@dex/core/dev'; await runDev()"}, projectRoot, extraEnv)
	}

	scriptsTS := filepath.Join(projectRoot, "core", "bootstrap", "scripts.ts")
	if fileExists(scriptsTS) {
		return RunCommand("bun", []string{"-e", "import * as m from './core/bootstrap/scripts.ts'; if (typeof m.runDev === 'function') await m.runDev();"}, projectRoot, extraEnv)
	}

	return RunCommand("bun", []string{"run", "dev"}, projectRoot, extraEnv)
}
