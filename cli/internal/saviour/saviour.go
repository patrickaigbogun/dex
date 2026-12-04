package saviour

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/patrickaigbogun/dex/cli/internal/core"
	"github.com/patrickaigbogun/dex/cli/internal/version"
)

const (
	// WebDocsBaseURL is the canonical online documentation URL.
	WebDocsBaseURL = "https://framework.dexx.systems/docs"

	maxManifestBytes    = 4 * 1024 * 1024
	maxDocBytes         = 512 * 1024
	maxTotalUpdateBytes = 8 * 1024 * 1024
	maxUpdateTopics     = 64
)

// SaviourDocsBaseURL is the base URL used by `dex saviour --update` (overridable in tests).
var SaviourDocsBaseURL = "https://framework.dexx.systems/docs/cli"

//go:embed docs/*.md
var embeddedDocs embed.FS

var safeTopicNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

var saviourTransport = &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	MaxIdleConns:          10,
	IdleConnTimeout:       30 * time.Second,
	TLSHandshakeTimeout:   10 * time.Second,
	ExpectContinueTimeout: 1 * time.Second,
}

// Topic describes an embedded saviour documentation topic.
type Topic struct {
	Name        string
	Aliases     []string
	WebPath     string
	Description string
}

var topics = []Topic{
	{
		Name:        "getting-started",
		WebPath:     "getting-started",
		Description: "Quickstart, project structure, and core workflow",
	},
	{
		Name:        "routing",
		Aliases:     []string{"router"},
		WebPath:     "router",
		Description: "File-based routing, dynamic params, layouts, and loaders",
	},
	{
		Name:        "rendering",
		Aliases:     []string{"ssr", "isr", "ppr", "ssg"},
		WebPath:     "core-concepts/build-process",
		Description: "SPA, SSG, SSR, ISR, and PPR rendering & build pipeline",
	},
	{
		Name:        "config",
		Aliases:     []string{"configuration"},
		WebPath:     "core-concepts/configuration",
		Description: "Split config/core/, dex.config.ts, config/adapters/, and config/deploy/",
	},
	{
		Name:        "adapters",
		Aliases:     []string{"db", "auth", "storage", "mail", "cache", "queue"},
		WebPath:     "adapters",
		Description: "Full-stack adapters for DB, Auth, Storage, Mail, Cache, and Queue",
	},
	{
		Name:        "server",
		Aliases:     []string{"csrf", "compression"},
		WebPath:     "server",
		Description: "Elysia server helpers, CSRF protection, compression, fonts, and subdomains",
	},
	{
		Name:        "logging",
		Aliases:     []string{"logs"},
		WebPath:     "server/logging",
		Description: "Structured logging, logs/dex.log rotation, and request correlation",
	},
	{
		Name:        "pie",
		Aliases:     []string{"api"},
		WebPath:     "pie",
		Description: "Typed OpenAPI route-tree HTTP client & Elysia codegen",
	},
	{
		Name:        "validation",
		WebPath:     "reference",
		Description: "Standard Schema v1, v.* builders, dexValidate, and React hooks",
	},
	{
		Name:        "deploy",
		Aliases:     []string{"deployment"},
		WebPath:     "deployment",
		Description: "Production builds and Vercel, Docker, Cloudflare, Netlify, Railway, Render",
	},
	{
		Name:        "cli",
		Aliases:     []string{"commands"},
		WebPath:     "cli",
		Description: "Native Go CLI commands, environment variables, and version management",
	},
}

var topicLookup = buildTopicLookup()

func buildTopicLookup() map[string]Topic {
	m := make(map[string]Topic, len(topics)*3)
	for _, t := range topics {
		m[t.Name] = t
		for _, alias := range t.Aliases {
			m[alias] = t
		}
	}
	return m
}

// Topics returns a copy of all registered saviour topics.
func Topics() []Topic {
	out := make([]Topic, len(topics))
	copy(out, topics)
	return out
}

// CmdSaviour runs the `dex saviour` CLI command writing output to stdout.
func CmdSaviour(args []string, cliVersion string) error {
	return RunSaviour(os.Stdout, args, cliVersion)
}

// RunSaviour executes `dex saviour` with the given arguments and writes output to w.
func RunSaviour(w io.Writer, args []string, cliVersion string) error {
	ver := normalizeVersion(cliVersion)

	if len(args) == 0 {
		return renderIndex(w, ver)
	}

	for _, a := range args {
		if a == "--helpme" || a == "--help" || a == "-h" {
			return renderIndex(w, ver)
		}
	}

	if len(args) == 1 && (args[0] == "list" || args[0] == "ls") {
		return renderIndex(w, ver)
	}

	if len(args) == 1 && args[0] == "--update" {
		return updateDocs(w, ver)
	}

	if len(args) > 1 {
		return fmt.Errorf("unexpected arguments: %s (run 'dex saviour --helpme' for usage)", strings.Join(args[1:], " "))
	}

	raw := strings.TrimSpace(args[0])
	key := stripFlagPrefix(raw)
	topic, ok := topicLookup[strings.ToLower(key)]
	if !ok {
		return fmt.Errorf("unknown saviour topic %q (available topics: %s)", raw, availableTopicsList())
	}

	content, source, err := loadTopicDoc(topic, ver)
	if err != nil {
		return err
	}

	trimmed := strings.TrimRight(content, "\n")
	_, err = fmt.Fprintf(w, "%s\n\n---\nWeb: %s/%s\nDocs version: v%s (%s)\n", trimmed, WebDocsBaseURL, topic.WebPath, ver, source)
	return err
}

func stripFlagPrefix(arg string) string {
	if strings.HasPrefix(arg, "--") {
		return strings.TrimPrefix(arg, "--")
	}
	if strings.HasPrefix(arg, "-") {
		return strings.TrimPrefix(arg, "-")
	}
	return arg
}

func normalizeVersion(cliVersion string) string {
	v := strings.TrimPrefix(strings.TrimSpace(cliVersion), "v")
	if v == "" {
		return "0.6.9"
	}
	return v
}

func availableTopicsList() string {
	names := make([]string, 0, len(topics))
	for _, t := range topics {
		names = append(names, t.Name)
	}
	return strings.Join(names, ", ")
}

func renderIndex(w io.Writer, ver string) error {
	var b strings.Builder
	b.WriteString("dex saviour — Offline & cached Dex framework documentation\n\n")
	b.WriteString("Topics:\n")
	for _, t := range topics {
		aliasNote := ""
		if len(t.Aliases) > 0 {
			aliasNote = fmt.Sprintf(" (aliases: %s)", strings.Join(t.Aliases, ", "))
		}
		fmt.Fprintf(&b, "  %-17s %s%s\n", t.Name, t.Description, aliasNote)
	}
	b.WriteString("\nUsage:\n")
	b.WriteString("  dex saviour routing       Show topic guide by name\n")
	b.WriteString("  dex saviour --router      Show topic guide by flag or alias\n")
	b.WriteString("  dex saviour --update      Refresh cached docs from " + SaviourDocsBaseURL + "\n")
	b.WriteString("  dex saviour --helpme      Show this documentation index\n")
	fmt.Fprintf(&b, "\n---\nWeb: %s\nDocs version: v%s (embedded)\n", WebDocsBaseURL, ver)

	_, err := io.WriteString(w, b.String())
	return err
}

func cacheDirForVersion(cliVersion string) (dexHome string, cacheDir string, err error) {
	if err := core.ValidateTag("v" + cliVersion); err != nil {
		return "", "", fmt.Errorf("invalid CLI version for saviour cache: %w", err)
	}
	dexHome = version.GetDexHome()
	cacheDir = filepath.Join(dexHome, "cache", "saviour", "v"+cliVersion)
	return dexHome, cacheDir, nil
}

func loadTopicDoc(topic Topic, cliVersion string) (content string, source string, err error) {
	dexHome, cacheDir, err := cacheDirForVersion(cliVersion)
	if err == nil {
		cachedPath := filepath.Join(cacheDir, topic.Name+".md")
		if err := assertNoSymlinkPath(dexHome, cachedPath); err != nil {
			return "", "", err
		}
		if data, readErr := readLimitedFile(cachedPath, maxDocBytes); readErr == nil {
			return string(data), "cached", nil
		} else if !os.IsNotExist(readErr) {
			return "", "", readErr
		}
	}

	embeddedBytes, err := embeddedDocs.ReadFile("docs/" + topic.Name + ".md")
	if err != nil {
		return "", "", fmt.Errorf("missing embedded documentation for %q: %w", topic.Name, err)
	}
	return string(embeddedBytes), "embedded", nil
}

func readLimitedFile(path string, maxBytes int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("refusing to read symlinked doc file: %s", path)
	}
	if info.IsDir() {
		return nil, fmt.Errorf("expected doc file, found directory: %s", path)
	}
	if info.Size() > maxBytes {
		return nil, fmt.Errorf("cached doc file %s exceeds max size (%d bytes)", path, maxBytes)
	}

	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("cached doc file %s exceeds max size (%d bytes)", path, maxBytes)
	}
	return data, nil
}

type manifestTopicEntry struct {
	Name string `json:"name"`
	File string `json:"file"`
}

type docsManifest struct {
	Version string            `json:"version,omitempty"`
	Topics  json.RawMessage   `json:"topics,omitempty"`
	Files   map[string]string `json:"files,omitempty"`
}

func updateDocs(w io.Writer, cliVersion string) error {
	baseURL := strings.TrimRight(strings.TrimSpace(SaviourDocsBaseURL), "/")
	parsedBase, err := url.Parse(baseURL)
	if err != nil || (parsedBase.Scheme != "http" && parsedBase.Scheme != "https") || parsedBase.Host == "" {
		return fmt.Errorf("invalid saviour docs base URL %q (browse online at %s)", SaviourDocsBaseURL, WebDocsBaseURL)
	}

	dexHome, cacheDir, err := cacheDirForVersion(cliVersion)
	if err != nil {
		return err
	}
	if err := ensureSafeCacheDir(dexHome, cacheDir); err != nil {
		return err
	}

	manifestURL := baseURL + "/manifest.json"
	manifestBytes, statusCode, err := fetchBytes(manifestURL, maxManifestBytes)
	if err != nil {
		return fmt.Errorf("failed to update saviour docs from %s: %w (browse online at %s or use embedded offline docs)", manifestURL, err, WebDocsBaseURL)
	}

	var refreshed int
	var totalBytes int64

	switch statusCode {
	case http.StatusOK:
		var manifest docsManifest
		if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
			return fmt.Errorf("invalid docs manifest from %s: %w (browse online at %s)", manifestURL, err, WebDocsBaseURL)
		}

		if len(manifest.Files) > 0 {
			if len(manifest.Files) > maxUpdateTopics {
				return fmt.Errorf("docs manifest exceeds maximum topic limit (%d)", maxUpdateTopics)
			}
			for rawKey, body := range manifest.Files {
				topicName, _, err := normalizeManifestTopic(rawKey, rawKey)
				if err != nil {
					return err
				}
				if int64(len(body)) > maxDocBytes {
					return fmt.Errorf("doc %q exceeds max file size (%d bytes)", topicName, maxDocBytes)
				}
				totalBytes += int64(len(body))
				if totalBytes > maxTotalUpdateBytes {
					return fmt.Errorf("docs bundle exceeds max total size (%d bytes)", maxTotalUpdateBytes)
				}
				if err := writeSafeCachedDoc(dexHome, cacheDir, topicName, []byte(body)); err != nil {
					return err
				}
				refreshed++
			}
		} else {
			entries, err := parseManifestTopics(manifest.Topics)
			if err != nil {
				return fmt.Errorf("invalid docs manifest from %s: %w (browse online at %s)", manifestURL, err, WebDocsBaseURL)
			}
			if len(entries) == 0 {
				return fmt.Errorf("docs manifest at %s contained no topics (browse online at %s)", manifestURL, WebDocsBaseURL)
			}
			if len(entries) > maxUpdateTopics {
				return fmt.Errorf("docs manifest exceeds maximum topic limit (%d)", maxUpdateTopics)
			}

			for _, entry := range entries {
				topicName, fileName, err := normalizeManifestTopic(entry.Name, entry.File)
				if err != nil {
					return err
				}
				docURL := baseURL + "/" + url.PathEscape(fileName)
				data, docStatus, err := fetchBytes(docURL, maxDocBytes)
				if err != nil {
					return fmt.Errorf("failed to fetch %s: %w (browse online at %s)", docURL, err, WebDocsBaseURL)
				}
				if docStatus != http.StatusOK {
					return fmt.Errorf("failed to fetch %s: HTTP %d (browse online at %s)", docURL, docStatus, WebDocsBaseURL)
				}
				totalBytes += int64(len(data))
				if totalBytes > maxTotalUpdateBytes {
					return fmt.Errorf("docs bundle exceeds max total size (%d bytes)", maxTotalUpdateBytes)
				}
				if err := writeSafeCachedDoc(dexHome, cacheDir, topicName, data); err != nil {
					return err
				}
				refreshed++
			}
		}

	case http.StatusNotFound:
		for _, t := range topics {
			docURL := baseURL + "/" + t.Name + ".md"
			data, docStatus, err := fetchBytes(docURL, maxDocBytes)
			if err != nil {
				return fmt.Errorf("failed to update saviour docs from %s: %w (browse online at %s or use embedded offline docs)", docURL, err, WebDocsBaseURL)
			}
			if docStatus == http.StatusNotFound {
				continue
			}
			if docStatus != http.StatusOK {
				return fmt.Errorf("failed to fetch %s: HTTP %d (browse online at %s)", docURL, docStatus, WebDocsBaseURL)
			}
			totalBytes += int64(len(data))
			if totalBytes > maxTotalUpdateBytes {
				return fmt.Errorf("docs bundle exceeds max total size (%d bytes)", maxTotalUpdateBytes)
			}
			if err := writeSafeCachedDoc(dexHome, cacheDir, t.Name, data); err != nil {
				return err
			}
			refreshed++
		}
		if refreshed == 0 {
			return fmt.Errorf("no remote docs available at %s (HTTP 404); browse online at %s or use embedded offline docs", baseURL, WebDocsBaseURL)
		}

	default:
		return fmt.Errorf("failed to update saviour docs from %s: HTTP %d (browse online at %s or use embedded offline docs)", manifestURL, statusCode, WebDocsBaseURL)
	}

	_, err = fmt.Fprintf(w, "Refreshed %d docs topic(s) for v%s into %s\nWeb: %s\n", refreshed, cliVersion, cacheDir, WebDocsBaseURL)
	return err
}

func parseManifestTopics(raw json.RawMessage) ([]manifestTopicEntry, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}

	var names []string
	if err := json.Unmarshal(raw, &names); err == nil {
		entries := make([]manifestTopicEntry, 0, len(names))
		for _, n := range names {
			entries = append(entries, manifestTopicEntry{Name: n, File: n + ".md"})
		}
		return entries, nil
	}

	var entries []manifestTopicEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil, err
	}
	for i := range entries {
		if entries[i].File == "" && entries[i].Name != "" {
			entries[i].File = entries[i].Name + ".md"
		}
		if entries[i].Name == "" && entries[i].File != "" {
			entries[i].Name = strings.TrimSuffix(entries[i].File, ".md")
		}
	}
	return entries, nil
}

func normalizeManifestTopic(rawName, rawFile string) (topicName string, fileName string, err error) {
	name := strings.TrimSuffix(strings.TrimSpace(rawName), ".md")
	file := strings.TrimSpace(rawFile)
	if file == "" && name != "" {
		file = name + ".md"
	}

	if err := validateSafeTopicToken(name); err != nil {
		return "", "", fmt.Errorf("unsafe topic name %q: %w", rawName, err)
	}
	if !strings.HasSuffix(file, ".md") {
		return "", "", fmt.Errorf("unsafe doc filename %q: must end with .md", rawFile)
	}
	fileStem := strings.TrimSuffix(file, ".md")
	if err := validateSafeTopicToken(fileStem); err != nil {
		return "", "", fmt.Errorf("unsafe doc filename %q: %w", rawFile, err)
	}
	return name, file, nil
}

func validateSafeTopicToken(token string) error {
	if token == "" ||
		strings.ContainsRune(token, '\x00') ||
		strings.ContainsAny(token, "/\\:") ||
		strings.Contains(token, "..") ||
		!safeTopicNameRe.MatchString(token) {
		return errors.New("path traversal or invalid characters rejected")
	}
	return nil
}

func fetchBytes(reqURL string, maxBytes int64) ([]byte, int, error) {
	req, err := http.NewRequest(http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json, text/markdown, text/plain")
	req.Header.Set("User-Agent", "dex-cli-saviour")

	client := &http.Client{
		Transport: saviourTransport,
		Timeout:   core.FetchTimeout(),
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			if len(via) > 0 && (via[0].URL.Scheme == "https" || via[len(via)-1].URL.Scheme == "https") && r.URL.Scheme != "https" {
				return fmt.Errorf("refusing insecure redirect from HTTPS to %s", r.URL.Scheme)
			}
			return nil
		},
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, resp.StatusCode, nil
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if int64(len(data)) > maxBytes {
		return nil, resp.StatusCode, fmt.Errorf("response from %s exceeds max allowed size (%d bytes)", reqURL, maxBytes)
	}
	return data, resp.StatusCode, nil
}

func ensureSafeCacheDir(dexHome, cacheDir string) error {
	cleanHome := filepath.Clean(dexHome)
	cleanCache := filepath.Clean(cacheDir)

	rel, err := filepath.Rel(cleanHome, cleanCache)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("unsafe cache directory: %s", cacheDir)
	}

	if info, err := os.Lstat(cleanHome); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to use symlinked DEX_HOME: %s", cleanHome)
		}
		if !info.IsDir() {
			return fmt.Errorf("DEX_HOME is not a directory: %s", cleanHome)
		}
	} else if os.IsNotExist(err) {
		if err := os.MkdirAll(cleanHome, 0o755); err != nil {
			return err
		}
	} else {
		return err
	}

	cur := cleanHome
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		if part == "" || part == "." {
			continue
		}
		cur = filepath.Join(cur, part)
		info, err := os.Lstat(cur)
		if err == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return fmt.Errorf("refusing to traverse symlinked cache directory: %s", cur)
			}
			if !info.IsDir() {
				return fmt.Errorf("cache path component is not a directory: %s", cur)
			}
			continue
		}
		if !os.IsNotExist(err) {
			return err
		}
		if err := os.Mkdir(cur, 0o755); err != nil {
			return err
		}
	}
	return nil
}

func assertNoSymlinkPath(rootDir, targetPath string) error {
	cleanRoot := filepath.Clean(rootDir)
	cleanTarget := filepath.Clean(targetPath)

	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("unsafe cache path: %s", targetPath)
	}

	if info, err := os.Lstat(cleanRoot); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing to read through symlinked DEX_HOME: %s", cleanRoot)
		}
	} else if os.IsNotExist(err) {
		return nil
	} else {
		return err
	}

	cur := cleanRoot
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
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
			return fmt.Errorf("refusing to use symlinked cache path: %s", cur)
		}
	}
	return nil
}

func writeSafeCachedDoc(dexHome, cacheDir, topicName string, data []byte) error {
	targetPath, err := core.SafeJoin(cacheDir, topicName+".md")
	if err != nil {
		return err
	}
	if err := assertNoSymlinkPath(dexHome, targetPath); err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(cacheDir, ".saviour-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Chmod(0o644); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}

	if err := assertNoSymlinkPath(dexHome, targetPath); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}
