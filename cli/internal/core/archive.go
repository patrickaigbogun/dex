package core

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	maxArchiveEntries = 10000
	maxFileBytes      = 64 * 1024 * 1024
	maxTotalBytes     = 256 * 1024 * 1024
)

// SafeJoin safely joins rel under destRoot, rejecting path traversal ("..") or colon segments.
func SafeJoin(destRoot, rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", fmt.Errorf("unsafe path in template: %s", rel)
	}
	normalized := strings.TrimPrefix(strings.ReplaceAll(rel, "\\", "/"), "/")
	rawParts := strings.Split(normalized, "/")
	parts := make([]string, 0, len(rawParts))
	for _, p := range rawParts {
		if p == "" {
			continue
		}
		if p == "." || p == ".." || strings.Contains(p, ":") {
			return "", fmt.Errorf("unsafe path in template: %s", rel)
		}
		parts = append(parts, p)
	}
	if len(parts) == 0 {
		return "", fmt.Errorf("unsafe path in template: %s", rel)
	}
	cleanRoot := filepath.Clean(destRoot)
	all := make([]string, 0, 1+len(parts))
	all = append(all, cleanRoot)
	all = append(all, parts...)
	joined := filepath.Join(all...)
	relPath, err := filepath.Rel(cleanRoot, joined)
	if err != nil || relPath == "." || relPath == ".." || strings.HasPrefix(relPath, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("unsafe path in template: %s", rel)
	}
	return joined, nil
}

// SafeJoinRel validates a relative path (rejecting empty paths, NUL bytes, backslashes,
// leading slashes, absolute paths, drive/colon segments, ".", and ".."), strips harmless
// leading "./" segments, and safely joins it under root.
func SafeJoinRel(root, rawRel string) (string, error) {
	if rawRel == "" ||
		strings.ContainsRune(rawRel, '\x00') ||
		strings.Contains(rawRel, "\\") ||
		strings.HasPrefix(rawRel, "/") ||
		filepath.IsAbs(rawRel) ||
		filepath.VolumeName(rawRel) != "" {
		return "", fmt.Errorf("unsafe path: %s", rawRel)
	}
	normalized := rawRel
	for strings.HasPrefix(normalized, "./") {
		normalized = strings.TrimPrefix(normalized, "./")
	}
	if normalized == "" {
		return "", fmt.Errorf("unsafe path: %s", rawRel)
	}
	return SafeJoin(root, normalized)
}

func stripFirstComponent(name string) (string, error) {
	if strings.ContainsRune(name, '\x00') {
		return "", fmt.Errorf("unsafe path in archive: %s", name)
	}
	normalized := strings.ReplaceAll(name, "\\", "/")
	if strings.HasPrefix(normalized, "/") {
		return "", fmt.Errorf("unsafe path in archive: %s", name)
	}
	rawParts := strings.Split(normalized, "/")
	parts := make([]string, 0, len(rawParts))
	for _, p := range rawParts {
		if p == ".." {
			return "", fmt.Errorf("unsafe path in archive: %s", name)
		}
		if p != "" {
			parts = append(parts, p)
		}
	}
	if len(parts) <= 1 {
		return "", nil
	}
	return strings.Join(parts[1:], "/"), nil
}

// AssertNoSymlinkPath walks each path segment from rootDir to targetPath using os.Lstat,
// returning an error if rootDir or any existing directory or leaf component is a symlink,
// or if targetPath escapes rootDir.
func AssertNoSymlinkPath(rootDir, targetPath string) error {
	absRoot, err := filepath.Abs(rootDir)
	if err != nil {
		return err
	}
	absTarget, err := filepath.Abs(targetPath)
	if err != nil {
		return err
	}

	rel, err := filepath.Rel(absRoot, absTarget)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("unsafe path %s outside root %s", targetPath, rootDir)
	}

	if info, err := os.Lstat(absRoot); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to traverse symlinked directory: %s", absRoot)
		}
	} else if !os.IsNotExist(err) {
		return err
	}

	if rel == "." {
		return nil
	}

	parts := strings.Split(rel, string(filepath.Separator))
	cur := absRoot
	for i, part := range parts {
		if part == "" || part == "." {
			continue
		}
		cur = filepath.Join(cur, part)
		info, err := os.Lstat(cur)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			if i == len(parts)-1 {
				return fmt.Errorf("refusing to overwrite symlink: %s", cur)
			}
			return fmt.Errorf("refusing to traverse symlinked directory: %s", cur)
		}
	}
	return nil
}

// ExtractTemplate extracts a .tar.gz archive to destDir, stripping the top-level directory component.
func ExtractTemplate(tgzPath, destDir string) error {
	f, err := os.Open(tgzPath)
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	var entryCount int
	var totalBytes int64
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}

		entryCount++
		if entryCount > maxArchiveEntries {
			return fmt.Errorf("archive exceeds max entry limit (%d)", maxArchiveEntries)
		}

		rel, err := stripFirstComponent(hdr.Name)
		if err != nil {
			return err
		}

		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			return fmt.Errorf("unsafe symlink/hardlink in archive: %s", hdr.Name)
		}

		if rel == "" {
			continue
		}

		outPath, err := SafeJoin(destDir, rel)
		if err != nil {
			return err
		}

		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := AssertNoSymlinkPath(destDir, outPath); err != nil {
				return err
			}
			if err := os.MkdirAll(outPath, 0o755); err != nil {
				return err
			}
		case tar.TypeReg, tar.TypeRegA:
			if hdr.Size > maxFileBytes {
				return fmt.Errorf("archive entry %s exceeds max file size (%d bytes)", hdr.Name, maxFileBytes)
			}
			if totalBytes+hdr.Size > maxTotalBytes {
				return fmt.Errorf("archive exceeds max total extracted size (%d bytes)", maxTotalBytes)
			}
			if err := AssertNoSymlinkPath(destDir, outPath); err != nil {
				return err
			}
			if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
				return err
			}
			if info, err := os.Lstat(outPath); err == nil {
				if info.Mode()&os.ModeSymlink != 0 {
					return errors.New("refusing to overwrite symlink")
				}
			}
			perm := os.FileMode(0o644) | (os.FileMode(hdr.Mode) & 0o111)
			outFile, err := os.OpenFile(outPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
			if err != nil {
				return err
			}
			remainingTotal := maxTotalBytes - totalBytes
			limit := int64(maxFileBytes)
			if remainingTotal < limit {
				limit = remainingTotal
			}
			n, copyErr := io.Copy(outFile, io.LimitReader(tr, limit+1))
			totalBytes += n
			closeErr := outFile.Close()
			if copyErr != nil {
				return copyErr
			}
			if n > maxFileBytes {
				return fmt.Errorf("archive entry %s exceeds max file size (%d bytes)", hdr.Name, maxFileBytes)
			}
			if totalBytes > maxTotalBytes {
				return fmt.Errorf("archive exceeds max total extracted size (%d bytes)", maxTotalBytes)
			}
			if closeErr != nil {
				return closeErr
			}
		}
	}

	return nil
}

// ComputeFileSHA256 computes the lowercase hex SHA-256 digest of filePath.
func ComputeFileSHA256(filePath string) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer f.Close()

	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// ComputeDirSHA256 computes a deterministic lowercase hex SHA-256 digest of all
// regular files under dir by sorting relative POSIX paths and hashing each
// path + NUL + file bytes. Symlinks are skipped.
func ComputeDirSHA256(dir string) (string, error) {
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("refusing to hash symlinked directory: %s", dir)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("expected directory: %s", dir)
	}

	var files []string
	if err := filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if d.IsDir() || !d.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		files = append(files, filepath.ToSlash(rel))
		return nil
	}); err != nil {
		return "", err
	}

	sort.Strings(files)
	h := sha256.New()
	for _, rel := range files {
		h.Write([]byte(rel))
		h.Write([]byte{0})
		f, err := os.Open(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil {
			return "", err
		}
		_, copyErr := io.Copy(h, f)
		closeErr := f.Close()
		if copyErr != nil {
			return "", copyErr
		}
		if closeErr != nil {
			return "", closeErr
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
