package runner

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

// ValidDeployProviders lists the supported deployment targets for `dex deploy`.
var ValidDeployProviders = []string{"vercel", "netlify", "cloudflare", "railway", "render", "docker"}

// IsValidDeployProvider reports whether provider is in the supported deploy allowlist.
func IsValidDeployProvider(provider string) bool {
	return slices.Contains(ValidDeployProviders, provider)
}

type deployCommandSpec struct {
	bin      string
	args     []string
	prodArgs []string
}

var deploySpecs = map[string]deployCommandSpec{
	"vercel": {
		bin:      "vercel",
		args:     []string{"deploy", "--prebuilt"},
		prodArgs: []string{"deploy", "--prebuilt", "--prod"},
	},
	"netlify": {
		bin:      "netlify",
		args:     []string{"deploy", "--dir=build"},
		prodArgs: []string{"deploy", "--prod", "--dir=build"},
	},
	"cloudflare": {
		bin:      "wrangler",
		args:     []string{"deploy"},
		prodArgs: []string{"deploy"},
	},
	"railway": {
		bin:      "railway",
		args:     []string{"up"},
		prodArgs: []string{"up"},
	},
	"render": {
		bin:      "render",
		args:     []string{"blueprint", "apply"},
		prodArgs: []string{"blueprint", "apply"},
	},
	"docker": {
		bin:      "docker",
		args:     []string{"compose", "up", "--build", "-d"},
		prodArgs: []string{"compose", "up", "--build", "-d"},
	},
}

func deployCommandFor(provider string, prod bool) (string, []string, bool) {
	return deployCommandForOutDir(provider, prod, "build")
}

func deployCommandForOutDir(provider string, prod bool, outDir string) (string, []string, bool) {
	spec, ok := deploySpecs[provider]
	if !ok {
		return "", nil, false
	}
	var args []string
	if prod {
		args = slices.Clone(spec.prodArgs)
	} else {
		args = slices.Clone(spec.args)
	}
	if provider == "netlify" {
		if strings.TrimSpace(outDir) == "" {
			outDir = "build"
		}
		for i, a := range args {
			if strings.HasPrefix(a, "--dir=") {
				args[i] = "--dir=" + outDir
			}
		}
	}
	return spec.bin, args, true
}

func deployCommandHint(provider string, prod bool) string {
	return deployCommandHintForOutDir(provider, prod, "build")
}

func deployCommandHintForOutDir(provider string, prod bool, outDir string) string {
	bin, args, ok := deployCommandForOutDir(provider, prod, outDir)
	if !ok {
		return ""
	}
	return bin + " " + strings.Join(args, " ")
}

func normalizeDeployOutDir(outDir string) (string, error) {
	if strings.ContainsRune(outDir, '\x00') ||
		strings.Contains(outDir, "\\") ||
		strings.HasPrefix(outDir, "/") ||
		filepath.IsAbs(outDir) ||
		filepath.VolumeName(outDir) != "" {
		return "", fmt.Errorf("unsafe path in build.outDir: %s", outDir)
	}
	rawParts := strings.Split(outDir, "/")
	parts := make([]string, 0, len(rawParts))
	for _, p := range rawParts {
		if p == "" || p == "." {
			continue
		}
		if p == ".." || strings.Contains(p, ":") {
			return "", fmt.Errorf("unsafe path in build.outDir: %s", outDir)
		}
		parts = append(parts, p)
	}
	if len(parts) == 0 {
		return "", fmt.Errorf("unsafe path in build.outDir: %s", outDir)
	}
	return strings.Join(parts, "/"), nil
}

func resolveDeployOutDir(projectRoot string) (string, error) {
	outDir := "build"
	absRoot, err := filepath.Abs(projectRoot)
	if err != nil {
		return "", err
	}
	absRoot = filepath.Clean(absRoot)
	loc, err := core.FindProjectRoot(absRoot)
	if err != nil {
		return "", err
	}
	if loc != nil && filepath.Clean(loc.Root) == absRoot {
		cfg, err := core.LoadDexConfig(loc)
		if err != nil {
			return "", fmt.Errorf("failed to load Dex config (%s): %w", loc.ConfigPath, err)
		}
		if cfg != nil && strings.TrimSpace(cfg.BuildOutDir) != "" {
			outDir = strings.TrimSpace(cfg.BuildOutDir)
		}
	}
	normalizedOutDir, err := normalizeDeployOutDir(outDir)
	if err != nil {
		return "", err
	}
	resolvedOutDir, err := core.SafeJoin(absRoot, normalizedOutDir)
	if err != nil {
		return "", err
	}
	if err := core.AssertNoSymlinkPath(absRoot, resolvedOutDir); err != nil {
		return "", err
	}
	relOutDir, err := filepath.Rel(absRoot, resolvedOutDir)
	if err != nil {
		return "", err
	}
	return filepath.ToSlash(relOutDir), nil
}

// CmdDeploy prepares deployment artifacts for the target provider and invokes its CLI unless --dry-run is set.
func CmdDeploy(projectRoot, provider string, dryRun, prod bool) error {
	return cmdDeploy(os.Stdout, projectRoot, provider, dryRun, prod)
}

func cmdDeploy(out io.Writer, projectRoot, provider string, dryRun, prod bool) error {
	if !IsValidDeployProvider(provider) {
		return fmt.Errorf("unsupported deploy provider %q (expected one of: %s)", provider, strings.Join(ValidDeployProviders, ", "))
	}

	outDir, err := resolveDeployOutDir(projectRoot)
	if err != nil {
		return err
	}

	script := "import { dexPrepareProvider } from '@dex/dev'; const provider = process.env.DEX_DEPLOY_PROVIDER; if (!provider) throw new Error('Missing DEX_DEPLOY_PROVIDER'); const res = (await dexPrepareProvider({ rootDir: process.cwd(), provider: provider as any, silentWarnings: true })) as { filesWritten: string[]; warnings?: string[] }; if (res.filesWritten.length > 0) { console.log('Generated deployment files:'); for (const f of res.filesWritten) console.log('  - ' + f); } if (Array.isArray(res.warnings) && res.warnings.length > 0) { console.warn('Warnings:'); for (const w of res.warnings) console.warn('  - ' + w); }"

	extraEnv := map[string]string{
		"DEX_DEPLOY_PROVIDER": provider,
	}
	if err := RunCommand("bun", []string{"-e", script}, projectRoot, extraEnv); err != nil {
		return err
	}

	bin, args, _ := deployCommandForOutDir(provider, prod, outDir)
	hint := deployCommandHintForOutDir(provider, prod, outDir)

	if dryRun {
		fmt.Fprintf(out, "\nPrepared %s deployment config (dry-run; did not deploy). Run: %s\n", provider, hint)
		return nil
	}

	binPath, err := exec.LookPath(bin)
	if err != nil {
		return fmt.Errorf("prepared %s deployment config, but %q CLI was not found in PATH (install %q or run: %s)", provider, bin, bin, hint)
	}
	return RunCommand(binPath, args, projectRoot, nil)
}
