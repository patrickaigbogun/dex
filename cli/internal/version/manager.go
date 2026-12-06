package version

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

func GetDexHome() string {
	if fromEnv := os.Getenv("DEX_HOME"); fromEnv != "" && strings.TrimSpace(fromEnv) != "" {
		if abs, err := filepath.Abs(fromEnv); err == nil {
			return abs
		}
		return fromEnv
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ".dex"
	}
	return filepath.Join(home, ".dex")
}

func GetHostPlatformAsset() (osName, archName, ext, asset string, err error) {
	switch runtime.GOOS {
	case "linux":
		osName = "linux"
	case "darwin":
		osName = "darwin"
	case "windows":
		osName = "windows"
	default:
		return "", "", "", "", fmt.Errorf("unsupported OS platform: %s", runtime.GOOS)
	}

	switch runtime.GOARCH {
	case "amd64":
		archName = "x64"
	case "arm64":
		archName = "arm64"
	default:
		return "", "", "", "", fmt.Errorf("unsupported CPU architecture: %s", runtime.GOARCH)
	}

	if osName == "windows" {
		ext = ".exe"
	} else {
		ext = ""
	}

	asset = fmt.Sprintf("dex-%s-%s%s", osName, archName, ext)
	return osName, archName, ext, asset, nil
}

func atomicSymlink(target, linkPath string) error {
	tmpLink := fmt.Sprintf("%s.tmp-%d-%d", linkPath, os.Getpid(), time.Now().UnixNano())
	_ = os.Remove(tmpLink)
	if err := os.Symlink(target, tmpLink); err != nil {
		return err
	}
	if err := os.Rename(tmpLink, linkPath); err != nil {
		_ = os.Remove(tmpLink)
		return err
	}
	return nil
}

func SetActiveDexVersion(dexHome, version, ext string) error {
	if err := core.ValidateTag(version); err != nil {
		return err
	}
	versionsDir := filepath.Join(dexHome, "versions")
	targetVersionDir := filepath.Join(versionsDir, version)
	if err := core.AssertNoSymlinkPath(dexHome, targetVersionDir); err != nil {
		return err
	}
	targetBinary := filepath.Join(targetVersionDir, fmt.Sprintf("dex%s", ext))

	if info, err := os.Lstat(targetBinary); err != nil {
		return fmt.Errorf("version %s is not installed (expected %s)", version, targetBinary)
	} else if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to activate symlinked binary: %s", targetBinary)
	}

	binDir := filepath.Join(dexHome, "bin")
	if err := core.AssertNoSymlinkPath(dexHome, binDir); err != nil {
		return err
	}
	if err := os.MkdirAll(binDir, 0755); err != nil {
		return err
	}

	currentLink := filepath.Join(dexHome, "current")
	binDex := filepath.Join(binDir, fmt.Sprintf("dex%s", ext))

	if runtime.GOOS == "windows" {
		_ = os.RemoveAll(currentLink)
		if err := os.Symlink(targetVersionDir, currentLink); err != nil {
			return fmt.Errorf("failed to symlink %s -> %s: %w", currentLink, targetVersionDir, err)
		}
		cmdContent := "@echo off\r\n\"%~dp0\\..\\current\\dex.exe\" %*\r\n"
		if err := os.WriteFile(filepath.Join(binDir, "dex.cmd"), []byte(cmdContent), 0755); err != nil {
			return err
		}
	} else {
		if err := atomicSymlink(targetVersionDir, currentLink); err != nil {
			return err
		}
		if err := atomicSymlink(filepath.Join(currentLink, "dex"), binDex); err != nil {
			return err
		}
		if err := os.Chmod(targetBinary, 0755); err != nil {
			return err
		}
	}

	return nil
}

func CmdVersions() error {
	dexHome := GetDexHome()
	versionsDir := filepath.Join(dexHome, "versions")
	if err := core.AssertNoSymlinkPath(dexHome, versionsDir); err != nil {
		return err
	}
	if _, err := os.Stat(versionsDir); err != nil {
		fmt.Printf("No versions installed in %s\n", dexHome)
		return nil
	}

	entries, err := os.ReadDir(versionsDir)
	if err != nil {
		return err
	}

	var activeVersion string
	currentLink := filepath.Join(dexHome, "current")
	if target, err := os.Readlink(currentLink); err == nil {
		activeVersion = filepath.Base(target)
	}

	if len(entries) == 0 {
		fmt.Printf("No versions installed in %s\n", dexHome)
		return nil
	}

	fmt.Printf("Dex installed versions (%s):\n\n", dexHome)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		v := entry.Name()
		if v == activeVersion {
			fmt.Printf("  * %s (active)\n", v)
		} else {
			fmt.Printf("    %s\n", v)
		}
	}
	return nil
}

func CmdUse(versionArg string) error {
	if strings.TrimSpace(versionArg) == "" {
		return fmt.Errorf("usage: dex use <version> (e.g. dex use v0.2.0)")
	}
	tag := strings.TrimSpace(versionArg)
	if !strings.HasPrefix(tag, "v") {
		// check if numeric
		if _, _, ok := ParseSemverLikeTag(tag); ok {
			tag = "v" + tag
		}
	}
	if err := core.ValidateTag(tag); err != nil {
		return err
	}
	dexHome := GetDexHome()
	_, _, ext, _, err := GetHostPlatformAsset()
	if err != nil {
		return err
	}
	if err := SetActiveDexVersion(dexHome, tag, ext); err != nil {
		return err
	}
	fmt.Printf("Now using Dex %s ✓\n", tag)
	return nil
}

func CmdVersion(cliVersion string, showTemplate bool, cwd string) error {
	cleanVer := cliVersion
	if strings.HasPrefix(cleanVer, "v") {
		cleanVer = cleanVer[1:]
	}
	fmt.Printf("dex %s\n", cleanVer)

	if showTemplate {
		projectRoot := cwd
		if loc, findErr := core.FindProjectRoot(cwd); findErr == nil && loc != nil {
			projectRoot = loc.Root
		}
		metaPath := filepath.Join(projectRoot, ".dex", "metadata.json")
		data, err := os.ReadFile(metaPath)
		if err != nil {
			return fmt.Errorf("not in a scaffolded project (missing .dex/metadata.json)")
		}
		var meta struct {
			TemplateVersion string `json:"templateVersion"`
			Version         string `json:"version"`
		}
		if err := json.Unmarshal(data, &meta); err != nil {
			return fmt.Errorf("invalid .dex/metadata.json: %w", err)
		}
		tVer := meta.TemplateVersion
		if tVer == "" {
			tVer = meta.Version
		}
		if tVer == "" {
			return fmt.Errorf("template version not found in .dex/metadata.json")
		}
		fmt.Printf("template: %s\n", tVer)
	}
	return nil
}

var fetchReleaseSHA256Sums = core.FetchReleaseSHA256Sums

func CmdUpdate(
	targetTag string,
	repo string,
	force bool,
	cliVersion string,
	resolveLatest func(repo string) (string, error),
	downloadFile func(url, dest string) error,
) error {
	if repo == "" {
		repo = "patrickaigbogun/dex"
	}
	dexHome := GetDexHome()
	_, _, ext, asset, err := GetHostPlatformAsset()
	if err != nil {
		return err
	}

	targetTag = strings.TrimSpace(targetTag)
	if targetTag == "prerelease" {
		resolved, err := core.GetLatestPrereleaseTag(repo)
		if err != nil {
			return err
		}
		targetTag = resolved
	} else if targetTag == "" || targetTag == "latest" {
		if resolveLatest == nil {
			resolveLatest = DefaultResolveLatest
		}
		resolved, err := resolveLatest(repo)
		if err != nil {
			return err
		}
		targetTag = resolved
	}

	if !strings.HasPrefix(targetTag, "v") {
		if _, _, ok := ParseSemverLikeTag(targetTag); ok {
			targetTag = "v" + targetTag
		}
	}
	if err := core.ValidateTag(targetTag); err != nil {
		return err
	}

	currentVer := cliVersion
	if currentVer != "" {
		if !strings.HasPrefix(currentVer, "v") {
			currentVer = "v" + currentVer
		}
		if currentVer == targetTag && !force {
			fmt.Printf("Already on %s (latest) ✓\n", targetTag)
			return nil
		}
	}

	if err := core.AssertNoSymlinkPath(dexHome, dexHome); err != nil {
		return err
	}
	if err := os.MkdirAll(dexHome, 0755); err != nil {
		return err
	}

	versionDir := filepath.Join(dexHome, "versions", targetTag)
	if err := core.AssertNoSymlinkPath(dexHome, versionDir); err != nil {
		return err
	}
	destBinary := filepath.Join(versionDir, fmt.Sprintf("dex%s", ext))

	sums, err := fetchReleaseSHA256Sums(repo, targetTag)
	if err != nil {
		return fmt.Errorf("failed to fetch SHA256SUMS for %s@%s: %w", repo, targetTag, err)
	}
	expected, ok := sums[asset]
	if !ok {
		return fmt.Errorf("asset %s not found in release SHA256SUMS", asset)
	}

	webBase := strings.TrimRight(core.GitHubWebBaseURL, "/")
	downloadURL := fmt.Sprintf("%s/%s/releases/download/%s/%s", webBase, repo, url.PathEscape(targetTag), asset)
	tmpHandle, err := os.CreateTemp(dexHome, ".dex-update.tmp-*")
	if err != nil {
		return err
	}
	tmpFile := tmpHandle.Name()
	_ = tmpHandle.Close()

	if downloadFile == nil {
		downloadFile = DefaultDownloadFile
	}

	if err := downloadFile(downloadURL, tmpFile); err != nil {
		_ = os.Remove(tmpFile)
		return fmt.Errorf("failed to download release asset from %s: %w", downloadURL, err)
	}

	actual, err := core.ComputeFileSHA256(tmpFile)
	if err != nil {
		_ = os.Remove(tmpFile)
		return fmt.Errorf("failed to compute SHA-256 for %s: %w", asset, err)
	}
	if actual != expected {
		_ = os.Remove(tmpFile)
		return fmt.Errorf("checksum verification failed for %s (expected %s, got %s)", asset, expected, actual)
	}

	versionDirExisted := false
	if _, statErr := os.Stat(versionDir); statErr == nil {
		versionDirExisted = true
	}
	if err := os.MkdirAll(versionDir, 0755); err != nil {
		_ = os.Remove(tmpFile)
		return err
	}

	if err := os.Rename(tmpFile, destBinary); err != nil {
		_ = os.Remove(tmpFile)
		if !versionDirExisted {
			_ = os.Remove(versionDir)
		}
		return err
	}

	if runtime.GOOS != "windows" {
		_ = os.Chmod(destBinary, 0755)
	}

	if err := SetActiveDexVersion(dexHome, targetTag, ext); err != nil {
		return err
	}

	fmt.Printf("\nSuccessfully updated Dex to %s in %s ✓\n", targetTag, dexHome)
	fmt.Printf("Active binary: %s\n", filepath.Join(dexHome, "bin", fmt.Sprintf("dex%s", ext)))
	return nil
}

// CmdPrune removes all inactive Dex version directories in ~/.dex/versions/, keeping the active version.
func CmdPrune() error {
	dexHome := GetDexHome()
	versionsDir := filepath.Join(dexHome, "versions")
	if err := core.AssertNoSymlinkPath(dexHome, versionsDir); err != nil {
		return err
	}
	resolvedVersionsDir, err := filepath.EvalSymlinks(versionsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			fmt.Printf("Removed 0 inactive versions (no versions directory in %s)\n", dexHome)
			return nil
		}
		resolvedVersionsDir = versionsDir
	}

	entries, err := os.ReadDir(versionsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			fmt.Printf("Removed 0 inactive versions (no versions directory in %s)\n", dexHome)
			return nil
		}
		return err
	}

	var activeVersion string
	currentLink := filepath.Join(dexHome, "current")
	resolvedCurrent, err := filepath.EvalSymlinks(currentLink)
	if err == nil {
		if filepath.Dir(resolvedCurrent) == resolvedVersionsDir {
			activeVersion = filepath.Base(resolvedCurrent)
		} else {
			return fmt.Errorf("refusing to prune: resolved current link %s is not within versions directory %s", resolvedCurrent, resolvedVersionsDir)
		}
	} else if target, err := os.Readlink(currentLink); err == nil {
		// fallback if eval symlinks failed but readlink works
		absTarget := target
		if !filepath.IsAbs(absTarget) {
			absTarget = filepath.Join(filepath.Dir(currentLink), target)
		}
		resolvedTarget, err := filepath.EvalSymlinks(absTarget)
		if err == nil && filepath.Dir(resolvedTarget) == resolvedVersionsDir {
			activeVersion = filepath.Base(resolvedTarget)
		} else {
			return fmt.Errorf("refusing to prune: active version path %s is invalid or outside versions dir", absTarget)
		}
	}

	if activeVersion == "" {
		return fmt.Errorf("cannot determine active version from %s; refusing to prune all versions", currentLink)
	}

	// Verify activeVersion matches an actual entry in versionsDir
	foundActive := false
	for _, entry := range entries {
		if entry.IsDir() && entry.Name() == activeVersion {
			foundActive = true
			break
		}
	}
	if !foundActive {
		return fmt.Errorf("refusing to prune: active version %s does not exist in versions directory", activeVersion)
	}

	removed := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		v := entry.Name()
		if v == activeVersion {
			continue
		}
		if err := os.RemoveAll(filepath.Join(versionsDir, v)); err != nil {
			return err
		}
		removed++
	}

	fmt.Printf("Removed %d inactive version(s) from %s (kept %s) ✓\n", removed, versionsDir, activeVersion)
	return nil
}

func DefaultResolveLatest(repo string) (string, error) {
	return core.GetLatestReleaseTag(repo)
}

func DefaultDownloadFile(downloadURL, dest string) error {
	return core.DownloadToFile(downloadURL, dest)
}

func CmdTag(kind string, cwd string) error {
	return CmdTagWithOptions(kind, cwd, false)
}

func CmdTagWithOptions(kind string, cwd string, noPush bool) error {
	if kind != "patch" && kind != "minor" && kind != "major" {
		return fmt.Errorf("invalid tag kind: %s (expected patch, minor, major)", kind)
	}

	cmdStatus := exec.Command("git", "status", "--porcelain")
	cmdStatus.Dir = cwd
	statusOut, err := cmdStatus.CombinedOutput()
	if err != nil {
		return fmt.Errorf("failed to check git working tree status: %v (%s)", err, string(statusOut))
	}
	if strings.TrimSpace(string(statusOut)) != "" {
		return errors.New("working tree has uncommitted changes; commit or stash them before running `dex tag`")
	}

	cmdList := exec.Command("git", "tag", "--list", "v*")
	cmdList.Dir = cwd
	outBytes, err := cmdList.CombinedOutput()
	if err != nil {
		return fmt.Errorf("failed to list git tags: %v (%s)", err, string(outBytes))
	}

	lines := strings.Split(string(outBytes), "\n")
	var highest SemverParts
	var hasTag bool

	for _, line := range lines {
		tag := strings.TrimSpace(line)
		if tag == "" {
			continue
		}
		if parts, _, ok := ParseSemverLikeTag(tag); ok {
			if !hasTag || CompareSemver(parts, highest) > 0 {
				highest = parts
				hasTag = true
			}
		}
	}

	if !hasTag {
		highest = SemverParts{0, 0, 0}
	}

	nextParts, err := BumpSemver(highest, kind)
	if err != nil {
		return err
	}

	nextTag := FormatSemverTag(nextParts)

	// Verify nextTag doesn't exist
	cmdCheck := exec.Command("git", "tag", "--list", nextTag)
	cmdCheck.Dir = cwd
	checkOut, err := cmdCheck.Output()
	if err == nil && strings.TrimSpace(string(checkOut)) == nextTag {
		return fmt.Errorf("tag %s already exists", nextTag)
	}

	// Create tag
	cmdTag := exec.Command("git", "tag", nextTag)
	cmdTag.Dir = cwd
	if tagOut, err := cmdTag.CombinedOutput(); err != nil {
		return fmt.Errorf("failed to create git tag %s: %v (%s)", nextTag, err, string(tagOut))
	}

	// Push tag (unless --no-push is set, and only if remote origin exists)
	if noPush {
		fmt.Printf("Successfully tagged %s (--no-push; not pushed) ✓\n", nextTag)
		return nil
	}
	pushed := false
	cmdRemote := exec.Command("git", "remote", "get-url", "origin")
	cmdRemote.Dir = cwd
	if _, err := cmdRemote.CombinedOutput(); err == nil {
		cmdPush := exec.Command("git", "push", "origin", nextTag)
		cmdPush.Dir = cwd
		if pushOut, err := cmdPush.CombinedOutput(); err != nil {
			return fmt.Errorf("failed to push git tag %s: %v (%s)", nextTag, err, string(pushOut))
		}
		pushed = true
	}

	if pushed {
		fmt.Printf("Successfully tagged and pushed %s ✓\n", nextTag)
	} else {
		fmt.Printf("Successfully tagged %s (no origin remote; not pushed) ✓\n", nextTag)
	}
	return nil
}
