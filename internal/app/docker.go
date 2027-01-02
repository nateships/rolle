package app

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/nateships/rolle/internal/core"
	"github.com/nateships/rolle/internal/docker"
)

// RegistryLink is a container registry that Docker signs in to through rolle.
type RegistryLink struct {
	Host string `json:"host"`
	// SessionID is empty when rolle has no session for the registry.
	SessionID string `json:"sessionId,omitempty"`
	// Session is the name of the session. It is empty when the session is gone.
	Session string `json:"session,omitempty"`
	// Ready is false when the Docker config does not use rolle for the host.
	Ready bool `json:"ready"`
}

// Registries lists the registries that rolle or the Docker config links to
// rolle, in the order of their hosts.
func (s *Service) Registries() ([]RegistryLink, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	hosts, err := docker.Hosts(s.DockerConfigPath)
	if err != nil {
		return nil, err
	}
	all := maps.Clone(hosts)
	for host := range w.Registries {
		all[host] = true
	}
	out := []RegistryLink{}
	for _, host := range slices.Sorted(maps.Keys(all)) {
		link := RegistryLink{Host: host, SessionID: w.Registries[host], Ready: hosts[host]}
		if sess, err := w.Session(link.SessionID); err == nil {
			link.Session = sess.Name
		}
		out = append(out, link)
	}
	return out, nil
}

// SessionRegistry returns the host of the ECR registry that belongs to the
// account of an active AWS session. An empty region means the session region,
// then the default region.
func (s *Service) SessionRegistry(ctx context.Context, ref, region string) (string, error) {
	w, err := s.Load()
	if err != nil {
		return "", err
	}
	sess, err := registrySession(w, ref)
	if err != nil {
		return "", err
	}
	creds, err := s.credentials(ctx, w, sess)
	if err != nil {
		return "", err
	}
	if region == "" {
		region = sess.Region
	}
	if region == "" {
		region = w.EffectiveSettings().DefaultRegion
	}
	if s.demo {
		return demoRegistry(sess, region), nil
	}
	_, host, err := docker.ECRLogin(ctx, creds, region, false)
	if err != nil {
		return "", err
	}
	reg, err := docker.ParseRegistry(host)
	return reg.Host, err
}

// LinkRegistries makes Docker sign in to the registries with the session that
// ref names. A registry that used another session moves to this one.
func (s *Service) LinkRegistries(ref string, registries []string) ([]RegistryLink, error) {
	var hosts []string
	for _, r := range registries {
		reg, err := docker.ParseRegistry(r)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(hosts, reg.Host) {
			hosts = append(hosts, reg.Host)
		}
	}
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	sess, err := registrySession(w, ref)
	if err != nil {
		return nil, err
	}
	// The Docker config changes last. It must not name a helper that Docker
	// cannot find, or a registry that rolle does not know.
	if err := docker.CheckHosts(s.DockerConfigPath, hosts); err != nil {
		return nil, err
	}
	if _, err := s.DockerHelper.Install(); err != nil {
		return nil, err
	}
	if w.Registries == nil {
		w.Registries = map[string]string{}
	}
	out := make([]RegistryLink, 0, len(hosts))
	for _, host := range hosts {
		w.Registries[host] = sess.ID
		out = append(out, RegistryLink{Host: host, SessionID: sess.ID, Session: sess.Name, Ready: true})
	}
	if err := s.Save(w); err != nil {
		return nil, err
	}
	return out, docker.AddHosts(s.DockerConfigPath, hosts)
}

// UnlinkRegistries undoes LinkRegistries. After the last registry it also
// removes the credential helper.
func (s *Service) UnlinkRegistries(hosts []string) error {
	links, err := s.Registries()
	if err != nil {
		return err
	}
	for _, host := range hosts {
		if !slices.ContainsFunc(links, func(l RegistryLink) bool { return l.Host == host }) {
			return fmt.Errorf("registry %q: %w", host, core.ErrNotFound)
		}
	}
	if err := docker.RemoveHosts(s.DockerConfigPath, hosts); err != nil {
		return err
	}
	w, err := s.Load()
	if err != nil {
		return err
	}
	for _, host := range hosts {
		delete(w.Registries, host)
	}
	if err := s.Save(w); err != nil {
		return err
	}
	if links, err = s.Registries(); err != nil || len(links) > 0 {
		return err
	}
	return s.DockerHelper.Remove()
}

// RegistryLogin returns the login for a registry, from its session. Docker
// shows the error to the user, so the error says what to run.
func (s *Service) RegistryLogin(ctx context.Context, registry string) (docker.Login, error) {
	reg, err := docker.ParseRegistry(registry)
	if err != nil {
		return docker.Login{}, err
	}
	w, err := s.Load()
	if err != nil {
		return docker.Login{}, err
	}
	sess, err := w.Session(w.Registries[reg.Host])
	if err != nil {
		return docker.Login{}, fmt.Errorf("no rolle session for %s: %w; run: rolle docker add <session> %s", reg.Host, err, reg.Host)
	}
	creds, err := s.credentials(ctx, w, sess)
	if err != nil {
		if fix := startCommand(w, sess, err); fix != "" {
			err = fmt.Errorf("%w; run: %s", err, fix)
		}
		return docker.Login{}, err
	}
	login, _, err := docker.ECRLogin(ctx, creds, reg.Region, reg.FIPS)
	if err != nil {
		return docker.Login{}, fmt.Errorf("%s: %w", sess.Name, err)
	}
	return login, nil
}

// registrySession resolves ref to a session that can sign in to a registry.
func registrySession(w *core.Workspace, ref string) (*core.Session, error) {
	sess, err := FindSession(w, ref)
	if err != nil {
		return nil, err
	}
	if sess.Kind.Cloud() != core.CloudAWS {
		return nil, fmt.Errorf("%s is not an AWS session; rolle signs Docker in to Amazon ECR only", sess.Name)
	}
	return sess, nil
}

// startCommand returns the command that fixes err, a failure to get the
// credentials of sess. It is empty when no command does. In a role chain, the
// session that needs the user can be a source of sess.
func startCommand(w *core.Workspace, sess *core.Session, err error) string {
	inactive := errors.Is(err, ErrSessionInactive)
	if !inactive && !LoginRequired(err) {
		return ""
	}
	target := sess
	sources := sourceChain(w, sess)
	for cur := sess; cur.AWS != nil && sources[cur.AWS.SourceSessionID]; {
		src, err := w.Session(cur.AWS.SourceSessionID)
		if err != nil {
			break
		}
		delete(sources, src.ID)
		cur = src
		// A sign-in belongs to the first session of the chain. A stopped
		// session can be anywhere in it, and the first one starts first.
		if !inactive || cur.Status != core.StatusActive {
			target = cur
		}
	}
	if in, err := w.Integration(target.IntegrationID); err == nil && !inactive {
		return fmt.Sprintf("rolle integration login %q", in.Alias)
	}
	return fmt.Sprintf("rolle start %q", target.Name)
}
