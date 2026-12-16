package core

import (
	"os"
	"strings"
)

// SiteBaseURL is the default Dex documentation/installer site origin.
// It can be overridden at compile time via -ldflags="-X github.com/patrickaigbogun/dex/cli/internal/core.SiteBaseURL=..."
// or at runtime via the DEX_SITE_URL environment variable.
var SiteBaseURL = "https://framework.dexx.systems"

// GetSiteBaseURL returns the active Dex site origin without a trailing slash.
func GetSiteBaseURL() string {
	if raw := strings.TrimSpace(os.Getenv("DEX_SITE_URL")); raw != "" {
		return strings.TrimRight(raw, "/")
	}
	return strings.TrimRight(strings.TrimSpace(SiteBaseURL), "/")
}

// GetDocsBaseURL returns the active Dex docs base URL without a trailing slash.
func GetDocsBaseURL() string {
	if raw := strings.TrimSpace(os.Getenv("DEX_DOCS_URL")); raw != "" {
		return strings.TrimRight(raw, "/")
	}
	return GetSiteBaseURL() + "/docs"
}

// GetSaviourDocsBaseURL returns the base URL used by `dex saviour --update`.
func GetSaviourDocsBaseURL() string {
	if raw := strings.TrimSpace(os.Getenv("DEX_SAVIOUR_DOCS_URL")); raw != "" {
		return strings.TrimRight(raw, "/")
	}
	return GetDocsBaseURL() + "/cli"
}
