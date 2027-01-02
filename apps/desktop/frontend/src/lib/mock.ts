// Browser-only mock of the Go service so developers run the UI with
// `aube run dev` outside Wails. Never bundled into the desktop app path.
import {
  Status,
  type Credentials,
  type Integration,
  type Session,
  type Workspace as CoreWorkspace,
  type Tag,
} from "../../bindings/github.com/nateships/rolle/internal/core";
import type { ClusterLink } from "../../bindings/github.com/nateships/rolle/internal/app";
type Workspace = Omit<CoreWorkspace, "sessions" | "integrations"> & {
  sessions: Session[];
  integrations: Integration[];
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const id = () => Math.random().toString(36).slice(2, 10);
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

// ?keys=1 adds static keys in ~/.aws/credentials to the demo: a shadowed
// profile on the personal user and two profiles for the cleanup card.
const demoKeys = new URLSearchParams(location.search).get("keys") === "1";
// ?org=1 previews integrations that the organization's profile adds.
const demoOrg = new URLSearchParams(location.search).get("org") === "1";

const state: Workspace = {
  version: 1,
  onboarded: new URLSearchParams(location.search).get("view") === "dashboard",
  shadowedProfiles: demoKeys ? { personal: "~/.aws/credentials" } : undefined,
  managedIntegrations: demoOrg ? ["acme", "contoso"] : undefined,
  integrations: [],
  sessions: [],
  tags: [],
  settings: {
    theme: new URLSearchParams(location.search).get("theme") ?? "system",
    defaultRegion: "us-east-1",
    assumeRoleMinutes: 60,
    hideOnClose: true,
    hideDock: false,
    loginItem: false,
    dockBadgeOff: false,
    notifyOff: false,
    notifyLeadMinutes: 0,
    hiddenSections: [],
    verboseLogging: false,
    autoUpdateOff: false,
    updateChannel: "",
  },
} as unknown as Workspace;

function seed() {
  const sso: Integration = {
    id: "acme",
    alias: "acme",
    cloud: "aws",
    awsSso: {
      startUrl: "https://acme.awsapps.com/start",
      region: "us-east-1",
      tokenExpires: new Date(Date.now() + 6e6).toISOString(),
    },
  } as Integration;
  const az: Integration = {
    id: "contoso",
    alias: "contoso",
    cloud: "azure",
    azure: { tenantId: "t-1", account: "nate@contoso.com" },
  } as Integration;
  const gcp: Integration = {
    id: "gcp",
    alias: "gcp",
    cloud: "gcp",
    gcp: { account: "nate@example.com" },
  } as Integration;
  const out: Integration = {
    id: "acme-eu",
    alias: "acme-eu",
    cloud: "aws",
    awsSso: { startUrl: "https://acme-eu.awsapps.com/start", region: "eu-west-1", tokenExpires: null },
  } as Integration;
  state.integrations = [sso, az, gcp, out];
  const s = (o: Record<string, unknown>): Session => ({ id: id(), status: "inactive", ...o }) as unknown as Session;
  state.sessions = [
    s({
      name: "Acme Prod/AdministratorAccess",
      kind: "aws-sso-role",
      region: "us-east-1",
      integrationId: "acme",
      aws: { accountId: "123456789012", roleName: "AdministratorAccess" },
      status: "active",
      favorite: true,
      expires: new Date(Date.now() + 47 * 60e3).toISOString(),
    }),
    s({
      name: "Acme Prod/ReadOnlyAccess",
      kind: "aws-sso-role",
      region: "us-east-1",
      integrationId: "acme",
      aws: { accountId: "123456789012", roleName: "ReadOnlyAccess" },
    }),
    s({
      name: "Acme Dev/PowerUser",
      kind: "aws-sso-role",
      region: "us-east-1",
      integrationId: "acme",
      aws: { accountId: "210987654321", roleName: "PowerUserAccess" },
    }),
    s({
      name: "prod-admin",
      kind: "aws-assume-role",
      region: "eu-west-1",
      aws: { roleArn: "arn:aws:iam::123456789012:role/Admin", sourceSessionId: "x" },
    }),
    s({
      name: "personal",
      kind: "aws-iam-user",
      region: "us-west-2",
      aws: { mfaDevice: "arn:aws:iam::1:mfa/me", profile: "personal" },
    }),
    s({
      name: "Contoso Production",
      kind: "azure",
      integrationId: "contoso",
      azure: { subscriptionId: "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b", tenantId: "t-1" },
      status: "active",
      expires: new Date(Date.now() + 3.2e6).toISOString(),
    }),
    s({ name: "data-platform", kind: "gcp", integrationId: "gcp", gcp: { projectId: "data-platform-4821" } }),
    s({
      name: "deployer",
      kind: "gcp",
      integrationId: "gcp",
      favorite: true,
      tags: ["Production"],
      gcp: { projectId: "data-platform-4821", serviceAccount: "deployer@data-platform-4821.iam.gserviceaccount.com" },
    }),
  ];
  state.tags = [
    { name: "Production", color: "#e5484d", icon: "shield" },
    { name: "Sandbox", color: "#00ce78", icon: "flask" },
  ] as Tag[];
}
if (state.onboarded) seed();
// The profile adds its integrations before the first launch, signed out.
else if (demoOrg)
  state.integrations = [
    {
      id: "acme",
      alias: "acme",
      cloud: "aws",
      awsSso: { startUrl: "https://acme.awsapps.com/start", region: "us-east-1" },
    },
    { id: "contoso", alias: "contoso", cloud: "azure", azure: { tenantId: "t-1" } },
  ] as Integration[];

// ?gcp=missing simulates a machine without gcloud credentials.
let gcpReady = new URLSearchParams(location.search).get("gcp") !== "missing";
// ?gcloud=none simulates a machine without the gcloud CLI.
const gcloudFound = new URLSearchParams(location.search).get("gcloud") !== "none";

const creds: Credentials = {
  accessKeyId: "ASIAMOCK",
  secretAccessKey: "mock",
  sessionToken: "mock",
  expiration: new Date(Date.now() + 3.6e6).toISOString(),
} as Credentials;

let cliInstalled = new URLSearchParams(location.search).get("cli") === "installed";
// The agent skill. ?agents=none previews a computer without agents, and
// ?agents=other a Claude Code skill that rolle leaves alone.
const agentsMode = new URLSearchParams(location.search).get("agents");
const agentFolders = [
  {
    id: "claude",
    agents: ["Claude Code"],
    found: agentsMode === "none" ? [] : ["Claude Code"],
    path: "~/.claude/skills/rolle/SKILL.md",
    state: agentsMode === "other" ? "other" : "",
  },
  {
    id: "agents",
    agents: ["Codex", "Cursor", "Gemini CLI", "GitHub Copilot", "OpenCode"],
    found: agentsMode === "none" ? [] : ["Codex", "Cursor"],
    path: "~/.agents/skills/rolle/SKILL.md",
    state: "",
  },
];

// Clusters and registries. ?tools=none previews an account without clusters,
// ?tools=denied a role that cannot list them, and ?tools=slow the loading state.
const toolsMode = new URLSearchParams(location.search).get("tools");
const mockClusters: Record<string, ClusterLink[]> = {
  aws: [
    { name: "web-prod", location: "us-east-1", endpoint: "https://web-prod", context: "web-prod", current: true },
    { name: "batch-jobs", location: "us-east-1", endpoint: "https://batch-jobs" },
  ],
  azure: [{ name: "contoso-web", location: "westeurope", endpoint: "https://contoso-web" }],
  gcp: [{ name: "data-jobs", location: "us-central1", endpoint: "https://data-jobs" }],
};
const registries: Record<string, string> = {};
const allClusters = () => Object.values(mockClusters).flat();
const sessionCloud = (ref: string) => {
  const kind = state.sessions.find((s) => s.id === ref)?.kind ?? "";
  return kind === "azure" || kind === "gcp" ? kind : "aws";
};
async function toolsWait(action: string) {
  await wait(toolsMode === "slow" ? 1e6 : 500);
  if (toolsMode === "denied") {
    throw new Error(
      `operation error: ${action}, https response error StatusCode: 403, AccessDeniedException: User is not authorized to perform: ${action}`,
    );
  }
}

export const mockApi = {
  SessionClusters: async (ref: string, region: string) => {
    await toolsWait("eks:ListClusters");
    const cloud = sessionCloud(ref);
    if (toolsMode === "none" || (cloud === "aws" && region !== "us-east-1")) return [];
    return structuredClone(mockClusters[cloud]);
  },
  AddCluster: async (_ref: string, _region: string, endpoint: string) => {
    await wait(300);
    const c = allClusters().find((x) => x.endpoint === endpoint)!;
    c.context = c.name;
    return c.name;
  },
  RemoveCluster: async (context: string) => {
    await wait(300);
    for (const c of allClusters()) if (c.context === context) Object.assign(c, { context: "", current: false });
  },
  UseCluster: async (context: string) => {
    for (const c of allClusters()) c.current = c.context === context;
  },
  SessionRegistry: async (ref: string, region: string) => {
    await toolsWait("ecr:GetAuthorizationToken");
    const account = state.sessions.find((s) => s.id === ref)?.aws?.accountId ?? "123456789012";
    return `${account}.dkr.ecr.${region}.amazonaws.com`;
  },
  Registries: async () =>
    Object.entries(registries).map(([host, sessionId]) => ({
      host,
      sessionId,
      session: state.sessions.find((s) => s.id === sessionId)?.name ?? "",
      ready: true,
    })),
  AddRegistry: async (ref: string, host: string) => {
    await wait(300);
    registries[host] = ref;
  },
  RemoveRegistry: async (host: string) => {
    await wait(300);
    delete registries[host];
  },
  Workspace: async () => structuredClone(state),
  CompleteOnboarding: async () => {
    state.onboarded = true;
    if (state.sessions.length === 0) seed();
    emit();
  },
  AddAWSSSO: async (alias: string, startUrl: string, region: string) => {
    const i = { id: id(), alias, cloud: "aws", awsSso: { startUrl, region } } as Integration;
    state.integrations.push(i);
    emit();
    return i;
  },
  CancelSSOLogin: async () => {},
  Relaunch: async () => {},
  DemoMode: async () => false,
  StartSSOLogin: async () => {
    await wait(600);
    return { verificationUri: "https://oidc.us-east-1.amazonaws.com/authorize?client_id=mock", userCode: "" };
  },
  WaitSSOLogin: async (ref: string) => {
    await wait(2500);
    const i = state.integrations.find((x) => x.id === ref)!;
    i.awsSso!.tokenExpires = new Date(Date.now() + 8 * 3.6e6).toISOString();
    const added = ["Acme Prod/AdministratorAccess", "Acme Dev/PowerUser", "Acme Sandbox/ReadOnly"].map(
      (name) =>
        ({
          id: id(),
          name,
          kind: "aws-sso-role",
          region: "us-east-1",
          integrationId: ref,
          status: "inactive",
          aws: { accountId: "123456789012", roleName: name.split("/")[1] },
        }) as Session,
    );
    state.sessions.push(...added);
    emit();
    return added;
  },
  SSOLogout: async (ref: string) => {
    const i = state.integrations.find((x) => x.id === ref);
    if (i?.awsSso) i.awsSso.tokenExpires = null;
    emit();
  },
  SyncSSO: async () => {
    await wait(500);
    return [];
  },
  RemoveIntegration: async (ref: string) => {
    state.integrations = state.integrations.filter((i) => i.id !== ref);
    state.sessions = state.sessions.filter((s) => s.integrationId !== ref);
    emit();
  },
  AddAssumeRole: async (v: { name: string; roleArn: string; region: string; sourceRef: string }) => {
    const s = {
      id: id(),
      name: v.name,
      kind: "aws-assume-role",
      region: v.region,
      status: "inactive",
      aws: { roleArn: v.roleArn, sourceSessionId: v.sourceRef },
    } as Session;
    state.sessions.push(s);
    emit();
    return s;
  },
  AddIAMUser: async (v: { name: string; region: string; mfaDevice: string }) => {
    const s = {
      id: id(),
      name: v.name,
      kind: "aws-iam-user",
      region: v.region,
      status: "inactive",
      aws: { mfaDevice: v.mfaDevice },
    } as Session;
    state.sessions.push(s);
    emit();
    return s;
  },
  AddAWSLogin: async (v: { name: string; region: string }) => {
    const s = {
      id: id(),
      name: v.name,
      kind: "aws-login",
      region: v.region,
      status: "inactive",
      aws: {},
    } as Session;
    state.sessions.push(s);
    emit();
    return s;
  },
  StartSessionLogin: async () => {
    await wait(600);
    return { verificationUri: "https://us-east-1.oauth.signin.aws/v1/authorize?client_id=mock", userCode: "" };
  },
  WaitSessionLogin: async (ref: string) => {
    await wait(2500);
    const s = state.sessions.find((x) => x.id === ref)!;
    s.aws = { ...s.aws, accountId: "123456789012" };
    emit();
    return s;
  },
  CancelSessionLogin: async () => {},
  ImportIAMUser: async (profile: string) => {
    const s = {
      id: id(),
      name: profile,
      kind: "aws-iam-user",
      region: "us-west-2",
      status: "inactive",
      aws: { mfaDevice: "arn:aws:iam::1:mfa/me", profile },
    } as Session;
    state.sessions.push(s);
    emit();
    return s;
  },
  RemoveSession: async (ref: string) => {
    state.sessions = state.sessions.filter((s) => s.id !== ref);
    emit();
  },
  Start: async (ref: string) => {
    await wait(700);
    const s = state.sessions.find((x) => x.id === ref)!;
    s.status = Status.StatusActive;
    s.expires = new Date(Date.now() + 3.6e6).toISOString();
    emit();
    return creds;
  },
  Stop: async (ref: string) => {
    const s = state.sessions.find((x) => x.id === ref)!;
    s.status = Status.StatusInactive;
    s.expires = null;
    emit();
  },
  EnvText: async () => "export AWS_ACCESS_KEY_ID=ASIAMOCK\n",
  OpenConsole: async () => {},
  ExportSupportBundle: async () => {
    await wait(500);
    return "~/Downloads/rolle-support-20260911-230000.zip";
  },
  SupportURL: async () =>
    "https://github.com/nateships/rolle/issues/new?template=bug.yml&version=0.0.1-dev&platform=browser",
  OpenURL: async (u: string) => {
    window.open(u, "_blank");
  },
  AddAzure: async (alias: string, tenantId: string) => {
    const i = { id: id(), alias, cloud: "azure", azure: { tenantId } } as Integration;
    state.integrations.push(i);
    emit();
    return i;
  },
  AzureLogin: async (ref: string) => {
    await wait(2500);
    const i = state.integrations.find((x) => x.id === ref)!;
    i.azure!.account = "nate@contoso.com";
    const added = [
      {
        id: id(),
        name: "Contoso Production",
        kind: "azure",
        integrationId: ref,
        status: "inactive",
        azure: { subscriptionId: "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b", tenantId: "t-1" },
      },
    ] as Session[];
    state.sessions.push(...added);
    emit();
    return added;
  },
  AzureLogout: async (ref: string) => {
    const i = state.integrations.find((x) => x.id === ref);
    if (i?.azure) i.azure.account = "";
    emit();
  },
  SyncAzure: async () => [],
  GCPStatus: async () => {
    await wait(500);
    return {
      ready: gcpReady,
      account: gcpReady ? "nate@example.com" : "",
      loginCommand: "gcloud auth application-default login",
      gcloudFound,
      gcloudPath: gcloudFound ? "/opt/homebrew/bin/gcloud" : "",
      installUrl: "https://cloud.google.com/sdk/docs/install",
    };
  },
  GCloudLogin: async () => {
    await wait(1500);
    gcpReady = true;
  },
  AddGCP: async (alias: string) => {
    await wait(800);
    const i = { id: id(), alias, cloud: "gcp", gcp: { account: "nate@example.com" } } as Integration;
    state.integrations.push(i);
    const added = [
      {
        id: id(),
        name: "data-platform",
        kind: "gcp",
        integrationId: i.id,
        status: "inactive",
        gcp: { projectId: "data-platform-4821" },
      },
    ] as Session[];
    state.sessions.push(...added);
    emit();
    return added;
  },
  SyncGCP: async () => [],
  AddGCPImpersonation: async (v: {
    name: string;
    integrationRef: string;
    projectId: string;
    serviceAccount: string;
  }) => {
    const s = {
      id: id(),
      name: v.name,
      kind: "gcp",
      integrationId: v.integrationRef,
      status: "inactive",
      gcp: { projectId: v.projectId, serviceAccount: v.serviceAccount },
    } as Session;
    state.sessions.push(s);
    emit();
    return s;
  },
  Settings: async () => ({ ...state.settings! }),
  UpdateSettings: async (v: NonNullable<Workspace["settings"]>) => {
    state.settings = { ...v };
    emit();
    return { ...v };
  },
  Info: async () => ({
    version: "0.0.1-dev",
    workspacePath: "~/.config/rolle/workspace.json",
    cacheDir: "~/.cache/rolle/credentials",
    awsConfigPath: "~/.aws/config",
  }),
  ReplayOnboarding: async () => {
    state.onboarded = false;
    emit();
  },
  Reset: async () => {
    state.onboarded = false;
    state.integrations = [];
    state.sessions = [];
    emit();
  },
  Discover: async () => {
    await wait(400);
    const q = new URLSearchParams(location.search);
    if (q.get("found") === "none") return { awsPortals: [], azureTenants: [], iamUsers: [], gcp: null };
    return {
      awsPortals: [
        {
          alias: "Engineering",
          startUrl: "https://engineering.awsapps.com/start",
          region: "us-east-1",
          profiles: ["AWS_Dev", "AWS_Prod"],
          hasToken: true,
          source: "aws-cli",
        },
        {
          alias: "globex",
          startUrl: "https://globex.awsapps.com/start",
          region: "us-west-2",
          profiles: ["globex-prod"],
          hasToken: false,
          source: "granted",
        },
      ],
      azureTenants: [{ tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47", account: "nate@contoso.com", source: "az" }],
      iamUsers: [
        {
          profile: "personal-keys",
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          region: "us-west-2",
          mfaDevice: "arn:aws:iam::1:mfa/me",
          imported: false,
        },
      ],
      gcp: { account: "nate@example.com" },
      leapp: { iamUsers: [{ name: "personal-old" }], chainedRoles: [{ name: "prod-admin-old" }], ssoRoles: 28 },
    };
  },
  ImportLeappSessions: async () => {
    await wait(700);
    const added = ["personal-old", "prod-admin-old"].map(
      (name) =>
        ({
          id: id(),
          name,
          kind: name.startsWith("personal") ? "aws-iam-user" : "aws-assume-role",
          region: "us-east-1",
          status: "inactive",
          aws: {},
        }) as unknown as Session,
    );
    state.sessions.push(...added);
    emit();
    return { sessions: added, skipped: [] };
  },
  ImportAWSSSO: async (alias: string, startUrl: string, region: string) => {
    await wait(900);
    const i = {
      id: id(),
      alias,
      cloud: "aws",
      awsSso: { startUrl, region, tokenExpires: new Date(Date.now() + 8 * 3.6e6).toISOString() },
    } as Integration;
    state.integrations.push(i);
    const loggedIn = startUrl.includes("engineering");
    const sessions = loggedIn
      ? ["Engineering Prod/AdministratorAccess", "Engineering Dev/PowerUserAccess"].map(
          (name) =>
            ({
              id: id(),
              name,
              kind: "aws-sso-role",
              region,
              integrationId: i.id,
              status: "inactive",
              aws: { accountId: "123456789012", roleName: name.split("/")[1] },
            }) as unknown as Session,
        )
      : [];
    state.sessions.push(...sessions);
    emit();
    return { integration: i, loggedIn, sessions };
  },
  SetFavorite: async (ref: string, fav: boolean) => {
    const x = state.sessions.find((s) => s.id === ref);
    if (x) (x as unknown as { favorite: boolean }).favorite = fav;
    emit();
  },
  AddTag: async (tag: Tag) => {
    state.tags = [...(state.tags ?? []), { ...tag, name: tag.name.trim() } as Tag];
    emit();
  },
  UpdateTag: async (name: string, tag: Tag) => {
    state.tags = (state.tags ?? []).map((t) => (t.name === name ? tag : t));
    for (const x of state.sessions) x.tags = (x.tags ?? []).map((t) => (t === name ? tag.name : t));
    emit();
  },
  RemoveTag: async (name: string) => {
    state.tags = (state.tags ?? []).filter((t) => t.name !== name);
    for (const x of state.sessions) x.tags = (x.tags ?? []).filter((t) => t !== name);
    emit();
  },
  MoveTag: async (name: string, index: number) => {
    const tags = state.tags ?? [];
    const tag = tags.find((t) => t.name === name);
    if (!tag) return;
    const rest = tags.filter((t) => t.name !== name);
    rest.splice(Math.max(0, Math.min(index, rest.length)), 0, tag);
    state.tags = rest;
    emit();
  },
  SetSessionTag: async (ref: string, tag: string, on: boolean) => {
    const x = state.sessions.find((s) => s.id === ref);
    if (!x) return;
    const has = (x.tags ?? []).includes(tag);
    if (on && !has) x.tags = [...(x.tags ?? []), tag];
    if (!on && has) x.tags = (x.tags ?? []).filter((t) => t !== tag);
    emit();
  },
  SetHidden: async (ref: string, hidden: boolean) => {
    const x = state.sessions.find((s) => s.id === ref);
    if (x) Object.assign(x, { hidden, favorite: hidden ? false : x.favorite });
    emit();
  },
  UnhideAll: async () => {
    for (const x of state.sessions) Object.assign(x, { hidden: false });
    emit();
  },
  SetAccountHidden: async (integrationId: string, accountId: string, hidden: boolean) => {
    for (const x of state.sessions) {
      if (x.integrationId === integrationId && x.aws?.accountId === accountId) {
        Object.assign(x, { hidden, favorite: hidden ? false : x.favorite });
      }
    }
    emit();
  },
  SetRegion: async (ref: string, region: string) => {
    const x = state.sessions.find((s) => s.id === ref);
    if (x) x.region = region;
    emit();
  },
  SetProfile: async (ref: string, profile: string) => {
    const x = state.sessions.find((s) => s.id === ref);
    if (x && x.aws) (x.aws as unknown as { profile?: string }).profile = profile || undefined;
    emit();
  },
  RenameSession: async (ref: string, name: string) => {
    const x = state.sessions.find((s) => s.id === ref);
    if (x) x.name = name;
    emit();
  },
  ProfileShadow: async () => "",
  StaticProfiles: async () => ({
    path: "~/.aws/credentials",
    profiles: demoKeys
      ? [
          {
            name: "personal",
            keys: [
              { name: "aws_access_key_id", preview: "AKIA…" },
              { name: "aws_secret_access_key", preview: "…" },
            ],
            imported: true,
          },
          {
            name: "legacy-ci",
            keys: [
              { name: "aws_access_key_id", preview: "AKIA…" },
              { name: "aws_secret_access_key", preview: "…" },
            ],
            imported: false,
          },
        ]
      : [],
  }),
  RemoveStaticProfile: async () => {},
  ForeignProfile: async () => ({ path: "~/.aws/config", keys: [] }),
  RemoveForeignKeys: async () => {},
  SetAlias: async (_kind: string, key: string, alias: string) => {
    // The mock keeps no original names, so an empty alias changes nothing.
    if (!alias) return;
    for (const s of state.sessions) {
      if (s.aws?.roleName === key && s.kind === "aws-sso-role") s.name = `${s.name.split("/")[0]}/${alias}`;
    }
    emit();
  },
  RenameIntegration: async (ref: string, alias: string) => {
    const x = state.integrations.find((i) => i.id === ref);
    if (x) x.alias = alias;
    emit();
  },
  SetStartURL: async (ref: string, startUrl: string) => {
    const x = state.integrations.find((i) => i.id === ref);
    if (x?.awsSso && x.awsSso.startUrl !== startUrl) x.awsSso = { ...x.awsSso, startUrl, tokenExpires: null };
    emit();
  },
  CheckForUpdates: async () => {
    await wait(800);
    if (await mockApi.UpdatesManaged()) {
      return { enabled: false, currentVersion: "0.0.1-dev", available: false, state: "managed" };
    }
    const avail = new URLSearchParams(location.search).get("update") === "1";
    return {
      enabled: true,
      currentVersion: "0.0.1-dev",
      available: avail,
      version: avail ? "0.2.0" : undefined,
      notes: "",
      state: avail ? "available" : "up-to-date",
    };
  },
  // The rolle command inside the app. ?cli=installed previews the linked state.
  CLIStatus: async () => ({
    installed: cliInstalled,
    path: cliInstalled ? "/usr/local/bin/rolle" : "",
    target: "/Applications/rolle.app/Contents/Helpers/rolle",
    reason: "",
    note: "",
  }),
  InstallCLI: async () => {
    await wait(600);
    cliInstalled = true;
    return mockApi.CLIStatus();
  },
  UninstallCLI: async () => {
    await wait(300);
    cliInstalled = false;
  },
  AgentSkills: async () => agentFolders.map((f) => ({ ...f })),
  InstallAgentSkills: async (ids: string[]) => {
    await wait(300);
    for (const f of agentFolders) if (ids.includes(f.id)) f.state = "installed";
  },
  RemoveAgentSkill: async (ref: string) => {
    await wait(300);
    for (const f of agentFolders) if (f.id === ref) f.state = "";
  },
  PendingUpdate: async () => {
    const avail = new URLSearchParams(location.search).get("update") === "1";
    return avail ? mockApi.CheckForUpdates() : null;
  },
  // ?ownership=on or ?ownership=off previews an update that needs the macOS
  // administrator prompt, with the option on or off by default.
  UpdateOwnership: async () => {
    const mode = new URLSearchParams(location.search).get("ownership");
    return { available: mode !== null, default: mode === "on" };
  },
  InstallUpdate: async (_takeOwnership: boolean) => {
    await wait(1200);
  },
  // ?managed=1 previews a Mac where a configuration profile turns updates off.
  UpdatesManaged: async () => new URLSearchParams(location.search).get("managed") === "1",
  // ?locked=proxyUrl,terminal previews settings that a configuration profile locks.
  LockedSettings: async () => (new URLSearchParams(location.search).get("locked") ?? "").split(",").filter(Boolean),
  // ?preset=defaultRegion,terminal previews settings that a configuration profile sets without locking.
  ManagedSettings: async () =>
    ["locked", "preset"].flatMap((k) => (new URLSearchParams(location.search).get(k) ?? "").split(",").filter(Boolean)),
  OpenTerminal: async () => {
    await wait(300);
  },
  DevMode: async () => true,
  onChange: (cb: () => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};
