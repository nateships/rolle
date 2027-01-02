package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nateships/rolle/internal/core"
	"github.com/nateships/rolle/internal/kube"
)

// The demo service has fictional clusters and registries, and real files.
func TestClusterLinks(t *testing.T) {
	s, err := Demo()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(s.WorkspacePath)) })
	ctx := context.Background()
	// The user has a cluster of their own with the name of one of ours.
	if err := kube.Merge(s.KubeConfigPath, []kube.Entry{{Context: "web-prod", Cluster: "web-prod", Server: "https://theirs", User: "theirs"}}, "web-prod"); err != nil {
		t.Fatal(err)
	}
	links, err := s.ClusterLinks(ctx, "s-admin", "")
	if err != nil || len(links) != 2 || links[0].Context != "" || links[0].Current {
		t.Fatalf("ClusterLinks = %+v, %v", links, err)
	}
	for i, want := range []string{"web-prod-us-east-1", "batch-jobs"} {
		if name, err := s.LinkCluster(ctx, "s-admin", "", links[i].Endpoint); err != nil || name != want {
			t.Fatalf("LinkCluster = %q, %v", name, err)
		}
	}
	if err := s.UseContext("batch-jobs"); err != nil {
		t.Fatal(err)
	}
	links, err = s.ClusterLinks(ctx, "s-admin", "")
	if err != nil || links[0].Context != "web-prod-us-east-1" || links[1].Context != "batch-jobs" || !links[1].Current {
		t.Fatalf("ClusterLinks after add = %+v, %v", links, err)
	}
	if err := s.UnlinkCluster("web-prod"); err == nil {
		t.Fatal("removed a context that is not rolle's")
	}
	if err := s.UnlinkCluster("batch-jobs"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LinkCluster(ctx, "s-admin", "", "https://ghost"); !errors.Is(err, core.ErrNotFound) {
		t.Fatalf("LinkCluster unknown = %v", err)
	}
	// An Azure session has one user for every cluster.
	links, err = s.ClusterLinks(ctx, "s-az", "")
	if err != nil || len(links) != 1 {
		t.Fatalf("azure ClusterLinks = %+v, %v", links, err)
	}
	if _, err := s.LinkCluster(ctx, "s-az", "", links[0].Endpoint); err != nil {
		t.Fatal(err)
	}
	if links, _ = s.ClusterLinks(ctx, "s-az", ""); links[0].Context != "contoso-web" {
		t.Fatalf("azure ClusterLinks after add = %+v", links)
	}
	if _, err := s.ClusterLinks(ctx, "s-ro", ""); !errors.Is(err, ErrSessionInactive) {
		t.Fatalf("ClusterLinks of a stopped session = %v", err)
	}
}

func TestDemoRegistryStaysInDemoDir(t *testing.T) {
	s, err := Demo()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(s.WorkspacePath)
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	host, err := s.SessionRegistry(context.Background(), "s-admin", "")
	if err != nil || host != "123456789012.dkr.ecr.us-east-1.amazonaws.com" {
		t.Fatalf("SessionRegistry = %q, %v", host, err)
	}
	if _, err := s.LinkRegistries("s-admin", []string{host}); err != nil {
		t.Fatal(err)
	}
	cfg, err := os.ReadFile(filepath.Join(dir, "docker.json"))
	if err != nil || !strings.Contains(string(cfg), host) {
		t.Fatalf("docker config = %s, %v", cfg, err)
	}
	if _, err := s.LinkRegistries("s-az", []string{host}); err == nil {
		t.Fatal("linked a registry to an Azure session")
	}
}
