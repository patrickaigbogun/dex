package runner

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestIsValidDeployProvider(t *testing.T) {
	for _, provider := range []string{"vercel", "netlify", "cloudflare", "railway", "render", "docker"} {
		if !IsValidDeployProvider(provider) {
			t.Errorf("expected IsValidDeployProvider(%q) = true", provider)
		}
	}

	for _, invalid := range []string{"", "heroku", "aws", "VERCEL", "fly"} {
		if IsValidDeployProvider(invalid) {
			t.Errorf("expected IsValidDeployProvider(%q) = false", invalid)
		}
	}
}

func TestDeployCommandHint(t *testing.T) {
	cases := []struct {
		provider string
		prod     bool
		want     string
	}{
		{provider: "vercel", prod: false, want: "vercel deploy --prebuilt"},
		{provider: "vercel", prod: true, want: "vercel deploy --prebuilt --prod"},
		{provider: "netlify", prod: false, want: "netlify deploy --dir=build"},
		{provider: "netlify", prod: true, want: "netlify deploy --prod --dir=build"},
		{provider: "cloudflare", prod: false, want: "wrangler deploy"},
		{provider: "cloudflare", prod: true, want: "wrangler deploy"},
		{provider: "railway", prod: false, want: "railway up"},
		{provider: "railway", prod: true, want: "railway up"},
		{provider: "render", prod: false, want: "render blueprint apply"},
		{provider: "render", prod: true, want: "render blueprint apply"},
		{provider: "docker", prod: false, want: "docker compose up --build -d"},
		{provider: "docker", prod: true, want: "docker compose up --build -d"},
		{provider: "unknown", prod: false, want: ""},
	}

	for _, tc := range cases {
		got := deployCommandHint(tc.provider, tc.prod)
		if got != tc.want {
			t.Errorf("deployCommandHint(%q, %v) = %q, want %q", tc.provider, tc.prod, got, tc.want)
		}
	}
}

func TestCmdDeploy_RejectsUnsupportedProvider(t *testing.T) {
	err := CmdDeploy(t.TempDir(), "heroku", false, false)
	if err == nil {
		t.Fatal("expected error for unsupported provider")
	}
	if !strings.Contains(err.Error(), "unsupported deploy provider") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestCmdDeploy_InvokesBunAndPrintsHonestStatus(t *testing.T) {
	tmpBin := t.TempDir()
	bunLog := filepath.Join(tmpBin, "bun-env.log")
	fakeBun := filepath.Join(tmpBin, "bun")
	bunScript := "#!/bin/sh\nprintf 'PROVIDER=%s\\nARGS=%s\\n' \"$DEX_DEPLOY_PROVIDER\" \"$*\" > \"" + bunLog + "\"\n"
	if err := os.WriteFile(fakeBun, []byte(bunScript), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", tmpBin)
	projectDir := t.TempDir()

	// Config-preparation provider (netlify with --prod) should invoke bun and print honest status.
	var out bytes.Buffer
	if err := cmdDeploy(&out, projectDir, "netlify", false, true); err != nil {
		t.Fatalf("cmdDeploy netlify failed: %v", err)
	}

	logged, err := os.ReadFile(bunLog)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(logged), "PROVIDER=netlify") {
		t.Fatalf("expected DEX_DEPLOY_PROVIDER=netlify, got %q", string(logged))
	}
	if !strings.Contains(string(logged), "dexPrepareProvider") {
		t.Fatalf("expected bun -e script calling dexPrepareProvider, got %q", string(logged))
	}

	msg := out.String()
	if !strings.Contains(msg, "Prepared netlify deployment config") {
		t.Fatalf("expected honest prepared message, got %q", msg)
	}
	if !strings.Contains(msg, "did not deploy") {
		t.Fatalf("expected explicit non-deploy notice, got %q", msg)
	}
	if !strings.Contains(msg, "netlify deploy --prod --dir=build") {
		t.Fatalf("expected --prod netlify hint, got %q", msg)
	}

	// Verify public CmdDeploy wrapper also works end-to-end with fake bun.
	if err := CmdDeploy(projectDir, "docker", false, false); err != nil {
		t.Fatalf("CmdDeploy docker failed: %v", err)
	}
	logged, err = os.ReadFile(bunLog)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(logged), "PROVIDER=docker") {
		t.Fatalf("expected DEX_DEPLOY_PROVIDER=docker, got %q", string(logged))
	}
}

func TestCmdDeploy_VercelDryRunAndRealCli(t *testing.T) {
	tmpBin := t.TempDir()
	bunLog := filepath.Join(tmpBin, "bun.log")
	vercelLog := filepath.Join(tmpBin, "vercel.log")

	fakeBun := filepath.Join(tmpBin, "bun")
	if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nprintf '%s\\n' \"$DEX_DEPLOY_PROVIDER\" > \""+bunLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeVercel := filepath.Join(tmpBin, "vercel")
	if err := os.WriteFile(fakeVercel, []byte("#!/bin/sh\nprintf '%s\\n' \"$*\" > \""+vercelLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", tmpBin)
	projectDir := t.TempDir()

	// Dry-run must NOT invoke vercel CLI and must print honest status with --prod hint.
	var dryOut bytes.Buffer
	if err := cmdDeploy(&dryOut, projectDir, "vercel", true, true); err != nil {
		t.Fatalf("cmdDeploy vercel dry-run failed: %v", err)
	}
	if _, err := os.Stat(vercelLog); !os.IsNotExist(err) {
		t.Fatalf("expected vercel CLI not to be invoked on --dry-run")
	}
	if !strings.Contains(dryOut.String(), "Prepared vercel deployment config") ||
		!strings.Contains(dryOut.String(), "vercel deploy --prebuilt --prod") {
		t.Fatalf("unexpected dry-run output: %q", dryOut.String())
	}

	// Non-dry-run with vercel CLI installed MUST invoke vercel deploy --prebuilt --prod.
	var realOut bytes.Buffer
	if err := cmdDeploy(&realOut, projectDir, "vercel", false, true); err != nil {
		t.Fatalf("cmdDeploy vercel real failed: %v", err)
	}
	vercelArgs, err := os.ReadFile(vercelLog)
	if err != nil {
		t.Fatalf("expected vercel CLI to be invoked: %v", err)
	}
	if strings.TrimSpace(string(vercelArgs)) != "deploy --prebuilt --prod" {
		t.Fatalf("expected vercel args 'deploy --prebuilt --prod', got %q", string(vercelArgs))
	}
}

func TestCmdDeploy_BunFailureAbortsBeforeVercel(t *testing.T) {
	tmpBin := t.TempDir()
	vercelLog := filepath.Join(tmpBin, "vercel.log")

	fakeBun := filepath.Join(tmpBin, "bun")
	if err := os.WriteFile(fakeBun, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeVercel := filepath.Join(tmpBin, "vercel")
	if err := os.WriteFile(fakeVercel, []byte("#!/bin/sh\nprintf '%s\\n' \"$*\" > \""+vercelLog+"\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", tmpBin)
	if err := CmdDeploy(t.TempDir(), "vercel", false, false); err == nil {
		t.Fatalf("expected CmdDeploy to return error when bun fails")
	}
	if _, err := os.Stat(vercelLog); !os.IsNotExist(err) {
		t.Fatalf("expected vercel CLI NOT to be invoked after bun failure, stat err=%v", err)
	}
}
