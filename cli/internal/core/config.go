package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// DexConfig represents the configuration loaded from config/core/*.
type DexConfig struct {
	Port        int    `json:"port"`
	BuildOutDir string `json:"outDir"`
	Build       *struct {
		OutDir string `json:"outDir"`
	} `json:"build"`
	Server *struct {
		Port int `json:"port"`
	} `json:"server"`
	API *struct {
		Spec   string `json:"spec"`
		URL    string `json:"url"`
		OutTs  string `json:"outTs"`
		Prefix string `json:"prefix"`
	} `json:"api"`
	APISpec   string `json:"apiSpec"`
	APIURL    string `json:"apiUrl"`
	OutAPITs  string `json:"outApiTs"`
	APIPrefix string `json:"apiPrefix"`
}

// ProjectLocation stores the discovered project root and config file path.
type ProjectLocation struct {
	Root       string
	ConfigPath string
}

// DexMetadata represents .dex/metadata.json tracking the synced template version.
type DexMetadata struct {
	Version       string            `json:"version,omitempty"`
	SyncedAt      string            `json:"syncedAt,omitempty"`
	ReleaseTag    string            `json:"releaseTag,omitempty"`
	Channel       string            `json:"channel,omitempty"`
	PackageHashes map[string]string `json:"packageHashes,omitempty"`
}

// DefaultPackages lists the default framework packages bundled into scaffolded projects.
var DefaultPackages = []string{"shared", "core", "router", "server", "dev", "pie", "validation"}

var configCandidates = []string{
	filepath.Join("config", "core", "index.ts"),
	filepath.Join("config", "core", "index.js"),
	filepath.Join("config", "core", "index.mjs"),
	filepath.Join("config", "core", "index.json"),
}

func hasConfigVariant(dir, base string) bool {
	for _, ext := range []string{".ts", ".js", ".mjs", ".json"} {
		p := filepath.Join(dir, base+ext)
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return true
		}
	}
	return false
}

// ResolveEnabledPackages inspects config/core/ split config files in root and returns
// the enabled framework packages. Always includes "core". If no split config files exist,
// returns DefaultPackages.
func ResolveEnabledPackages(root string) []string {
	coreConfigDir := filepath.Join(root, "config", "core")
	mapping := []struct {
		configName string
		pkgName    string
	}{
		{"router", "router"},
		{"server", "server"},
		{"build", "dev"},
		{"api", "pie"},
		{"validation", "validation"},
	}

	pkgs := []string{"shared", "core"}
	foundAnySplit := false
	for _, m := range mapping {
		if hasConfigVariant(coreConfigDir, m.configName) {
			foundAnySplit = true
			pkgs = append(pkgs, m.pkgName)
		}
	}

	if !foundAnySplit {
		out := make([]string, len(DefaultPackages))
		copy(out, DefaultPackages)
		return out
	}
	return pkgs
}

// FindConfigInDir checks rootDir directly for config/core/index.{ts,js,mjs,json} without walking parents.
func FindConfigInDir(rootDir string) *ProjectLocation {
	cleanRoot := filepath.Clean(rootDir)
	for _, rel := range configCandidates {
		p := filepath.Join(cleanRoot, rel)
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return &ProjectLocation{Root: cleanRoot, ConfigPath: p}
		}
	}
	return nil
}

// FindProjectRoot walks up from startDir looking for a Dex config file under config/core/index.{ts,js,mjs,json}.
func FindProjectRoot(startDir string) (*ProjectLocation, error) {
	dir, err := filepath.Abs(startDir)
	if err != nil {
		return nil, err
	}

	for {
		if loc := FindConfigInDir(dir); loc != nil {
			return loc, nil
		}

		parent := filepath.Dir(dir)
		if parent == dir {
			return nil, nil
		}
		dir = parent
	}
}

func mergeDexConfig(dst, src *DexConfig) {
	if dst == nil || src == nil {
		return
	}
	if dst.Port == 0 && src.Port != 0 {
		dst.Port = src.Port
	}
	if dst.BuildOutDir == "" && src.BuildOutDir != "" {
		dst.BuildOutDir = src.BuildOutDir
	}
	if dst.APISpec == "" && src.APISpec != "" {
		dst.APISpec = src.APISpec
	}
	if dst.APIURL == "" && src.APIURL != "" {
		dst.APIURL = src.APIURL
	}
	if dst.OutAPITs == "" && src.OutAPITs != "" {
		dst.OutAPITs = src.OutAPITs
	}
	if dst.APIPrefix == "" && src.APIPrefix != "" {
		dst.APIPrefix = src.APIPrefix
	}
}

func isSplitCoreIndexConfig(loc *ProjectLocation) bool {
	if loc == nil {
		return false
	}
	cleanDir := filepath.Clean(filepath.Dir(loc.ConfigPath))
	expectedDir := filepath.Clean(filepath.Join(loc.Root, "config", "core"))
	if cleanDir != expectedDir {
		return false
	}
	base := filepath.Base(loc.ConfigPath)
	return strings.HasPrefix(base, "index.")
}

func normalizeNestedConfig(cfg *DexConfig) {
	if cfg == nil {
		return
	}
	if cfg.Build != nil && strings.TrimSpace(cfg.Build.OutDir) != "" {
		cfg.BuildOutDir = cfg.Build.OutDir
	}
	if cfg.Server != nil && cfg.Server.Port != 0 {
		cfg.Port = cfg.Server.Port
	}
	if cfg.API != nil {
		if strings.TrimSpace(cfg.API.Spec) != "" {
			cfg.APISpec = cfg.API.Spec
		}
		if strings.TrimSpace(cfg.API.URL) != "" {
			cfg.APIURL = cfg.API.URL
		}
		if strings.TrimSpace(cfg.API.OutTs) != "" {
			cfg.OutAPITs = cfg.API.OutTs
		}
		if strings.TrimSpace(cfg.API.Prefix) != "" {
			cfg.APIPrefix = cfg.API.Prefix
		}
	}
}

func parseConfigFile(filePath string, isAPIFile bool) (*DexConfig, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}
	if strings.HasSuffix(filePath, ".json") {
		var cfg DexConfig
		if err := json.Unmarshal(data, &cfg); err != nil {
			return nil, err
		}
		normalizeNestedConfig(&cfg)
		if isAPIFile {
			var apiRaw struct {
				Spec   string `json:"spec"`
				URL    string `json:"url"`
				OutTs  string `json:"outTs"`
				Prefix string `json:"prefix"`
			}
			if json.Unmarshal(data, &apiRaw) == nil {
				if cfg.APISpec == "" {
					cfg.APISpec = apiRaw.Spec
				}
				if cfg.APIURL == "" {
					cfg.APIURL = apiRaw.URL
				}
				if cfg.OutAPITs == "" {
					cfg.OutAPITs = apiRaw.OutTs
				}
				if cfg.APIPrefix == "" {
					cfg.APIPrefix = apiRaw.Prefix
				}
			}
		}
		return &cfg, nil
	}
	return parseJSConfig(string(data), isAPIFile), nil
}

// LoadDexConfig parses Dex configuration from split config/core/* (TS/JS/MJS/JSON).
func LoadDexConfig(loc *ProjectLocation) (*DexConfig, error) {
	if loc == nil {
		return nil, errors.New("project location is nil")
	}

	cfg, err := parseConfigFile(loc.ConfigPath, false)
	if err != nil {
		return nil, err
	}

	if isSplitCoreIndexConfig(loc) {
		coreDir := filepath.Dir(loc.ConfigPath)
		siblings := []struct {
			name  string
			isAPI bool
		}{
			{"server", false},
			{"build", false},
			{"api", true},
			{"router", false},
		}
		for _, sib := range siblings {
			for _, ext := range []string{".ts", ".js", ".mjs", ".json"} {
				p := filepath.Join(coreDir, sib.name+ext)
				if info, statErr := os.Stat(p); statErr == nil && !info.IsDir() {
					sibCfg, parseErr := parseConfigFile(p, sib.isAPI)
					if parseErr != nil {
						return nil, fmt.Errorf("failed to parse %s: %w", p, parseErr)
					}
					mergeDexConfig(cfg, sibCfg)
					break
				}
			}
		}
	}

	return cfg, nil
}

func parseJSConfig(src string, isAPIFile bool) *DexConfig {
	// Drop full-line comments so commented-out properties are ignored without
	// disturbing URLs containing "//" inside string literals.
	lines := strings.Split(src, "\n")
	filtered := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "/*") || strings.HasPrefix(trimmed, "*") {
			continue
		}
		filtered = append(filtered, line)
	}
	cleaned := strings.Join(filtered, "\n")

	cfg := &DexConfig{
		BuildOutDir: extractJSStringField(cleaned, "outDir"),
		APISpec:     extractJSStringField(cleaned, "apiSpec"),
		APIURL:      extractJSStringField(cleaned, "apiUrl"),
		OutAPITs:    extractJSStringField(cleaned, "outApiTs"),
		APIPrefix:   extractJSStringField(cleaned, "apiPrefix"),
	}

	if isAPIFile {
		if cfg.APISpec == "" {
			cfg.APISpec = extractJSStringField(cleaned, "spec")
		}
		if cfg.APIURL == "" {
			cfg.APIURL = extractJSStringField(cleaned, "url")
		}
		if cfg.OutAPITs == "" {
			cfg.OutAPITs = extractJSStringField(cleaned, "outTs")
		}
		if cfg.APIPrefix == "" {
			cfg.APIPrefix = extractJSStringField(cleaned, "prefix")
		}
	}

	if portStr := extractJSNumberField(cleaned, "port"); portStr != "" {
		if p, err := strconv.Atoi(portStr); err == nil {
			cfg.Port = p
		}
	}

	return cfg
}

func extractJSStringField(src, key string) string {
	pattern := fmt.Sprintf(`(?:^|[\s,{])['"]?%s['"]?\s*:\s*(?:'([^']*)'|"([^"]*)"|`+"`"+`([^`+"`"+`]*)`+"`"+`)`, regexp.QuoteMeta(key))
	re := regexp.MustCompile(pattern)
	m := re.FindStringSubmatch(src)
	if len(m) == 0 {
		return ""
	}
	for _, group := range m[1:] {
		if group != "" {
			return group
		}
	}
	return ""
}

func extractJSNumberField(src, key string) string {
	pattern := fmt.Sprintf(`(?:^|[\s,{])['"]?%s['"]?\s*:\s*(\d+)`, regexp.QuoteMeta(key))
	re := regexp.MustCompile(pattern)
	m := re.FindStringSubmatch(src)
	if len(m) < 2 {
		return ""
	}
	return m[1]
}

// WriteDexMetadataWithChannel writes .dex/metadata.json inside destDir including release channel.
func WriteDexMetadataWithChannel(destDir, templateVersion, templateTag, channel string) error {
	return WriteDexMetadataWithHashes(destDir, templateVersion, templateTag, channel, nil)
}

// WriteDexMetadataWithHashes writes .dex/metadata.json inside destDir including release channel and package SHA-256 hashes.
func WriteDexMetadataWithHashes(destDir, templateVersion, templateTag, channel string, packageHashes map[string]string) error {
	dexDir := filepath.Join(destDir, ".dex")
	if err := os.MkdirAll(dexDir, 0o755); err != nil {
		return err
	}

	var hashesCopy map[string]string
	if len(packageHashes) > 0 {
		hashesCopy = make(map[string]string, len(packageHashes))
		for k, v := range packageHashes {
			if v != "" {
				hashesCopy[k] = v
			}
		}
	}

	meta := DexMetadata{
		Version:       templateVersion,
		ReleaseTag:    templateTag,
		Channel:       channel,
		SyncedAt:      time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		PackageHashes: hashesCopy,
	}
	encoded, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	return os.WriteFile(filepath.Join(dexDir, "metadata.json"), encoded, 0o644)
}

// GetTemplateMetadata reads .dex/metadata.json from projectRoot, returning (nil, nil) if absent.
func GetTemplateMetadata(projectRoot string) (*DexMetadata, error) {
	metadataPath := filepath.Join(projectRoot, ".dex", "metadata.json")
	data, err := os.ReadFile(metadataPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}

	var meta DexMetadata
	if err := json.Unmarshal(data, &meta); err != nil {
		return nil, err
	}
	return &meta, nil
}
