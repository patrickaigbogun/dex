package scaffold

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/patrickaigbogun/dex/cli/internal/core"
	"github.com/patrickaigbogun/dex/cli/internal/runner"
)

var (
	semverStartRe          = regexp.MustCompile(`^\d+\.\d+\.\d+`)
	fetchReleaseSHA256Sums = core.FetchReleaseSHA256Sums
	getLatestReleaseTag    = core.GetLatestReleaseTag
	resolveReleaseTag      = core.ResolveReleaseTag
	osRename               = os.Rename
	runBunInstallFunc      = runBunInstall
	validPkgNameRe         = regexp.MustCompile("^[a-z0-9][a-z0-9-]*$")
)

func validatePackageName(pkg string) error {
	if !validPkgNameRe.MatchString(pkg) {
		return fmt.Errorf("invalid package name %q: must match ^[a-z0-9][a-z0-9-]*$", pkg)
	}
	return nil
}

func templatePathFromEnvOrFlag(args core.ParsedArgs) (string, error) {
	p := args.GetFlag("template")
	if p == "" {
		p = os.Getenv("DEX_TEMPLATE_TGZ")
	}
	if p == "" {
		return "", nil
	}
	return filepath.Abs(p)
}

func templateURLFromEnvOrFlag(args core.ParsedArgs) (string, error) {
	if val, ok := args.Flags["template-url"]; ok {
		trimmed := strings.TrimSpace(val)
		if trimmed == "" {
			return "", errors.New("--template-url requires a non-empty URL value")
		}
		return trimmed, nil
	}
	if args.BoolFlags["template-url"] {
		return "", errors.New("--template-url requires a non-empty URL value")
	}
	return strings.TrimSpace(os.Getenv("DEX_TEMPLATE_URL")), nil
}

func templateSHA256FromEnvOrFlag(args core.ParsedArgs) (string, error) {
	if val, ok := args.Flags["template-sha256"]; ok {
		trimmed := strings.TrimSpace(val)
		if trimmed == "" {
			return "", errors.New("--template-sha256 requires a non-empty SHA-256 digest")
		}
		return trimmed, nil
	}
	if args.BoolFlags["template-sha256"] {
		return "", errors.New("--template-sha256 requires a non-empty SHA-256 digest")
	}
	return strings.TrimSpace(os.Getenv("DEX_TEMPLATE_SHA256")), nil
}

func setPackageName(destDir string) error {
	pkgPath := filepath.Join(destDir, "package.json")
	data, err := os.ReadFile(pkgPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("failed to read %s: %w", pkgPath, err)
	}

	var pkg map[string]any
	if err := json.Unmarshal(data, &pkg); err != nil {
		return fmt.Errorf("failed to parse %s: %w", pkgPath, err)
	}
	if pkg == nil {
		return fmt.Errorf("failed to parse %s: expected JSON object", pkgPath)
	}

	name, _ := pkg["name"].(string)
	if name == "" || name == "dex-starter" {
		pkg["name"] = filepath.Base(destDir)
	}

	encoded, err := json.MarshalIndent(pkg, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to encode %s: %w", pkgPath, err)
	}
	encoded = append(encoded, '\n')
	if err := os.WriteFile(pkgPath, encoded, 0o644); err != nil {
		return fmt.Errorf("failed to write %s: %w", pkgPath, err)
	}
	return nil
}

func ensureWorkspacePattern(pkg map[string]any, pattern string) {
	ws, exists := pkg["workspaces"]
	if !exists || ws == nil {
		pkg["workspaces"] = []string{"packages/*", pattern}
		if pattern == "packages/*" {
			pkg["workspaces"] = []string{"packages/*"}
		}
		return
	}

	switch v := ws.(type) {
	case []string:
		if !slices.Contains(v, pattern) {
			pkg["workspaces"] = append(v, pattern)
		}
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s == pattern {
				return
			}
		}
		pkg["workspaces"] = append(v, pattern)
	case map[string]any:
		if pkgs, ok := v["packages"].([]any); ok {
			for _, item := range pkgs {
				if s, ok := item.(string); ok && s == pattern {
					return
				}
			}
			v["packages"] = append(pkgs, pattern)
			pkg["workspaces"] = v
		}
	}
}

func updateProjectPackageJSON(destDir string, packageDirs []string, versions map[string]string, addWorkspaceDeps bool) error {
	return updateProjectPackageJSONWithAdapters(destDir, packageDirs, nil, versions, addWorkspaceDeps, false)
}

func updateProjectPackageJSONWithAdapters(destDir string, packageDirs []string, adapterPkgNames []string, versions map[string]string, addWorkspaceDeps bool, ensureAdaptersWorkspace bool) error {
	pkgPath := filepath.Join(destDir, "package.json")
	var pkg map[string]any
	data, err := os.ReadFile(pkgPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("failed to read %s: %w", pkgPath, err)
		}
		pkg = map[string]any{
			"name":       filepath.Base(destDir),
			"private":    true,
			"type":       "module",
			"workspaces": []string{"packages/*"},
		}
	} else {
		if err := json.Unmarshal(data, &pkg); err != nil {
			return fmt.Errorf("failed to parse %s: %w", pkgPath, err)
		}
		if pkg == nil {
			return fmt.Errorf("failed to parse %s: expected JSON object", pkgPath)
		}
	}

	if ensureAdaptersWorkspace || len(adapterPkgNames) > 0 {
		ensureWorkspacePattern(pkg, "packages/adapters/*")
	}

	if addWorkspaceDeps && (len(packageDirs) > 0 || len(adapterPkgNames) > 0) {
		deps, ok := pkg["dependencies"].(map[string]any)
		if !ok || deps == nil {
			deps = make(map[string]any)
		}
		for _, p := range packageDirs {
			depName := "@dex/" + p
			if _, exists := deps[depName]; !exists {
				deps[depName] = "workspace:*"
			}
		}
		for _, depName := range adapterPkgNames {
			if depName == "" {
				continue
			}
			if _, exists := deps[depName]; !exists {
				deps[depName] = "workspace:*"
			}
		}
		pkg["dependencies"] = deps
	}

	if len(versions) > 0 {
		dexMap, ok := pkg["dex"].(map[string]any)
		if !ok || dexMap == nil {
			dexMap = make(map[string]any)
		}

		pkgVersions, ok := dexMap["packageVersions"].(map[string]any)
		if !ok || pkgVersions == nil {
			pkgVersions = make(map[string]any)
		}
		for k, v := range versions {
			pkgVersions[k] = v
		}
		dexMap["packageVersions"] = pkgVersions
		pkg["dex"] = dexMap
	}

	encoded, err := json.MarshalIndent(pkg, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to encode %s: %w", pkgPath, err)
	}
	encoded = append(encoded, '\n')
	if err := os.WriteFile(pkgPath, encoded, 0o644); err != nil {
		return fmt.Errorf("failed to write %s: %w", pkgPath, err)
	}
	return nil
}

func updateDexPackageVersions(destDir string, versions map[string]string) error {
	return updateProjectPackageJSON(destDir, nil, versions, false)
}

func packageExportIdent(pkg string) string {
	parts := strings.Split(pkg, "-")
	var b strings.Builder
	for i, part := range parts {
		if part == "" {
			continue
		}
		if i == 0 || b.Len() == 0 {
			b.WriteString(part)
			continue
		}
		first := part[0]
		if first >= 'a' && first <= 'z' {
			b.WriteByte(first - ('a' - 'A'))
			b.WriteString(part[1:])
		} else {
			b.WriteString(part)
		}
	}
	ident := b.String()
	if ident != "" && ident[0] >= '0' && ident[0] <= '9' {
		return "_" + ident
	}
	return ident
}

func writePackagesIndex(destDir string, packageDirs []string) error {
	packagesDir := filepath.Join(destDir, "packages")
	if err := os.MkdirAll(packagesDir, 0o755); err != nil {
		return err
	}
	lines := make([]string, 0, len(packageDirs))
	for _, p := range packageDirs {
		if err := validatePackageName(p); err != nil {
			return err
		}
		lines = append(lines, fmt.Sprintf("export * as %s from './%s/src/index'", packageExportIdent(p), p))
	}
	content := strings.Join(lines, "\n") + "\n"
	return os.WriteFile(filepath.Join(packagesDir, "index.ts"), []byte(content), 0o644)
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func findAnyExisting(baseDir string, rels []string) string {
	for _, rel := range rels {
		p := filepath.Join(baseDir, rel)
		if fileExists(p) {
			return p
		}
	}
	return ""
}

func runScaffoldChecks(destDir string, packageDirs []string) []string {
	var warnings []string

	if !fileExists(filepath.Join(destDir, "package.json")) {
		warnings = append(warnings, "Missing package.json in project root.")
	}

	dexConfig := findAnyExisting(destDir, []string{
		filepath.Join("config", "core", "index.ts"),
		filepath.Join("config", "core", "index.js"),
		filepath.Join("config", "core", "index.mjs"),
		filepath.Join("config", "core", "index.json"),
	})
	if dexConfig == "" {
		warnings = append(warnings, "Missing config/core/index.*.")
	}

	if !fileExists(filepath.Join(destDir, "packages")) {
		warnings = append(warnings, "Missing packages/ directory.")
	}

	for _, pkg := range packageDirs {
		p := filepath.Join(destDir, "packages", pkg, "package.json")
		if !fileExists(p) {
			warnings = append(warnings, fmt.Sprintf("Missing packages/%s/package.json.", pkg))
		}
	}

	return warnings
}

type resolvedTemplate struct {
	path   string
	source string
	repo   string
	tag    string
}

func formatGitHubTimeoutErr(err error, assetName string) error {
	msg := err.Error()
	if strings.Contains(msg, "Request timed out") {
		return fmt.Errorf(
			"%s\n\nGitHub release asset downloads are timing out. This is often caused by a network policy blocking github.com downloads.\n"+
				"Workarounds:\n"+
				"- Provide a local template: --template /path/to/%s  (or set DEX_TEMPLATE_TGZ)\n"+
				"- Provide a direct URL: --template-url https://.../%s (or set DEX_TEMPLATE_URL)\n"+
				"- Increase timeout: set DEX_FETCH_TIMEOUT_MS=60000\n"+
				"- If you hit rate limits, set GITHUB_TOKEN",
			msg, assetName, assetName,
		)
	}
	return err
}

func verifyAssetSHA256(repo, tag, asset, filePath, cache string, sums map[string]string, sumsErr error) error {
	actual, err := core.ComputeFileSHA256(filePath)
	if err != nil {
		if cache == "miss" {
			core.RemoveCachedAsset(filePath)
		}
		return fmt.Errorf("failed to compute SHA-256 for %s: %w", asset, err)
	}

	sidecarDigest, sidecarErr := core.ReadCacheSHA256(filePath)
	if sidecarErr == nil && actual != sidecarDigest {
		core.RemoveCachedAsset(filePath)
		return fmt.Errorf("checksum verification failed for cached %s (expected %s, got %s)", asset, sidecarDigest, actual)
	}

	if cache == "miss" {
		if sumsErr != nil {
			core.RemoveCachedAsset(filePath)
			return fmt.Errorf("failed to fetch SHA256SUMS for %s@%s: %w", repo, tag, sumsErr)
		}
		expected, ok := sums[asset]
		if !ok {
			core.RemoveCachedAsset(filePath)
			return fmt.Errorf("asset %s not found in release SHA256SUMS", asset)
		}
		if actual != expected {
			core.RemoveCachedAsset(filePath)
			return fmt.Errorf("checksum verification failed for %s (expected %s, got %s)", asset, expected, actual)
		}
		if sidecarErr != nil {
			_ = core.WriteCacheSHA256(filePath, actual)
		}
		return nil
	}

	if sumsErr == nil && sums != nil {
		expected, ok := sums[asset]
		if !ok {
			core.RemoveCachedAsset(filePath)
			return fmt.Errorf("asset %s not found in release SHA256SUMS", asset)
		}
		if actual != expected {
			core.RemoveCachedAsset(filePath)
			return fmt.Errorf("checksum verification failed for %s (expected %s, got %s)", asset, expected, actual)
		}
		if sidecarErr != nil {
			_ = core.WriteCacheSHA256(filePath, actual)
		}
		return nil
	}

	if sidecarErr == nil {
		return nil
	}

	if sumsErr != nil {
		return fmt.Errorf("failed to verify cached %s (missing local .sha256 sidecar and failed to fetch SHA256SUMS for %s@%s): %w", asset, repo, tag, sumsErr)
	}
	return fmt.Errorf("failed to verify cached %s: missing verified SHA-256 digest", asset)
}

// CmdScaffold scaffolds a new Dex project into dirArg.
func CmdScaffold(dirArg string, args core.ParsedArgs) error {
	if args.HasFlag("h", "help") {
		fmt.Print(`
Usage: dex scaffold <dir> [options]

Scaffold a new Dex project from release templates and packages.

Options:
  --repo <owner/repo>           GitHub repo containing release templates
  --tag <tag|latest>            Release tag (default: latest)
  --prerelease                  Resolve latest prerelease instead of stable release
  --packages-repo <owner/repo>  GitHub repo containing dex-package-*.tgz assets
  --packages-tag <tag|latest>   Release tag for dex-package-*.tgz assets
  --template <path>             Use local template .tgz instead of GitHub
  --template-url <url>          Download template .tgz from a URL (skips GitHub)
  --template-sha256 <hex>       Expected SHA-256 hex digest for --template-url
  --no-install                  Do not run bun install
  --no-cache, --fresh           Bypass local template cache
  -h, --help                    Show help
`)
		return nil
	}

	if strings.TrimSpace(dirArg) == "" {
		return errors.New("usage: dex scaffold <dir>")
	}

	destDir, err := core.Step("Prepare destination directory", func() (string, error) {
		resolved, err := filepath.Abs(dirArg)
		if err != nil {
			return "", err
		}
		if err := os.MkdirAll(resolved, 0o755); err != nil {
			return "", err
		}
		entries, err := os.ReadDir(resolved)
		if err != nil {
			return "", err
		}
		if len(entries) > 0 {
			return "", fmt.Errorf("destination is not empty: %s", resolved)
		}
		return resolved, nil
	})
	if err != nil {
		return err
	}

	const assetName = "dex-template-spa.tgz"
	prerelease := args.HasFlag("prerelease")
	channel := "latest"
	if prerelease {
		channel = "prerelease"
	}

	rawTag, err := normalizeAndValidateTagInput(args.GetFlag("tag"))
	if err != nil {
		return err
	}
	rawPkgTag, err := normalizeAndValidateTagInput(core.PackageTagFromEnvOrFlag(args))
	if err != nil {
		return err
	}

	localTemplate, err := templatePathFromEnvOrFlag(args)
	if err != nil {
		return err
	}
	templateURL, err := templateURLFromEnvOrFlag(args)
	if err != nil {
		return err
	}
	templateSHA256, err := templateSHA256FromEnvOrFlag(args)
	if err != nil {
		return err
	}
	noCache := args.HasFlag("no-cache", "fresh")

	tmpl, err := core.Step(fmt.Sprintf("Resolve template (%s)", assetName), func() (resolvedTemplate, error) {
		if localTemplate != "" {
			if !fileExists(localTemplate) {
				return resolvedTemplate{}, fmt.Errorf("template not found: %s", localTemplate)
			}
			fmt.Printf("   template source: local (%s)\n", localTemplate)
			return resolvedTemplate{path: localTemplate, source: "local"}, nil
		}

		if templateURL != "" {
			p, cache, err := core.GetTemplateTgzPathFromURLWithSHA256(templateURL, templateSHA256, noCache)
			if err != nil {
				return resolvedTemplate{}, err
			}
			fmt.Printf("   template source: url (%s)\n", templateURL)
			fmt.Printf("   template cache: %s\n", cache)
			return resolvedTemplate{path: p, source: "url"}, nil
		}

		repo, err := core.RepoFromEnvOrFlag(args)
		if err != nil {
			return resolvedTemplate{}, err
		}
		tag := rawTag
		if tag == "" {
			tag = "latest"
		}
		if tag == "prerelease" {
			prerelease = true
			channel = "prerelease"
		}
		if tag == "latest" || tag == "prerelease" {
			resolvedTag, err := resolveReleaseTag(repo, prerelease)
			if err != nil {
				return resolvedTemplate{}, formatGitHubTimeoutErr(err, assetName)
			}
			if resolvedTag == "" {
				return resolvedTemplate{}, fmt.Errorf("could not determine latest release tag for %s", repo)
			}
			tag = normalizeVersionTag(resolvedTag)
			if err := core.ValidateTag(tag); err != nil {
				return resolvedTemplate{}, err
			}
		}

		p, cache, err := core.GetTemplateTgzPath(repo, tag, assetName, noCache)
		if err != nil {
			return resolvedTemplate{}, formatGitHubTimeoutErr(err, assetName)
		}

		sums, sumsErr := fetchReleaseSHA256Sums(repo, tag)
		if err := verifyAssetSHA256(repo, tag, assetName, p, cache, sums, sumsErr); err != nil {
			if cache == "miss" {
				core.RemoveCachedAsset(p)
			}
			return resolvedTemplate{}, err
		}

		fmt.Printf("   template source: github (%s@%s)\n", repo, tag)
		fmt.Printf("   template cache: %s\n", cache)
		return resolvedTemplate{path: p, source: "github", repo: repo, tag: tag}, nil
	})
	if err != nil {
		return err
	}

	if err := core.StepRun("Extract template", func() error {
		return core.ExtractTemplate(tmpl.path, destDir)
	}); err != nil {
		return err
	}

	if err := core.StepRun("Finalize project files", func() error {
		return setPackageName(destDir)
	}); err != nil {
		return err
	}

	if err := core.StepRun("Fetch framework packages", func() error {
		pkgRepo, err := resolvePackageRepo(args)
		if err != nil {
			return err
		}

		pkgTag := rawPkgTag
		if pkgTag == "" {
			if tmpl.source == "github" && tmpl.tag != "" {
				pkgTag = tmpl.tag
			} else if rawTag != "" {
				pkgTag = rawTag
			}
		}
		if pkgTag == "prerelease" {
			prerelease = true
			channel = "prerelease"
		}
		if pkgTag == "" || pkgTag == "latest" || pkgTag == "prerelease" {
			resolvedTag, err := resolveReleaseTag(pkgRepo, prerelease)
			if err != nil {
				return formatGitHubTimeoutErr(err, "dex-package-*.tgz")
			}
			if resolvedTag == "" {
				return fmt.Errorf("could not determine latest release tag for %s", pkgRepo)
			}
			pkgTag = resolvedTag
		}
		pkgTag = normalizeVersionTag(pkgTag)
		if err := core.ValidateTag(pkgTag); err != nil {
			return err
		}

		versions, hashes, err := downloadAndExtractPackages(destDir, pkgRepo, pkgTag, core.DefaultPackages, noCache)
		if err != nil {
			return err
		}

		if err := writePackagesIndex(destDir, core.DefaultPackages); err != nil {
			return err
		}
		if err := updateDexPackageVersions(destDir, versions); err != nil {
			return err
		}

		templateVersion := "unknown"
		releaseTag := pkgTag
		if tmpl.source == "github" && tmpl.tag != "" {
			templateVersion = tmpl.tag
			releaseTag = tmpl.tag
		}
		return core.WriteDexMetadataWithHashes(destDir, templateVersion, releaseTag, channel, hashes)
	}); err != nil {
		return err
	}

	if err := core.StepRun("Verify scaffolded files", func() error {
		warnings := runScaffoldChecks(destDir, core.DefaultPackages)
		if len(warnings) > 0 {
			fmt.Fprintln(os.Stderr, "\n⚠ Scaffold checks reported issues:")
			for _, w := range warnings {
				fmt.Fprintf(os.Stderr, "  - %s\n", w)
			}
		}
		return nil
	}); err != nil {
		return err
	}

	if !args.HasFlag("no-install") {
		if err := runBunInstallFunc(destDir); err != nil {
			return err
		}
	} else {
		fmt.Printf("\nℹ Skipping install (use bun install in %s)\n", destDir)
	}

	fmt.Printf("\nScaffolded spa project in %s\n", destDir)
	return nil
}

func normalizeVersionTag(tag string) string {
	if !strings.HasPrefix(tag, "v") && semverStartRe.MatchString(tag) {
		return "v" + tag
	}
	return tag
}

func normalizeAndValidateTagInput(tag string) (string, error) {
	tag = strings.TrimSpace(tag)
	if tag == "" || tag == "latest" || tag == "prerelease" {
		return tag, nil
	}
	tag = normalizeVersionTag(tag)
	if err := core.ValidateTag(tag); err != nil {
		return "", err
	}
	return tag, nil
}

func copyFile(dstRoot, src, dst string) error {
	if err := core.AssertNoSymlinkPath(dstRoot, dst); err != nil {
		return err
	}
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}

	perm := info.Mode().Perm()
	if perm == 0 {
		perm = 0o644
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func resolvePackageRepo(args core.ParsedArgs) (string, error) {
	pkgRepo, err := core.PackageRepoFromEnvOrFlag(args)
	if err != nil {
		return "", err
	}
	if pkgRepo != "" {
		return pkgRepo, nil
	}
	return core.RepoFromEnvOrFlag(args)
}

func detectInstalledPackages(root string) []string {
	packagesDir := filepath.Join(root, "packages")
	var result []string
	seen := make(map[string]bool)

	if entries, err := os.ReadDir(packagesDir); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			name := entry.Name()
			if name == "node_modules" || name == "adapters" || strings.HasPrefix(name, ".") {
				continue
			}
			if fileExists(filepath.Join(packagesDir, name, "package.json")) {
				if !seen[name] {
					seen[name] = true
					result = append(result, name)
				}
			}
		}
	}

	for _, pkg := range core.ResolveEnabledPackages(root) {
		if !seen[pkg] {
			seen[pkg] = true
			result = append(result, pkg)
		}
	}
	return result
}

func detectInstalledAdapters(root string) []string {
	adaptersDir := filepath.Join(root, "packages", "adapters")
	entries, err := os.ReadDir(adaptersDir)
	if err != nil {
		return nil
	}
	var result []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if name == "node_modules" || strings.HasPrefix(name, ".") {
			continue
		}
		if validatePackageName(name) != nil {
			continue
		}
		if fileExists(filepath.Join(adaptersDir, name, "package.json")) {
			result = append(result, name)
		}
	}
	return result
}

type assetRequest struct {
	name          string
	label         string
	asset         string
	targetBaseDir string
	hashKey       string
}

func buildAssetRequests(root string, packages, adapters []string) []assetRequest {
	requests := make([]assetRequest, 0, len(packages)+len(adapters))
	packagesDir := filepath.Join(root, "packages")
	for _, pkg := range packages {
		requests = append(requests, assetRequest{
			name:          pkg,
			label:         "package",
			asset:         fmt.Sprintf("dex-package-%s.tgz", pkg),
			targetBaseDir: packagesDir,
			hashKey:       pkg,
		})
	}
	adaptersDir := filepath.Join(root, "packages", "adapters")
	for _, adapter := range adapters {
		requests = append(requests, assetRequest{
			name:          adapter,
			label:         "adapter",
			asset:         fmt.Sprintf("dex-adapter-%s.tgz", adapter),
			targetBaseDir: adaptersDir,
			hashKey:       "adapters/" + adapter,
		})
	}
	return requests
}

func readPackageJSONMeta(pkgDir string) (name, version string) {
	data, err := os.ReadFile(filepath.Join(pkgDir, "package.json"))
	if err != nil {
		return "", ""
	}
	var parsed struct {
		Name    string `json:"name"`
		Version string `json:"version"`
	}
	if json.Unmarshal(data, &parsed) != nil {
		return "", ""
	}
	return strings.TrimSpace(parsed.Name), strings.TrimSpace(parsed.Version)
}

func collectAdapterPackageNames(root string, adapters []string, extractedNames map[string]string) []string {
	var names []string
	seen := make(map[string]bool)
	for _, adapter := range adapters {
		name := extractedNames["adapters/"+adapter]
		if name == "" {
			name, _ = readPackageJSONMeta(filepath.Join(root, "packages", "adapters", adapter))
		}
		if name != "" && !seen[name] {
			seen[name] = true
			names = append(names, name)
		}
	}
	return names
}

func downloadAndExtractPackages(root, repo, tag string, packages []string, noCache bool) (map[string]string, map[string]string, error) {
	requests := buildAssetRequests(root, packages, nil)
	_, versions, hashes, err := downloadAndExtractAssets(root, repo, tag, requests, noCache)
	return versions, hashes, err
}

func downloadAndExtractAdapters(root, repo, tag string, adapters []string, noCache bool) (map[string]string, map[string]string, map[string]string, error) {
	requests := buildAssetRequests(root, nil, adapters)
	return downloadAndExtractAssets(root, repo, tag, requests, noCache)
}

func downloadAndExtractAssets(root, repo, tag string, requests []assetRequest, noCache bool) (map[string]string, map[string]string, map[string]string, error) {
	if len(requests) == 0 {
		return map[string]string{}, map[string]string{}, map[string]string{}, nil
	}

	type assetEntry struct {
		req       assetRequest
		cachePath string
		cache     string
	}

	entries := make([]assetEntry, len(requests))
	var missIndices []int
	for i, req := range requests {
		if err := validatePackageName(req.name); err != nil {
			return nil, nil, nil, err
		}
		cachePath, hit, err := core.CheckTemplateCache(repo, tag, req.asset, noCache)
		if err != nil {
			return nil, nil, nil, err
		}
		cacheState := "miss"
		if hit {
			cacheState = "hit"
		} else {
			missIndices = append(missIndices, i)
		}
		entries[i] = assetEntry{
			req:       req,
			cachePath: cachePath,
			cache:     cacheState,
		}
	}

	sums, sumsErr := fetchReleaseSHA256Sums(repo, tag)
	if len(missIndices) > 0 && sumsErr != nil {
		return nil, nil, nil, fmt.Errorf("failed to fetch SHA256SUMS for %s@%s: %w", repo, tag, sumsErr)
	}

	if len(missIndices) > 0 {
		rel, err := core.GitHubRelease(repo, tag)
		if err != nil {
			return nil, nil, nil, err
		}

		const maxWorkers = 4
		workers := min(maxWorkers, len(missIndices))
		jobs := make(chan int, len(missIndices))
		for _, idx := range missIndices {
			jobs <- idx
		}
		close(jobs)

		var (
			mu       sync.Mutex
			firstErr error
			wg       sync.WaitGroup
		)
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for idx := range jobs {
					mu.Lock()
					failed := firstErr != nil
					mu.Unlock()
					if failed {
						return
					}
					p, dlErr := core.DownloadReleaseAsset(rel, repo, tag, entries[idx].req.asset, false)
					if dlErr != nil {
						mu.Lock()
						if firstErr == nil {
							firstErr = dlErr
						}
						mu.Unlock()
						return
					}
					entries[idx].cachePath = p
				}
			}()
		}
		wg.Wait()
		if firstErr != nil {
			return nil, nil, nil, firstErr
		}
	}

	extractedNames := make(map[string]string)
	versions := make(map[string]string)
	hashes := make(map[string]string)
	for _, ent := range entries {
		req := ent.req
		if err := verifyAssetSHA256(repo, tag, req.asset, ent.cachePath, ent.cache, sums, sumsErr); err != nil {
			if ent.cache == "miss" {
				core.RemoveCachedAsset(ent.cachePath)
			}
			return nil, nil, nil, err
		}
		fmt.Printf("   %s %s: %s (%s)\n", req.label, req.name, ent.cache, req.asset)

		if err := core.AssertNoSymlinkPath(root, req.targetBaseDir); err != nil {
			return nil, nil, nil, err
		}
		if err := os.MkdirAll(req.targetBaseDir, 0o755); err != nil {
			return nil, nil, nil, err
		}

		outDir, err := core.SafeJoin(req.targetBaseDir, req.name)
		if err != nil {
			return nil, nil, nil, err
		}
		if err := core.AssertNoSymlinkPath(root, outDir); err != nil {
			return nil, nil, nil, err
		}
		tmpExtract, err := os.MkdirTemp(req.targetBaseDir, fmt.Sprintf(".tmp-%s-*", req.name))
		if err != nil {
			return nil, nil, nil, err
		}
		if err := core.ExtractTemplate(ent.cachePath, tmpExtract); err != nil {
			_ = os.RemoveAll(tmpExtract)
			return nil, nil, nil, err
		}

		var backupParent string
		var backupDir string
		hasBackup := false
		if _, statErr := os.Lstat(outDir); statErr == nil {
			backupParent, err = os.MkdirTemp(req.targetBaseDir, fmt.Sprintf(".bak-%s-*", req.name))
			if err != nil {
				_ = os.RemoveAll(tmpExtract)
				return nil, nil, nil, err
			}
			backupDir = filepath.Join(backupParent, req.name)
			if err := osRename(outDir, backupDir); err != nil {
				_ = os.RemoveAll(backupParent)
				_ = os.RemoveAll(tmpExtract)
				return nil, nil, nil, err
			}
			hasBackup = true
		} else if !os.IsNotExist(statErr) {
			_ = os.RemoveAll(tmpExtract)
			return nil, nil, nil, statErr
		}
		if err := osRename(tmpExtract, outDir); err != nil {
			_ = os.RemoveAll(tmpExtract)
			if hasBackup {
				_ = osRename(backupDir, outDir)
				_ = os.RemoveAll(backupParent)
			}
			return nil, nil, nil, err
		}
		if hasBackup {
			_ = os.RemoveAll(backupParent)
		}

		dirHash, hashErr := core.ComputeDirSHA256(outDir)
		if hashErr != nil {
			return nil, nil, nil, fmt.Errorf("failed to compute SHA-256 for %s: %w", req.hashKey, hashErr)
		}
		hashes[req.hashKey] = dirHash

		pkgName, pkgVersion := readPackageJSONMeta(outDir)
		if pkgName != "" {
			extractedNames[req.hashKey] = pkgName
			if pkgVersion != "" {
				versions[pkgName] = pkgVersion
			}
		}
	}

	return extractedNames, versions, hashes, nil
}

func runBunInstall(root string) error {
	return core.StepRun("Install dependencies (bun install)", func() error {
		bunCmd, bunEnv := runner.ResolveBunCmd()
		if _, err := exec.LookPath(bunCmd); err != nil {
			return errors.New("bun not found in PATH (pass --no-install to skip)")
		}
		cmd := exec.Command(bunCmd, "install")
		cmd.Dir = root
		cmd.Env = bunEnv
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		cmd.Stdin = os.Stdin
		return cmd.Run()
	})
}

func writeFileIfMissing(rootDir, path, content string) error {
	if rootDir != "" {
		if err := core.AssertNoSymlinkPath(rootDir, path); err != nil {
			return err
		}
	}
	info, err := os.Lstat(path)
	if err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to follow symlink: %s", path)
		}
		return nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(content), 0o644)
}

type starterFile struct {
	relPath string
	path    string
	exists  bool
	content string
}

func plannedStarterFiles(root string, packages []string) []starterFile {
	var out []starterFile
	if slices.Contains(packages, "router") {
		if !fileExists(filepath.Join(root, "web", "pages")) {
			rel := filepath.Join("web", "pages", "index.tsx")
			full := filepath.Join(root, rel)
			out = append(out, starterFile{
				relPath: rel,
				path:    full,
				exists:  fileExists(full),
				content: `export const metadata = { title: 'Dex App' }

export default function Page() {
	return (
		<main className="max-w-2xl mx-auto px-6 py-16 space-y-4">
			<h1 className="text-3xl font-semibold">Dex App</h1>
			<p>Edit web/pages/index.tsx to get started.</p>
		</main>
	)
}
`,
			})
		}
		cssRel := filepath.Join("web", "styles", "index.css")
		cssFull := filepath.Join(root, cssRel)
		out = append(out, starterFile{
			relPath: cssRel,
			path:    cssFull,
			exists:  fileExists(cssFull),
			content: "@import \"tailwindcss\";\n",
		})
	}

	if slices.Contains(packages, "server") && !fileExists(filepath.Join(root, "routes", "api")) {
		rel := filepath.Join("routes", "api", "index.ts")
		full := filepath.Join(root, rel)
		out = append(out, starterFile{
			relPath: rel,
			path:    full,
			exists:  fileExists(full),
			content: `import { Elysia } from 'elysia'

export const apiRoutes = () =>
	new Elysia({ prefix: '/v1' }).get('/health', () => ({ ok: true }))
`,
		})
	}

	if slices.Contains(packages, "pie") && !fileExists(filepath.Join(root, "lib", "api.ts")) {
		rel := filepath.Join("lib", "api.ts")
		full := filepath.Join(root, rel)
		out = append(out, starterFile{
			relPath: rel,
			path:    full,
			exists:  fileExists(full),
			content: `import { createPie } from '@dex/pie'
import type { ApiRoutes } from '../.dex/generated/api'

export const api = createPie<ApiRoutes>({
	prefix: '/api',
})
`,
		})
	}

	return out
}

func scaffoldMissingStarterFiles(root string, packages []string) error {
	for _, sf := range plannedStarterFiles(root, packages) {
		if err := writeFileIfMissing(root, sf.path, sf.content); err != nil {
			return err
		}
	}
	return nil
}

func mergePackageHashes(existing, updated map[string]string) map[string]string {
	merged := make(map[string]string, len(existing)+len(updated))
	for k, v := range existing {
		if v != "" {
			merged[k] = v
		}
	}
	for k, v := range updated {
		if v != "" {
			merged[k] = v
		}
	}
	return merged
}

func filterModifiedAssets(baseDir string, names []string, hashKeyPrefix string, meta *core.DexMetadata, force bool) (toUpdate []string, skipped map[string]bool, missing []string) {
	skipped = make(map[string]bool)
	for _, name := range names {
		assetDir := filepath.Join(baseDir, name)
		hashKey := hashKeyPrefix + name
		if !force && meta != nil && meta.PackageHashes[hashKey] != "" {
			if info, statErr := os.Lstat(assetDir); statErr == nil && info.IsDir() {
				curHash, hashErr := core.ComputeDirSHA256(assetDir)
				if hashErr != nil || curHash != meta.PackageHashes[hashKey] {
					skipped[name] = true
					continue
				}
			}
		}
		if !fileExists(filepath.Join(assetDir, "package.json")) {
			missing = append(missing, name)
		}
		toUpdate = append(toUpdate, name)
	}
	return toUpdate, skipped, missing
}

func filterModifiedPackages(root string, packages []string, meta *core.DexMetadata, force bool) (toUpdate []string, skipped map[string]bool, missing []string) {
	return filterModifiedAssets(filepath.Join(root, "packages"), packages, "", meta, force)
}

func filterModifiedAdapters(root string, adapters []string, meta *core.DexMetadata, force bool) (toUpdate []string, skipped map[string]bool, missing []string) {
	return filterModifiedAssets(filepath.Join(root, "packages", "adapters"), adapters, "adapters/", meta, force)
}

// CmdSync upgrades framework packages under packages/ with SHA-256 customization protection.
func CmdSync(args core.ParsedArgs) error {
	if args.HasFlag("h", "help") {
		fmt.Print(`
Usage: dex sync [options]

Upgrade framework packages in packages/ while protecting locally modified packages.

Options:
  --dry-run           Print packages that would be upgraded/added/skipped without modifying disk
  --tag <tag>         Target release tag to sync to (default: latest)
  --prerelease        Resolve latest prerelease instead of stable release
  --force             Overwrite locally modified packages and re-sync even if on target version
  --repo <repo>       GitHub repo (default: patrickaigbogun/dex)
  --no-install        Do not run bun install
  --no-cache, --fresh Bypass local cache
  -h, --help          Show help
`)
		return nil
	}

	found, err := core.Step("Locate project", func() (*core.ProjectLocation, error) {
		cwd, err := os.Getwd()
		if err != nil {
			return nil, err
		}
		proj, err := core.FindProjectRoot(cwd)
		if err != nil {
			return nil, err
		}
		if proj == nil {
			return nil, errors.New("Not in a Dex project (missing config/core/index.*)")
		}
		return proj, nil
	})
	if err != nil {
		return err
	}

	return syncPackagesOnly(found, args)
}

func syncPackagesOnly(found *core.ProjectLocation, args core.ParsedArgs) error {
	meta, err := core.GetTemplateMetadata(found.Root)
	if err != nil {
		return err
	}
	var currentTag string
	if meta != nil {
		currentTag = meta.Version
		if currentTag == "" || currentTag == "unknown" {
			currentTag = meta.ReleaseTag
		}
		if currentTag != "" {
			currentTag = normalizeVersionTag(currentTag)
		}
	}

	repo, err := resolvePackageRepo(args)
	if err != nil {
		return err
	}

	explicitPrerelease := args.HasFlag("prerelease")
	rawExplicitTag := args.GetFlag("tag", "packages-tag")
	if rawExplicitTag == "" {
		rawExplicitTag = os.Getenv("DEX_PACKAGE_TAG")
	}
	explicitTag, err := normalizeAndValidateTagInput(rawExplicitTag)
	if err != nil {
		return err
	}
	prerelease := explicitPrerelease
	if !prerelease && explicitTag == "" && meta != nil && meta.Channel == "prerelease" {
		prerelease = true
	}

	targetTag := explicitTag
	if targetTag == "prerelease" {
		prerelease = true
	}
	if targetTag == "" || targetTag == "latest" || targetTag == "prerelease" {
		targetTag, err = core.Step("Fetch latest release info", func() (string, error) {
			rel, err := resolveReleaseTag(repo, prerelease)
			if err != nil || rel == "" {
				if err != nil {
					return "", err
				}
				return "", fmt.Errorf("could not determine latest release tag for %s", repo)
			}
			return rel, nil
		})
		if err != nil {
			return err
		}
	}

	targetTag = normalizeVersionTag(targetTag)
	if err := core.ValidateTag(targetTag); err != nil {
		return err
	}

	channel := "latest"
	if prerelease {
		channel = "prerelease"
	}
	tagLabel := channel
	if !prerelease && explicitTag != "" && explicitTag != "latest" {
		tagLabel = targetTag
	}

	packages := detectInstalledPackages(found.Root)
	adapters := detectInstalledAdapters(found.Root)
	dryRun := args.HasFlag("dry-run")
	force := args.HasFlag("force")

	packagesToSync, skippedSet, missingPackages := filterModifiedPackages(found.Root, packages, meta, force)
	adaptersToSync, skippedAdapters, _ := filterModifiedAdapters(found.Root, adapters, meta, force)
	missingAny := len(missingPackages) > 0

	if dryRun {
		fromLabel := currentTag
		if fromLabel == "" {
			fromLabel = "untracked"
		}
		fmt.Printf("\nDry run: packages for %s (%s -> %s):\n", found.Root, fromLabel, targetTag)
		for _, pkg := range packages {
			pkgDir := filepath.Join(found.Root, "packages", pkg)
			if skippedSet[pkg] {
				fmt.Printf("  - %s: %s -> %s (skip: local modifications; pass --force to overwrite)\n", pkg, fromLabel, targetTag)
			} else if fileExists(pkgDir) {
				fmt.Printf("  - %s: %s -> %s (upgrade)\n", pkg, fromLabel, targetTag)
			} else {
				fmt.Printf("  - %s: (not installed) -> %s (add)\n", pkg, targetTag)
			}
		}
		for _, adapter := range adapters {
			if skippedAdapters[adapter] {
				fmt.Printf("  - adapters/%s: %s -> %s (skip: local modifications; pass --force to overwrite)\n", adapter, fromLabel, targetTag)
			} else {
				fmt.Printf("  - adapters/%s: %s -> %s (upgrade)\n", adapter, fromLabel, targetTag)
			}
		}
		return nil
	}

	if currentTag == targetTag && !force {
		if !missingAny {
			fmt.Printf("\nProject packages are already up to date with %s (%s) ✓\n", targetTag, tagLabel)
			fmt.Println("Use `dex sync --force` to re-sync packages.")
			return nil
		}
		packagesToSync = missingPackages
		adaptersToSync = nil
	}

	for _, pkg := range packages {
		if skippedSet[pkg] {
			fmt.Fprintf(os.Stderr, "⚠ Skipping packages/%s: local modifications detected. Pass --force to overwrite.\n", pkg)
		}
	}
	for _, adapter := range adapters {
		if skippedAdapters[adapter] {
			fmt.Fprintf(os.Stderr, "⚠ Skipping packages/adapters/%s: local modifications detected. Pass --force to overwrite.\n", adapter)
		}
	}

	if len(packagesToSync) == 0 && len(adaptersToSync) == 0 {
		fmt.Println("\nNo packages upgraded (all modified packages skipped; pass --force to overwrite).")
		return nil
	}

	var existingHashes map[string]string
	if meta != nil {
		existingHashes = meta.PackageHashes
	}

	noCache := args.HasFlag("no-cache", "fresh")
	if err := core.StepRun(fmt.Sprintf("Upgrade framework packages (%s@%s)", repo, targetTag), func() error {
		requests := buildAssetRequests(found.Root, packagesToSync, adaptersToSync)
		extractedNames, versions, newHashes, err := downloadAndExtractAssets(found.Root, repo, targetTag, requests, noCache)
		if err != nil {
			return err
		}
		if err := writePackagesIndex(found.Root, packages); err != nil {
			return err
		}
		adapterPkgNames := collectAdapterPackageNames(found.Root, adapters, extractedNames)
		if err := updateProjectPackageJSONWithAdapters(found.Root, packages, adapterPkgNames, versions, true, len(adapters) > 0); err != nil {
			return err
		}
		mergedHashes := mergePackageHashes(existingHashes, newHashes)
		return core.WriteDexMetadataWithHashes(found.Root, targetTag, targetTag, channel, mergedHashes)
	}); err != nil {
		return err
	}

	if !args.HasFlag("no-install") {
		if err := runBunInstallFunc(found.Root); err != nil {
			return err
		}
	}

	fmt.Printf("\nUpgraded %d package(s) from %s@%s ✓\n", len(packagesToSync)+len(adaptersToSync), repo, targetTag)
	return nil
}

// CmdTemplate handles `dex template` subcommands (`list`, `cache`, `diff`).
func CmdTemplate(positional []string, args core.ParsedArgs) error {
	if args.HasFlag("h", "help") {
		fmt.Print(`
Usage: dex template <command> [options]

Commands:
  list | ls                   List official and locally cached templates
  cache list | ls             List cached template tarballs and sizes
  cache clean [--all | <tag>] Clear cached template tarballs
  diff [tag]                  Show changed and deleted files for a template tag

Options:
  --repo <owner/repo>         GitHub repo containing release templates
  -h, --help                  Show help
`)
		return nil
	}
	var sub string
	if len(positional) > 1 {
		sub = positional[1]
	}
	templatesDir := filepath.Join(core.CacheRootDir(), "templates")

	if sub == "" || sub == "list" || sub == "ls" {
		fmt.Print("Official templates:\n  - spa\n\n")
		fmt.Printf("Locally cached templates (%s):\n\n", templatesDir)
		if fileExists(templatesDir) {
			repos, err := os.ReadDir(templatesDir)
			if err != nil {
				return err
			}
			for _, repoEnt := range repos {
				if !repoEnt.IsDir() {
					continue
				}
				repoName := strings.ReplaceAll(repoEnt.Name(), "__", "/")
				repoDir := filepath.Join(templatesDir, repoEnt.Name())
				tags, err := os.ReadDir(repoDir)
				if err != nil {
					continue
				}
				for _, tagEnt := range tags {
					if !tagEnt.IsDir() {
						continue
					}
					fmt.Printf("  - %s@%s\n", repoName, tagEnt.Name())
				}
			}
		}
		return nil
	}

	if sub == "cache" {
		var action string
		if len(positional) > 2 {
			action = positional[2]
		}
		if action == "" || action == "list" || action == "ls" {
			fmt.Printf("Cached template assets (%s):\n\n", templatesDir)
			if fileExists(templatesDir) {
				type cachedFile struct {
					path   string
					sizeKB int64
				}
				var files []cachedFile
				_ = filepath.WalkDir(templatesDir, func(p string, d os.DirEntry, err error) error {
					if err != nil || d.IsDir() || strings.HasSuffix(d.Name(), ".sha256") {
						return nil
					}
					rel, relErr := filepath.Rel(templatesDir, p)
					if relErr != nil {
						return nil
					}
					info, statErr := d.Info()
					if statErr != nil {
						return nil
					}
					kb := int64(math.Round(float64(info.Size()) / 1024.0))
					files = append(files, cachedFile{path: rel, sizeKB: kb})
					return nil
				})
				if len(files) == 0 {
					fmt.Println("  (none)")
				} else {
					for _, f := range files {
						fmt.Printf("  - %s (%d KB)\n", f.path, f.sizeKB)
					}
				}
			}
			return nil
		}

		if action == "clean" {
			var tagArg string
			if len(positional) > 3 {
				tagArg = positional[3]
			}
			all := args.HasFlag("all")

			if !all && tagArg == "" {
				return errors.New("usage: dex template cache clean [--all | <tag>]")
			}

			if all {
				if fileExists(templatesDir) {
					if err := os.RemoveAll(templatesDir); err != nil {
						return err
					}
					fmt.Printf("Removed all cached templates from %s ✓\n", templatesDir)
				} else {
					fmt.Println("No cache found.")
				}
				return nil
			}

			if err := core.ValidateTag(tagArg); err != nil {
				return err
			}
			removedCount := 0
			if fileExists(templatesDir) {
				repos, err := os.ReadDir(templatesDir)
				if err != nil {
					return err
				}
				for _, repoEnt := range repos {
					if !repoEnt.IsDir() {
						continue
					}
					tagDir := filepath.Join(templatesDir, repoEnt.Name(), tagArg)
					if fileExists(tagDir) {
						if err := os.RemoveAll(tagDir); err != nil {
							return err
						}
						removedCount++
						fmt.Printf("Removed cached template %s@%s ✓\n", repoEnt.Name(), tagArg)
					}
				}
			}
			if removedCount == 0 {
				fmt.Printf("No cached template found for tag %s\n", tagArg)
			}
			return nil
		}

		return fmt.Errorf("unknown template cache action: %s (expected list or clean)", action)
	}

	if sub == "diff" {
		repo, err := core.RepoFromEnvOrFlag(args)
		if err != nil {
			return err
		}
		tag := "latest"
		if len(positional) > 2 && positional[2] != "" {
			tag = positional[2]
		}
		if tag == "latest" {
			latest, err := core.GetLatestReleaseTag(repo)
			if err != nil || latest == "" {
				return fmt.Errorf("could not determine latest release tag for %s", repo)
			}
			tag = latest
		}
		tag = normalizeVersionTag(tag)

		diff, err := core.FetchTemplateDiff(repo, tag)
		if err != nil || diff == nil {
			return fmt.Errorf("diff not found for %s@%s", repo, tag)
		}

		deleted := diff.DeletedFiles
		if deleted == nil {
			deleted = []string{}
		}
		changed := diff.ChangedFiles
		if changed == nil {
			changed = []string{}
		}
		out := struct {
			Version         string   `json:"version"`
			PreviousVersion *string  `json:"previousVersion"`
			ChangedFiles    []string `json:"changedFiles"`
			DeletedFiles    []string `json:"deletedFiles"`
		}{
			Version:         diff.Version,
			PreviousVersion: diff.PreviousVersion,
			ChangedFiles:    changed,
			DeletedFiles:    deleted,
		}
		encoded, err := json.MarshalIndent(out, "", "  ")
		if err != nil {
			return err
		}
		fmt.Println(string(encoded))
		return nil
	}

	return fmt.Errorf("unknown template command: %s", sub)
}
