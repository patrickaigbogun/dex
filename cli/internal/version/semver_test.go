package version

import (
	"testing"
)

func TestParseSemverLikeTag(t *testing.T) {
	tests := []struct {
		tag         string
		expectParts SemverParts
		expectOk    bool
	}{
		{"v0.1.45", SemverParts{0, 1, 45}, true},
		{"0.2.0", SemverParts{0, 2, 0}, true},
		{"v1.2", SemverParts{1, 2, 0}, true},
		{"v0.1.44.1", SemverParts{0, 1, 44}, true},
		{"v1", SemverParts{}, false},
		{"abc", SemverParts{}, false},
		{"v1.a.3", SemverParts{}, false},
		{"   ", SemverParts{}, false},
	}

	for _, tt := range tests {
		parts, ok := ParseSemverLikeTag(tt.tag)
		if ok != tt.expectOk {
			t.Errorf("ParseSemverLikeTag(%q) ok = %v, expected %v", tt.tag, ok, tt.expectOk)
			continue
		}
		if !ok {
			continue
		}
		if parts != tt.expectParts {
			t.Errorf("ParseSemverLikeTag(%q) parts = %v, expected %v", tt.tag, parts, tt.expectParts)
		}
	}
}

func TestCompareSemver(t *testing.T) {
	if CompareSemver(SemverParts{0, 1, 2}, SemverParts{0, 1, 3}) >= 0 {
		t.Error("Expected 0.1.2 < 0.1.3")
	}
	if CompareSemver(SemverParts{1, 0, 0}, SemverParts{0, 9, 9}) <= 0 {
		t.Error("Expected 1.0.0 > 0.9.9")
	}
	if CompareSemver(SemverParts{1, 1, 1}, SemverParts{1, 1, 1}) != 0 {
		t.Error("Expected 1.1.1 == 1.1.1")
	}
}

func TestCompareSemverFull(t *testing.T) {
	a, okA := ParseSemverFull("v0.7.0-rc.1")
	b, okB := ParseSemverFull("v0.7.0")
	c, okC := ParseSemverFull("v0.7.0-alpha.2")
	d, okD := ParseSemverFull("v0.10.0")
	if !okA || !okB || !okC || !okD {
		t.Fatalf("expected valid SemverFull parses")
	}
	if CompareSemverFull(c, a) >= 0 {
		t.Errorf("expected v0.7.0-alpha.2 < v0.7.0-rc.1")
	}
	if CompareSemverFull(a, b) >= 0 {
		t.Errorf("expected v0.7.0-rc.1 < v0.7.0")
	}
	if CompareSemverFull(b, d) >= 0 {
		t.Errorf("expected v0.7.0 < v0.10.0")
	}
}

func TestFormatSemverTag(t *testing.T) {
	if s := FormatSemverTag(SemverParts{0, 2, 1}); s != "v0.2.1" {
		t.Errorf("FormatSemverTag returned %q, expected 'v0.2.1'", s)
	}
}

func TestBumpSemver(t *testing.T) {
	curr := SemverParts{0, 1, 44}

	patch, err := BumpSemver(curr, "patch")
	if err != nil || patch != (SemverParts{0, 1, 45}) {
		t.Errorf("Bump patch failed: %v, %v", patch, err)
	}

	minor, err := BumpSemver(curr, "minor")
	if err != nil || minor != (SemverParts{0, 2, 0}) {
		t.Errorf("Bump minor failed: %v, %v", minor, err)
	}

	major, err := BumpSemver(curr, "major")
	if err != nil || major != (SemverParts{1, 0, 0}) {
		t.Errorf("Bump major failed: %v, %v", major, err)
	}

	_, err = BumpSemver(curr, "invalid")
	if err == nil {
		t.Error("Expected error on invalid bump kind")
	}
}
