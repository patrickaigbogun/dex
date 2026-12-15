package vcs

import (
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"sort"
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

func TestCmdTagWithOptions_BumpAndPush(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
	tmpDir := t.TempDir()

	runGit := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = tmpDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %s failed: %v (%s)", strings.Join(args, " "), err, string(out))
		}
	}

	runGit("init")
	runGit("config", "user.name", "Test User")
	runGit("config", "user.email", "test@example.com")
	runGit("commit", "--allow-empty", "-m", "initial")
	runGit("tag", "v0.1.0")

	if err := CmdTagWithOptions("patch", tmpDir, false); err != nil {
		t.Fatalf("CmdTagWithOptions failed: %v", err)
	}

	cmd := exec.Command("git", "tag", "--list")
	cmd.Dir = tmpDir
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	assertExactTagLines(t, string(out), []string{"v0.1.0", "v0.1.1"})
}

func TestCmdTagWithOptions_LocalRepoWithoutOrigin(t *testing.T) {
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
		return CmdTagWithOptions("patch", repoDir, false)
	})
	if err != nil {
		t.Fatalf("CmdTagWithOptions(patch) failed: %v", err)
	}
	if !strings.Contains(out, "not pushed") || strings.Contains(out, "and pushed") {
		t.Fatalf("expected honest non-pushed message, got %q", out)
	}

	tags := strings.TrimSpace(runGit("tag", "--list"))
	if tags != "v0.0.1" {
		t.Fatalf("expected git tag v0.0.1, got %q", tags)
	}

	if _, err := captureStdout(t, func() error {
		return CmdTagWithOptions("minor", repoDir, false)
	}); err != nil {
		t.Fatalf("CmdTagWithOptions(minor) failed: %v", err)
	}
	assertExactTagLines(t, runGit("tag", "--list"), []string{"v0.0.1", "v0.1.0"})
}

func TestCmdTagWithOptions_CleanTreeCheckAndNoPush(t *testing.T) {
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
