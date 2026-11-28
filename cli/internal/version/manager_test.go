package version

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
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
	if osName == "" || archName == "" || asset == "" {
		t.Errorf("Invalid asset info: os=%s, arch=%s, ext=%s, asset=%s", osName, archName, ext, asset)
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
	if !strings.Contains(tags, "v0.1.0") {
		t.Fatalf("expected git tag v0.1.0, got %q", tags)
	}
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

	_, _, _, asset, err := GetHostPlatformAsset()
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
