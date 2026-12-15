package core

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	defaultTemplateRepo  = "patrickaigbogun/dex"
	maxJSONResponseBytes = 10 * 1024 * 1024
	maxDownloadFileBytes = 512 * 1024 * 1024
)

// ReleaseAsset describes a single GitHub release asset.
type ReleaseAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

// ReleaseInfo describes a GitHub release response.
type ReleaseInfo struct {
	TagName    string         `json:"tag_name"`
	Draft      bool           `json:"draft"`
	Prerelease bool           `json:"prerelease"`
	Assets     []ReleaseAsset `json:"assets"`
}

// TemplateDiff describes upstream template file changes and checksums for a release.
type TemplateDiff struct {
	Version         string            `json:"version"`
	PreviousVersion *string           `json:"previousVersion"`
	ChangedFiles    []string          `json:"changedFiles"`
	DeletedFiles    []string          `json:"deletedFiles,omitempty"`
	Checksums       map[string]string `json:"checksums,omitempty"`
}

var (
	// GitHubAPIBaseURL is the base URL for GitHub API requests (overridable in tests).
	GitHubAPIBaseURL = "https://api.github.com"
	// GitHubWebBaseURL is the base URL for GitHub web/release download requests (overridable in tests).
	GitHubWebBaseURL = "https://github.com"

	repoFormatRe = regexp.MustCompile(`^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$`)
	tagFormatRe  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)

	sharedTransport = &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   10,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
)

func isValidRepo(repo string) bool {
	if !repoFormatRe.MatchString(repo) {
		return false
	}
	parts := strings.SplitN(repo, "/", 2)
	owner, name := parts[0], parts[1]
	if owner == "." || owner == ".." || strings.Contains(owner, "..") {
		return false
	}
	if name == "." || name == ".." || strings.Contains(name, "..") {
		return false
	}
	return true
}

// ValidateTag validates that a release tag is safe for URL and filesystem path usage.
func ValidateTag(tag string) error {
	if !tagFormatRe.MatchString(tag) || strings.Contains(tag, "..") {
		return fmt.Errorf("invalid release tag: %q", tag)
	}
	return nil
}

// RepoFromEnvOrFlag resolves the template GitHub repository from --repo, DEX_TEMPLATE_REPO, or the default.
func RepoFromEnvOrFlag(args ParsedArgs) (string, error) {
	if args.BoolFlags["repo"] && args.Flags["repo"] == "" {
		return "", errors.New("missing template repo: provide --repo <owner/repo> or set DEX_TEMPLATE_REPO")
	}
	repo := args.GetFlag("repo")
	if repo == "" {
		repo = os.Getenv("DEX_TEMPLATE_REPO")
	}
	if repo == "" {
		return defaultTemplateRepo, nil
	}
	if !isValidRepo(repo) {
		return "", fmt.Errorf("invalid --repo format: %s", repo)
	}
	return repo, nil
}

// CLIRepoFromEnvOrFlag resolves the CLI GitHub repository from --repo, DEX_CLI_REPO, or the default.
// It intentionally does not read DEX_TEMPLATE_REPO.
func CLIRepoFromEnvOrFlag(args ParsedArgs) (string, error) {
	if args.BoolFlags["repo"] && args.Flags["repo"] == "" {
		return "", errors.New("missing CLI repo: provide --repo <owner/repo> or set DEX_CLI_REPO")
	}
	repo := args.GetFlag("repo")
	if repo == "" {
		repo = os.Getenv("DEX_CLI_REPO")
	}
	if repo == "" {
		return defaultTemplateRepo, nil
	}
	if !isValidRepo(repo) {
		return "", fmt.Errorf("invalid --repo format: %s", repo)
	}
	return repo, nil
}

// PackageRepoFromEnvOrFlag resolves the package repository from --packages-repo or DEX_PACKAGE_REPO.
func PackageRepoFromEnvOrFlag(args ParsedArgs) (string, error) {
	if args.BoolFlags["packages-repo"] && args.Flags["packages-repo"] == "" {
		return "", errors.New("missing package repo: provide --packages-repo <owner/repo> or set DEX_PACKAGE_REPO")
	}
	repo := args.GetFlag("packages-repo")
	if repo == "" {
		repo = os.Getenv("DEX_PACKAGE_REPO")
	}
	if repo == "" {
		return "", nil
	}
	if !isValidRepo(repo) {
		return "", fmt.Errorf("invalid package repo format: %s", repo)
	}
	return repo, nil
}

// PackageTagFromEnvOrFlag resolves the package release tag from --packages-tag or DEX_PACKAGE_TAG.
func PackageTagFromEnvOrFlag(args ParsedArgs) string {
	if tag := args.GetFlag("packages-tag"); tag != "" {
		return tag
	}
	return os.Getenv("DEX_PACKAGE_TAG")
}

// FetchTimeout returns the configured HTTP request timeout from DEX_FETCH_TIMEOUT_MS (default 30s).
func FetchTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv("DEX_FETCH_TIMEOUT_MS"))
	if raw == "" {
		return 30 * time.Second
	}
	ms, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(ms) || math.IsInf(ms, 0) || ms <= 0 {
		return 30 * time.Second
	}
	d := time.Duration(ms * float64(time.Millisecond))
	if d <= 0 {
		return 30 * time.Second
	}
	return d
}

// SafeCheckRedirect enforces a redirect limit and blocks HTTPS-to-HTTP downgrade redirects,
// stripping Authorization headers when redirecting across hosts or off HTTPS.
func SafeCheckRedirect(r *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	if len(via) > 0 && (via[0].URL.Scheme == "https" || via[len(via)-1].URL.Scheme == "https") && r.URL.Scheme != "https" {
		return fmt.Errorf("refusing insecure redirect from HTTPS to %s", r.URL.Scheme)
	}
	if len(via) > 0 && (r.URL.Host != via[0].URL.Host || r.URL.Scheme != "https") {
		r.Header.Del("Authorization")
	}
	return nil
}

func doRequestWithTimeout(reqURL string, headers map[string]string) (*http.Response, error) {
	timeout := FetchTimeout()
	req, err := http.NewRequest(http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if token := os.Getenv("GITHUB_TOKEN"); token != "" {
		if req.URL.Scheme == "https" && (req.URL.Host == "api.github.com" || req.URL.Host == "github.com") {
			req.Header.Set("Authorization", "Bearer "+token)
		}
	}

	client := &http.Client{
		Transport:     sharedTransport,
		Timeout:       timeout,
		CheckRedirect: SafeCheckRedirect,
	}

	resp, err := client.Do(req)
	if err != nil {
		var netErr interface{ Timeout() bool }
		if errors.As(err, &netErr) && netErr.Timeout() {
			return nil, fmt.Errorf("Request timed out: %s", reqURL)
		}
		if os.IsTimeout(err) {
			return nil, fmt.Errorf("Request timed out: %s", reqURL)
		}
		return nil, err
	}
	return resp, nil
}

// GitHubRelease fetches release metadata for a given repo and tag ("latest" or specific tag).
func GitHubRelease(repo, tag string) (*ReleaseInfo, error) {
	if err := ValidateTag(tag); err != nil {
		return nil, err
	}
	base := strings.TrimRight(GitHubAPIBaseURL, "/")
	var reqURL string
	if tag == "latest" {
		reqURL = fmt.Sprintf("%s/repos/%s/releases/latest", base, repo)
	} else {
		reqURL = fmt.Sprintf("%s/repos/%s/releases/tags/%s", base, repo, url.PathEscape(tag))
	}

	resp, err := doRequestWithTimeout(reqURL, map[string]string{
		"Accept":               "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
	})
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
		return nil, fmt.Errorf("failed to fetch release (%d): %s", resp.StatusCode, string(body))
	}

	var rel ReleaseInfo
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxJSONResponseBytes)).Decode(&rel); err != nil {
		return nil, err
	}
	return &rel, nil
}

// GetLatestReleaseTag returns the tag name of the latest GitHub release for repo.
func GetLatestReleaseTag(repo string) (string, error) {
	rel, err := GitHubRelease(repo, "latest")
	if err != nil {
		return "", err
	}
	if err := ValidateTag(rel.TagName); err != nil {
		return "", err
	}
	return rel.TagName, nil
}

// GetLatestPrereleaseTag returns the tag name of the first non-draft prerelease for repo.
func GetLatestPrereleaseTag(repo string) (string, error) {
	if !isValidRepo(repo) {
		return "", fmt.Errorf("invalid repo format: %s", repo)
	}
	base := strings.TrimRight(GitHubAPIBaseURL, "/")
	reqURL := fmt.Sprintf("%s/repos/%s/releases?per_page=20", base, repo)

	resp, err := doRequestWithTimeout(reqURL, map[string]string{
		"Accept":               "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
	})
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
		return "", fmt.Errorf("failed to fetch releases (%d): %s", resp.StatusCode, string(body))
	}

	var releases []ReleaseInfo
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxJSONResponseBytes)).Decode(&releases); err != nil {
		return "", err
	}

	for _, rel := range releases {
		if rel.Draft || !rel.Prerelease {
			continue
		}
		if err := ValidateTag(rel.TagName); err != nil {
			return "", err
		}
		return rel.TagName, nil
	}
	return "", fmt.Errorf("no prerelease found for %s", repo)
}

// ResolveReleaseTag returns the latest prerelease tag when prerelease is true, or latest stable release tag otherwise.
func ResolveReleaseTag(repo string, prerelease bool) (string, error) {
	if prerelease {
		return GetLatestPrereleaseTag(repo)
	}
	return GetLatestReleaseTag(repo)
}

// FetchTemplateDiff downloads and decodes dex-diff-<tag>.json for the given repo and tag.
func FetchTemplateDiff(repo, tag string) (*TemplateDiff, error) {
	if err := ValidateTag(tag); err != nil {
		return nil, err
	}
	base := strings.TrimRight(GitHubWebBaseURL, "/")
	escapedTag := url.PathEscape(tag)
	asset := fmt.Sprintf("dex-diff-%s.json", escapedTag)
	reqURL := fmt.Sprintf("%s/%s/releases/download/%s/%s", base, repo, escapedTag, asset)

	resp, err := doRequestWithTimeout(reqURL, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("failed to fetch template diff (%d): %s", resp.StatusCode, reqURL)
	}

	var diff TemplateDiff
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxJSONResponseBytes)).Decode(&diff); err != nil {
		return nil, err
	}
	return &diff, nil
}

var sha256HexRe = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

// ParseSHA256Sums parses a SHA256SUMS file (<64-hex-hash>  <filename>) into a filename -> hash map.
func ParseSHA256Sums(content string) map[string]string {
	sums := make(map[string]string)
	for _, line := range strings.Split(content, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		fields := strings.Fields(trimmed)
		if len(fields) < 2 {
			continue
		}
		hash := strings.ToLower(fields[0])
		if !sha256HexRe.MatchString(hash) {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		name = strings.TrimPrefix(name, "./")
		if name != "" {
			sums[name] = hash
		}
	}
	return sums
}

// FetchReleaseSHA256Sums downloads and parses SHA256SUMS for a release tag.
// Returns an error if SHA256SUMS is missing (404) or cannot be fetched.
func FetchReleaseSHA256Sums(repo, tag string) (map[string]string, error) {
	if err := ValidateTag(tag); err != nil {
		return nil, err
	}
	base := strings.TrimRight(GitHubWebBaseURL, "/")
	var reqURL string
	if tag == "latest" {
		reqURL = fmt.Sprintf("%s/%s/releases/latest/download/SHA256SUMS", base, repo)
	} else {
		escapedTag := url.PathEscape(tag)
		reqURL = fmt.Sprintf("%s/%s/releases/download/%s/SHA256SUMS", base, repo, escapedTag)
	}

	resp, err := doRequestWithTimeout(reqURL, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, fmt.Errorf("release %s@%s is missing SHA256SUMS (HTTP 404): checksum verification is required", repo, tag)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("failed to fetch SHA256SUMS (%d): %s", resp.StatusCode, reqURL)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
	if err != nil {
		return nil, err
	}
	return ParseSHA256Sums(string(body)), nil
}

// DownloadToFile streams a remote URL to filePath while reporting progress.
func DownloadToFile(downloadURL, filePath string) error {
	return downloadToFile(downloadURL, filePath, true)
}

func downloadToFile(downloadURL, filePath string, reportProgress bool) error {
	if reportProgress {
		fmt.Printf("   downloading: %s\n", downloadURL)
	}
	resp, err := doRequestWithTimeout(downloadURL, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("download failed (%d): %s", resp.StatusCode, downloadURL)
	}

	out, err := os.Create(filePath)
	if err != nil {
		return err
	}

	totalBytes := resp.ContentLength
	var receivedBytes int64
	lastLog := time.Now()
	buf := make([]byte, 32*1024)
	writeFailed := false
	closed := false

	defer func() {
		if !closed {
			_ = out.Close()
		}
		if writeFailed {
			_ = os.Remove(filePath)
		}
	}()

	limitedBody := io.LimitReader(resp.Body, maxDownloadFileBytes+1)
	for {
		n, readErr := limitedBody.Read(buf)
		if n > 0 {
			receivedBytes += int64(n)
			if receivedBytes > maxDownloadFileBytes {
				writeFailed = true
				return fmt.Errorf("download exceeds maximum size of %d bytes: %s", maxDownloadFileBytes, downloadURL)
			}
			if _, wErr := out.Write(buf[:n]); wErr != nil {
				writeFailed = true
				return wErr
			}
			if reportProgress && time.Since(lastLog) > 400*time.Millisecond {
				lastLog = time.Now()
				mb := float64(receivedBytes) / (1024 * 1024)
				if totalBytes > 0 {
					totalMb := float64(totalBytes) / (1024 * 1024)
					pct := int((float64(receivedBytes)/float64(totalBytes))*100 + 0.5)
					fmt.Printf("\r   progress: %.1f MB / %.1f MB (%d%%)", mb, totalMb, pct)
				} else {
					fmt.Printf("\r   progress: %.1f MB", mb)
				}
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			writeFailed = true
			return readErr
		}
	}

	closed = true
	if err := out.Close(); err != nil {
		writeFailed = true
		return err
	}

	if reportProgress {
		if totalBytes > 0 {
			totalMb := float64(totalBytes) / (1024 * 1024)
			fmt.Printf("\r   progress: %.1f MB / %.1f MB (100%%)\n", totalMb, totalMb)
		} else {
			mb := float64(receivedBytes) / (1024 * 1024)
			fmt.Printf("\r   progress: %.1f MB (done)\n", mb)
		}
	}
	return nil
}

// CacheRootDir returns the root directory used for caching downloaded templates and packages.
func CacheRootDir() string {
	if fromEnv := strings.TrimSpace(os.Getenv("DEX_CACHE_DIR")); fromEnv != "" {
		return fromEnv
	}
	if xdg := strings.TrimSpace(os.Getenv("XDG_CACHE_HOME")); xdg != "" {
		return filepath.Join(xdg, "dex")
	}
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(home, "Library", "Caches", "dex")
	case "windows":
		if local := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); local != "" {
			return filepath.Join(local, "dex", "Cache")
		}
	}
	return filepath.Join(home, ".cache", "dex")
}

func latestCacheTTL() time.Duration {
	raw := strings.TrimSpace(os.Getenv("DEX_TEMPLATE_CACHE_TTL_MS"))
	if raw == "" {
		return 30 * time.Minute
	}
	ms, err := strconv.ParseFloat(raw, 64)
	if err != nil || ms < 0 {
		return 30 * time.Minute
	}
	return time.Duration(ms * float64(time.Millisecond))
}

// CachePathForTemplate returns the cache file path for a GitHub release asset.
func CachePathForTemplate(repo, tag, assetName string) string {
	safeRepo := strings.ReplaceAll(repo, "/", "__")
	safeTag := tag
	if err := ValidateTag(tag); err != nil {
		sum := sha256.Sum256([]byte(tag))
		safeTag = "invalid-" + hex.EncodeToString(sum[:8])
	}
	return filepath.Join(CacheRootDir(), "templates", safeRepo, safeTag, filepath.Base(assetName))
}

// CachePathForTemplateURL returns the cache file path for a direct template URL using its SHA-256 hash.
func CachePathForTemplateURL(rawURL string) string {
	sum := sha256.Sum256([]byte(rawURL))
	hash := hex.EncodeToString(sum[:])
	return filepath.Join(CacheRootDir(), "templates", "url", hash+".tgz")
}

// CheckTemplateCache checks whether a release asset is cached and valid under TTL.
func CheckTemplateCache(repo, tag, assetName string, noCache bool) (string, bool, error) {
	if err := ValidateTag(tag); err != nil {
		return "", false, err
	}
	cachePath := CachePathForTemplate(repo, tag, assetName)
	ttl := latestCacheTTL()

	if !noCache {
		if info, err := os.Stat(cachePath); err == nil {
			if tag != "latest" || time.Since(info.ModTime()) <= ttl {
				return cachePath, true, nil
			}
		}
	}
	return cachePath, false, nil
}

// CacheSHA256SidecarPath returns the .sha256 sidecar path for a cached file.
func CacheSHA256SidecarPath(cachePath string) string {
	return cachePath + ".sha256"
}

// ReadCacheSHA256 reads and validates a stored 64-hex SHA-256 sidecar for cachePath.
func ReadCacheSHA256(cachePath string) (string, error) {
	data, err := os.ReadFile(CacheSHA256SidecarPath(cachePath))
	if err != nil {
		return "", err
	}
	digest := strings.ToLower(strings.TrimSpace(string(data)))
	if !sha256HexRe.MatchString(digest) {
		return "", fmt.Errorf("invalid cached SHA-256 sidecar for %s", cachePath)
	}
	return digest, nil
}

// WriteCacheSHA256 atomically persists a lowercase 64-hex SHA-256 sidecar for cachePath.
func WriteCacheSHA256(cachePath, digest string) error {
	normalized := strings.ToLower(strings.TrimSpace(digest))
	if !sha256HexRe.MatchString(normalized) {
		return fmt.Errorf("invalid SHA-256 digest %q", digest)
	}
	sidecarPath := CacheSHA256SidecarPath(cachePath)
	tmp := fmt.Sprintf("%s.tmp-%d-%d", sidecarPath, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(tmp, []byte(normalized+"\n"), 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, sidecarPath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// RemoveCachedAsset removes cachePath and its .sha256 sidecar if present.
func RemoveCachedAsset(cachePath string) {
	_ = os.Remove(cachePath)
	_ = os.Remove(CacheSHA256SidecarPath(cachePath))
}

// ValidateTemplateURL ensures rawURL uses HTTPS, or explicit loopback HTTP (127.0.0.1 / localhost / ::1).
func ValidateTemplateURL(rawURL string) error {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return fmt.Errorf("invalid template URL %q", rawURL)
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		return nil
	case "http":
		host := strings.ToLower(u.Hostname())
		if host == "127.0.0.1" || host == "localhost" || host == "::1" {
			return nil
		}
		return fmt.Errorf("refusing insecure template URL %q: HTTPS is required (only loopback http://127.0.0.1 or http://localhost is allowed)", rawURL)
	default:
		return fmt.Errorf("unsupported template URL scheme %q in %q", u.Scheme, rawURL)
	}
}

// DownloadReleaseAsset downloads a single asset from an already-fetched ReleaseInfo into cachePath.
func DownloadReleaseAsset(rel *ReleaseInfo, repo, tag, assetName string, reportProgress bool) (string, error) {
	if rel == nil {
		return "", fmt.Errorf("release metadata is nil for %s@%s", repo, tag)
	}
	cachePath := CachePathForTemplate(repo, tag, assetName)

	var downloadURL string
	names := make([]string, 0, len(rel.Assets))
	for _, a := range rel.Assets {
		if a.Name != "" {
			names = append(names, a.Name)
		}
		if a.Name == assetName {
			downloadURL = a.BrowserDownloadURL
		}
	}
	if downloadURL == "" {
		avail := "(none)"
		if len(names) > 0 {
			avail = strings.Join(names, ", ")
		}
		return "", fmt.Errorf("missing release asset %s. Available: %s", assetName, avail)
	}
	if !strings.HasPrefix(GitHubAPIBaseURL, "http://") && !strings.HasPrefix(downloadURL, "https://") {
		return "", fmt.Errorf("refusing insecure asset download URL for %s: %s", assetName, downloadURL)
	}

	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		return "", err
	}
	tmp := fmt.Sprintf("%s.tmp-%d-%d", cachePath, os.Getpid(), time.Now().UnixNano())
	if err := downloadToFile(downloadURL, tmp, reportProgress); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	digest, err := ComputeFileSHA256(tmp)
	if err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	if err := os.Rename(tmp, cachePath); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	if err := WriteCacheSHA256(cachePath, digest); err != nil {
		RemoveCachedAsset(cachePath)
		return "", err
	}
	return cachePath, nil
}

// GetTemplateTgzPath returns the local cached path for a release asset, downloading it if needed.
func GetTemplateTgzPath(repo, tag, assetName string, noCache bool) (string, string, error) {
	cachePath, hit, err := CheckTemplateCache(repo, tag, assetName, noCache)
	if err != nil {
		return "", "", err
	}
	if hit {
		return cachePath, "hit", nil
	}

	rel, err := GitHubRelease(repo, tag)
	if err != nil {
		return "", "", err
	}
	p, err := DownloadReleaseAsset(rel, repo, tag, assetName, true)
	if err != nil {
		return "", "", err
	}
	return p, "miss", nil
}

// GetTemplateTgzPathFromURLWithSHA256 returns the local cached path for a template URL,
// enforcing HTTPS (except loopback HTTP), TTL + .sha256 sidecar verification, and optional expectedSHA256.
func GetTemplateTgzPathFromURLWithSHA256(rawURL, expectedSHA256 string, noCache bool) (string, string, error) {
	if err := ValidateTemplateURL(rawURL); err != nil {
		return "", "", err
	}
	normExpected := strings.ToLower(strings.TrimSpace(expectedSHA256))
	if normExpected != "" && !sha256HexRe.MatchString(normExpected) {
		return "", "", fmt.Errorf("invalid --template-sha256 %q: expected 64 hex characters", expectedSHA256)
	}

	cachePath := CachePathForTemplateURL(rawURL)
	ttl := latestCacheTTL()
	if !noCache {
		if info, err := os.Stat(cachePath); err == nil && time.Since(info.ModTime()) <= ttl {
			sidecar, sidecarErr := ReadCacheSHA256(cachePath)
			if sidecarErr == nil {
				actual, hashErr := ComputeFileSHA256(cachePath)
				if hashErr == nil && actual == sidecar && (normExpected == "" || actual == normExpected) {
					return cachePath, "hit", nil
				}
			}
			// Cached URL artifact has no valid sidecar or failed digest check: purge and re-fetch.
			RemoveCachedAsset(cachePath)
		}
	}

	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		return "", "", err
	}
	tmp := fmt.Sprintf("%s.tmp-%d-%d", cachePath, os.Getpid(), time.Now().UnixNano())
	if err := DownloadToFile(rawURL, tmp); err != nil {
		_ = os.Remove(tmp)
		return "", "", err
	}
	actual, err := ComputeFileSHA256(tmp)
	if err != nil {
		_ = os.Remove(tmp)
		return "", "", err
	}
	if normExpected != "" && actual != normExpected {
		_ = os.Remove(tmp)
		return "", "", fmt.Errorf("checksum verification failed for %s (expected %s, got %s)", rawURL, normExpected, actual)
	}
	if err := os.Rename(tmp, cachePath); err != nil {
		_ = os.Remove(tmp)
		return "", "", err
	}
	if err := WriteCacheSHA256(cachePath, actual); err != nil {
		RemoveCachedAsset(cachePath)
		return "", "", err
	}
	return cachePath, "miss", nil
}
