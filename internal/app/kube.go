package app

import (
	"context"
	"fmt"
	"strings"

	"github.com/nateships/rolle/internal/azure"
	"github.com/nateships/rolle/internal/core"
	"github.com/nateships/rolle/internal/kube"
)

// KubeToken returns the bearer token a kubectl exec plugin presents for an
// Azure or GCP session. AWS sessions authenticate through the AWS CLI and
// their profile instead.
func (s *Service) KubeToken(ctx context.Context, ref string) (core.Credentials, error) {
	w, err := s.Load()
	if err != nil {
		return core.Credentials{}, err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return core.Credentials{}, err
	}
	switch sess.Kind.Cloud() {
	case core.CloudAWS:
		return core.Credentials{}, fmt.Errorf("%s: EKS authenticates through the AWS CLI with profile %q; rolle kube token is for Azure and Google Cloud sessions", sess.Name, ProfileName(sess))
	case core.CloudAzure:
		if sess.Status != core.StatusActive {
			return core.Credentials{}, fmt.Errorf("%s: %w", sess.Name, ErrSessionInactive)
		}
		in, err := w.Integration(sess.IntegrationID)
		if err != nil {
			return core.Credentials{}, fmt.Errorf("integration for %s: %w", sess.Name, err)
		}
		return s.azureAuth(*in).TokenFor(ctx, azure.AKSScope)
	}
	return s.credentials(ctx, w, sess)
}

// KubeClusters lists the managed clusters an active session can reach, with
// the session ref names. For AWS, region wins over the session region, which
// wins over the default.
func (s *Service) KubeClusters(ctx context.Context, ref, region string) (*core.Session, []kube.Cluster, error) {
	w, err := s.Load()
	if err != nil {
		return nil, nil, err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return nil, nil, err
	}
	creds, err := s.credentials(ctx, w, sess)
	if err != nil {
		return nil, nil, err
	}
	if s.demo {
		return sess, demoClusters(sess, region), nil
	}
	var clusters []kube.Cluster
	switch sess.Kind.Cloud() {
	case core.CloudAWS:
		if region == "" {
			region = sess.Region
		}
		if region == "" {
			region = w.EffectiveSettings().DefaultRegion
		}
		clusters, err = kube.ListEKS(ctx, creds, region)
	case core.CloudAzure:
		clusters, err = kube.ListAKS(ctx, nil, creds.Token, sess.Azure.SubscriptionID)
	case core.CloudGCP:
		clusters, err = kube.ListGKE(ctx, nil, creds.Token, sess.GCP.ProjectID)
	default:
		return nil, nil, fmt.Errorf("session kind %q is not supported", sess.Kind)
	}
	if err != nil {
		return nil, nil, err
	}
	return sess, clusters, nil
}

// ClusterLink is a cluster that a session reaches, and the kubectl context
// that signs in to it with the session.
type ClusterLink struct {
	Name     string `json:"name"`
	Location string `json:"location"`
	Endpoint string `json:"endpoint"`
	// Context is empty when the kubeconfig has no context for the session.
	Context string `json:"context,omitempty"`
	// Current is true when kubectl uses the context by default.
	Current bool `json:"current,omitempty"`
}

// KubeEntry is the kubeconfig entry that signs in to a cluster with sess.
// name is the name of the context. The AWS exec plugin names its cluster, so
// each cluster gets its own user; an Azure or Google Cloud session has one
// user for every cluster.
func KubeEntry(sess *core.Session, c kube.Cluster, name string) kube.Entry {
	e := kube.Entry{Context: name, Cluster: c.Name, Server: c.Endpoint, CA: c.CA, User: kubeUser(sess)}
	if sess.Kind.Cloud() == core.CloudAWS {
		e.User += c.Name
		e.Exec = kube.AWSExec(c.Region, c.Name, ProfileName(sess))
	} else {
		e.Exec = kube.RolleExec(sess.Name)
	}
	return e
}

// kubeUser is the user of an Azure or Google Cloud session in a kubeconfig,
// and the start of the users of an AWS session.
func kubeUser(sess *core.Session) string {
	if sess.Kind.Cloud() == core.CloudAWS {
		return "rolle:" + ProfileName(sess) + "@"
	}
	return "rolle:" + sess.Name
}

// kubeConfigPath is the kubeconfig that the desktop app edits.
func (s *Service) kubeConfigPath() (string, error) {
	if s.KubeConfigPath != "" {
		return s.KubeConfigPath, nil
	}
	return kube.DefaultPath()
}

// ClusterLinks lists the clusters that a session reaches with their contexts.
func (s *Service) ClusterLinks(ctx context.Context, ref, region string) ([]ClusterLink, error) {
	path, err := s.kubeConfigPath()
	if err != nil {
		return nil, err
	}
	sess, clusters, err := s.KubeClusters(ctx, ref, region)
	if err != nil {
		return nil, err
	}
	contexts, err := kube.Contexts(path)
	if err != nil {
		return nil, err
	}
	out := make([]ClusterLink, 0, len(clusters))
	for _, c := range clusters {
		link := ClusterLink{Name: c.Name, Location: c.Location, Endpoint: c.Endpoint}
		// A cluster can have several contexts. The current one wins.
		for _, kc := range contexts {
			if kc.Server == c.Endpoint && signsIn(sess, kc.User) && (link.Context == "" || kc.Current) {
				link.Context, link.Current = kc.Name, kc.Current
			}
		}
		out = append(out, link)
	}
	return out, nil
}

// signsIn reports whether user is a kubeconfig user that rolle wrote for sess.
func signsIn(sess *core.Session, user string) bool {
	if sess.Kind.Cloud() == core.CloudAWS {
		return strings.HasPrefix(user, kubeUser(sess))
	}
	return user == kubeUser(sess)
}

// LinkCluster writes a context for the cluster at endpoint and returns its
// name. The context takes the name of the cluster. When the kubeconfig has
// that name for something else, the location and a number make it unique, so
// nothing is replaced.
func (s *Service) LinkCluster(ctx context.Context, ref, region, endpoint string) (string, error) {
	path, err := s.kubeConfigPath()
	if err != nil {
		return "", err
	}
	sess, clusters, err := s.KubeClusters(ctx, ref, region)
	if err != nil {
		return "", err
	}
	for _, c := range clusters {
		if c.Endpoint != endpoint {
			continue
		}
		name, err := kube.FreeName(path, c.Name, c.Name+"-"+c.Location)
		if err != nil {
			return "", err
		}
		e := KubeEntry(sess, c, name)
		e.Cluster = name
		if sess.Kind.Cloud() == core.CloudAWS {
			e.User = kubeUser(sess) + name
		}
		return name, kube.Merge(path, []kube.Entry{e}, "")
	}
	return "", fmt.Errorf("cluster %s: %w", endpoint, core.ErrNotFound)
}

// UseContext makes a context the current one of kubectl.
func (s *Service) UseContext(name string) error {
	path, err := s.kubeConfigPath()
	if err != nil {
		return err
	}
	return kube.Use(path, name)
}

// UnlinkCluster removes a context that rolle wrote.
func (s *Service) UnlinkCluster(name string) error {
	path, err := s.kubeConfigPath()
	if err != nil {
		return err
	}
	contexts, err := kube.Contexts(path)
	if err != nil {
		return err
	}
	for _, c := range contexts {
		if c.Name == name && !strings.HasPrefix(c.User, "rolle:") {
			return fmt.Errorf("context %q does not sign in through rolle", name)
		}
	}
	return kube.Remove(path, name)
}
