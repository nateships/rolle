// Package core defines the domain model shared by the CLI and desktop app:
// integrations (identity sources), sessions (a role or identity you can assume),
// and the credentials a session yields.
package core

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// Cloud identifies a cloud provider.
type Cloud string

const (
	CloudAWS   Cloud = "aws"
	CloudAzure Cloud = "azure"
	CloudGCP   Cloud = "gcp"
)

// Kind identifies how a session obtains credentials.
type Kind string

const (
	// KindAWSIAMUser uses long-lived access keys stored in the secret store.
	KindAWSIAMUser Kind = "aws-iam-user"
	// KindAWSAssumeRole calls STS AssumeRole from another AWS session.
	KindAWSAssumeRole Kind = "aws-assume-role"
	// KindAWSSSORole fetches role credentials from IAM Identity Center.
	KindAWSSSORole Kind = "aws-sso-role"
	// KindAWSLogin signs in with console credentials in the browser, the flow
	// behind `aws login`, and renews short-lived credentials with a refresh
	// token stored in the secret store.
	KindAWSLogin Kind = "aws-login"
	// KindAzure obtains an Entra ID token for a subscription.
	KindAzure Kind = "azure"
	// KindGCP impersonates a service account with a signed-in user.
	KindGCP Kind = "gcp"
)

// Cloud returns the cloud a kind belongs to.
func (k Kind) Cloud() Cloud {
	switch k {
	case KindAWSIAMUser, KindAWSAssumeRole, KindAWSSSORole, KindAWSLogin:
		return CloudAWS
	case KindAzure:
		return CloudAzure
	case KindGCP:
		return CloudGCP
	}
	return ""
}

// HasConsole reports whether a session of this kind can open its cloud
// console. AWS federation accepts role and federation tokens only. An IAM
// user's key and the credentials of a console login are neither.
func (k Kind) HasConsole() bool {
	return k.Cloud() != "" && k != KindAWSIAMUser && k != KindAWSLogin
}

// Status is the lifecycle state of a session.
type Status string

const (
	StatusInactive Status = "inactive"
	StatusActive   Status = "active"
)

// Integration is an identity source that sessions are discovered from or
// authenticated through, for example an IAM Identity Center portal.
type Integration struct {
	ID    string `json:"id"`
	Alias string `json:"alias"`
	Cloud Cloud  `json:"cloud"`

	AWSSSO *AWSSSOIntegration `json:"awsSso,omitempty"`
	Azure  *AzureIntegration  `json:"azure,omitempty"`
	GCP    *GCPIntegration    `json:"gcp,omitempty"`
}

// AWSSSOIntegration configures an IAM Identity Center portal.
type AWSSSOIntegration struct {
	StartURL string `json:"startUrl"`
	Region   string `json:"region"`
	// TokenExpires is when the cached access token stops working. Nil when logged out.
	TokenExpires *time.Time `json:"tokenExpires,omitempty"`
	// Renews is true when the portal issued a refresh token, so the login
	// outlives TokenExpires without the browser.
	Renews bool `json:"renews,omitempty"`
}

// AzureIntegration configures an Entra ID tenant.
type AzureIntegration struct {
	TenantID string `json:"tenantId"`
	// Account is the signed-in user principal name. Empty when logged out.
	Account string `json:"account,omitempty"`
}

// GCPIntegration configures a Google account login.
type GCPIntegration struct {
	// Account is the signed-in Google account email. Empty when logged out.
	Account string `json:"account,omitempty"`
}

// Session is one identity or role that the user assumes.
type Session struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Kind   Kind   `json:"kind"`
	Region string `json:"region,omitempty"`
	// IntegrationID links the session to the integration that authenticates it.
	IntegrationID string `json:"integrationId,omitempty"`
	Status        Status `json:"status"`
	// Favorite pins the session to the favorites panel.
	Favorite bool `json:"favorite,omitempty"`
	// Hidden keeps the session out of the lists and the tray menu.
	Hidden bool `json:"hidden,omitempty"`
	// Tags are the names of the workspace tags this session belongs to.
	Tags []string `json:"tags,omitempty"`
	// Expires is when the current credentials stop working. Nil when inactive.
	Expires *time.Time `json:"expires,omitempty"`
	// ExpiredAt is when the session last ended by itself, so the list can
	// point at it. The next start or a manual stop clears it.
	ExpiredAt *time.Time `json:"expiredAt,omitempty"`

	AWS   *AWSSession   `json:"aws,omitempty"`
	Azure *AzureSession `json:"azure,omitempty"`
	GCP   *GCPSession   `json:"gcp,omitempty"`
}

// AWSSession holds AWS specific settings.
type AWSSession struct {
	// Profile is the name written to ~/.aws/config. Empty means the shared "default" profile.
	Profile string `json:"profile,omitempty"`
	// AccountID and RoleName identify an SSO role or the target of AssumeRole.
	AccountID string `json:"accountId,omitempty"`
	RoleName  string `json:"roleName,omitempty"`
	// AccountName is the name Identity Center gives the account. Aliases
	// and the session name build on it.
	AccountName string `json:"accountName,omitempty"`
	// AccessKeyID names the IAM user's key. Not a secret; the secret stays
	// in the keychain. Import uses it to tell a stored key from a new one.
	AccessKeyID string `json:"accessKeyId,omitempty"`
	// RoleARN is the role to assume. Set for KindAWSAssumeRole.
	RoleARN string `json:"roleArn,omitempty"`
	// SourceSessionID provides credentials for AssumeRole.
	SourceSessionID string `json:"sourceSessionId,omitempty"`
	// ExternalID is passed to AssumeRole when set.
	ExternalID string `json:"externalId,omitempty"`
	// MFADevice is the serial or ARN of the MFA device for IAM users.
	MFADevice string `json:"mfaDevice,omitempty"`
}

// AzureSession holds Azure specific settings.
type AzureSession struct {
	SubscriptionID string `json:"subscriptionId"`
	TenantID       string `json:"tenantId"`
}

// GCPSession holds GCP specific settings.
type GCPSession struct {
	ProjectID      string `json:"projectId"`
	ServiceAccount string `json:"serviceAccount,omitempty"`
}

// Credentials are the short-lived secrets a session yields.
type Credentials struct {
	// AWS fields.
	AccessKeyID     string `json:"accessKeyId,omitempty"`
	SecretAccessKey string `json:"secretAccessKey,omitempty"`
	SessionToken    string `json:"sessionToken,omitempty"`
	// Token is a bearer token for Azure and GCP.
	Token      string     `json:"token,omitempty"`
	Expiration *time.Time `json:"expiration,omitempty"`
}

// Expired reports whether the credentials are unusable within skew.
func (c Credentials) Expired(now time.Time, skew time.Duration) bool {
	return c.Expiration != nil && !now.Add(skew).Before(*c.Expiration)
}

// Settings are user preferences that live alongside the workspace.
type Settings struct {
	// Theme is "system", "light", or "dark".
	Theme string `json:"theme"`
	// DefaultRegion pre-fills region fields for new AWS sessions.
	DefaultRegion string `json:"defaultRegion"`
	// AssumeRoleMinutes is the requested duration for STS AssumeRole calls.
	AssumeRoleMinutes int `json:"assumeRoleMinutes"`
	// HideOnClose keeps the desktop app running in the tray when its window closes.
	HideOnClose bool `json:"hideOnClose"`
	// HideDock takes the desktop app out of the macOS Dock; the tray icon
	// stays. Stored inverted so the default (zero value) shows the icon.
	HideDock bool `json:"hideDock,omitempty"`
	// LoginItem opens the desktop app when the user signs in to the computer.
	LoginItem bool `json:"loginItem,omitempty"`
	// DockBadgeOff keeps the count of expiring sessions off the Dock icon (the
	// taskbar button on Windows). Stored inverted so the default shows it.
	DockBadgeOff bool `json:"dockBadgeOff,omitempty"`
	// NotifyOff silences the desktop notifications that warn before a session
	// expires. Stored inverted so the default (zero value) keeps them on.
	NotifyOff bool `json:"notifyOff,omitempty"`
	// NotifyLeadMinutes is how long before a session expires the warning
	// shows. Zero means the default.
	NotifyLeadMinutes int `json:"notifyLeadMinutes,omitempty"`
	// VerboseLogging turns on diagnostic output, the same as ROLLE_DEBUG=1.
	VerboseLogging bool `json:"verboseLogging"`
	// AutoUpdateOff disables background update checks. Stored inverted so
	// the default (zero value) keeps updates on.
	AutoUpdateOff bool `json:"autoUpdateOff"`
	// Terminal picks the terminal app for "Open terminal". Empty means auto.
	Terminal string `json:"terminal,omitempty"`
	// ProxyURL routes every request through one proxy. Empty follows the
	// HTTPS_PROXY environment.
	ProxyURL string `json:"proxyUrl,omitempty"`
	// CABundle is a PEM file of extra roots, added to the OS trust store.
	CABundle string `json:"caBundle,omitempty"`
	// UpdateChannel is "beta" to install pre-releases. Empty means stable.
	UpdateChannel string `json:"updateChannel,omitempty"`
	// HiddenSections names the sidebar sections the window leaves out:
	// aws-sso, aws-iam, azure, gcp. Their sessions still show under All.
	HiddenSections []string `json:"hiddenSections,omitempty"`
	// Compact draws each session on one line with less padding.
	Compact bool `json:"compact,omitempty"`
	// FlatList puts every AWS Identity Center role on its own row instead of
	// under an account row.
	FlatList bool `json:"flatList,omitempty"`
}

// SidebarSections are the sidebar sections a user can hide.
var SidebarSections = []string{"aws-sso", "aws-iam", "azure", "gcp"}

// DefaultNotifyLead is the warning lead time when NotifyLeadMinutes is zero.
// Renewal runs inside the five-minute cache skew, so a session that is still
// this close to expiry is not going to renew.
const DefaultNotifyLead = 2 * time.Minute

// NotifyLead returns the warning lead time as a duration.
func (s Settings) NotifyLead() time.Duration {
	if s.NotifyLeadMinutes <= 0 {
		return DefaultNotifyLead
	}
	return time.Duration(s.NotifyLeadMinutes) * time.Minute
}

// DefaultSettings are used until the user changes something.
func DefaultSettings() Settings {
	return Settings{Theme: "system", DefaultRegion: "us-east-1", AssumeRoleMinutes: 60, HideOnClose: true}
}

// Normalize fills blanks with defaults and clamps out-of-range values.
func (s Settings) Normalize() Settings {
	d := DefaultSettings()
	if s.Theme != "light" && s.Theme != "dark" {
		s.Theme = d.Theme
	}
	if s.DefaultRegion == "" {
		s.DefaultRegion = d.DefaultRegion
	}
	if s.AssumeRoleMinutes < 15 {
		s.AssumeRoleMinutes = d.AssumeRoleMinutes
	}
	if s.AssumeRoleMinutes > 12*60 {
		s.AssumeRoleMinutes = 12 * 60
	}
	if s.NotifyLeadMinutes < 0 || s.NotifyLeadMinutes > 60 {
		s.NotifyLeadMinutes = 0
	}
	var hidden []string
	for _, h := range s.HiddenSections {
		if slices.Contains(SidebarSections, h) && !slices.Contains(hidden, h) {
			hidden = append(hidden, h)
		}
	}
	s.HiddenSections = hidden
	s.ProxyURL = strings.TrimSpace(s.ProxyURL)
	s.CABundle = strings.TrimSpace(s.CABundle)
	if s.UpdateChannel != "beta" {
		s.UpdateChannel = ""
	}
	return s
}

// RedactProxyURL replaces the user info of a proxy URL with <redacted>. It
// works with and without a scheme. url.Parse finds no user info when the
// scheme is missing, thus this function does not use it.
func RedactProxyURL(u string) string {
	at := strings.LastIndex(u, "@")
	if at < 0 {
		return u
	}
	start := 0
	if i := strings.Index(u, "://"); i >= 0 && i < at {
		start = i + len("://")
	}
	return u[:start] + "<redacted>" + u[at:]
}

// Tag is a user-defined group of sessions shown in the sidebar.
type Tag struct {
	Name string `json:"name"`
	// Color is a #rrggbb value. Empty means the default.
	Color string `json:"color,omitempty"`
	// Icon is a Lucide icon name, such as "shield". Empty means the tag icon.
	Icon string `json:"icon,omitempty"`
}

// Workspace is everything rolle persists, except secrets.
type Workspace struct {
	Version      int           `json:"version"`
	Integrations []Integration `json:"integrations"`
	Sessions     []Session     `json:"sessions"`
	// Tags are user-defined groups, in sidebar order. Sessions refer to
	// them by name.
	Tags []Tag `json:"tags,omitempty"`
	// Aliases rename Identity Center accounts and permission sets in every
	// session name. They apply across every portal.
	Aliases *Aliases `json:"aliases,omitempty"`
	// Registries maps the host of a container registry to the ID of the
	// session that Docker signs in with.
	Registries map[string]string `json:"registries,omitempty"`
	// Onboarded is set once the desktop walkthrough completes.
	Onboarded bool `json:"onboarded"`
	// Settings holds user preferences. Nil means defaults.
	Settings *Settings `json:"settings,omitempty"`
	// Managed records what the organization's configuration profile last
	// applied. A user's change to a managed default then survives until the
	// profile sets another value.
	Managed *Managed `json:"managed,omitempty"`
	// UpdateSeen maps an update feed, "stable" or "beta", to the highest
	// manifest version that the desktop updater verified on it. The updater
	// refuses a later manifest with a lower version.
	UpdateSeen map[string]string `json:"updateSeen,omitempty"`
	// ShadowedProfiles maps an AWS profile name to the file whose static
	// keys tools read instead of it. The desktop app fills it when it hands
	// the workspace to the window; Save leaves it out.
	ShadowedProfiles map[string]string `json:"shadowedProfiles,omitempty"`
	// ManagedIntegrations lists the IDs of the integrations that the
	// organization's configuration profile adds. The desktop app fills it
	// when it hands the workspace to the window; Save leaves it out.
	ManagedIntegrations []string `json:"managedIntegrations,omitempty"`
}

// Managed is the record of what a configuration profile applied.
type Managed struct {
	// Settings maps the JSON name of a Settings field to the value that
	// rolle applied, as JSON.
	Settings map[string]json.RawMessage `json:"settings,omitempty"`
	// Integrations maps the key of a portal or tenant to the profile entry
	// that rolle applied, as JSON.
	Integrations map[string]json.RawMessage `json:"integrations,omitempty"`
}

// Aliases are the display names for Identity Center accounts, by account
// ID, and permission sets, by name. An alias is unique among its kind.
type Aliases struct {
	Accounts map[string]string `json:"accounts,omitempty"`
	Roles    map[string]string `json:"roles,omitempty"`
}

// EffectiveSettings returns the stored settings with defaults applied.
func (w *Workspace) EffectiveSettings() Settings {
	if w.Settings == nil {
		return DefaultSettings()
	}
	return w.Settings.Normalize()
}

// WorkspaceVersion is the current on-disk schema version.
const WorkspaceVersion = 1

// ErrNotFound is returned when an ID does not match.
var ErrNotFound = errors.New("not found")

// Session returns the session with id.
func (w *Workspace) Session(id string) (*Session, error) {
	for i := range w.Sessions {
		if w.Sessions[i].ID == id {
			return &w.Sessions[i], nil
		}
	}
	return nil, ErrNotFound
}

// Integration returns the integration with id.
func (w *Workspace) Integration(id string) (*Integration, error) {
	for i := range w.Integrations {
		if w.Integrations[i].ID == id {
			return &w.Integrations[i], nil
		}
	}
	return nil, ErrNotFound
}

// RemoveSession deletes the session with id.
func (w *Workspace) RemoveSession(id string) error {
	for i := range w.Sessions {
		if w.Sessions[i].ID == id {
			w.Sessions = append(w.Sessions[:i], w.Sessions[i+1:]...)
			return nil
		}
	}
	return ErrNotFound
}

// RemoveIntegration deletes the integration with id and every session that uses it.
func (w *Workspace) RemoveIntegration(id string) error {
	found := false
	for i := range w.Integrations {
		if w.Integrations[i].ID == id {
			w.Integrations = append(w.Integrations[:i], w.Integrations[i+1:]...)
			found = true
			break
		}
	}
	if !found {
		return ErrNotFound
	}
	kept := w.Sessions[:0]
	for _, s := range w.Sessions {
		if s.IntegrationID != id {
			kept = append(kept, s)
		}
	}
	w.Sessions = kept
	return nil
}
