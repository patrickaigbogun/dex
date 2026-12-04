package scaffold

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/patrickaigbogun/dex/cli/internal/core"
	"github.com/patrickaigbogun/dex/cli/internal/runner"
)

type envVarEntry struct {
	Key        string
	DefaultVal string
}

type adapterSpec struct {
	deps     []string
	devDeps  []string
	envVars  []envVarEntry
	stubBody string
}

const drizzleConfigBody = `import { createDrizzleConfig } from '@dex/adapter-db'
import dbConfig from './config/adapters/db'

export default createDrizzleConfig(
	typeof dbConfig === 'object' && dbConfig !== null ? dbConfig : { schema: './db/schema.ts' },
)
`

var knownAdapters = []string{"db", "auth", "storage", "mail", "cache", "queue"}

var adapterConfigCandidates = []string{
	filepath.Join("config", "adapters", "index.ts"),
	filepath.Join("config", "adapters", "index.js"),
	filepath.Join("config", "adapters", "index.mjs"),
	filepath.Join("config", "adapters", "index.json"),
}

var adapterSpecs = map[string]adapterSpec{
	"db": {
		deps:    []string{"drizzle-orm"},
		devDeps: []string{"drizzle-kit"},
		envVars: []envVarEntry{
			{Key: "DATABASE_URL", DefaultVal: "file:./dex.db"},
		},
		stubBody: `import type { DexAdaptersConfig } from '@dex/core'

export default {
	driver: 'sqlite',
	url: () => process.env.DATABASE_URL,
	schema: './db/schema.ts',
} satisfies DexAdaptersConfig['db']
`,
	},
	"auth": {
		deps: []string{"better-auth"},
		envVars: []envVarEntry{
			{Key: "BETTER_AUTH_SECRET", DefaultVal: ""},
			{Key: "BETTER_AUTH_URL", DefaultVal: "http://localhost:7990"},
		},
		stubBody: `import type { DexAdaptersConfig } from '@dex/core'

export default {
	provider: 'better-auth',
	basePath: '/api/auth',
	secret: () => process.env.BETTER_AUTH_SECRET,
} satisfies DexAdaptersConfig['auth']
`,
	},
	"storage": {
		deps: nil,
		envVars: []envVarEntry{
			{Key: "S3_BUCKET", DefaultVal: ""},
			{Key: "S3_ENDPOINT", DefaultVal: ""},
			{Key: "S3_ACCESS_KEY_ID", DefaultVal: ""},
			{Key: "S3_SECRET_ACCESS_KEY", DefaultVal: ""},
		},
		stubBody: `import type { DexAdaptersConfig } from '@dex/core'

export default {
	driver: 's3',
	bucket: process.env.S3_BUCKET,
	endpoint: process.env.S3_ENDPOINT,
} satisfies DexAdaptersConfig['storage']
`,
	},
	"mail": {
		deps: nil,
		envVars: []envVarEntry{
			{Key: "SMTP_HOST", DefaultVal: ""},
			{Key: "SMTP_PORT", DefaultVal: "587"},
			{Key: "SMTP_USER", DefaultVal: ""},
			{Key: "SMTP_PASS", DefaultVal: ""},
			{Key: "MAIL_FROM", DefaultVal: ""},
		},
		stubBody: `import type { DexAdaptersConfig } from '@dex/core'

export default {
	transport: 'smtp',
	host: process.env.SMTP_HOST,
} satisfies DexAdaptersConfig['mail']
`,
	},
	"cache": {
		deps: nil,
		envVars: []envVarEntry{
			{Key: "REDIS_URL", DefaultVal: "redis://localhost:6379"},
		},
		stubBody: `import type { DexAdaptersConfig } from '@dex/core'

export default {
	driver: 'redis',
	url: () => process.env.REDIS_URL,
} satisfies DexAdaptersConfig['cache']
`,
	},
	"queue": {
		deps: []string{"bullmq"},
		envVars: []envVarEntry{
			{Key: "REDIS_URL", DefaultVal: "redis://localhost:6379"},
		},
		stubBody: `import type { DexAdaptersConfig } from '@dex/core'

export default {
	driver: 'bullmq',
	url: () => process.env.REDIS_URL,
} satisfies DexAdaptersConfig['queue']
`,
	},
}

var runBunAddFunc = runBunAdd

func runBunAdd(root string, deps []string, dev bool) error {
	label := "Install adapter dependencies (bun add)"
	cmdArgs := append([]string{"add"}, deps...)
	if dev {
		label = "Install adapter dev dependencies (bun add -d)"
		cmdArgs = append([]string{"add", "-d"}, deps...)
	}
	return core.StepRun(label, func() error {
		bunCmd, bunEnv := runner.ResolveBunCmd()
		if _, err := exec.LookPath(bunCmd); err != nil {
			return errors.New("bun not found in PATH (pass --no-install to skip)")
		}
		cmd := exec.Command(bunCmd, cmdArgs...)
		cmd.Dir = root
		cmd.Env = bunEnv
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		cmd.Stdin = os.Stdin
		return cmd.Run()
	})
}

// FindProjectRootOrAdapters resolves the Dex project root from core config, dex.config, package.json#dex,
// or a config/adapters/index.* file walking upward from startDir.
func FindProjectRootOrAdapters(startDir string) (string, error) {
	proj, err := core.FindProjectRoot(startDir)
	if err != nil {
		return "", err
	}
	if proj != nil {
		return proj.Root, nil
	}

	dir, err := filepath.Abs(startDir)
	if err != nil {
		return "", err
	}
	for {
		if findAdaptersConfigPath(dir) != "" {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", nil
		}
		dir = parent
	}
}

func findAdaptersConfigPath(root string) string {
	for _, rel := range adapterConfigCandidates {
		candidate := filepath.Join(root, rel)
		if fileExists(candidate) {
			return candidate
		}
	}
	return ""
}

func parseAdaptersConfigFile(filePath string) ([]string, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}

	if strings.HasSuffix(filePath, ".json") {
		var raw map[string]any
		if err := json.Unmarshal(data, &raw); err != nil {
			return nil, fmt.Errorf("failed to parse %s: %w", filePath, err)
		}
		var enabled []string
		for _, name := range knownAdapters {
			val, exists := raw[name]
			if !exists || val == nil {
				continue
			}
			if b, isBool := val.(bool); isBool && !b {
				continue
			}
			enabled = append(enabled, name)
		}
		return enabled, nil
	}

	return parseJSAdaptersConfig(string(data)), nil
}

// stripJSComments removes // and /* */ comments while preserving string/template literals.
func stripJSComments(src string) string {
	var b strings.Builder
	b.Grow(len(src))
	n := len(src)
	var quote byte
	escaped := false

	for i := 0; i < n; i++ {
		c := src[i]
		if quote != 0 {
			b.WriteByte(c)
			if escaped {
				escaped = false
				continue
			}
			if c == '\\' {
				escaped = true
				continue
			}
			if c == quote {
				quote = 0
			}
			continue
		}

		if c == '\'' || c == '"' || c == '`' {
			quote = c
			b.WriteByte(c)
			continue
		}

		if c == '/' && i+1 < n {
			next := src[i+1]
			if next == '/' {
				i += 2
				for i < n && src[i] != '\n' {
					i++
				}
				if i < n && src[i] == '\n' {
					b.WriteByte('\n')
				}
				continue
			}
			if next == '*' {
				i += 2
				for i+1 < n && !(src[i] == '*' && src[i+1] == '/') {
					if src[i] == '\n' {
						b.WriteByte('\n')
					}
					i++
				}
				i++ // skip '/'
				continue
			}
		}

		b.WriteByte(c)
	}
	return b.String()
}

func isIdentStart(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '$'
}

func isIdentPart(c byte) bool {
	return isIdentStart(c) || (c >= '0' && c <= '9')
}

func skipQuoted(s string, i int) int {
	quote := s[i]
	i++
	escaped := false
	for i < len(s) {
		if escaped {
			escaped = false
			i++
			continue
		}
		if s[i] == '\\' {
			escaped = true
			i++
			continue
		}
		if s[i] == quote {
			return i + 1
		}
		i++
	}
	return len(s)
}

func findExportedObjectStart(s string) int {
	// Prefer the object literal after `export default` when present,
	// skipping earlier `export type`, `export interface`, `export const`, etc.
	for pos := 0; ; {
		idx := findKeywordOutsideStringsFrom(s, "export", pos)
		if idx < 0 {
			break
		}
		j := idx + len("export")
		for j < len(s) && unicode.IsSpace(rune(s[j])) {
			j++
		}
		if strings.HasPrefix(s[j:], "default") && (j+7 >= len(s) || !isIdentPart(s[j+7])) {
			j += 7
			for k := j; k < len(s); k++ {
				c := s[k]
				if c == '\'' || c == '"' || c == '`' {
					k = skipQuoted(s, k) - 1
					continue
				}
				if c == '{' {
					return k
				}
				if c == ';' {
					break
				}
			}
		}
		pos = idx + len("export")
	}

	// Fallback: find the first top-level `{` that is not an `import { ... }` block.
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\'' || c == '"' || c == '`' {
			i = skipQuoted(s, i) - 1
			continue
		}
		if c == '{' {
			prefix := strings.TrimSpace(s[:i])
			if strings.HasSuffix(prefix, "import") || strings.HasSuffix(prefix, "import type") {
				// Skip past matching '}'
				i = skipBracedBlock(s, i) - 1
				continue
			}
			return i
		}
	}
	return -1
}

func findKeywordOutsideStrings(s, kw string) int {
	return findKeywordOutsideStringsFrom(s, kw, 0)
}

func findKeywordOutsideStringsFrom(s, kw string, start int) int {
	for i := start; i <= len(s)-len(kw); i++ {
		c := s[i]
		if c == '\'' || c == '"' || c == '`' {
			i = skipQuoted(s, i) - 1
			continue
		}
		if strings.HasPrefix(s[i:], kw) {
			prevOK := i == 0 || !isIdentPart(s[i-1])
			nextOK := i+len(kw) == len(s) || !isIdentPart(s[i+len(kw)])
			if prevOK && nextOK {
				return i
			}
		}
	}
	return -1
}

func skipBracedBlock(s string, start int) int {
	depth := 0
	for i := start; i < len(s); i++ {
		c := s[i]
		if c == '\'' || c == '"' || c == '`' {
			i = skipQuoted(s, i) - 1
			continue
		}
		if c == '{' {
			depth++
		} else if c == '}' {
			depth--
			if depth == 0 {
				return i + 1
			}
		}
	}
	return len(s)
}

func parseJSAdaptersConfig(src string) []string {
	cleaned := stripJSComments(src)
	objStart := findExportedObjectStart(cleaned)
	if objStart < 0 || objStart >= len(cleaned) {
		return nil
	}

	enabledSet := make(map[string]bool)
	i := objStart + 1
	n := len(cleaned)

	for i < n {
		for i < n && (unicode.IsSpace(rune(cleaned[i])) || cleaned[i] == ',') {
			i++
		}
		if i >= n || cleaned[i] == '}' {
			break
		}

		// Read property key
		var key string
		if cleaned[i] == '\'' || cleaned[i] == '"' {
			end := skipQuoted(cleaned, i)
			if end > i+1 {
				key = cleaned[i+1 : end-1]
			}
			i = end
		} else if isIdentStart(cleaned[i]) {
			start := i
			for i < n && isIdentPart(cleaned[i]) {
				i++
			}
			key = cleaned[start:i]
		} else {
			// Spread or unexpected token: advance to next top-level ',' or '}'
			i = skipPropertyValue(cleaned, i)
			continue
		}

		for i < n && unicode.IsSpace(rune(cleaned[i])) {
			i++
		}

		if i < n && cleaned[i] == ':' {
			i++ // skip ':'
			for i < n && unicode.IsSpace(rune(cleaned[i])) {
				i++
			}
			valStart := i
			i = skipPropertyValue(cleaned, i)
			val := strings.TrimSpace(cleaned[valStart:i])
			if key != "" && isTruthyJSValue(val) {
				enabledSet[key] = true
			}
		} else {
			// Shorthand property like `{ db, auth }`
			if key != "" {
				enabledSet[key] = true
			}
			i = skipPropertyValue(cleaned, i)
		}
	}

	var enabled []string
	for _, name := range knownAdapters {
		if enabledSet[name] {
			enabled = append(enabled, name)
		}
	}
	return enabled
}

func skipPropertyValue(s string, i int) int {
	brace, bracket, paren := 0, 0, 0
	for i < len(s) {
		c := s[i]
		if c == '\'' || c == '"' || c == '`' {
			i = skipQuoted(s, i)
			continue
		}
		switch c {
		case '{':
			brace++
		case '}':
			if brace == 0 && bracket == 0 && paren == 0 {
				return i
			}
			if brace > 0 {
				brace--
			}
		case '[':
			bracket++
		case ']':
			if bracket > 0 {
				bracket--
			}
		case '(':
			paren++
		case ')':
			if paren > 0 {
				paren--
			}
		case ',':
			if brace == 0 && bracket == 0 && paren == 0 {
				return i
			}
		}
		i++
	}
	return len(s)
}

func isTruthyJSValue(val string) bool {
	trimmed := strings.TrimSpace(val)
	return !(trimmed == "" || trimmed == "false" || trimmed == "null" || trimmed == "undefined" || trimmed == "0" || trimmed == "!true")
}

func collectEnvKeys(content string) map[string]bool {
	keys := make(map[string]bool)
	for _, line := range strings.Split(content, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.HasPrefix(trimmed, "export ") {
			trimmed = strings.TrimSpace(strings.TrimPrefix(trimmed, "export "))
		}
		if k, _, ok := strings.Cut(trimmed, "="); ok {
			k = strings.TrimSpace(k)
			if k != "" {
				keys[k] = true
			}
		}
	}
	return keys
}

func computeMissingEnvVars(envExamplePath string, enabled []string) ([]envVarEntry, string, error) {
	var existing string
	data, err := os.ReadFile(envExamplePath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, "", err
		}
	} else {
		existing = string(data)
	}

	seen := collectEnvKeys(existing)
	var missing []envVarEntry
	for _, name := range enabled {
		spec, ok := adapterSpecs[name]
		if !ok {
			continue
		}
		for _, ev := range spec.envVars {
			if seen[ev.Key] {
				continue
			}
			seen[ev.Key] = true
			missing = append(missing, ev)
		}
	}
	return missing, existing, nil
}

func appendMissingEnvVars(envExamplePath string, missing []envVarEntry, existing string) error {
	if len(missing) == 0 {
		return nil
	}

	var b strings.Builder
	b.WriteString(existing)
	if existing != "" && !strings.HasSuffix(existing, "\n") {
		b.WriteByte('\n')
	}
	for _, ev := range missing {
		b.WriteString(ev.Key)
		b.WriteByte('=')
		b.WriteString(ev.DefaultVal)
		b.WriteByte('\n')
	}

	return os.WriteFile(envExamplePath, []byte(b.String()), 0o644)
}

func collectSpecDeps(enabled []string, selector func(adapterSpec) []string) []string {
	seen := make(map[string]bool)
	var deps []string
	for _, name := range enabled {
		spec, ok := adapterSpecs[name]
		if !ok {
			continue
		}
		for _, dep := range selector(spec) {
			if seen[dep] {
				continue
			}
			seen[dep] = true
			deps = append(deps, dep)
		}
	}
	return deps
}

func collectAdapterDeps(enabled []string) []string {
	return collectSpecDeps(enabled, func(s adapterSpec) []string { return s.deps })
}

func collectAdapterDevDeps(enabled []string) []string {
	return collectSpecDeps(enabled, func(s adapterSpec) []string { return s.devDeps })
}

// CmdConstruct reconciles enabled adapters from config/adapters/index.{ts,js,mjs,json},
// scaffolds missing config/adapters/<name>.ts override stubs, appends missing env placeholders
// to root .env.example, and installs peer dependencies via bun add.
func CmdConstruct(args core.ParsedArgs) error {
	if args.HasFlag("h", "help") {
		fmt.Print(`
Usage: dex construct [options]

Construct enabled adapters declared in config/adapters/index.{ts,js,mjs,json}.

Options:
  --dry-run     Preview stubs, env vars, and packages without modifying disk
  --no-install  Do not run bun add for adapter peer dependencies
  -h, --help    Show help
`)
		return nil
	}

	root, err := core.Step("Locate project", func() (string, error) {
		cwd, err := os.Getwd()
		if err != nil {
			return "", err
		}
		foundRoot, err := FindProjectRootOrAdapters(cwd)
		if err != nil {
			return "", err
		}
		if foundRoot == "" {
			return "", errors.New("Not in a Dex project (missing config/core/index.*, dex.config.*, or config/adapters/index.*)")
		}
		return foundRoot, nil
	})
	if err != nil {
		return err
	}

	cfgPath := findAdaptersConfigPath(root)
	if cfgPath == "" {
		fmt.Println("No config/adapters/index.{ts,js,mjs,json} found; nothing to construct.")
		return nil
	}

	enabled, err := parseAdaptersConfigFile(cfgPath)
	if err != nil {
		return err
	}
	if len(enabled) == 0 {
		fmt.Println("No enabled adapters found; nothing to construct.")
		return nil
	}

	dryRun := args.HasFlag("dry-run")
	noInstall := args.HasFlag("no-install")

	type fileAction struct {
		path    string
		relPath string
		exists  bool
		content string
	}

	files := make([]fileAction, 0, len(enabled)+1)
	for _, name := range enabled {
		spec, ok := adapterSpecs[name]
		if !ok {
			continue
		}
		rel := filepath.Join("config", "adapters", name+".ts")
		full := filepath.Join(root, rel)
		files = append(files, fileAction{
			path:    full,
			relPath: rel,
			exists:  fileExists(full),
			content: spec.stubBody,
		})
	}
	if slices.Contains(enabled, "db") {
		drizzlePath := filepath.Join(root, "drizzle.config.ts")
		files = append(files, fileAction{
			path:    drizzlePath,
			relPath: "drizzle.config.ts",
			exists:  fileExists(drizzlePath),
			content: drizzleConfigBody,
		})
	}

	envExamplePath := filepath.Join(root, ".env.example")
	missingEnv, existingEnv, err := computeMissingEnvVars(envExamplePath, enabled)
	if err != nil {
		return fmt.Errorf("failed to inspect %s: %w", envExamplePath, err)
	}

	deps := collectAdapterDeps(enabled)
	devDeps := collectAdapterDevDeps(enabled)

	if dryRun {
		fmt.Printf("\nDry run — enabled adapters: %s\n", strings.Join(enabled, ", "))
		for _, f := range files {
			if f.exists {
				fmt.Printf("  skip  %s (already exists)\n", f.relPath)
			} else {
				fmt.Printf("  create %s\n", f.relPath)
			}
		}
		if len(missingEnv) > 0 {
			keys := make([]string, len(missingEnv))
			for i, ev := range missingEnv {
				keys[i] = ev.Key
			}
			fmt.Printf("  update .env.example (+%s)\n", strings.Join(keys, ", "))
		} else {
			fmt.Println("  skip  .env.example (all keys present)")
		}
		if len(deps) == 0 && len(devDeps) == 0 {
			fmt.Println("  deps  none (Bun-native adapters)")
		} else {
			if len(deps) > 0 {
				if noInstall {
					fmt.Printf("  skip  bun add %s (--no-install)\n", strings.Join(deps, " "))
				} else {
					fmt.Printf("  run   bun add %s\n", strings.Join(deps, " "))
				}
			}
			if len(devDeps) > 0 {
				if noInstall {
					fmt.Printf("  skip  bun add -d %s (--no-install)\n", strings.Join(devDeps, " "))
				} else {
					fmt.Printf("  run   bun add -d %s\n", strings.Join(devDeps, " "))
				}
			}
		}
		return nil
	}

	if err := core.StepRun("Scaffold adapter config stubs", func() error {
		for _, f := range files {
			if err := writeFileIfMissing(root, f.path, f.content); err != nil {
				return fmt.Errorf("failed to write %s: %w", f.relPath, err)
			}
		}
		return nil
	}); err != nil {
		return err
	}

	if len(missingEnv) > 0 {
		if err := rejectSymlinksUnderRoot(root, envExamplePath); err != nil {
			return fmt.Errorf("failed to inspect .env.example: %w", err)
		}
		if err := core.StepRun("Update root .env.example", func() error {
			return appendMissingEnvVars(envExamplePath, missingEnv, existingEnv)
		}); err != nil {
			return err
		}
	}

	if !noInstall {
		if len(deps) > 0 {
			if err := runBunAddFunc(root, deps, false); err != nil {
				return err
			}
		}
		if len(devDeps) > 0 {
			if err := runBunAddFunc(root, devDeps, true); err != nil {
				return err
			}
		}
	}

	fmt.Printf("\nConstructed %d adapter(s) (%s) ✓\n", len(enabled), strings.Join(enabled, ", "))
	return nil
}
