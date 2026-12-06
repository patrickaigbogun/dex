package version

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/patrickaigbogun/dex/cli/internal/core"
)

func captureStdout(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	orig := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = w
	runErr := fn()
	_ = w.Close()
	os.Stdout = orig
	var buf bytes.Buffer
	_, _ = io.Copy(&buf, r)
	_ = r.Close()
	return buf.String(), runErr
}

func TestGetDexHome(t *testing.T) {
	os.Setenv("DEX_HOME", "/custom/dex/home")
	defer os.Unsetenv("DEX_HOME")

	if h := GetDexHome(); h != "/custom/dex/home" {
		t.Errorf("GetDexHome() = %q, expected '/custom/dex/home'", h)
	}
}

func TestGetHostPlatformAsset(t *testing.T) {
	osName, archName, ext, asset, err := GetHostPlatformAsset()
	if err != nil {
		t.Fatalf("GetHostPlatformAsset failed: %v", err)
	}
	wantOS := runtime.GOOS
	wantArch := runtime.GOARCH
	if wantArch == "amd64" {
		wantArch = "x64"
	}
	wantExt := ""
	if wantOS == "windows" {
		wantExt = ".exe"
	}
	wantAsset := fmt.Sprintf("dex-%s-%s%s", wantOS, wantArch, wantExt)
	if osName != wantOS || archName != wantArch || ext != wantExt || asset != wantAsset {
		t.Fatalf("GetHostPlatformAsset() = (%q, %q, %q, %q), want (%q, %q, %q, %q)",
			osName, archName, ext, asset, wantOS, wantArch, wantExt, wantAsset)
	}
}

func TestCmdVersion(t *testing.T) {
	tmpDir := t.TempDir()

	// test without template
	out, err := captureStdout(t, func() error {
		return CmdVersion("0.1.0", false, tmpDir)
	})
	if err != nil {
		t.Fatalf("CmdVersion without template failed: %v", err)
	}
	if strings.TrimSpace(out) != "dex 0.1.0" {
		t.Fatalf("expected stdout %q, got %q", "dex 0.1.0", strings.TrimSpace(out))
	}

	// test with template
	metaDir := filepath.Join(tmpDir, ".dex")
	if err := os.MkdirAll(metaDir, 0755); err != nil {
		t.Fatal(err)
	}
	metaData, _ := json.Marshal(map[string]string{"templateVersion": "v0.1.0"})
	if err := os.WriteFile(filepath.Join(metaDir, "metadata.json"), metaData, 0644); err != nil {
		t.Fatal(err)
	}

	out, err = captureStdout(t, func() error {
		return CmdVersion("v0.1.0", true, tmpDir)
	})
	if err != nil {
		t.Fatalf("CmdVersion with template failed: %v", err)
	}
	if !strings.Contains(out, "dex 0.1.0") || !strings.Contains(out, "template: v0.1.0") {
		t.Fatalf("unexpected CmdVersion -f output: %q", out)
	}

	// test -f from nested subdirectory via FindProjectRoot
	if err := os.MkdirAll(filepath.Join(tmpDir, "config", "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "config", "core", "index.ts"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	nestedDir := filepath.Join(tmpDir, "web", "pages")
	if err := os.MkdirAll(nestedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	out, err = captureStdout(t, func() error {
		return CmdVersion("v0.1.0", true, nestedDir)
	})
	if err != nil {
		t.Fatalf("CmdVersion -f from nested subdir failed: %v", err)
	}
	if !strings.Contains(out, "template: v0.1.0") {
		t.Fatalf("expected template version from nested subdir, got %q", out)
	}
}

func TestCmdTag_LocalRepoWithoutOrigin(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
	repoDir := t.TempDir()
	runGit := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repoDir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
		return string(out)
	}

	runGit("init")
	runGit("config", "user.email", "test@dex.local")
	runGit("config", "user.name", "Dex Test")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "README.md")
	runGit("commit", "-m", "initial")

	out, err := captureStdout(t, func() error {
		return CmdTag("patch", repoDir)
	})
	if err != nil {
		t.Fatalf("CmdTag(patch) failed: %v", err)
	}
	if !strings.Contains(out, "not pushed") || strings.Contains(out, "and pushed") {
		t.Fatalf("expected honest non-pushed message, got %q", out)
	}

	tags := strings.TrimSpace(runGit("tag", "--list"))
	if tags != "v0.0.1" {
		t.Fatalf("expected git tag v0.0.1, got %q", tags)
	}

	if _, err := captureStdout(t, func() error {
		return CmdTag("minor", repoDir)
	}); err != nil {
		t.Fatalf("CmdTag(minor) failed: %v", err)
	}
	tags = runGit("tag", "--list")
	assertExactTagLines(t, tags, []string{"v0.0.1", "v0.1.0"})
}

func assertExactTagLines(t *testing.T, raw string, want []string) {
	t.Helper()
	var got []string
	for _, line := range strings.Split(strings.TrimSpace(raw), "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			got = append(got, line)
		}
	}
	sort.Strings(got)
	wantSorted := append([]string(nil), want...)
	sort.Strings(wantSorted)
	if !reflect.DeepEqual(got, wantSorted) {
		t.Fatalf("git tag --list = %v, want %v", got, wantSorted)
	}
}

func assertInstalledVersion(t *testing.T, dexHome, tag, ext string, wantPayload []byte) {
	t.Helper()
	binPath := filepath.Join(dexHome, "versions", tag, "dex"+ext)
	gotPayload, err := os.ReadFile(binPath)
	if err != nil {
		t.Fatalf("expected installed binary at %s: %v", binPath, err)
	}
	if !bytes.Equal(gotPayload, wantPayload) {
		t.Fatalf("installed binary %s payload = %q, want %q", binPath, gotPayload, wantPayload)
	}
	info, err := os.Stat(binPath)
	if err != nil {
		t.Fatalf("stat %s failed: %v", binPath, err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o111 == 0 {
		t.Fatalf("expected installed binary %s to be executable, mode=%v", binPath, info.Mode())
	}

	currentTarget, err := os.Readlink(filepath.Join(dexHome, "current"))
	if err != nil {
		t.Fatalf("Readlink(current) failed: %v", err)
	}
	wantCurrent := filepath.Join(dexHome, "versions", tag)
	if currentTarget != wantCurrent {
		t.Fatalf("current symlink = %q, want %q", currentTarget, wantCurrent)
	}

	if runtime.GOOS != "windows" {
		binTarget, err := os.Readlink(filepath.Join(dexHome, "bin", "dex"))
		if err != nil {
			t.Fatalf("Readlink(bin/dex) failed: %v", err)
		}
		wantBin := filepath.Join(dexHome, "current", "dex")
		if binTarget != wantBin {
			t.Fatalf("bin/dex symlink = %q, want %q", binTarget, wantBin)
		}
	}
	assertNoTmpFiles(t, dexHome)
}

func TestVersionTagValidation(t *testing.T) {
	if err := CmdUse("../evil"); err == nil {
		t.Fatalf("expected CmdUse to reject traversal tag")
	}
	if err := SetActiveDexVersion(t.TempDir(), "../evil", ""); err == nil {
		t.Fatalf("expected SetActiveDexVersion to reject traversal tag")
	}
	err := CmdUpdate(
		"../evil",
		"patrickaigbogun/dex",
		false,
		"v0.2.0",
		nil,
		func(url, dest string) error { return nil },
	)
	if err == nil {
		t.Fatalf("expected CmdUpdate to reject traversal tag")
	}
}

func TestCmdUpdate_SHA256Verification(t *testing.T) {
	dexHome := t.TempDir()
	t.Setenv("DEX_HOME", dexHome)

	_, _, ext, asset, err := GetHostPlatformAsset()
	if err != nil {
		t.Fatalf("GetHostPlatformAsset failed: %v", err)
	}
	payload := []byte("#!/bin/sh\necho dex\n")
	sum := sha256.Sum256(payload)
	validHash := hex.EncodeToString(sum[:])

	t.Run("rejects checksum mismatch", func(t *testing.T) {
		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(repo, tag string) (map[string]string, error) {
			return map[string]string{asset: strings.Repeat("0", 64)}, nil
		}

		err := CmdUpdate(
			"v0.4.0",
			"testowner/dex",
			true,
			"v0.3.0",
			nil,
			func(url, dest string) error {
				return os.WriteFile(dest, payload, 0o755)
			},
		)
		if err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
			t.Fatalf("expected checksum verification error, got %v", err)
		}
		if _, statErr := os.Stat(filepath.Join(dexHome, "versions", "v0.4.0", "dex")); !os.IsNotExist(statErr) {
			t.Fatalf("expected unverified binary NOT to be installed")
		}
	})

	t.Run("accepts matching checksum", func(t *testing.T) {
		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(repo, tag string) (map[string]string, error) {
			return map[string]string{asset: validHash}, nil
		}

		err := CmdUpdate(
			"v0.4.1",
			"testowner/dex",
			true,
			"v0.3.0",
			nil,
			func(url, dest string) error {
				return os.WriteFile(dest, payload, 0o755)
			},
		)
		if err != nil {
			t.Fatalf("CmdUpdate failed: %v", err)
		}
		assertInstalledVersion(t, dexHome, "v0.4.1", ext, payload)
	})
}

func TestCmdPrune(t *testing.T) {
	dexHome := t.TempDir()
	t.Setenv("DEX_HOME", dexHome)

	for _, ver := range []string{"v0.1.0", "v0.2.0", "v0.3.0"} {
		vDir := filepath.Join(dexHome, "versions", ver)
		if err := os.MkdirAll(vDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(vDir, "dex"), []byte(ver), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	if err := SetActiveDexVersion(dexHome, "v0.2.0", ""); err != nil {
		t.Fatalf("SetActiveDexVersion failed: %v", err)
	}

	if err := CmdPrune(); err != nil {
		t.Fatalf("CmdPrune failed: %v", err)
	}

	if _, err := os.Stat(filepath.Join(dexHome, "versions", "v0.2.0")); err != nil {
		t.Fatalf("expected active version v0.2.0 to remain: %v", err)
	}
	for _, removed := range []string{"v0.1.0", "v0.3.0"} {
		if _, err := os.Stat(filepath.Join(dexHome, "versions", removed)); !os.IsNotExist(err) {
			t.Fatalf("expected inactive version %s to be removed", removed)
		}
	}
}

func TestCmdUseAndCmdVersions(t *testing.T) {
	dexHome := t.TempDir()
	t.Setenv("DEX_HOME", dexHome)

	for _, ver := range []string{"v0.1.0", "v0.2.0"} {
		vDir := filepath.Join(dexHome, "versions", ver)
		if err := os.MkdirAll(vDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(vDir, "dex"), []byte("#!/bin/sh\necho "+ver+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := captureStdout(t, func() error {
		return CmdUse("v0.1.0")
	}); err != nil {
		t.Fatalf("CmdUse(v0.1.0) failed: %v", err)
	}

	if _, err := captureStdout(t, func() error {
		return CmdUse("0.2.0")
	}); err != nil {
		t.Fatalf("CmdUse(0.2.0) failed: %v", err)
	}

	currentTarget, err := os.Readlink(filepath.Join(dexHome, "current"))
	if err != nil {
		t.Fatalf("Readlink(current) failed: %v", err)
	}
	wantTarget := filepath.Join(dexHome, "versions", "v0.2.0")
	if currentTarget != wantTarget {
		t.Fatalf("current symlink = %q, want %q", currentTarget, wantTarget)
	}

	binTarget, err := os.Readlink(filepath.Join(dexHome, "bin", "dex"))
	if err != nil {
		t.Fatalf("Readlink(bin/dex) failed: %v", err)
	}
	wantBinTarget := filepath.Join(dexHome, "current", "dex")
	if binTarget != wantBinTarget {
		t.Fatalf("bin/dex symlink = %q, want %q", binTarget, wantBinTarget)
	}

	out, err := captureStdout(t, CmdVersions)
	if err != nil {
		t.Fatalf("CmdVersions failed: %v", err)
	}
	if !strings.Contains(out, "* v0.2.0 (active)") {
		t.Fatalf("expected CmdVersions stdout to mark '* v0.2.0 (active)', got:\n%s", out)
	}
	if strings.Contains(out, "* v0.1.0 (active)") || !strings.Contains(out, "v0.1.0") {
		t.Fatalf("expected v0.1.0 to be listed as inactive, got:\n%s", out)
	}
}

func assertNoTmpFiles(t *testing.T, root string) {
	t.Helper()
	err := filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if strings.Contains(d.Name(), ".tmp-") {
			t.Fatalf("found leftover temp file/dir: %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("WalkDir(%s) failed: %v", root, err)
	}
}

func TestCmdUpdate_FailureCleanupAndNoOp(t *testing.T) {
	_, _, _, asset, err := GetHostPlatformAsset()
	if err != nil {
		t.Fatalf("GetHostPlatformAsset failed: %v", err)
	}

	t.Run("download failure leaves no empty version dir or tmp files", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)

		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(repo, tag string) (map[string]string, error) {
			return map[string]string{asset: strings.Repeat("a", 64)}, nil
		}

		err := CmdUpdate(
			"v0.5.0",
			"testowner/dex",
			false,
			"v0.4.0",
			nil,
			func(url, dest string) error {
				_ = os.WriteFile(dest, []byte("partial"), 0o644)
				return errors.New("network error")
			},
		)
		if err == nil {
			t.Fatalf("expected CmdUpdate to return error on download failure")
		}
		if _, statErr := os.Stat(filepath.Join(dexHome, "versions", "v0.5.0")); !os.IsNotExist(statErr) {
			t.Fatalf("expected versions/v0.5.0 not to exist after download failure, statErr=%v", statErr)
		}
		assertNoTmpFiles(t, dexHome)

		out, verErr := captureStdout(t, CmdVersions)
		if verErr != nil {
			t.Fatalf("CmdVersions failed: %v", verErr)
		}
		if strings.Contains(out, "v0.5.0") {
			t.Fatalf("expected CmdVersions not to list failed version v0.5.0, got:\n%s", out)
		}
	})

	t.Run("checksum failure leaves no empty version dir or tmp files", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)

		origSums := fetchReleaseSHA256Sums
		t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
		fetchReleaseSHA256Sums = func(repo, tag string) (map[string]string, error) {
			return map[string]string{asset: strings.Repeat("f", 64)}, nil
		}

		err := CmdUpdate(
			"v0.5.1",
			"testowner/dex",
			false,
			"v0.4.0",
			nil,
			func(url, dest string) error {
				return os.WriteFile(dest, []byte("#!/bin/sh\necho bad\n"), 0o755)
			},
		)
		if err == nil || !strings.Contains(err.Error(), "checksum verification failed") {
			t.Fatalf("expected checksum verification error, got %v", err)
		}
		if _, statErr := os.Stat(filepath.Join(dexHome, "versions", "v0.5.1")); !os.IsNotExist(statErr) {
			t.Fatalf("expected versions/v0.5.1 not to exist after checksum failure, statErr=%v", statErr)
		}
		assertNoTmpFiles(t, dexHome)

		out, verErr := captureStdout(t, CmdVersions)
		if verErr != nil {
			t.Fatalf("CmdVersions failed: %v", verErr)
		}
		if strings.Contains(out, "v0.5.1") {
			t.Fatalf("expected CmdVersions not to list failed version v0.5.1, got:\n%s", out)
		}
	})

	t.Run("already on target version without force is a no-op", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)

		downloadCalled := false
		out, err := captureStdout(t, func() error {
			return CmdUpdate(
				"v0.6.0",
				"testowner/dex",
				false,
				"0.6.0",
				nil,
				func(url, dest string) error {
					downloadCalled = true
					return errors.New("should not download")
				},
			)
		})
		if err != nil {
			t.Fatalf("expected no-op CmdUpdate to return nil, got %v", err)
		}
		if downloadCalled {
			t.Fatalf("expected downloadFile not to be called when already on target version")
		}
		if !strings.Contains(out, "Already on v0.6.0") {
			t.Fatalf("expected 'Already on v0.6.0' message, got %q", out)
		}
		if _, statErr := os.Stat(filepath.Join(dexHome, "versions")); !os.IsNotExist(statErr) {
			t.Fatalf("expected versions dir not to be created on no-op")
		}
	})
}

func TestCmdPrune_SafetyGuards(t *testing.T) {
	setupVersion := func(t *testing.T, dexHome, ver string) {
		t.Helper()
		vDir := filepath.Join(dexHome, "versions", ver)
		if err := os.MkdirAll(vDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(vDir, "dex"), []byte(ver), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("missing current symlink", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)
		setupVersion(t, dexHome, "v0.1.0")

		if err := CmdPrune(); err == nil {
			t.Fatalf("expected CmdPrune to fail when current symlink is missing")
		}
		if _, err := os.Stat(filepath.Join(dexHome, "versions", "v0.1.0")); err != nil {
			t.Fatalf("expected v0.1.0 to remain untouched: %v", err)
		}
	})

	t.Run("current pointing outside versions", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)
		setupVersion(t, dexHome, "v0.1.0")

		outsideDir := t.TempDir()
		if err := os.Symlink(outsideDir, filepath.Join(dexHome, "current")); err != nil {
			t.Fatal(err)
		}

		err := CmdPrune()
		if err == nil || !strings.Contains(err.Error(), "not within versions directory") {
			t.Fatalf("expected outside-versions refusal error, got %v", err)
		}
		if _, statErr := os.Stat(filepath.Join(dexHome, "versions", "v0.1.0")); statErr != nil {
			t.Fatalf("expected v0.1.0 to remain untouched: %v", statErr)
		}
	})

	t.Run("dangling current symlink", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)
		setupVersion(t, dexHome, "v0.1.0")

		missingTarget := filepath.Join(dexHome, "versions", "v9.9.9")
		if err := os.Symlink(missingTarget, filepath.Join(dexHome, "current")); err != nil {
			t.Fatal(err)
		}

		err := CmdPrune()
		if err == nil || !strings.Contains(err.Error(), "refusing to prune") {
			t.Fatalf("expected dangling symlink refusal error, got %v", err)
		}
		if _, statErr := os.Stat(filepath.Join(dexHome, "versions", "v0.1.0")); statErr != nil {
			t.Fatalf("expected v0.1.0 to remain untouched: %v", statErr)
		}
	})

	t.Run("empty versions directory", func(t *testing.T) {
		dexHome := t.TempDir()
		t.Setenv("DEX_HOME", dexHome)
		versionsDir := filepath.Join(dexHome, "versions")
		if err := os.MkdirAll(versionsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		// Even if current points to an existing sibling path or is missing, empty versions/ must refuse to prune.
		if err := os.Symlink(filepath.Join(versionsDir, "v0.1.0"), filepath.Join(dexHome, "current")); err != nil {
			t.Fatal(err)
		}

		if err := CmdPrune(); err == nil {
			t.Fatalf("expected CmdPrune to fail when versions directory is empty")
		}
	})
}

func TestCmdUpdate_FetchesSHA256SumsBeforeDownloadAndUsesGitHubWebBaseURL(t *testing.T) {
	dexHome := t.TempDir()
	t.Setenv("DEX_HOME", dexHome)

	_, _, ext, asset, err := GetHostPlatformAsset()
	if err != nil {
		t.Fatal(err)
	}

	origSums := fetchReleaseSHA256Sums
	t.Cleanup(func() { fetchReleaseSHA256Sums = origSums })
	fetchReleaseSHA256Sums = func(repo, tag string) (map[string]string, error) {
		return nil, errors.New("404 missing SHA256SUMS")
	}

	downloadCalled := false
	err = CmdUpdate("v0.9.0", "owner/dex", true, "v0.1.0", nil, func(url, dest string) error {
		downloadCalled = true
		return nil
	})
	if err == nil || !strings.Contains(err.Error(), "SHA256SUMS") {
		t.Fatalf("expected SHA256SUMS error, got %v", err)
	}
	if downloadCalled {
		t.Fatalf("expected downloadFile NOT to be called when SHA256SUMS fetch fails")
	}

	// Verify GitHubWebBaseURL is used to construct download URL
	origWeb := core.GitHubWebBaseURL
	core.GitHubWebBaseURL = "https://mirror.example.test"
	t.Cleanup(func() { core.GitHubWebBaseURL = origWeb })

	payload := []byte("#!/bin/sh\necho ok\n")
	sum := sha256.Sum256(payload)
	fetchReleaseSHA256Sums = func(repo, tag string) (map[string]string, error) {
		return map[string]string{asset: hex.EncodeToString(sum[:])}, nil
	}
	var gotURL string
	err = CmdUpdate("v0.9.1", "owner/dex", true, "v0.1.0", nil, func(url, dest string) error {
		gotURL = url
		return os.WriteFile(dest, payload, 0o755)
	})
	if err != nil {
		t.Fatalf("CmdUpdate failed: %v", err)
	}
	if !strings.HasPrefix(gotURL, "https://mirror.example.test/owner/dex/releases/download/v0.9.1/") {
		t.Fatalf("expected URL using GitHubWebBaseURL, got %q", gotURL)
	}
	assertInstalledVersion(t, dexHome, "v0.9.1", ext, payload)
}

func TestVersionManager_SymlinkValidation(t *testing.T) {
	outside := t.TempDir()
	dexHome := t.TempDir()
	t.Setenv("DEX_HOME", dexHome)

	if err := os.Symlink(outside, filepath.Join(dexHome, "versions")); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlinks unsupported on Windows: %v", err)
		}
		t.Fatal(err)
	}

	if err := CmdVersions(); err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("expected CmdVersions to reject symlinked versions dir, got %v", err)
	}
	if err := CmdPrune(); err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("expected CmdPrune to reject symlinked versions dir, got %v", err)
	}
	if err := SetActiveDexVersion(dexHome, "v0.1.0", ""); err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("expected SetActiveDexVersion to reject symlinked versions dir, got %v", err)
	}
}

func TestCmdTag_CleanTreeCheckAndNoPush(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
	repoDir := t.TempDir()
	runGit := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repoDir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
		return string(out)
	}

	runGit("init")
	runGit("config", "user.email", "test@dex.local")
	runGit("config", "user.name", "Dex Test")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "README.md")
	runGit("commit", "-m", "initial")
	// Add unreachable origin remote to prove --no-push does not try to push
	runGit("remote", "add", "origin", "/nonexistent-remote-repo")

	// Dirty tree must fail
	if err := os.WriteFile(filepath.Join(repoDir, "dirty.txt"), []byte("uncommitted\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := CmdTagWithOptions("patch", repoDir, true); err == nil || !strings.Contains(err.Error(), "uncommitted") {
		t.Fatalf("expected dirty tree error, got %v", err)
	}
	_ = os.Remove(filepath.Join(repoDir, "dirty.txt"))

	// Clean tree with --no-push succeeds without touching origin
	out, err := captureStdout(t, func() error {
		return CmdTagWithOptions("patch", repoDir, true)
	})
	if err != nil {
		t.Fatalf("CmdTagWithOptions(--no-push) failed: %v", err)
	}
	if !strings.Contains(out, "--no-push") || !strings.Contains(out, "v0.0.1") {
		t.Fatalf("unexpected --no-push output: %q", out)
	}
	assertExactTagLines(t, runGit("tag", "--list"), []string{"v0.0.1"})
}
