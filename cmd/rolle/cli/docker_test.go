package cli

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/nateships/rolle/internal/app"
	"github.com/nateships/rolle/internal/aws"
	"github.com/nateships/rolle/internal/core"
)

const testRegistry = "123456789012.dkr.ecr.us-east-1.amazonaws.com"

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// fakeECR answers every request as ECR does, with the region in the password.
func fakeECR(t *testing.T) {
	t.Helper()
	old := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = old })
	http.DefaultTransport = roundTrip(func(r *http.Request) (*http.Response, error) {
		region := strings.Split(r.URL.Host, ".")[2]
		body := fmt.Sprintf(`{"authorizationData":[{"authorizationToken":%q,"proxyEndpoint":"https://123456789012.dkr.ecr.%s.amazonaws.com"}]}`, base64.StdEncoding.EncodeToString([]byte("AWS:pw-"+region)), region)
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/x-amz-json-1.1"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
}

// dockerCLI is testCLI with a Docker config and a rolle command on the PATH.
func dockerCLI(t *testing.T) (*app.Service, string) {
	t.Helper()
	s := testCLI(t)
	dir, name := t.TempDir(), "rolle"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	s.DockerConfigPath = filepath.Join(t.TempDir(), "config.json")
	fakeECR(t)
	mustRun(t, "session", "add", "iam-user", "--name", "dev", "--region", "us-east-1", "--access-key-id", "AKIA", "--secret-access-key", "secret")
	return s, dir
}

// credential runs the helper as docker does, with the registry on stdin.
func credential(t *testing.T, action, in string) (string, error) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	_, _ = w.WriteString(in)
	_ = w.Close()
	old := os.Stdin
	os.Stdin = r
	defer func() { os.Stdin = old; _ = r.Close() }()
	return run(t, "docker", "credential", action)
}

func TestDockerAddListRemove(t *testing.T) {
	s, bin := dockerCLI(t)
	if _, err := run(t, "docker", "add", "dev"); !errors.Is(err, app.ErrSessionInactive) {
		t.Fatalf("add for a stopped session = %v", err)
	}
	mustRun(t, "start", "dev")
	if out := mustRun(t, "docker", "add", "dev"); !strings.Contains(out, testRegistry+" with dev") {
		t.Fatalf("add output:\n%s", out)
	}
	if out := mustRun(t, "docker", "add", "dev", "--region", "eu-west-1"); !strings.Contains(out, "ecr.eu-west-1.") {
		t.Fatalf("add --region output:\n%s", out)
	}
	if _, err := run(t, "docker", "add", "dev", testRegistry, "--region", "eu-west-1"); err == nil {
		t.Fatal("--region with a registry accepted")
	}
	if _, err := run(t, "docker", "add", "dev", "ghcr.io"); err == nil {
		t.Fatal("a registry that is not ECR accepted")
	}
	if got := lines(mustRun(t, "docker", "list")); len(got) != 3 || !strings.HasSuffix(got[2], "ready") {
		t.Fatalf("list = %v", got)
	}

	mustRun(t, "docker", "remove", testRegistry)
	if _, err := run(t, "docker", "remove", testRegistry); !errors.Is(err, core.ErrNotFound) {
		t.Fatalf("second remove = %v", err)
	}
	if _, err := run(t, "docker", "remove"); err == nil {
		t.Fatal("remove without a registry accepted")
	}
	if got, _ := os.ReadDir(bin); len(got) != 2 {
		t.Fatalf("the helper went while a registry needs it: %v", got)
	}
	mustRun(t, "docker", "remove", "--all")
	if got, _ := os.ReadDir(bin); len(got) != 1 {
		t.Fatalf("the helper stayed: %v", got)
	}
	if cfg, _ := os.ReadFile(s.DockerConfigPath); strings.Contains(string(cfg), "rolle") {
		t.Fatalf("docker config after remove:\n%s", cfg)
	}
}

func TestDockerCredential(t *testing.T) {
	_, _ = dockerCLI(t)
	mustRun(t, "start", "dev")
	mustRun(t, "docker", "add", "dev", "210987654321.dkr.ecr.eu-west-1.amazonaws.com")
	const other = "210987654321.dkr.ecr.eu-west-1.amazonaws.com"
	out, err := credential(t, "get", other+"\n")
	var got map[string]string
	if err != nil || json.Unmarshal([]byte(out), &got) != nil || got["Username"] != "AWS" || got["Secret"] != "pw-eu-west-1" || got["ServerURL"] != other {
		t.Fatalf("get = %q, %v", out, err)
	}
	for _, action := range []string{"store", "erase"} {
		if out, err := credential(t, action, `{"ServerURL":"x"}`); err != nil || out != "" {
			t.Fatalf("%s = %q, %v", action, out, err)
		}
	}
	// Docker shows stdout when the helper fails.
	mustRun(t, "stop", "dev")
	if out, err := credential(t, "get", other); !errors.Is(err, app.ErrSessionInactive) || !strings.Contains(out, `rolle start "dev"`) {
		t.Fatalf("get for a stopped session = %q, %v", out, err)
	}
	if out, err := credential(t, "get", testRegistry); !errors.Is(err, core.ErrNotFound) || !strings.Contains(out, "rolle docker add") {
		t.Fatalf("get for an unknown registry = %q, %v", out, err)
	}
}

func TestDockerCredentialNamesTheSessionThatNeedsTheUser(t *testing.T) {
	s, _ := dockerCLI(t)
	w, _ := s.Load()
	w.Integrations = append(w.Integrations, core.Integration{ID: "in", Alias: "acme", Cloud: core.CloudAWS, AWSSSO: &core.AWSSSOIntegration{StartURL: "https://acme.awsapps.com/start", Region: "us-east-1"}})
	w.Sessions = append(w.Sessions,
		core.Session{ID: "src", Name: "base", Kind: core.KindAWSSSORole, IntegrationID: "in", Status: core.StatusActive, AWS: &core.AWSSession{AccountID: "1", RoleName: "r", Profile: "base"}},
		core.Session{ID: "role", Name: "admin", Kind: core.KindAWSAssumeRole, Region: "us-east-1", Status: core.StatusActive, AWS: &core.AWSSession{RoleARN: "arn:aws:iam::1:role/r", SourceSessionID: "src"}})
	w.Registries = map[string]string{testRegistry: "role"}
	if err := s.Save(w); err != nil {
		t.Fatal(err)
	}
	if out, err := credential(t, "get", testRegistry); !errors.Is(err, aws.ErrSSOLoginRequired) || !strings.Contains(out, `rolle integration login "acme"`) {
		t.Fatalf("get after the sign-in ended = %q, %v", out, err)
	}
	w, _ = s.Load()
	for i := range w.Sessions {
		if w.Sessions[i].ID == "src" {
			w.Sessions[i].Status = core.StatusInactive
		}
	}
	if err := s.Save(w); err != nil {
		t.Fatal(err)
	}
	if out, err := credential(t, "get", testRegistry); err == nil || !strings.Contains(out, `rolle start "base"`) {
		t.Fatalf("get with a stopped source = %q, %v", out, err)
	}
}

func TestResetUndoesDocker(t *testing.T) {
	s, bin := dockerCLI(t)
	mustRun(t, "docker", "add", "dev", testRegistry)
	mustRun(t, "reset", "--yes")
	if cfg, _ := os.ReadFile(s.DockerConfigPath); strings.Contains(string(cfg), "rolle") {
		t.Fatalf("docker config after reset:\n%s", cfg)
	}
	if got, _ := os.ReadDir(bin); len(got) != 1 {
		t.Fatalf("the helper stayed: %v", got)
	}
}
