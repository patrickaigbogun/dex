package version

import (
	"fmt"
	"strconv"
	"strings"
)

type SemverParts [3]int

// ParseSemverLikeTag strips leading v, splits on ., requires at least 2 numeric segments,
// and normalizes to 3 ints.
func ParseSemverLikeTag(tag string) (parts SemverParts, ok bool) {
	raw := strings.TrimSpace(tag)
	if raw == "" {
		return SemverParts{}, false
	}
	t := raw
	if strings.HasPrefix(t, "v") {
		t = t[1:]
	}
	rawSegments := strings.Split(t, ".")
	var segments []string
	for _, seg := range rawSegments {
		if seg != "" {
			segments = append(segments, seg)
		}
	}
	if len(segments) < 2 {
		return SemverParts{}, false
	}

	var nums []int
	for _, seg := range segments {
		if !isNumeric(seg) {
			return SemverParts{}, false
		}
		val, err := strconv.Atoi(seg)
		if err != nil {
			return SemverParts{}, false
		}
		nums = append(nums, val)
	}

	for len(nums) < 3 {
		nums = append(nums, 0)
	}

	parts = SemverParts{nums[0], nums[1], nums[2]}
	return parts, true
}

// SemverFull represents a SemVer version with optional prerelease identifiers.
type SemverFull struct {
	Parts      SemverParts
	Prerelease string
}

// ParseSemverFull parses a SemVer tag (with optional leading 'v', prerelease '-...', and build '+...').
func ParseSemverFull(tag string) (SemverFull, bool) {
	raw := strings.TrimSpace(tag)
	if raw == "" {
		return SemverFull{}, false
	}
	t := strings.TrimPrefix(raw, "v")
	if coreAndPre, _, hasBuild := strings.Cut(t, "+"); hasBuild {
		t = coreAndPre
	}
	corePart, prePart, hasPre := strings.Cut(t, "-")
	if hasPre && prePart == "" {
		return SemverFull{}, false
	}
	parts, ok := ParseSemverLikeTag(corePart)
	if !ok {
		return SemverFull{}, false
	}
	return SemverFull{Parts: parts, Prerelease: prePart}, true
}

// CompareSemverFull compares two SemverFull values according to SemVer 2.0.0 precedence.
func CompareSemverFull(a, b SemverFull) int {
	if cmp := CompareSemver(a.Parts, b.Parts); cmp != 0 {
		return cmp
	}
	if a.Prerelease == "" && b.Prerelease == "" {
		return 0
	}
	if a.Prerelease == "" {
		return 1
	}
	if b.Prerelease == "" {
		return -1
	}
	ap := strings.Split(a.Prerelease, ".")
	bp := strings.Split(b.Prerelease, ".")
	limit := len(ap)
	if len(bp) < limit {
		limit = len(bp)
	}
	for i := 0; i < limit; i++ {
		if ap[i] == bp[i] {
			continue
		}
		aNum := isNumeric(ap[i])
		bNum := isNumeric(bp[i])
		if aNum && bNum {
			av, _ := strconv.Atoi(ap[i])
			bv, _ := strconv.Atoi(bp[i])
			if av != bv {
				return av - bv
			}
			continue
		}
		if aNum != bNum {
			if aNum {
				return -1
			}
			return 1
		}
		return strings.Compare(ap[i], bp[i])
	}
	return len(ap) - len(bp)
}

func isNumeric(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func CompareSemver(a, b SemverParts) int {
	for i := 0; i < 3; i++ {
		if a[i] != b[i] {
			return a[i] - b[i]
		}
	}
	return 0
}

func FormatSemverTag(parts SemverParts) string {
	return fmt.Sprintf("v%d.%d.%d", parts[0], parts[1], parts[2])
}

func BumpSemver(current SemverParts, kind string) (SemverParts, error) {
	maj, min, pat := current[0], current[1], current[2]
	switch kind {
	case "patch":
		return SemverParts{maj, min, pat + 1}, nil
	case "minor":
		return SemverParts{maj, min + 1, 0}, nil
	case "major":
		return SemverParts{maj + 1, 0, 0}, nil
	default:
		return SemverParts{}, fmt.Errorf("unknown bump kind: %s", kind)
	}
}
