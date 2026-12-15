package runner

import (
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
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

func resolveDexHome() string {
	if dexHome := strings.TrimSpace(os.Getenv("DEX_HOME")); dexHome != "" {
		if abs, err := filepath.Abs(dexHome); err == nil {
			return abs
		}
		return dexHome
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".dex")
	}
	return ""
}

func isEnvKey(entry, target string) (string, bool) {
	k, v, ok := strings.Cut(entry, "=")
	if !ok {
		return "", false
	}
	if k == target || (runtime.GOOS == "windows" && strings.EqualFold(k, target)) {
		return v, true
	}
	return "", false
}

func ensureDoNotTrack(env []string) []string {
	out := make([]string, 0, len(env)+1)
	set := false
	for _, entry := range env {
		if val, ok := isEnvKey(entry, "DO_NOT_TRACK"); ok {
			if !set {
				if strings.TrimSpace(val) == "" {
					out = append(out, "DO_NOT_TRACK=1")
				} else {
					out = append(out, entry)
				}
				set = true
			}
			continue
		}
		out = append(out, entry)
	}
	if !set {
		out = append(out, "DO_NOT_TRACK=1")
	}
	return out
}

// ResolveBunCmd finds the bun executable, preferring Dex's isolated runtime
// ($DEX_HOME/runtime/bun/bin/bun), then PATH, then $HOME/.bun/bin/bun,
// and returns an environment slice with DO_NOT_TRACK=1 set by default.
func ResolveBunCmd() (cmd string, env []string) {
	env = ensureDoNotTrack(os.Environ())

	if dexHome := resolveDexHome(); dexHome != "" {
		dexBunDir := filepath.Join(dexHome, "runtime", "bun", "bin")
		candidate := filepath.Join(dexBunDir, platformExeName("bun"))
		if fileExists(candidate) {
			return candidate, prependPathEnv(env, dexBunDir)
		}
	}

	if p, err := exec.LookPath("bun"); err == nil {
		return p, env
	}

	if home, err := os.UserHomeDir(); err == nil && home != "" {
		bunBinDir := filepath.Join(home, ".bun", "bin")
		candidate := filepath.Join(bunBinDir, platformExeName("bun"))
		if fileExists(candidate) {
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
	if !strings.ContainsAny(name, "/\\") {
		if dexHome := resolveDexHome(); dexHome != "" {
			dexBunDir := filepath.Join(dexHome, "runtime", "bun", "bin")
			candidate := filepath.Join(dexBunDir, platformExeName(name))
			if fileExists(candidate) {
				return candidate, prependPathEnv(env, dexBunDir)
			}
		}
	}
	if p, err := exec.LookPath(name); err == nil {
		return p, env
	}
	if !strings.ContainsAny(name, "/\\") {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			bunBinDir := filepath.Join(home, ".bun", "bin")
			candidate := filepath.Join(bunBinDir, platformExeName(name))
			if fileExists(candidate) {
				return candidate, prependPathEnv(env, bunBinDir)
			}
		}
	}
	return name, env
}

func prependPathEnv(env []string, dir string) []string {
	out := make([]string, 0, len(env)+1)
	pathUpdated := false
	for _, entry := range env {
		if cur, ok := isEnvKey(entry, "PATH"); ok {
			k, _, _ := strings.Cut(entry, "=")
			if cur == "" {
				out = append(out, k+"="+dir)
			} else if !containsPathDir(cur, dir) {
				out = append(out, k+"="+dir+string(os.PathListSeparator)+cur)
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
		if runtime.GOOS == "windows" {
			if strings.EqualFold(p, dir) {
				return true
			}
		} else if p == dir {
			return true
		}
	}
	return false
}

func mergeEnv(base []string, extra map[string]string) []string {
	return mergeEnvWithFold(base, extra, runtime.GOOS == "windows")
}

func mergeEnvWithFold(base []string, extra map[string]string, caseInsensitive bool) []string {
	if len(extra) == 0 {
		return base
	}

	extraKeys := make([]string, 0, len(extra))
	for k := range extra {
		extraKeys = append(extraKeys, k)
	}
	sort.Strings(extraKeys)

	matchExtraKey := func(k string) (string, string, bool) {
		if !caseInsensitive {
			val, ok := extra[k]
			return k, val, ok
		}
		for _, ek := range extraKeys {
			if strings.EqualFold(k, ek) {
				return ek, extra[ek], true
			}
		}
		return "", "", false
	}

	result := make([]string, 0, len(base)+len(extra))
	seen := make(map[string]bool, len(extra))
	for _, entry := range base {
		if k, _, ok := strings.Cut(entry, "="); ok {
			if ek, val, override := matchExtraKey(k); override {
				if !seen[ek] {
					result = append(result, ek+"="+val)
					seen[ek] = true
				}
				continue
			}
		}
		result = append(result, entry)
	}
	for _, k := range extraKeys {
		if !seen[k] {
			result = append(result, k+"="+extra[k])
			seen[k] = true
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

// CmdBuild runs the project build via @dex/core/build or `bun run build`.
func CmdBuild(projectRoot string) error {
	coreBuildTS := filepath.Join(projectRoot, "packages", "core", "src", "build.ts")
	if fileExists(coreBuildTS) {
		return RunCommand("bun", []string{"-e", "import { runBuild } from '@dex/core/build'; await runBuild()"}, projectRoot, nil)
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
	if !opts.Prod && opts.NoWatch {
		extraEnv["DEX_NO_WATCH"] = "1"
	}
	if os.Getenv("PORT") == "" && opts.ConfiguredPort > 0 {
		extraEnv["PORT"] = strconv.Itoa(opts.ConfiguredPort)
	}

	outDir := strings.TrimSpace(opts.BuildOutDir)
	if outDir == "" {
		outDir = "build"
	}
	resolvedOutDir, err := core.SafeJoinRel(projectRoot, outDir)
	if err != nil {
		return err
	}
	if err := core.AssertNoSymlinkPath(projectRoot, resolvedOutDir); err != nil {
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

	coreDevTS := filepath.Join(projectRoot, "packages", "core", "src", "dev.ts")
	if fileExists(coreDevTS) {
		return RunCommand("bun", []string{"-e", "import { runDev } from '@dex/core/dev'; await runDev()"}, projectRoot, extraEnv)
	}

	return RunCommand("bun", []string{"run", "dev"}, projectRoot, extraEnv)
}
