package vcs

import (
	"errors"
	"fmt"
	"os/exec"
	"strings"

	"github.com/patrickaigbogun/dex/cli/internal/version"
)

// CmdTagWithOptions bumps the highest SemVer v* git tag in cwd and creates (and optionally pushes) the new tag.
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
	var highest version.SemverParts
	var hasTag bool

	for _, line := range lines {
		tag := strings.TrimSpace(line)
		if tag == "" {
			continue
		}
		if parts, ok := version.ParseSemverLikeTag(tag); ok {
			if !hasTag || version.CompareSemver(parts, highest) > 0 {
				highest = parts
				hasTag = true
			}
		}
	}

	if !hasTag {
		highest = version.SemverParts{0, 0, 0}
	}

	nextParts, err := version.BumpSemver(highest, kind)
	if err != nil {
		return err
	}

	nextTag := version.FormatSemverTag(nextParts)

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
