package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/patrickaigbogun/dex/cli/internal/core"
	"github.com/patrickaigbogun/dex/cli/internal/pie"
	"github.com/patrickaigbogun/dex/cli/internal/runner"
	"github.com/patrickaigbogun/dex/cli/internal/saviour"
	"github.com/patrickaigbogun/dex/cli/internal/scaffold"
	"github.com/patrickaigbogun/dex/cli/internal/version"
)

// Version is set at compile time via -ldflags="-X main.Version=vX.Y.Z"
var Version = "0.6.12"

func printUsage(w io.Writer) {
	fmt.Fprint(w, `dex

Usage:
  dex scaffold <dir>
  dex install [--packages <list>] [--tag <tag>] [--no-install]
  dex construct [--dry-run] [--no-install]
  dex db <generate|migrate|push|studio>
  dex sync [--dry-run] [--include-template] [--interactive]
  dex template <list|cache|diff>
  dex update [version] [--force]
  dex prune
  dex versions | dex list
  dex use <version>
  dex tag <patch|minor|major> [--no-push]
  dex build
  dex deploy <vercel|netlify|cloudflare|railway|render|docker> [--dry-run] [--prod]
  dex start [-p]
  dex pie [generate] [spec-url-or-file] [--out <path>] [--prefix <prefix>]
  dex saviour [topic|--<topic>|--update|--helpme]

Update options:
  [version]                  Target version/tag (default: latest release)
  --prerelease               Update to latest prerelease instead of stable release
  --force                    Force re-download even if already on this version

Pie options:
  --out <path>               Output file path (default: .dex/generated/api.ts)
  --prefix <prefix>          Path prefix to strip from route tree (default: /api)
  --url <baseUrl>            Default API base URL (default from dex.config or env)

Scaffold options:
  --repo <owner/repo>        GitHub repo containing release templates
  --tag <tag|latest>         Release tag (default: latest)
  --prerelease               Resolve latest prerelease instead of stable release
  --packages-repo <owner/repo>  GitHub repo containing dex-package-*.tgz assets
  --packages-tag <tag|latest>   Release tag for dex-package-*.tgz assets
  --template <path>          Use local template .tgz instead of GitHub
  --template-url <url>       Download template .tgz from a URL (skips GitHub)
  --template-sha256 <hex>    Expected SHA-256 hex digest for --template-url
  --no-install               Do not run bun install
  --no-cache, --fresh        Bypass local template cache

Install options:
  --packages <list>          Comma-separated packages override (default: resolved from config/core/)
  --tag <tag|latest>         Release tag (default: .dex/metadata.json or latest)
  --prerelease               Resolve latest prerelease instead of stable release
  --repo <owner/repo>        GitHub repo containing dex-package-*.tgz assets
  --no-install               Do not run bun install
  --no-cache, --fresh        Bypass local package cache

Construct options:
  --dry-run                  Preview adapter stubs, env vars, and peer packages without modifying disk
  --no-install               Do not run bun add for adapter peer dependencies

DB options:
  dex db generate            Generate Drizzle SQL migrations
  dex db migrate             Apply Drizzle migrations
  dex db push                Push Drizzle schema directly to database
  dex db studio              Launch Drizzle Studio

Sync options:
  --dry-run                  Print packages that would be upgraded/added without modifying disk
  --include-template         Also sync upstream template file diffs
  --interactive              Interactively select template files to sync (with --include-template)
  --repo <owner/repo>        Template/package repo (default from .dex/metadata.json)
  --tag <tag>                Release tag (default: latest)
  --prerelease               Resolve latest prerelease instead of stable release
  --force                    Force sync even if project is already on target version
  --no-install               Do not run bun install
  --no-cache, --fresh        Bypass local template cache

Template options:
  dex template list | ls     List official and locally cached templates
  dex template cache list    List cached template tarballs and sizes
  dex template cache clean [--all | <tag>]  Clear cached template tarballs
  dex template diff [tag]    Show changed and deleted files for a template tag

Start options:
  -p                         Production mode (NODE_ENV=production)
  --no-watch                 Disable file watchers in dev mode

Deploy options:
  --dry-run                  Prepare deployment artifacts without invoking provider CLI
  --prod                     Deploy to production (passed through to provider CLI)

Saviour options:
  [topic] | --<topic>        Show embedded/cached documentation for a topic or alias
  --helpme                   List all available documentation topics
  --update                   Refresh cached docs from https://framework.dexx.systems/docs/cli

Tag options:
  patch                      Bump SemVer patch (e.g. v0.1.44 -> v0.1.45)
  minor                      Bump SemVer minor (e.g. v0.1.44 -> v0.2.0)
  major                      Bump SemVer major (e.g. v0.1.44 -> v1.0.0)
  --no-push                  Create git tag locally without pushing to origin

Version:
  -v, --version              Show CLI version
  --version -f               Show framework template version (if in scaffolded project)

Environment:
  DEX_HOME                   Custom Dex directory (default: ~/.dex)
  DEX_TEMPLATE_REPO          Default template repo (owner/repo)
  DEX_TEMPLATE_TGZ           Local template .tgz path (skips GitHub)
  DEX_TEMPLATE_URL           Template .tgz URL (skips GitHub)
  DEX_TEMPLATE_SHA256        Expected SHA-256 hex digest for DEX_TEMPLATE_URL
  DEX_PACKAGE_REPO           Package repo (owner/repo) for dex-package-*.tgz assets
  DEX_PACKAGE_TAG            Release tag for dex-package-*.tgz (default: template tag)
  DEX_CACHE_DIR              Optional cache directory for template downloads
  DEX_TEMPLATE_CACHE_TTL_MS  TTL for cached 'latest' template (default: 1800000)
  DEX_FETCH_TIMEOUT_MS       Network timeout for GitHub fetches (default: 30000)
  GITHUB_TOKEN               Optional GitHub token (avoids rate limits)
`)
}

func cmdPieGenerate(args core.ParsedArgs, positionalSpec string) error {
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	found, err := core.Step("Locate project", func() (*core.ProjectLocation, error) {
		proj, err := core.FindProjectRoot(cwd)
		if err != nil {
			return nil, err
		}
		if proj == nil {
			return nil, errors.New("Not in a Dex project (missing dex.config.*)")
		}
		return proj, nil
	})
	if err != nil {
		return err
	}

	cfg, err := core.LoadDexConfig(found)
	if err != nil {
		return fmt.Errorf("failed to load Dex config (%s): %w", found.ConfigPath, err)
	}

	spec := positionalSpec
	if spec == "" {
		spec = args.GetFlag("spec")
	}
	if spec == "" {
		spec = cfg.APISpec
	}
	if spec == "" {
		spec = os.Getenv("DEX_API_SPEC")
	}
	if spec == "" {
		return errors.New("Missing OpenAPI spec. Provide spec URL/path: dex pie generate <url-or-path>, or set `apiSpec` in dex.config.ts")
	}

	outTS := args.GetFlag("out", "outTs")
	if outTS == "" {
		outTS = cfg.OutAPITs
	}
	if outTS == "" {
		outTS = ".dex/generated/api.ts"
	}

	prefix := args.GetFlag("prefix")
	if prefix == "" {
		prefix = cfg.APIPrefix
	}
	if prefix == "" {
		prefix = "/api"
	}

	defaultBaseURL := args.GetFlag("url")
	if defaultBaseURL == "" {
		defaultBaseURL = cfg.APIURL
	}
	if defaultBaseURL == "" {
		defaultBaseURL = os.Getenv("PUBLIC_API_URL")
	}
	if defaultBaseURL == "" {
		defaultBaseURL = os.Getenv("NEXT_PUBLIC_API_URL")
	}

	generatedPath, err := core.Step("Generate API client from OpenAPI", func() (string, error) {
		return pie.GenerateAPI(pie.GenerateOptions{
			Spec:           spec,
			OutTS:          outTS,
			Root:           found.Root,
			Prefix:         prefix,
			DefaultBaseURL: defaultBaseURL,
		})
	})
	if err != nil {
		return err
	}

	rel, relErr := filepath.Rel(found.Root, generatedPath)
	if relErr != nil {
		rel = generatedPath
	}
	fmt.Printf("\nGenerated typed API route tree: %s ✓\n", rel)
	return nil
}

func printDBUsage(w io.Writer) {
	fmt.Fprint(w, `Usage: dex db <generate|migrate|push|studio>

Subcommands:
  generate   Generate Drizzle SQL migrations
  migrate    Apply Drizzle migrations
  push       Push Drizzle schema directly to database
  studio     Launch Drizzle Studio
`)
}

func subcommandArgs(argv []string, args core.ParsedArgs) []string {
	cmdIdx := args.PositionalIndex(0)
	if cmdIdx < 0 || cmdIdx >= len(argv) {
		return argv
	}
	out := make([]string, 0, len(argv)-1)
	for i, a := range argv {
		if i == cmdIdx || (i < cmdIdx && a == "--") {
			continue
		}
		out = append(out, a)
	}
	return out
}

func dbPassthroughArgs(argv []string, args core.ParsedArgs) []string {
	dbIdx := args.PositionalIndex(0)
	subIdx := args.PositionalIndex(1)
	if dbIdx < 0 || subIdx <= dbIdx || subIdx >= len(argv) {
		return nil
	}
	out := make([]string, 0, len(argv)-dbIdx-2)
	for i := dbIdx + 1; i < len(argv); i++ {
		if i == subIdx || (i < subIdx && argv[i] == "--") {
			continue
		}
		out = append(out, argv[i])
	}
	return out
}

func cmdDB(args core.ParsedArgs, argv []string) error {
	if len(args.Positional) < 2 || args.Positional[1] == "" {
		if args.HasFlag("h", "help") {
			printDBUsage(os.Stdout)
			return nil
		}
		printDBUsage(os.Stderr)
		return errors.New("missing db subcommand (expected one of: generate, migrate, push, studio)")
	}

	sub := args.Positional[1]
	switch sub {
	case "generate", "migrate", "push", "studio":
	default:
		printDBUsage(os.Stderr)
		return fmt.Errorf("unknown db subcommand %q (expected one of: generate, migrate, push, studio)", sub)
	}

	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	root, err := scaffold.FindProjectRootOrAdapters(cwd)
	if err != nil {
		return err
	}
	if root == "" {
		return errors.New("Not in a Dex project (missing config/core/index.*, dex.config.*, or config/adapters/index.*)")
	}

	cmdArgs := append([]string{"drizzle-kit", sub}, dbPassthroughArgs(argv, args)...)
	return runner.RunCommand("bunx", cmdArgs, root, nil)
}

func run(argv []string) error {
	args := core.ParseArgs(argv)
	var cmd string
	if len(args.Positional) > 0 {
		cmd = args.Positional[0]
	}

	if args.HasFlag("v", "version") {
		showTemplate := args.HasFlag("f")
		var cwd string
		if showTemplate {
			var err error
			cwd, err = os.Getwd()
			if err != nil {
				return err
			}
		}
		return version.CmdVersion(Version, showTemplate, cwd)
	}

	if cmd == "" || cmd == "help" || args.HasFlag("h", "help") {
		if cmd != "sync" && cmd != "install" && cmd != "construct" && cmd != "db" && cmd != "saviour" {
			printUsage(os.Stdout)
			return nil
		}
	}

	switch cmd {
	case "update", "upgrade":
		repo, err := core.RepoFromEnvOrFlag(args)
		if err != nil {
			return err
		}
		targetTag := ""
		if len(args.Positional) > 1 {
			targetTag = args.Positional[1]
		}
		if targetTag == "" {
			targetTag = args.GetFlag("tag")
		}
		resolveFn := core.GetLatestReleaseTag
		if args.HasFlag("prerelease") {
			resolveFn = core.GetLatestPrereleaseTag
		}
		return version.CmdUpdate(
			targetTag,
			repo,
			args.HasFlag("force"),
			Version,
			resolveFn,
			core.DownloadToFile,
		)

	case "prune":
		return version.CmdPrune()

	case "versions", "list", "ls":
		return version.CmdVersions()

	case "use":
		var verArg string
		if len(args.Positional) > 1 {
			verArg = args.Positional[1]
		}
		return version.CmdUse(verArg)

	case "scaffold":
		if len(args.Positional) < 2 || args.Positional[1] == "" {
			printUsage(os.Stderr)
			return errors.New("missing destination directory for scaffold")
		}
		return scaffold.CmdScaffold(args.Positional[1], args)

	case "install":
		return scaffold.CmdInstall(args)

	case "construct":
		return scaffold.CmdConstruct(args)

	case "db":
		return cmdDB(args, argv)

	case "sync":
		return scaffold.CmdSync(args)

	case "template":
		return scaffold.CmdTemplate(args.Positional, args)

	case "build":
		cwd, err := os.Getwd()
		if err != nil {
			return err
		}
		found, err := core.FindProjectRoot(cwd)
		if err != nil {
			return err
		}
		if found == nil {
			return errors.New("Not in a Dex project (missing dex.config.*)")
		}
		return runner.CmdBuild(found.Root)

	case "deploy":
		if len(args.Positional) < 2 || args.Positional[1] == "" {
			printUsage(os.Stderr)
			return errors.New("missing deploy provider (expected one of: vercel, netlify, cloudflare, railway, render, docker)")
		}
		provider := args.Positional[1]
		if !runner.IsValidDeployProvider(provider) {
			return fmt.Errorf("unsupported deploy provider %q (expected one of: vercel, netlify, cloudflare, railway, render, docker)", provider)
		}
		cwd, err := os.Getwd()
		if err != nil {
			return err
		}
		found, err := core.FindProjectRoot(cwd)
		if err != nil {
			return err
		}
		if found == nil {
			return errors.New("Not in a Dex project (missing dex.config.*)")
		}
		return runner.CmdDeploy(found.Root, provider, args.HasFlag("dry-run"), args.HasFlag("prod"))

	case "start", "dev":
		cwd, err := os.Getwd()
		if err != nil {
			return err
		}
		found, err := core.FindProjectRoot(cwd)
		if err != nil {
			return err
		}
		if found == nil {
			return errors.New("Not in a Dex project (missing config/core/index.* or dex.config.*)")
		}
		cfg, err := core.LoadDexConfig(found)
		if err != nil {
			return fmt.Errorf("failed to load Dex config (%s): %w", found.ConfigPath, err)
		}
		port := 0
		buildOutDir := ""
		if cfg != nil {
			port = cfg.Port
			buildOutDir = cfg.BuildOutDir
		}
		return runner.CmdStartWithOptions(found.Root, runner.StartOptions{
			Prod:           args.HasFlag("p"),
			ConfiguredPort: port,
			NoWatch:        args.HasFlag("no-watch"),
			BuildOutDir:    buildOutDir,
		})

	case "tag":
		var kind string
		if len(args.Positional) > 1 {
			kind = args.Positional[1]
		}
		if kind != "patch" && kind != "minor" && kind != "major" {
			printUsage(os.Stderr)
			return fmt.Errorf("invalid tag kind: %s", kind)
		}
		cwd, err := os.Getwd()
		if err != nil {
			return err
		}
		return version.CmdTagWithOptions(kind, cwd, args.HasFlag("no-push"))

	case "pie", "api":
		var sub string
		if len(args.Positional) > 1 {
			sub = args.Positional[1]
		}
		if sub == "" {
			return cmdPieGenerate(args, "")
		}
		if sub == "generate" {
			var spec string
			if len(args.Positional) > 2 {
				spec = args.Positional[2]
			}
			return cmdPieGenerate(args, spec)
		}
		if len(args.Positional) == 2 {
			return cmdPieGenerate(args, sub)
		}
		printUsage(os.Stderr)
		return fmt.Errorf("unknown pie subcommand: %s", sub)

	case "saviour":
		return saviour.CmdSaviour(subcommandArgs(argv, args), Version)

	default:
		printUsage(os.Stderr)
		return fmt.Errorf("Unknown command: %s", cmd)
	}
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}
