package main

import (
	"os"
	"path/filepath"

	"github.com/nateships/rolle/internal/app"
	"github.com/nateships/rolle/internal/docker"
)

// desktopDockerHelper installs the credential helper for Docker from the app,
// which does not have the PATH of the user's shell. On macOS it asks for an
// administrator when /usr/local/bin refuses, as Install command does.
func desktopDockerHelper(goos string) docker.Helper {
	h := docker.Helper{LookPath: toolLookPath}
	if goos == "darwin" {
		h.Elevate = func(target, path string) error {
			return adminShell("rolle needs to add the Docker credential helper to "+filepath.Dir(path)+".",
				"ln -sfn "+shellQuote(target)+" "+shellQuote(path))
		}
	}
	return h
}

// toolLookPath finds a command as the user's shell does. After Install
// command, the folder of the rolle command is on the PATH of new shells only,
// so it also looks there.
func toolLookPath(file string) (string, error) {
	path, err := userLookPath(file)
	if err == nil {
		return path, nil
	}
	if st := cliStatusIn(liveEnv()); st.Installed {
		for _, ext := range []string{"", ".exe", ".cmd"} {
			p := filepath.Join(filepath.Dir(st.Path), file+ext)
			if _, serr := os.Stat(p); serr == nil {
				return p, nil
			}
		}
	}
	return "", err
}

// SessionClusters lists the Kubernetes clusters an active session reaches,
// with the kubectl context of each. region applies to AWS; empty means the
// session region.
func (r *RolleService) SessionClusters(ref, region string) ([]app.ClusterLink, error) {
	c, cancel := ctx()
	defer cancel()
	return r.svc.ClusterLinks(c, ref, region)
}

// AddCluster writes a kubectl context for the cluster at endpoint that signs
// in with the session, and returns the name of the context.
func (r *RolleService) AddCluster(ref, region, endpoint string) (string, error) {
	c, cancel := ctx()
	defer cancel()
	return r.svc.LinkCluster(c, ref, region, endpoint)
}

// RemoveCluster deletes a kubectl context that rolle wrote.
func (r *RolleService) RemoveCluster(context string) error { return r.svc.UnlinkCluster(context) }

// UseCluster makes a kubectl context the current one.
func (r *RolleService) UseCluster(context string) error { return r.svc.UseContext(context) }

// SessionRegistry returns the host of the Amazon ECR registry of an active AWS
// session. An empty region means the session region.
func (r *RolleService) SessionRegistry(ref, region string) (string, error) {
	c, cancel := ctx()
	defer cancel()
	return r.svc.SessionRegistry(c, ref, region)
}

// Registries lists the container registries that Docker signs in to through
// rolle.
func (r *RolleService) Registries() ([]app.RegistryLink, error) { return r.svc.Registries() }

// AddRegistry makes Docker sign in to a registry with the session.
func (r *RolleService) AddRegistry(ref, host string) error {
	_, err := r.svc.LinkRegistries(ref, []string{host})
	return err
}

// RemoveRegistry stops Docker from signing in to a registry through rolle.
func (r *RolleService) RemoveRegistry(host string) error {
	return r.svc.UnlinkRegistries([]string{host})
}
