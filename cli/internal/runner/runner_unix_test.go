//go:build !windows

package runner

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestRunCommand_TerminatesProcessGroupOnSignal(t *testing.T) {
	tmpDir := t.TempDir()
	pidFile := filepath.Join(tmpDir, "grandchild.pid")

	errCh := make(chan error, 1)
	go func() {
		errCh <- RunCommand("sh", []string{
			"-c",
			"sleep 30 & echo $! > \"" + pidFile + "\"; wait",
		}, tmpDir, nil)
	}()

	var grandchildPID int
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if data, err := os.ReadFile(pidFile); err == nil {
			if p, parseErr := strconv.Atoi(strings.TrimSpace(string(data))); parseErr == nil && p > 0 {
				grandchildPID = p
				break
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	if grandchildPID <= 0 {
		t.Fatalf("timed out waiting for grandchild PID file")
	}

	if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
		t.Fatalf("failed to signal self: %v", err)
	}

	select {
	case waitErr := <-errCh:
		if waitErr == nil {
			t.Fatalf("expected RunCommand to return non-nil error after SIGTERM")
		}
	case <-time.After(3 * time.Second):
		_ = syscall.Kill(grandchildPID, syscall.SIGKILL)
		t.Fatalf("timed out waiting for RunCommand to exit after SIGTERM")
	}

	// Give OS brief moment to reap/remove grandchild process from process table.
	reapDeadline := time.Now().Add(1 * time.Second)
	for time.Now().Before(reapDeadline) {
		if killErr := syscall.Kill(grandchildPID, 0); errors.Is(killErr, syscall.ESRCH) {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	_ = syscall.Kill(grandchildPID, syscall.SIGKILL)
	t.Fatalf("expected grandchild PID %d to be terminated with process group", grandchildPID)
}
