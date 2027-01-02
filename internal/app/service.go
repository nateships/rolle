// Package app orchestrates the workspace, secret store, credential cache, and
// cloud providers. The CLI and desktop app call into it.
package app

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/nateships/rolle/internal/aws"
	"github.com/nateships/rolle/internal/awsconfig"
	"github.com/nateships/rolle/internal/azure"
	"github.com/nateships/rolle/internal/core"
	"github.com/nateships/rolle/internal/credcache"
	"github.com/nateships/rolle/internal/debug"
	"github.com/nateships/rolle/internal/docker"
	"github.com/nateships/rolle/internal/gcp"
	"github.com/nateships/rolle/internal/netcfg"
	"github.com/nateships/rolle/internal/paths"
	"github.com/nateships/rolle/internal/policy"
	"github.com/nateships/rolle/internal/secrets"
	"github.com/nateships/rolle/internal/workspace"
)

// Service is the application façade.
type Service struct {
	WorkspacePath string
	AWSConfigPath string
	// Executable is the rolle CLI path written into credential_process.
	Executable string
	Secrets    secrets.Store
	Cache      *credcache.Cache
	Now        func() time.Time
	// OnChange runs after every workspace write. Nil means no listener.
	OnChange func()
	// LockDir holds the lock files that stop the desktop app and the CLI from
	// renewing one token at the same time. Empty means no cross-process lock.
	LockDir string
	// Policy reads the organization's configuration profile. Nil means no
	// profile.
	Policy func() policy.Policy
	// DockerConfigPath is the config.json of Docker. Empty means that a reset
	// leaves Docker alone.
	DockerConfigPath string
	// KubeConfigPath is the kubeconfig that the desktop app edits. Empty
	// means kube.DefaultPath.
	KubeConfigPath string
	// demo answers for the clouds with fictional clusters and registries.
	demo bool
	// DockerHelper puts the credential helper for Docker on the PATH.
	DockerHelper docker.Helper
}

// loadPolicy reads the organization's profile. Tests replace it, so that they
// do not read the profile of the computer.
var loadPolicy = policy.Load

// Default builds a Service with production paths.
func Default() (*Service, error) {
	awsPath, err := awsconfig.DefaultPath()
	if err != nil {
		return nil, err
	}
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	dockerPath, err := docker.DefaultConfigPath()
	if err != nil {
		return nil, err
	}
	s := &Service{
		WorkspacePath: workspace.DefaultPath(),
		AWSConfigPath: awsPath,
		Executable:    exe,
		Secrets:       secrets.NewKeychain(),
		Cache:         credcache.Default(),
		// Not ROLLE_CACHE_DIR: the desktop app and a credential_process call
		// can see different values, and both must use one lock file.
		LockDir: filepath.Join(paths.CacheDir(), "locks"),
		Policy:  loadPolicy,

		DockerConfigPath: dockerPath,
	}
	// A shell can point GOOGLE_APPLICATION_CREDENTIALS at a file in this
	// folder. rolle must not read that file as the user's credentials.
	gcp.ImpersonationDir = s.gcpDir()
	// A bad proxy or bundle must not stop the app; it is reported when edited.
	if st, err := s.Settings(); err == nil {
		if err := netcfg.Apply(st); err != nil {
			// The error can quote the proxy URL, and the URL can hold a
			// password. Log the URL without its user info.
			msg := err.Error()
			if st.ProxyURL != "" {
				shown := core.RedactProxyURL(st.ProxyURL)
				msg = strings.ReplaceAll(msg, strconv.Quote(st.ProxyURL), strconv.Quote(shown))
				msg = strings.ReplaceAll(msg, st.ProxyURL, shown)
			}
			debug.Logf("network", "%s", msg)
		}
	}
	return s, nil
}

// Load reads the workspace.
func (s *Service) Load() (*core.Workspace, error) {
	w, err := workspace.Load(s.WorkspacePath)
	if err != nil {
		return nil, err
	}
	// This is the one place where Load writes: when the profile sets a value
	// that the workspace does not have yet. A failed write leaves the values
	// in effect for this process, and the next Load tries again.
	if applyPolicy(w, s.policy()) {
		if err := s.Save(w); err != nil {
			debug.Logf("policy", "save the managed settings: %v", err)
		}
	}
	fillAccountNames(w)
	return w, nil
}

// Save writes the workspace and notifies OnChange.
func (s *Service) Save(w *core.Workspace) error {
	if err := workspace.Save(s.WorkspacePath, w); err != nil {
		return err
	}
	s.notify()
	return nil
}

func (s *Service) notify() {
	if s.OnChange != nil {
		s.OnChange()
	}
}

// ErrAmbiguous is returned when a name or ID prefix matches more than one item.
var ErrAmbiguous = errors.New("ambiguous reference")

// FindSession resolves a session by exact ID, unique exact name, or unique ID prefix.
func FindSession(w *core.Workspace, ref string) (*core.Session, error) {
	var byName, byPrefix []*core.Session
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		if sess.ID == ref {
			return sess, nil
		}
		if sess.Name == ref {
			byName = append(byName, sess)
		}
		if strings.HasPrefix(sess.ID, ref) {
			byPrefix = append(byPrefix, sess)
		}
	}
	return pick("session", ref, byName, byPrefix)
}

// FindIntegration resolves an integration by exact ID, unique alias, or unique ID prefix.
func FindIntegration(w *core.Workspace, ref string) (*core.Integration, error) {
	var byName, byPrefix []*core.Integration
	for i := range w.Integrations {
		in := &w.Integrations[i]
		if in.ID == ref {
			return in, nil
		}
		if in.Alias == ref {
			byName = append(byName, in)
		}
		if strings.HasPrefix(in.ID, ref) {
			byPrefix = append(byPrefix, in)
		}
	}
	return pick("integration", ref, byName, byPrefix)
}

// pick returns the single name match, else the single ID prefix match. Two
// items with one name are ambiguous: the caller must use the ID.
func pick[T any](kind, ref string, byName, byPrefix []*T) (*T, error) {
	if len(byName) == 1 {
		return byName[0], nil
	}
	if len(byName) > 1 {
		return nil, fmt.Errorf("%s %q: %w (use the ID)", kind, ref, ErrAmbiguous)
	}
	switch len(byPrefix) {
	case 0:
		return nil, fmt.Errorf("%s %q: %w", kind, ref, core.ErrNotFound)
	case 1:
		return byPrefix[0], nil
	}
	return nil, fmt.Errorf("%s %q: %w", kind, ref, ErrAmbiguous)
}

// checkSessionName rejects an empty name or a name another session uses.
func checkSessionName(w *core.Workspace, name, exceptID string) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("name cannot be empty")
	}
	for _, sess := range w.Sessions {
		if sess.Name == name && sess.ID != exceptID {
			return fmt.Errorf("a session named %q already exists", name)
		}
	}
	return nil
}

// checkAlias rejects an empty alias or an alias another integration uses.
func checkAlias(w *core.Workspace, alias, exceptID string) error {
	if strings.TrimSpace(alias) == "" {
		return errors.New("name cannot be empty")
	}
	for _, in := range w.Integrations {
		if in.Alias == alias && in.ID != exceptID {
			return fmt.Errorf("an integration named %q already exists", alias)
		}
	}
	return nil
}

var profileNameRe = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)

// checkProfile rejects a profile name that is not a valid INI section name.
// Empty means the default profile.
func checkProfile(profile string) error {
	if profile != "" && !profileNameRe.MatchString(profile) {
		return errors.New("profile names may contain letters, digits, '.', '-', and '_'")
	}
	return nil
}

func newID() string { return uuid.NewString() }

// ssoIntegration resolves ref to an Identity Center portal.
func ssoIntegration(w *core.Workspace, ref string) (*core.Integration, error) {
	in, err := FindIntegration(w, ref)
	if err != nil {
		return nil, err
	}
	if in.AWSSSO == nil {
		return nil, fmt.Errorf("integration %q is not an AWS IAM Identity Center portal", in.Alias)
	}
	return in, nil
}

// AddAWSSSO registers an IAM Identity Center portal.
func (s *Service) AddAWSSSO(alias, startURL, region string) (core.Integration, error) {
	w, err := s.Load()
	if err != nil {
		return core.Integration{}, err
	}
	if err := checkAlias(w, alias, ""); err != nil {
		return core.Integration{}, err
	}
	in := core.Integration{
		ID:     newID(),
		Alias:  alias,
		Cloud:  core.CloudAWS,
		AWSSSO: &core.AWSSSOIntegration{StartURL: startURL, Region: region},
	}
	w.Integrations = append(w.Integrations, in)
	return in, s.Save(w)
}

// RemoveIntegration deletes an integration, its token, and its sessions.
func (s *Service) RemoveIntegration(ref string) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	in, err := FindIntegration(w, ref)
	if err != nil {
		return err
	}
	// Secrets go before the workspace write: a failed save then leaves inert
	// sessions that the next refresh marks inactive, never a live token behind
	// an integration that is gone. A retry repeats every step; each delete is
	// a no-op on a missing entry. Cleanup failures are reported after the
	// save, so the caller learns that a token may remain.
	alias := in.Alias
	var cleanup []error
	if err := s.forgetIntegration(*in); err != nil {
		debug.Logf("integration", "remove %s: forget credentials: %v", alias, err)
		cleanup = append(cleanup, fmt.Errorf("keychain: %w", err))
	}
	for i := range w.Sessions {
		if w.Sessions[i].IntegrationID == in.ID {
			if err := s.deactivate(&w.Sessions[i]); err != nil {
				debug.Logf("integration", "remove %s: stop %s: %v", alias, w.Sessions[i].Name, err)
				cleanup = append(cleanup, err)
			}
		}
	}
	// dropDependents edits w.Sessions in place, so collect the IDs first.
	var ids []string
	for _, sess := range w.Sessions {
		if sess.IntegrationID == in.ID {
			ids = append(ids, sess.ID)
		}
	}
	for _, id := range ids {
		s.dropDependents(w, id)
	}
	if err := w.RemoveIntegration(in.ID); err != nil {
		return err
	}
	if err := s.Save(w); err != nil {
		return err
	}
	if len(cleanup) > 0 {
		return fmt.Errorf("%s removed, but cleanup failed: %w", alias, errors.Join(cleanup...))
	}
	return nil
}

// dropDependents deactivates and removes every assume-role session whose
// source is sourceID, recursively. A chain without its source cannot start.
func (s *Service) dropDependents(w *core.Workspace, sourceID string) {
	for i := 0; i < len(w.Sessions); i++ {
		sess := &w.Sessions[i]
		if sess.AWS == nil || sess.AWS.SourceSessionID != sourceID {
			continue
		}
		debug.Logf("session", "remove %s: its source session is gone", sess.Name)
		if err := s.deactivate(sess); err != nil {
			debug.Logf("session", "remove %s: stop: %v", sess.Name, err)
		}
		id := sess.ID
		w.Sessions = append(w.Sessions[:i], w.Sessions[i+1:]...)
		i--
		s.dropDependents(w, id)
	}
}

func (s *Service) sso(in core.Integration) *aws.SSO {
	return &aws.SSO{Integration: in, Secrets: s.Secrets, Now: s.Now, LockDir: s.LockDir}
}

// SSOLogin starts a browser sign-in for an Identity Center integration. The
// caller completes the returned authorization with Wait; FinishSSOLogin then
// records the token expiry and discovers roles.
func (s *Service) SSOLogin(ctx context.Context, ref string) (*aws.DeviceAuthorization, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	in, err := ssoIntegration(w, ref)
	if err != nil {
		return nil, err
	}
	return s.sso(*in).StartLogin(ctx)
}

// SSODeviceLogin starts the device code flow, for terminals without a browser.
func (s *Service) SSODeviceLogin(ctx context.Context, ref string) (*aws.DeviceAuthorization, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	in, err := ssoIntegration(w, ref)
	if err != nil {
		return nil, err
	}
	return s.sso(*in).StartDeviceLogin(ctx)
}

// FinishSSOLogin records the token expiry and syncs roles after a login.
func (s *Service) FinishSSOLogin(ctx context.Context, ref string) ([]core.Session, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	in, err := ssoIntegration(w, ref)
	if err != nil {
		return nil, err
	}
	s.recordLogin(in)
	if err := s.Save(w); err != nil {
		return nil, err
	}
	return s.SyncSSO(ctx, ref)
}

// recordLogin copies the portal token state into the integration: when the
// access token ends, and whether a refresh token renews it without the browser.
func (s *Service) recordLogin(in *core.Integration) {
	in.AWSSSO.TokenExpires, in.AWSSSO.Renews = s.sso(*in).LoginState()
}

// SSOLogout drops the token and deactivates the integration's sessions.
func (s *Service) SSOLogout(ref string) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	in, err := ssoIntegration(w, ref)
	if err != nil {
		return err
	}
	cleanup, err := s.signOutSSO(w, in)
	if err != nil {
		return err
	}
	if err := s.Save(w); err != nil {
		return err
	}
	if len(cleanup) > 0 {
		return fmt.Errorf("%s signed out, but cleanup failed: %w", in.Alias, errors.Join(cleanup...))
	}
	return nil
}

// signOutSSO deletes the token of the portal in, clears its expiry, and
// stops its sessions in w. The sessions stay. The caller saves w. The
// cleanup errors are for the caller to report after the save, as in
// RemoveIntegration.
func (s *Service) signOutSSO(w *core.Workspace, in *core.Integration) ([]error, error) {
	if err := s.sso(*in).Logout(); err != nil {
		return nil, err
	}
	in.AWSSSO.TokenExpires = nil
	in.AWSSSO.Renews = false
	var cleanup []error
	for i := range w.Sessions {
		if w.Sessions[i].IntegrationID == in.ID {
			if err := s.deactivate(&w.Sessions[i]); err != nil {
				cleanup = append(cleanup, err)
			}
		}
	}
	return cleanup, nil
}

// SyncSSO discovers accounts and roles and adds a session for each new role.
// Existing sessions are kept, and follow a new name of their account.
// Sessions whose role disappeared are removed.
func (s *Service) SyncSSO(ctx context.Context, ref string) ([]core.Session, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	in, err := ssoIntegration(w, ref)
	if err != nil {
		return nil, err
	}
	sso := s.sso(*in)
	accounts, err := sso.ListAccounts(ctx)
	if err != nil {
		return nil, err
	}
	type found struct {
		acct aws.Account
		role aws.Role
	}
	var roles []found
	for _, acct := range accounts {
		list, err := sso.ListRoles(ctx, acct.ID)
		if err != nil {
			return nil, err
		}
		for _, role := range list {
			roles = append(roles, found{acct, role})
		}
	}
	// Apply the result to a fresh copy of the workspace so a change made
	// during the network calls is not lost.
	if w, err = s.Load(); err != nil {
		return nil, err
	}
	if in, err = ssoIntegration(w, ref); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var added []core.Session
	corrected := 0
	for _, f := range roles {
		acct, role := f.acct, f.role
		seen[acct.ID+"/"+role.Name] = true
		if have := findSSORole(w, in.ID, acct.ID, role.Name); have != nil {
			// Identity Center has the true account name. The stored name is
			// old after an account rename. The stored name of a session from
			// before the field is a guess.
			if setAccountName(w, have, acct.Name) {
				corrected++
			}
			continue
		}
		aws := &core.AWSSession{AccountID: acct.ID, RoleName: role.Name, AccountName: acct.Name}
		sess := core.Session{
			ID:            newID(),
			Name:          ssoName(w, aws),
			Kind:          core.KindAWSSSORole,
			Region:        in.AWSSSO.Region,
			IntegrationID: in.ID,
			Status:        core.StatusInactive,
			AWS:           aws,
		}
		w.Sessions = append(w.Sessions, sess)
		added = append(added, sess)
	}
	var gone []string
	kept := w.Sessions[:0]
	for _, sess := range w.Sessions {
		if sess.IntegrationID == in.ID && sess.Kind == core.KindAWSSSORole && (sess.AWS == nil || !seen[sess.AWS.AccountID+"/"+sess.AWS.RoleName]) {
			_ = s.deactivate(&sess)
			gone = append(gone, sess.ID)
			continue
		}
		kept = append(kept, sess)
	}
	w.Sessions = kept
	for _, id := range gone {
		s.dropDependents(w, id)
	}
	if len(added) > 0 || len(gone) > 0 || corrected > 0 {
		return added, s.Save(w)
	}
	return added, nil
}

// setAccountName records the name Identity Center gives the account of sess.
// A session that carries a built name gets the new built name. A built name
// is an account label, a "/", and the label of the permission set. The
// account label can be older than the stored account name, because an
// earlier version recorded a new account name and kept the session name. A
// session with any other name keeps its name. When another session has the
// new built name, sess does not change, and the next sync tries again.
// setAccountName reports whether sess changed.
func setAccountName(w *core.Workspace, sess *core.Session, name string) bool {
	old := sess.AWS.AccountName
	sess.AWS.AccountName = name
	next := ssoName(w, sess.AWS)
	if sess.Name == next || !strings.HasSuffix(sess.Name, "/"+roleLabel(w, sess.AWS.RoleName)) {
		return old != name
	}
	if checkSessionName(w, next, sess.ID) != nil {
		sess.AWS.AccountName = old
		return false
	}
	sess.Name = next
	return true
}

// findSSORole returns the session of a portal's account and permission set, or nil.
func findSSORole(w *core.Workspace, integrationID, accountID, role string) *core.Session {
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		if sess.IntegrationID == integrationID && sess.AWS != nil && sess.AWS.AccountID == accountID && sess.AWS.RoleName == role {
			return sess
		}
	}
	return nil
}

// AddAssumeRoleInput describes a new AssumeRole session.
type AddAssumeRoleInput struct {
	Name       string `json:"name"`
	Region     string `json:"region"`
	RoleARN    string `json:"roleArn"`
	SourceRef  string `json:"sourceRef"`
	ExternalID string `json:"externalId"`
	Profile    string `json:"profile"`
}

// AddAssumeRole creates a session that assumes a role from another session.
func (s *Service) AddAssumeRole(in AddAssumeRoleInput) (core.Session, error) {
	if !strings.HasPrefix(in.RoleARN, "arn:") {
		return core.Session{}, fmt.Errorf("role ARN %q is not an ARN", in.RoleARN)
	}
	if err := checkProfile(in.Profile); err != nil {
		return core.Session{}, err
	}
	w, err := s.Load()
	if err != nil {
		return core.Session{}, err
	}
	if err := checkSessionName(w, in.Name, ""); err != nil {
		return core.Session{}, err
	}
	src, err := FindSession(w, in.SourceRef)
	if err != nil {
		return core.Session{}, err
	}
	if src.Kind.Cloud() != core.CloudAWS {
		return core.Session{}, fmt.Errorf("source session %q is not an AWS session", src.Name)
	}
	sess := core.Session{
		ID:     newID(),
		Name:   in.Name,
		Kind:   core.KindAWSAssumeRole,
		Region: in.Region,
		Status: core.StatusInactive,
		AWS:    &core.AWSSession{RoleARN: in.RoleARN, SourceSessionID: src.ID, ExternalID: in.ExternalID, Profile: in.Profile},
	}
	w.Sessions = append(w.Sessions, sess)
	return sess, s.Save(w)
}

// AddIAMUserInput describes a new IAM user session.
type AddIAMUserInput struct {
	Name, Region, MFADevice, Profile string
	Key                              aws.AccessKey
}

// AddIAMUser creates a session backed by a long-lived access key.
func (s *Service) AddIAMUser(in AddIAMUserInput) (core.Session, error) {
	if err := checkProfile(in.Profile); err != nil {
		return core.Session{}, err
	}
	w, err := s.Load()
	if err != nil {
		return core.Session{}, err
	}
	if err := checkSessionName(w, in.Name, ""); err != nil {
		return core.Session{}, err
	}
	sess := core.Session{
		ID:     newID(),
		Name:   in.Name,
		Kind:   core.KindAWSIAMUser,
		Region: in.Region,
		Status: core.StatusInactive,
		AWS:    &core.AWSSession{MFADevice: in.MFADevice, Profile: in.Profile, AccessKeyID: in.Key.AccessKeyID},
	}
	if err := aws.StoreAccessKey(s.Secrets, sess.ID, in.Key); err != nil {
		return core.Session{}, err
	}
	w.Sessions = append(w.Sessions, sess)
	return sess, s.Save(w)
}

// AddAWSLoginInput describes a new console login session.
type AddAWSLoginInput struct {
	Name, Region, Profile string
}

// AddAWSLogin creates a session that signs in with console credentials in
// the browser, the flow behind `aws login`. The first Start opens the browser.
func (s *Service) AddAWSLogin(in AddAWSLoginInput) (core.Session, error) {
	if err := checkProfile(in.Profile); err != nil {
		return core.Session{}, err
	}
	if in.Region == "" {
		return core.Session{}, errors.New("a region is required")
	}
	w, err := s.Load()
	if err != nil {
		return core.Session{}, err
	}
	if err := checkSessionName(w, in.Name, ""); err != nil {
		return core.Session{}, err
	}
	sess := core.Session{
		ID:     newID(),
		Name:   in.Name,
		Kind:   core.KindAWSLogin,
		Region: in.Region,
		Status: core.StatusInactive,
		AWS:    &core.AWSSession{Profile: in.Profile},
	}
	w.Sessions = append(w.Sessions, sess)
	return sess, s.Save(w)
}

func (s *Service) login(sess *core.Session) *aws.Login {
	return &aws.Login{SessionID: sess.ID, Region: sess.Region, Secrets: s.Secrets, Now: s.Now, LockDir: s.LockDir}
}

// loginSession returns the console login session that ref names.
func loginSession(w *core.Workspace, ref string) (*core.Session, error) {
	sess, err := FindSession(w, ref)
	if err != nil {
		return nil, err
	}
	if sess.Kind != core.KindAWSLogin {
		return nil, fmt.Errorf("%s does not sign in with console credentials", sess.Name)
	}
	return sess, nil
}

// AWSLogin starts a browser sign-in for a console login session. The caller
// completes the returned authorization with Wait, then calls FinishAWSLogin.
func (s *Service) AWSLogin(ctx context.Context, ref string) (*aws.DeviceAuthorization, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	sess, err := loginSession(w, ref)
	if err != nil {
		return nil, err
	}
	return s.login(sess).StartLogin(ctx)
}

// AWSRemoteLogin starts a cross-device sign-in for a console login session,
// for a host without a browser. The caller shows the URL, then hands the
// pasted code to Complete and calls FinishAWSLogin.
func (s *Service) AWSRemoteLogin(ref string) (*aws.RemoteAuthorization, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	sess, err := loginSession(w, ref)
	if err != nil {
		return nil, err
	}
	return s.login(sess).StartRemoteLogin()
}

// FinishAWSLogin records the account the sign-in landed in.
func (s *Service) FinishAWSLogin(ref string) (core.Session, error) {
	w, err := s.Load()
	if err != nil {
		return core.Session{}, err
	}
	sess, err := loginSession(w, ref)
	if err != nil {
		return core.Session{}, err
	}
	if acct := aws.AccountFromLoginSession(s.login(sess).LoginSession()); acct != "" && (sess.AWS == nil || sess.AWS.AccountID != acct) {
		if sess.AWS == nil {
			sess.AWS = &core.AWSSession{}
		}
		sess.AWS.AccountID = acct
		if err := s.Save(w); err != nil {
			return core.Session{}, err
		}
	}
	return *sess, nil
}

// RemoveSession deletes a session and everything cached for it.
func (s *Service) RemoveSession(ref string) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	for _, other := range w.Sessions {
		if other.AWS != nil && other.AWS.SourceSessionID == sess.ID {
			return fmt.Errorf("session %q is the source of %q; remove that first", sess.Name, other.Name)
		}
	}
	// Cleanup failures are reported after the save, as in RemoveIntegration.
	name := sess.Name
	cleanup := s.deactivate(sess)
	switch sess.Kind {
	case core.KindAWSIAMUser:
		_ = aws.DeleteAccessKey(s.Secrets, sess.ID)
	case core.KindAWSLogin:
		_ = s.login(sess).Logout()
	}
	if err := w.RemoveSession(sess.ID); err != nil {
		return err
	}
	if err := s.Save(w); err != nil {
		return err
	}
	if cleanup != nil {
		return fmt.Errorf("%s removed, but cleanup failed: %w", name, cleanup)
	}
	return nil
}

// ProfileName returns the AWS profile a session writes. Sessions share the
// "default" profile unless one is set, so `aws` works without --profile and
// only one such session is active at a time.
func ProfileName(sess *core.Session) string {
	if sess.AWS != nil && sess.AWS.Profile != "" {
		return sess.AWS.Profile
	}
	return "default"
}

func sanitizeProfile(name string) string {
	var b strings.Builder
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_', r == '.':
			b.WriteRune(r)
		default:
			b.WriteRune('-')
		}
	}
	return strings.Trim(b.String(), "-")
}

// roleSessionName derives the STS RoleSessionName from a session name. STS
// allows 2 to 64 characters from a set that sanitizeProfile already enforces.
func roleSessionName(name string) string {
	out := "rolle-" + sanitizeProfile(name)
	if len(out) > 64 {
		out = out[:64]
	}
	return out
}

// StartOptions tune Start.
type StartOptions struct {
	// MFACode is required for IAM users and roles that enforce MFA.
	MFACode string
}

// Start fetches credentials for a session, caches them, marks the session
// active, and writes its AWS profile.
func (s *Service) Start(ctx context.Context, ref string, opts StartOptions) (core.Credentials, error) {
	w, err := s.Load()
	if err != nil {
		return core.Credentials{}, err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return core.Credentials{}, err
	}
	debug.Logf("session", "start %s (%s)", sess.Name, sess.Kind)
	if err := checkSourceProfile(w, sess); err != nil {
		return core.Credentials{}, err
	}
	creds, err := s.fetch(ctx, w, sess, opts.MFACode)
	if err != nil {
		debug.Logf("session", "start %s failed: %v", sess.Name, err)
		if sess.Kind == core.KindAWSSSORole && errors.Is(err, aws.ErrSSOLoginRequired) {
			s.clearSSOLogin(sess.IntegrationID)
		}
		return core.Credentials{}, err
	}
	// The fetch can take a while. Apply the result to a fresh copy of the
	// workspace so a change made in the meantime is not lost.
	if w, err = s.Load(); err != nil {
		return core.Credentials{}, err
	}
	if sess, err = w.Session(sess.ID); err != nil {
		return core.Credentials{}, err
	}
	// The fetch may have renewed the portal token silently. Keep the
	// integration's login state in step with the keychain.
	if sess.Kind == core.KindAWSSSORole {
		if in, err := w.Integration(sess.IntegrationID); err == nil {
			s.recordLogin(in)
		}
	}
	// Cache the credentials first. This changes only the entry of sess.
	if err := s.cachePut(sess, creds); err != nil {
		return core.Credentials{}, err
	}
	// Write the profile before the other sessions change, so a refused
	// profile leaves them untouched. If a step fails after this, undo gives
	// the profile back to its previous owner.
	undo := s.startUndo(w, sess)
	if err := s.writeCloudFiles(sess); err != nil {
		return core.Credentials{}, undo(err)
	}
	if err := s.takeOverProfile(w, sess); err != nil {
		return core.Credentials{}, undo(err)
	}
	sess.Status = core.StatusActive
	sess.Expires = creds.Expiration
	sess.ExpiredAt = nil
	if err := s.Save(w); err != nil {
		return core.Credentials{}, undo(err)
	}
	return creds, nil
}

// startUndo returns a function that reverts the file and cache changes of a
// failed Start of sess. The function returns err unchanged. Call startUndo
// before takeOverProfile changes the status of the other sessions.
//
// A session that was active already keeps its profile and cache. Otherwise
// the AWS profile goes back to the active session that owned it before. If
// no session owned it, the profile is removed.
func (s *Service) startUndo(w *core.Workspace, sess *core.Session) func(error) error {
	if sess.Status == core.StatusActive {
		return func(err error) error { return err }
	}
	restore := s.profileRestore(w, sess)
	return func(err error) error {
		restore()
		if derr := s.Cache.Delete(sess.ID); derr != nil {
			debug.Logf("session", "start %s: drop cached credentials failed: %v", sess.Name, derr)
		}
		return err
	}
}

// profileRestore returns a function that gives the profile of sess back to
// the active session that owned it before. If no session owned it, the
// function removes the profile of sess. Call profileRestore before
// takeOverProfile changes the status of the other sessions.
func (s *Service) profileRestore(w *core.Workspace, sess *core.Session) func() {
	var owner *core.Session
	if sess.Kind.Cloud() == core.CloudAWS {
		sources := sourceChain(w, sess)
		for i := range w.Sessions {
			other := w.Sessions[i]
			if other.ID != sess.ID && !sources[other.ID] && other.Status == core.StatusActive && other.Kind.Cloud() == core.CloudAWS && ProfileName(&other) == ProfileName(sess) {
				owner = &other
				break
			}
		}
	}
	return func() {
		var rerr error
		if owner != nil {
			rerr = s.writeCloudFiles(owner)
		} else {
			rerr = s.removeCloudFiles(sess)
		}
		if rerr != nil {
			debug.Logf("session", "%s: restore profile failed: %v", sess.Name, rerr)
		}
	}
}

// probeSSOLogins checks the Identity Center integrations that show a login
// whose access token has lapsed. A silent refresh proves the login and gives
// the new expiry; a refused refresh clears it, so the interface stops showing
// a login the portal no longer honours. A transport fault changes nothing and
// the next tick tries again. The result holds only the expiries that change.
func (s *Service) probeSSOLogins(ctx context.Context, w *core.Workspace) map[string]*time.Time {
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	out := map[string]*time.Time{}
	for i := range w.Integrations {
		in := &w.Integrations[i]
		if in.AWSSSO == nil || in.AWSSSO.TokenExpires == nil || now.Add(time.Minute).Before(*in.AWSSSO.TokenExpires) {
			continue
		}
		exp, err := s.sso(*in).Probe(ctx)
		switch {
		case err == nil:
			if !exp.Equal(*in.AWSSSO.TokenExpires) {
				out[in.ID] = exp
			}
		case errors.Is(err, aws.ErrSSOLoginRequired):
			debug.Logf("refresh", "%s login is gone: %v", in.Alias, err)
			out[in.ID] = nil
		default:
			debug.Logf("refresh", "%s token check failed, will retry: %v", in.Alias, err)
		}
	}
	return out
}

// clearSSOLogin clears the login of an integration whose portal token was
// refused, so the interface shows that only a new login can help. The
// keychain is not read: a refused refresh token is still stored and would
// still look renewable.
func (s *Service) clearSSOLogin(integrationID string) {
	w, err := s.Load()
	if err != nil {
		return
	}
	in, err := w.Integration(integrationID)
	if err != nil || in.AWSSSO == nil {
		return
	}
	in.AWSSSO.TokenExpires = nil
	in.AWSSSO.Renews = false
	_ = s.Save(w)
}

// takeOverProfile stops the other active AWS sessions that write the same
// profile as sess. One active session per profile. Sessions that feed sess
// through a role chain stay active; sess needs them to renew.
func (s *Service) takeOverProfile(w *core.Workspace, sess *core.Session) error {
	if sess.Kind.Cloud() != core.CloudAWS {
		return nil
	}
	sources := sourceChain(w, sess)
	for i := range w.Sessions {
		other := &w.Sessions[i]
		if other.ID == sess.ID || sources[other.ID] || other.Status != core.StatusActive || other.Kind.Cloud() != core.CloudAWS || ProfileName(other) != ProfileName(sess) {
			continue
		}
		debug.Logf("session", "stop %s: profile %s taken over by %s", other.Name, ProfileName(other), sess.Name)
		if err := s.deactivate(other); err != nil {
			return err
		}
	}
	return nil
}

// sourceChain returns the IDs of the sessions that feed sess through a role chain.
func sourceChain(w *core.Workspace, sess *core.Session) map[string]bool {
	sources := map[string]bool{}
	for cur := sess; cur != nil && cur.AWS != nil && cur.AWS.SourceSessionID != ""; {
		src, err := w.Session(cur.AWS.SourceSessionID)
		if err != nil || sources[src.ID] {
			break
		}
		sources[src.ID] = true
		cur = src
	}
	return sources
}

// checkSourceProfile refuses to start a role, or to move an active role to a
// profile, when its source writes the same AWS profile. Both must stay active, and one profile names one session.
func checkSourceProfile(w *core.Workspace, sess *core.Session) error {
	if sess.Kind.Cloud() != core.CloudAWS {
		return nil
	}
	for id := range sourceChain(w, sess) {
		if src, err := w.Session(id); err == nil && ProfileName(src) == ProfileName(sess) {
			return fmt.Errorf("%s and its source %s both write AWS profile %q; set another profile on one of them", sess.Name, src.Name, ProfileName(sess))
		}
	}
	return nil
}

// cacheable reports whether a session's credentials may be written to the
// credential cache. An IAM user without MFA yields its long-lived key, which
// stays in the keychain only.
func cacheable(sess *core.Session) bool {
	return sess.Kind != core.KindAWSIAMUser || (sess.AWS != nil && sess.AWS.MFADevice != "")
}

func (s *Service) cachePut(sess *core.Session, creds core.Credentials) error {
	if !cacheable(sess) {
		return nil
	}
	return s.Cache.Put(sess.ID, creds)
}

// Stop drops cached credentials, removes the AWS profile, and marks the session inactive.
func (s *Service) Stop(ref string) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	if err := s.deactivate(sess); err != nil {
		return err
	}
	// A stop by hand is not an expiry worth pointing at.
	sess.ExpiredAt = nil
	return s.Save(w)
}

func (s *Service) deactivate(sess *core.Session) error {
	if err := s.Cache.Delete(sess.ID); err != nil {
		return err
	}
	if err := s.removeCloudFiles(sess); err != nil {
		return err
	}
	sess.Status = core.StatusInactive
	sess.Expires = nil
	return nil
}

// ErrSessionInactive is returned when credentials are requested for a stopped session.
var ErrSessionInactive = errors.New("session is not started")

// Credentials returns fresh credentials for an active session, refreshing
// silently when the cache is stale. This backs credential_process.
func (s *Service) Credentials(ctx context.Context, ref string) (core.Credentials, error) {
	w, err := s.Load()
	if err != nil {
		return core.Credentials{}, err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return core.Credentials{}, err
	}
	return s.credentials(ctx, w, sess)
}

func (s *Service) credentials(ctx context.Context, w *core.Workspace, sess *core.Session) (core.Credentials, error) {
	if sess.Status != core.StatusActive {
		return core.Credentials{}, fmt.Errorf("%s: %w", sess.Name, ErrSessionInactive)
	}
	creds, err := s.Cache.Get(sess.ID)
	if err == nil {
		debug.Logf("creds", "%s served from cache", sess.Name)
		return creds, nil
	}
	// A keychain fault is not a miss. Report it instead of asking the provider
	// for credentials that could not be stored.
	if !errors.Is(err, credcache.ErrMiss) {
		return core.Credentials{}, err
	}
	debug.Logf("creds", "%s cache miss, refreshing", sess.Name)
	creds, err = s.fetch(ctx, w, sess, "")
	if err != nil {
		debug.Logf("creds", "%s refresh failed: %v", sess.Name, err)
		return core.Credentials{}, err
	}
	if !cacheable(sess) {
		return creds, nil
	}
	if err := s.Cache.Put(sess.ID, creds); err != nil {
		return core.Credentials{}, err
	}
	sess.Expires = creds.Expiration
	return creds, s.saveExpires(sess.ID, creds.Expiration)
}

// saveExpires records a session's new expiry in a fresh copy of the
// workspace. The caller's copy can predate a network round trip. A write of
// that copy drops changes from the meantime.
func (s *Service) saveExpires(id string, exp *time.Time) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := w.Session(id)
	if err != nil || sess.Status != core.StatusActive {
		return nil
	}
	sess.Expires = exp
	return s.Save(w)
}

// fetch obtains credentials from the provider behind a session.
func (s *Service) fetch(ctx context.Context, w *core.Workspace, sess *core.Session, mfaCode string) (core.Credentials, error) {
	switch sess.Kind {
	case core.KindAWSSSORole:
		in, err := w.Integration(sess.IntegrationID)
		if err != nil {
			return core.Credentials{}, fmt.Errorf("integration for %s: %w", sess.Name, err)
		}
		return s.sso(*in).RoleCredentials(ctx, sess.AWS.AccountID, sess.AWS.RoleName)
	case core.KindAWSAssumeRole:
		src, err := w.Session(sess.AWS.SourceSessionID)
		if err != nil {
			return core.Credentials{}, fmt.Errorf("source session for %s: %w", sess.Name, err)
		}
		source, err := s.credentials(ctx, w, src)
		if err != nil {
			return core.Credentials{}, err
		}
		duration := time.Duration(w.EffectiveSettings().AssumeRoleMinutes) * time.Minute
		// STS caps role chaining at one hour.
		if src.Kind != core.KindAWSIAMUser && duration > time.Hour {
			duration = time.Hour
		}
		return aws.AssumeRole(ctx, aws.AssumeRoleInput{
			Source:      source,
			Region:      sess.Region,
			RoleARN:     sess.AWS.RoleARN,
			Duration:    duration,
			SessionName: roleSessionName(sess.Name),
			ExternalID:  sess.AWS.ExternalID,
			MFADevice:   sess.AWS.MFADevice,
			MFACode:     mfaCode,
		})
	case core.KindAWSIAMUser:
		key, err := aws.LoadAccessKey(s.Secrets, sess.ID)
		if err != nil {
			return core.Credentials{}, err
		}
		if sess.AWS.MFADevice != "" && mfaCode == "" {
			if creds, err := s.Cache.Get(sess.ID); err == nil {
				return creds, nil
			}
			return core.Credentials{}, fmt.Errorf("%s: MFA code required", sess.Name)
		}
		return aws.IAMUserCredentials(ctx, aws.IAMUserInput{Key: key, Region: sess.Region, MFADevice: sess.AWS.MFADevice, MFACode: mfaCode})
	case core.KindAWSLogin:
		return s.login(sess).Credentials(ctx)
	}
	return s.fetchCloud(ctx, w, sess)
}

// ConsoleURL returns a federated AWS console sign-in link for an active session.
func (s *Service) ConsoleURL(ctx context.Context, ref string) (string, error) {
	w, err := s.Load()
	if err != nil {
		return "", err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return "", err
	}
	if sess.Kind.Cloud() != core.CloudAWS {
		return "", fmt.Errorf("console links are only available for AWS sessions")
	}
	if !sess.Kind.HasConsole() {
		return "", fmt.Errorf("%s: console sign-in needs a role; add an assume-role session", sess.Name)
	}
	creds, err := s.credentials(ctx, w, sess)
	if err != nil {
		return "", err
	}
	return aws.ConsoleURL(ctx, nil, creds, sess.Region)
}

// expiredTTL is how long a session that ended by itself reads as Expired
// before it reads as Inactive again.
const expiredTTL = time.Hour

// Refresh reconciles session status with the credential cache. Active
// sessions whose credentials expired are renewed when the provider allows a
// silent refresh (Identity Center roles, role chains, Azure, GCP). Sessions
// that cannot be renewed without user input are marked inactive.
func (s *Service) Refresh() (*core.Workspace, error) {
	return s.RefreshContext(context.Background())
}

// RefreshContext is Refresh bound to ctx, so a CLI command stops on Ctrl-C.
func (s *Service) RefreshContext(ctx context.Context) (*core.Workspace, error) {
	w, err := s.Load()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// Renewals take network time. Collect the results first, then apply them
	// to a fresh copy of the workspace so a concurrent change is not lost.
	renewed := map[string]*time.Time{}
	expired := map[string]bool{}
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		if sess.Status != core.StatusActive || !s.stale(sess) {
			continue
		}
		if !s.renewable(sess) {
			debug.Logf("refresh", "%s expired and needs input, deactivating", sess.Name)
			expired[sess.ID] = true
			continue
		}
		creds, err := s.fetch(ctx, w, sess, "")
		if err != nil {
			if permanent(err) {
				debug.Logf("refresh", "%s renewal failed, deactivating: %v", sess.Name, err)
				expired[sess.ID] = true
			} else {
				// A network problem is not an expired session. Try again next tick.
				debug.Logf("refresh", "%s renewal failed, will retry: %v", sess.Name, err)
			}
			continue
		}
		debug.Logf("refresh", "%s renewed until %v", sess.Name, creds.Expiration)
		if err := s.cachePut(sess, creds); err != nil {
			return nil, err
		}
		renewed[sess.ID] = creds.Expiration
	}
	logins := s.probeSSOLogins(ctx, w)
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	// An Expired badge older than expiredTTL reads as noise. Let it decay to Inactive.
	decayed := false
	for i := range w.Sessions {
		if at := w.Sessions[i].ExpiredAt; at != nil && now.Sub(*at) > expiredTTL {
			decayed = true
			break
		}
	}
	if len(renewed) == 0 && len(expired) == 0 && len(logins) == 0 && !decayed {
		return w, nil
	}
	if w, err = s.Load(); err != nil {
		return nil, err
	}
	// A probed login is recorded once; a renewed session under it below
	// would read the same token again.
	tokenSeen := map[string]bool{}
	for id, exp := range logins {
		if in, err := w.Integration(id); err == nil && in.AWSSSO != nil {
			in.AWSSSO.TokenExpires = exp
			in.AWSSSO.Renews = exp != nil && s.sso(*in).Renews()
			tokenSeen[id] = true
		}
	}
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		if at := sess.ExpiredAt; at != nil && now.Sub(*at) > expiredTTL {
			sess.ExpiredAt = nil
		}
		if sess.Status != core.StatusActive {
			continue
		}
		if exp, ok := renewed[sess.ID]; ok {
			sess.Expires = exp
			// A renewed Identity Center role proves the portal token is valid,
			// possibly through a silent token refresh. Record the new expiry.
			if sess.Kind == core.KindAWSSSORole && !tokenSeen[sess.IntegrationID] {
				tokenSeen[sess.IntegrationID] = true
				if in, err := w.Integration(sess.IntegrationID); err == nil {
					s.recordLogin(in)
				}
			}
		}
		if expired[sess.ID] {
			_ = s.deactivate(sess)
			at := now
			sess.ExpiredAt = &at
		}
	}
	return w, s.Save(w)
}

// ReconcileProfiles rewrites the AWS profile of every active AWS session so
// credential_process names this executable. Without this, a profile from a
// binary that moved (a DMG, App Translocation, a Downloads folder) points at
// a path that does not exist.
func (s *Service) ReconcileProfiles() error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	var first error
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		if sess.Status != core.StatusActive || sess.Kind.Cloud() != core.CloudAWS {
			continue
		}
		if err := s.writeCloudFiles(sess); err != nil && first == nil {
			first = err
		}
	}
	return first
}

// stale reports whether a session's credentials need renewal. The workspace
// records each session's expiry when its credentials are fetched, so the
// check reads no keychain entry. A session without a recorded expiry is
// stale. Cached credentials count as stale inside the cache margin; an
// uncached IAM user's key lasts until its expiry.
func (s *Service) stale(sess *core.Session) bool {
	if sess.Expires == nil {
		return true
	}
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	if cacheable(sess) {
		return !now.Add(s.Cache.Margin()).Before(*sess.Expires)
	}
	return !now.Before(*sess.Expires)
}

// LoginRequired reports whether err means the user has to sign in to the
// provider again before the session can start or renew.
func LoginRequired(err error) bool {
	return errors.Is(err, aws.ErrSSOLoginRequired) || errors.Is(err, aws.ErrLoginRequired) || errors.Is(err, azure.ErrLoginRequired) || errors.Is(err, gcp.ErrNoADC) || errors.Is(err, gcp.ErrLoginRequired)
}

// permanent reports whether a renewal error means the session cannot renew
// without the user: a sign-in is needed, or a source session is gone.
func permanent(err error) bool {
	return errors.Is(err, aws.ErrSSOLoginRequired) || errors.Is(err, aws.ErrLoginRequired) || errors.Is(err, azure.ErrLoginRequired) ||
		errors.Is(err, ErrSessionInactive) || errors.Is(err, core.ErrNotFound) ||
		errors.Is(err, aws.ErrNoAccessKey) || errors.Is(err, gcp.ErrNoADC) || errors.Is(err, gcp.ErrLoginRequired)
}

// renewable reports whether a session can refresh without user input.
func (s *Service) renewable(sess *core.Session) bool {
	switch sess.Kind {
	case core.KindAWSIAMUser, core.KindAWSAssumeRole:
		return sess.AWS == nil || sess.AWS.MFADevice == ""
	}
	return true
}

// ReplayOnboarding shows the walkthrough again without touching sessions.
func (s *Service) ReplayOnboarding() error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	w.Onboarded = false
	return s.Save(w)
}

// ResetAll removes every integration and session, their secrets, cached
// credentials, rolle-owned AWS profiles, and Docker registry logins, then
// deletes the workspace file.
func (s *Service) ResetAll() error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	// Remove as much as possible, then report the first failure. The
	// workspace is gone after this, so nothing can retry the cleanup later.
	var first error
	keep := func(err error) {
		if err != nil && first == nil && !errors.Is(err, secrets.ErrNotFound) {
			first = err
		}
	}
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		keep(s.deactivate(sess))
		switch sess.Kind {
		case core.KindAWSIAMUser:
			keep(aws.DeleteAccessKey(s.Secrets, sess.ID))
		case core.KindAWSLogin:
			keep(s.login(sess).Logout())
		}
	}
	for _, in := range w.Integrations {
		keep(s.forgetIntegration(in))
	}
	if s.DockerConfigPath != "" && len(w.Registries) > 0 {
		keep(docker.RemoveHosts(s.DockerConfigPath, slices.Collect(maps.Keys(w.Registries))))
		keep(s.DockerHelper.Remove())
	}
	keep(os.RemoveAll(s.Cache.Dir))
	if err := os.Remove(s.WorkspacePath); err != nil && !errors.Is(err, os.ErrNotExist) {
		keep(err)
	}
	debug.Logf("reset", "workspace, cache, secrets, and profiles removed")
	s.notify()
	return first
}

// Settings returns the effective user preferences.
func (s *Service) Settings() (core.Settings, error) {
	w, err := s.Load()
	if err != nil {
		return core.Settings{}, err
	}
	return w.EffectiveSettings(), nil
}

// UpdateSettings stores preferences and applies the ones that take effect immediately.
func (s *Service) UpdateSettings(in core.Settings) (core.Settings, error) {
	w, err := s.Load()
	if err != nil {
		return core.Settings{}, err
	}
	n := lockSettings(in.Normalize(), s.policy())
	if err := netcfg.Apply(n); err != nil {
		return core.Settings{}, err
	}
	w.Settings = &n
	if err := s.Save(w); err != nil {
		return core.Settings{}, err
	}
	debug.Set(n.VerboseLogging)
	// The proxy URL can carry a password. Log it without the user info.
	shown := n
	if u, err := url.Parse(shown.ProxyURL); err == nil && u.User != nil {
		u.User = nil
		shown.ProxyURL = u.String()
	}
	debug.Logf("settings", "updated: %+v", shown)
	return n, nil
}

// RenameIntegration changes an integration's alias.
func (s *Service) RenameIntegration(ref, alias string) error {
	alias = strings.TrimSpace(alias)
	w, err := s.Load()
	if err != nil {
		return err
	}
	in, err := FindIntegration(w, ref)
	if err != nil {
		return err
	}
	if err := checkAlias(w, alias, in.ID); err != nil {
		return err
	}
	in.Alias = alias
	return s.Save(w)
}

// SetStartURL changes the start URL of an Identity Center portal. The
// portal keeps its ID, its name, and its sessions. If the URL points to a
// different portal, rolle signs out of the old one first. The next sync
// keeps each session whose account and role the new portal has, and
// removes the others. A change of letter case or a trailing slash only
// stores the new text.
func (s *Service) SetStartURL(ref, startURL string) error {
	startURL = strings.TrimSpace(startURL)
	if u, err := url.Parse(startURL); err != nil || u.Scheme != "https" || u.Host == "" {
		return errors.New("the start URL must be an https URL")
	}
	w, err := s.Load()
	if err != nil {
		return err
	}
	in, err := ssoIntegration(w, ref)
	if err != nil {
		return err
	}
	next := core.Integration{AWSSSO: &core.AWSSSOIntegration{StartURL: startURL}}
	key := policy.Key(next)
	for _, other := range w.Integrations {
		if other.ID != in.ID && policy.Key(other) == key {
			return fmt.Errorf("%s already uses this start URL", other.Alias)
		}
	}
	var cleanup []error
	if policy.Key(*in) != key {
		if cleanup, err = s.signOutSSO(w, in); err != nil {
			return err
		}
	}
	in.AWSSSO.StartURL = startURL
	if err := s.Save(w); err != nil {
		return err
	}
	if len(cleanup) > 0 {
		return fmt.Errorf("start URL changed, but cleanup failed: %w", errors.Join(cleanup...))
	}
	return nil
}

// RenameSession changes a session's name. An active AWS session moves its
// profile to the new name so the shell keeps working.
func (s *Service) RenameSession(ref, name string) error {
	name = strings.TrimSpace(name)
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	if err := checkSessionName(w, name, sess.ID); err != nil {
		return err
	}
	// The AWS profile has its own field, so a rename changes nothing on disk.
	sess.Name = name
	return s.Save(w)
}

// SetFavorite pins or unpins a session.
func (s *Service) SetFavorite(ref string, favorite bool) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	sess.Favorite = favorite
	// A favorite is in the Favorites list, so it cannot stay hidden.
	if favorite {
		sess.Hidden = false
	}
	return s.Save(w)
}

// SetHidden hides or shows a session. A hidden session leaves the favorites.
func (s *Service) SetHidden(ref string, hidden bool) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	sess.Hidden = hidden
	if hidden {
		sess.Favorite = false
	}
	return s.Save(w)
}

// UnhideAll shows every hidden session again.
func (s *Service) UnhideAll() error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	changed := false
	for i := range w.Sessions {
		if w.Sessions[i].Hidden {
			w.Sessions[i].Hidden = false
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return s.Save(w)
}

// SetAccountHidden hides or shows every Identity Center role of one account.
func (s *Service) SetAccountHidden(integrationID, accountID string, hidden bool) error {
	w, err := s.Load()
	if err != nil {
		return err
	}
	n := 0
	for i := range w.Sessions {
		sess := &w.Sessions[i]
		if sess.IntegrationID != integrationID || sess.Kind != core.KindAWSSSORole || sess.AWS == nil || sess.AWS.AccountID != accountID {
			continue
		}
		sess.Hidden = hidden
		if hidden {
			sess.Favorite = false
		}
		n++
	}
	if n == 0 {
		return fmt.Errorf("account %s: %w", accountID, core.ErrNotFound)
	}
	return s.Save(w)
}

// SetProfile sets the AWS profile name a session writes. An empty name
// returns to "default". An active session moves its profile section to the
// new name and takes it over from any other active session.
func (s *Service) SetProfile(ref, profile string) error {
	profile = strings.TrimSpace(profile)
	if err := checkProfile(profile); err != nil {
		return err
	}
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	if sess.Kind.Cloud() != core.CloudAWS {
		return fmt.Errorf("%s is not an AWS session", sess.Name)
	}
	oldProfile, oldField := ProfileName(sess), sess.AWS.Profile
	sess.AWS.Profile = profile
	undo := func(err error) error { return err }
	if sess.Status == core.StatusActive && ProfileName(sess) != oldProfile {
		if err := checkSourceProfile(w, sess); err != nil {
			return err
		}
		// If a step fails, undo gives the new profile back to its previous
		// owner and puts the session back on its old profile.
		restore := s.profileRestore(w, sess)
		undo = func(err error) error {
			// restore reads the new profile name of sess. Run it first.
			restore()
			sess.AWS.Profile = oldField
			if rerr := s.writeCloudFiles(sess); rerr != nil {
				debug.Logf("session", "%s: restore profile %s failed: %v", sess.Name, oldProfile, rerr)
			}
			return err
		}
		// Write the new section before the old one goes, so a refused name
		// leaves the session on its old profile.
		if err := s.writeCloudFiles(sess); err != nil {
			return undo(err)
		}
		if err := awsconfig.Remove(s.AWSConfigPath, oldProfile, sess.ID); err != nil {
			return undo(err)
		}
		if err := s.takeOverProfile(w, sess); err != nil {
			return undo(err)
		}
	}
	if err := s.Save(w); err != nil {
		return undo(err)
	}
	return nil
}

// SetRegion changes an AWS session's region. An active session rewrites its
// profile so the new region applies to the next command.
func (s *Service) SetRegion(ref, region string) error {
	region = strings.TrimSpace(region)
	if region == "" {
		return errors.New("region cannot be empty")
	}
	w, err := s.Load()
	if err != nil {
		return err
	}
	sess, err := FindSession(w, ref)
	if err != nil {
		return err
	}
	if sess.Kind.Cloud() != core.CloudAWS {
		return fmt.Errorf("%s is not an AWS session", sess.Name)
	}
	sess.Region = region
	if sess.Status == core.StatusActive {
		if err := s.writeCloudFiles(sess); err != nil {
			return err
		}
	}
	return s.Save(w)
}
