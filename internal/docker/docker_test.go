package docker

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/ecr"

	"github.com/nateships/rolle/internal/core"
)

const host = "123456789012.dkr.ecr.us-east-1.amazonaws.com"

func TestParseRegistry(t *testing.T) {
	for in, want := range map[string]Registry{
		host:                                    {host, "us-east-1", false},
		"https://" + host:                       {host, "us-east-1", false},
		host + "/team/app:1.2":                  {host, "us-east-1", false},
		"123456789012.dkr-ecr.eu-west-1.on.aws": {"123456789012.dkr-ecr.eu-west-1.on.aws", "eu-west-1", false},
		"123456789012.dkr.ecr-fips.us-gov-west-1.amazonaws.com": {"123456789012.dkr.ecr-fips.us-gov-west-1.amazonaws.com", "us-gov-west-1", true},
		"123456789012.dkr.ecr.cn-north-1.amazonaws.com.cn":      {"123456789012.dkr.ecr.cn-north-1.amazonaws.com.cn", "cn-north-1", false},
	} {
		if got, err := ParseRegistry(in); err != nil || got != want {
			t.Errorf("ParseRegistry(%q) = %+v, %v", in, got, err)
		}
	}
	// Docker sends the password to the host, so a lookalike must not pass.
	for _, in := range []string{"", "public.ecr.aws", "ghcr.io", "12.dkr.ecr.us-east-1.amazonaws.com", host + ".evil.example", "evil.example/" + host} {
		if got, err := ParseRegistry(in); err == nil {
			t.Errorf("ParseRegistry(%q) = %+v, want an error", in, got)
		}
	}
}

func TestECRLogin(t *testing.T) {
	body := fmt.Sprintf(`{"authorizationData":[{"authorizationToken":%q,"proxyEndpoint":"https://%s"}]}`, base64.StdEncoding.EncodeToString([]byte("AWS:pw:1")), host)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/x-amz-json-1.1")
		fmt.Fprint(w, body)
	}))
	defer srv.Close()
	login := func() (Login, string, error) {
		return ECRLogin(context.Background(), core.Credentials{AccessKeyID: "AKIA", SecretAccessKey: "s"}, "us-east-1", false, func(o *ecr.Options) { o.BaseEndpoint = aws.String(srv.URL) })
	}
	got, reg, err := login()
	if err != nil || got != (Login{"AWS", "pw:1"}) || reg != host {
		t.Fatalf("ECRLogin = %+v, %q, %v", got, reg, err)
	}
	for _, body = range []string{`{}`, `{"authorizationData":[{"authorizationToken":"!"}]}`, `{"authorizationData":[{"authorizationToken":"QVdT"}]}`} {
		if _, _, err := login(); err == nil {
			t.Errorf("ECRLogin accepted %s", body)
		}
	}
}

func TestConfigKeepsOtherEntries(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	const before = "{\n\t\"auths\": {\n\t\t\"ghcr.io\": {\n\t\t\t\"auth\": \"a<b\"\n\t\t}\n\t},\n\t\"credHelpers\": {\n\t\t\"gcr.io\": \"gcloud\"\n\t},\n\t\"max\": 12345678901234567890\n}\n"
	if err := os.WriteFile(path, []byte(before), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := AddHosts(path, []string{host}); err != nil {
		t.Fatal(err)
	}
	hosts, err := Hosts(path)
	if err != nil || len(hosts) != 1 || !hosts[host] {
		t.Fatalf("Hosts = %v, %v", hosts, err)
	}
	if fi, _ := os.Stat(path); runtime.GOOS != "windows" && fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode = %v", fi.Mode())
	}
	// A registry of another helper does not change, in either direction.
	if err := AddHosts(path, []string{"new", "gcr.io"}); err == nil || !strings.Contains(err.Error(), `"gcloud"`) {
		t.Fatalf("AddHosts over another helper = %v", err)
	}
	if err := RemoveHosts(path, []string{host, "gcr.io"}); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(path); string(got) != before {
		t.Fatalf("after add and remove:\n%s", got)
	}
}

func TestConfigMissingAndBroken(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".docker", "config.json")
	if err := RemoveHosts(path, []string{host}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("remove created the config: %v", err)
	}
	if err := AddHosts(path, []string{host}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := AddHosts(path, []string{host}); err == nil {
		t.Fatal("AddHosts accepted a broken config")
	}
	if got, _ := os.ReadFile(path); string(got) != "{not json" {
		t.Fatalf("broken config changed to %q", got)
	}
}

// fakeRolle puts a rolle command in a new folder, the only one on the PATH.
func fakeRolle(t *testing.T) string {
	t.Helper()
	dir, name := t.TempDir(), "rolle"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("HOME", t.TempDir())
	return dir
}

func TestHelperInstallAndRemove(t *testing.T) {
	dir := fakeRolle(t)
	for range 2 {
		path, err := Helper{}.Install()
		if err != nil || filepath.Dir(path) != dir {
			t.Fatalf("Install = %q, %v", path, err)
		}
	}
	if err := (Helper{}).Remove(); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(dir); len(left) != 1 {
		t.Fatalf("left after Remove: %v", left)
	}
	t.Setenv("PATH", t.TempDir())
	if _, err := (Helper{}).Install(); !errors.Is(err, ErrNoCommand) {
		t.Fatalf("Install without rolle = %v", err)
	}
}

func TestHelperLeavesAForeignCommand(t *testing.T) {
	dir := fakeRolle(t)
	name := HelperCommand
	if runtime.GOOS == "windows" {
		name += ".cmd"
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("theirs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := (Helper{}).Install(); err == nil {
		t.Fatal("Install replaced a command of another tool")
	}
	if err := (Helper{}).Remove(); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(path); string(got) != "theirs" {
		t.Fatalf("command = %q", got)
	}
}

// A file in the way stands in for a folder that the user cannot write, which
// root in a container can.
func TestHelperWhenTheFolderRefuses(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows installs rolle in a folder of the user")
	}
	dir := fakeRolle(t)
	if err := os.WriteFile(filepath.Join(dir, HelperCommand), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := Helper{}.Install()
	if err == nil || !strings.Contains(err.Error(), "sudo ln -sf") {
		t.Fatalf("Install = %v", err)
	}
	var linked string
	if _, err := (Helper{Elevate: func(target, path string) error { linked = target + " " + path; return nil }}).Install(); err != nil || linked != filepath.Join(dir, "rolle")+" "+filepath.Join(dir, HelperCommand) {
		t.Fatalf("Elevate got %q, %v", linked, err)
	}
	// A usual folder on the PATH comes before both.
	home := t.TempDir()
	local := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(local, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+local)
	if path, err := (Helper{}).Install(); err != nil || filepath.Dir(path) != local {
		t.Fatalf("Install = %q, %v", path, err)
	}
}
