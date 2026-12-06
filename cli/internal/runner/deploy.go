package runner

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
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
	spec, ok := deploySpecs[provider]
	if !ok {
		return "", nil, false
	}
	if prod {
		return spec.bin, slices.Clone(spec.prodArgs), true
	}
	return spec.bin, slices.Clone(spec.args), true
}

func deployCommandHint(provider string, prod bool) string {
	bin, args, ok := deployCommandFor(provider, prod)
	if !ok {
		return ""
	}
	return bin + " " + strings.Join(args, " ")
}

// CmdDeploy prepares deployment artifacts for the target provider and invokes its CLI unless --dry-run is set.
func CmdDeploy(projectRoot, provider string, dryRun, prod bool) error {
	return cmdDeploy(os.Stdout, projectRoot, provider, dryRun, prod)
}

func cmdDeploy(out io.Writer, projectRoot, provider string, dryRun, prod bool) error {
	if !IsValidDeployProvider(provider) {
		return fmt.Errorf("unsupported deploy provider %q (expected one of: %s)", provider, strings.Join(ValidDeployProviders, ", "))
	}

	script := "import { dexPrepareProvider } from '@dex/dev'; const provider = process.env.DEX_DEPLOY_PROVIDER; if (!provider) throw new Error('Missing DEX_DEPLOY_PROVIDER'); const res = await dexPrepareProvider({ rootDir: process.cwd(), provider: provider as any }); if (res.filesWritten.length > 0) { console.log('Generated deployment files:'); for (const f of res.filesWritten) console.log('  - ' + f); }"

	extraEnv := map[string]string{
		"DEX_DEPLOY_PROVIDER": provider,
	}
	if err := RunCommand("bun", []string{"-e", script}, projectRoot, extraEnv); err != nil {
		return err
	}

	bin, args, _ := deployCommandFor(provider, prod)
	hint := deployCommandHint(provider, prod)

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
