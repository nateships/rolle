import { useEffect, useState } from "react";
import {
  Building2,
  Check,
  Copy,
  Download,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StaticKeysCard } from "@/components/StaticKeys";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { RegionSelect } from "@/components/RegionSelect";
import { AgentSetup } from "@/components/AgentSetup";
import { CommandLineInstall } from "@/components/CommandLine";
import { useInstallUpdate, WhatsNewLink } from "@/components/InstallUpdate";
import { api, errorMessage, type AppInfo, type Settings, type UpdateInfo } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { applyTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** Fields of `cur` that differ from `base`: the edits the user makes while a save runs. */
function diff(cur: Settings, base: Settings): Partial<Settings> {
  const out: Partial<Settings> = {};
  for (const k of Object.keys(cur) as (keyof Settings)[]) {
    if (cur[k] !== base[k]) (out as Record<string, unknown>)[k] = cur[k];
  }
  return out;
}

const IS_MAC = /Macintosh/.test(navigator.userAgent);
const IS_WIN = /Windows/.test(navigator.userAgent);
const TERMINALS: { value: string; label: string }[] = IS_MAC
  ? [
      { value: "auto", label: "System default" },
      { value: "cmux", label: "cmux" },
      { value: "ghostty", label: "Ghostty" },
      { value: "iterm", label: "iTerm2" },
      { value: "warp", label: "Warp" },
      { value: "terminal", label: "Terminal" },
    ]
  : IS_WIN
    ? [
        { value: "auto", label: "Windows Terminal if installed" },
        { value: "powershell", label: "PowerShell window" },
      ]
    : [{ value: "auto", label: "$TERMINAL or the system default" }];

// The sidebar sections a user can hide; the keys match core.SidebarSections.
const SIDEBAR_SECTIONS: [string, string][] = [
  ["aws-sso", "AWS Identity Center"],
  ["aws-iam", "AWS IAM"],
  ["azure", "Azure tenants"],
  ["gcp", "Google Cloud"],
];

const DURATIONS = [60, 120, 240, 480, 720];

// The hint of a control whose setting a configuration profile locks.
const MANAGED_HINT = "Your organization manages this setting.";
const LOCKED_MARK = "Locked by your organization";
const PRESET_MARK = "Set by your organization. You can change it.";

/** `tab` picks the tab that shows first. The URL's `?tab=` does the same in a browser. */
export function SettingsDialog({ open, tab, onClose }: { open: boolean; tab?: string; onClose: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [saving, setSaving] = useState(false);
  // Shows "Saved" for a moment after each successful write.
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const id = setTimeout(() => setJustSaved(false), 1500);
    return () => clearTimeout(id);
  }, [justSaved]);
  // The agent dialog can install the command too, so its row reads the status again.
  const [cliCheck, setCliCheck] = useState(0);
  const [confirmReset, setConfirmReset] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const { installing, install, ownershipDialog } = useInstallUpdate(updateInfo?.version);
  // True when a configuration profile turns updates off.
  const [managed, setManaged] = useState(false);
  // The settings that a configuration profile locks, by JSON name.
  const [locked, setLocked] = useState<string[]>([]);
  const isLocked = (key: string) => locked.includes(key);
  const hintFor = (key: string, hint: string) => (isLocked(key) ? MANAGED_HINT : hint);
  // The settings that a configuration profile sets, locked or not, by JSON name.
  const [preset, setPreset] = useState<string[]>([]);
  const orgFor = (key: string) => (isLocked(key) ? LOCKED_MARK : preset.includes(key) ? PRESET_MARK : undefined);

  const checkUpdates = async () => {
    setChecking(true);
    try {
      const update = await api.CheckForUpdates();
      setUpdateInfo(update);
      setCheckFailed(false);
      if (update.state === "package-manager") toast.info("Update rolle with your package manager");
      else if (update.state === "managed") toast.info("Your organization manages rolle updates");
      else if (!update.enabled) toast.info("Updates are disabled in development builds");
      else if (update.available) toast.success(`rolle ${update.version} is available`);
      else toast.success("You're on the latest version");
    } catch (e) {
      setUpdateInfo(null);
      setCheckFailed(true);
      toast.error(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  // Settings and app info load on mount and again on every open, so the first
  // open already has content and keeps its size.
  useEffect(() => {
    if (!open) setConfirmReset(false);
    api
      .Settings()
      .then(setSettings)
      .catch((e) => toast.error(errorMessage(e)));
    api
      .Info()
      .then(setInfo)
      .catch(() => setInfo(null));
    api
      .UpdatesManaged()
      .then(setManaged)
      .catch(() => setManaged(false));
    api
      .LockedSettings()
      .then((l) => setLocked(l ?? []))
      .catch(() => setLocked([]));
    api
      .ManagedSettings()
      .then((p) => setPreset(p ?? []))
      .catch(() => setPreset([]));
  }, [open]);

  const update = async (patch: Partial<Settings>) => {
    if (!settings) return;
    const prev = settings;
    const next = { ...settings, ...patch };
    setSettings(next);
    if (patch.theme) applyTheme(patch.theme as Theme);
    setSaving(true);
    try {
      const saved = await api.UpdateSettings(next);
      // Merge: a toggle that raced this call keeps its own value.
      setSettings((cur) => ({ ...saved, ...(cur ? diff(cur, next) : {}) }));
      setJustSaved(true);
    } catch (e) {
      // The backend kept the old settings; show them again.
      setSettings(prev);
      if (patch.theme) applyTheme(prev.theme as Theme);
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const run = (label: string, fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
      toast.success(label);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Settings{" "}
            {saving ? (
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
            ) : justSaved ? (
              <span className="flex items-center gap-1 text-xs font-normal text-emerald-600 dark:text-emerald-400">
                <Check className="size-3.5" /> Saved
              </span>
            ) : null}
          </DialogTitle>
          <DialogDescription>Preferences are saved as you change them.</DialogDescription>
        </DialogHeader>
        {!settings && <div className="h-[30.5rem]" aria-busy="true" />}
        {settings && (
          <Tabs
            defaultValue={tab ?? new URLSearchParams(location.search).get("tab") ?? "general"}
            className="w-full min-w-0"
          >
            <TabsList className="grid w-full grid-cols-5">
              <TabsTrigger value="general">General</TabsTrigger>
              <TabsTrigger value="aws">AWS</TabsTrigger>
              <TabsTrigger value="appearance">Appearance</TabsTrigger>
              <TabsTrigger value="about">About</TabsTrigger>
              <TabsTrigger value="advanced">Advanced</TabsTrigger>
            </TabsList>

            <TabsContent value="general" className="mt-4 min-h-[27rem] space-y-4">
              <Row
                org={orgFor("terminal")}
                label="Terminal app"
                hint={hintFor("terminal", "Used by Open terminal on a session.")}
              >
                <Select
                  value={settings.terminal || "auto"}
                  onValueChange={(v) => update({ terminal: v })}
                  disabled={isLocked("terminal")}
                >
                  <SelectTrigger className="w-64" aria-label="Terminal app">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TERMINALS.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <Row
                label="Keep running in the tray"
                org={orgFor("hideOnClose")}
                hint={hintFor("hideOnClose", "Closing the window hides it instead of quitting.")}
              >
                <Switch
                  aria-label="Keep running in the tray"
                  checked={settings.hideOnClose}
                  disabled={isLocked("hideOnClose")}
                  onCheckedChange={(v) => update({ hideOnClose: v })}
                />
              </Row>
              <Row label="Start at login" hint="Open rolle when you sign in to this computer.">
                <Switch
                  aria-label="Start at login"
                  checked={!!settings.loginItem}
                  onCheckedChange={(v) => update({ loginItem: v })}
                />
              </Row>
              <Row
                label="Expiry notifications"
                org={orgFor("notifyOff")}
                hint={hintFor(
                  "notifyOff",
                  `Warns before a session or sign-in expires.${IS_MAC ? " Needs macOS permission (System Settings → Notifications)." : ""}`,
                )}
              >
                <Switch
                  aria-label="Expiry notifications"
                  checked={!settings.notifyOff}
                  disabled={isLocked("notifyOff")}
                  onCheckedChange={(v) => update({ notifyOff: !v })}
                />
              </Row>
              {!settings.notifyOff && (
                <Row
                  label="Warn before a session expires"
                  org={orgFor("notifyLeadMinutes")}
                  hint={hintFor("notifyLeadMinutes", "The tray flags the session for the same time.")}
                >
                  <Select
                    value={String(settings.notifyLeadMinutes || 2)}
                    onValueChange={(v) => update({ notifyLeadMinutes: Number(v) })}
                    disabled={isLocked("notifyLeadMinutes")}
                  >
                    <SelectTrigger className="w-64" aria-label="Warn before a session expires">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[2, 5, 10, 15].map((m) => (
                        <SelectItem key={m} value={String(m)}>
                          {m} minutes
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Row>
              )}
              <Row
                label="Automatic updates"
                org={managed ? LOCKED_MARK : orgFor("autoUpdateOff")}
                hint={
                  managed
                    ? "Your organization manages updates."
                    : hintFor("autoUpdateOff", "Check for new releases every few hours. Takes effect on next launch.")
                }
              >
                <Switch
                  aria-label="Automatic updates"
                  checked={!managed && !settings.autoUpdateOff}
                  disabled={managed || isLocked("autoUpdateOff")}
                  onCheckedChange={(v) => update({ autoUpdateOff: !v })}
                />
              </Row>
              <Row label="Command line" hint="The rolle command ships inside the app. Link it into /usr/local/bin.">
                <CommandLineInstall key={cliCheck} compact />
              </Row>
              <Row label="Coding agents" hint="Teach Claude Code, Codex, Cursor, and others to use rolle.">
                <AgentSetup onClose={() => setCliCheck((n) => n + 1)} />
              </Row>
            </TabsContent>

            <TabsContent value="aws" className="mt-4 min-h-[27rem] space-y-4">
              <Row
                org={orgFor("defaultRegion")}
                label="Default region"
                hint={hintFor("defaultRegion", "Pre-filled for new sessions.")}
              >
                <RegionSelect
                  value={settings.defaultRegion}
                  onChange={(v) => update({ defaultRegion: v })}
                  disabled={isLocked("defaultRegion")}
                  className="w-64 justify-between font-normal"
                />
              </Row>
              <Row
                label="Assume role duration"
                org={orgFor("assumeRoleMinutes")}
                hint={hintFor(
                  "assumeRoleMinutes",
                  "For chained assume-role sessions. Identity Center roles use their permission set's session duration.",
                )}
              >
                <Select
                  value={String(settings.assumeRoleMinutes)}
                  onValueChange={(v) => update({ assumeRoleMinutes: Number(v) })}
                  disabled={isLocked("assumeRoleMinutes")}
                >
                  <SelectTrigger className="w-64" aria-label="Assume role duration">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DURATIONS.map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {m >= 60 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <StaticKeysCard />
            </TabsContent>

            <TabsContent value="appearance" className="mt-4 min-h-[27rem] space-y-4">
              <Row label="Theme" hint="Follow the system or pick one.">
                <div className="inline-flex rounded-md border bg-muted p-0.5">
                  {(
                    [
                      ["system", Monitor, "System"],
                      ["light", Sun, "Light"],
                      ["dark", Moon, "Dark"],
                    ] as const
                  ).map(([value, Icon, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => update({ theme: value })}
                      className={cn(
                        "flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs transition-colors",
                        settings.theme === value
                          ? "bg-background text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5" /> {label}
                    </button>
                  ))}
                </div>
              </Row>
              {IS_MAC && (
                <Row label="Dock icon" hint="Show rolle in the Dock. The tray icon stays either way.">
                  <Switch
                    aria-label="Dock icon"
                    checked={!settings.hideDock}
                    onCheckedChange={(v) => update({ hideDock: !v })}
                  />
                </Row>
              )}
              {(IS_MAC || IS_WIN) && (
                <Row
                  label={IS_MAC ? "Dock badge" : "Taskbar badge"}
                  hint="The number of sessions and sign-ins about to expire, on the app icon."
                >
                  <Switch
                    aria-label={IS_MAC ? "Dock badge" : "Taskbar badge"}
                    checked={!settings.dockBadgeOff}
                    onCheckedChange={(v) => update({ dockBadgeOff: !v })}
                  />
                </Row>
              )}
              <p className="pt-2 text-xs font-medium text-muted-foreground">Session list</p>
              <Row label="Compact rows" hint="One line per session, with less padding.">
                <Switch
                  aria-label="Compact rows"
                  checked={!!settings.compact}
                  onCheckedChange={(v) => update({ compact: v })}
                />
              </Row>
              <Row
                label="Group roles by account"
                hint="AWS Identity Center roles sit under an account row. Off lists each role on its own."
              >
                <Switch
                  aria-label="Group roles by account"
                  checked={!settings.flatList}
                  onCheckedChange={(v) => update({ flatList: !v })}
                />
              </Row>
              <p className="flex items-center gap-1.5 pt-2 text-xs font-medium text-muted-foreground">
                Sidebar sections
                <OrgMark text={orgFor("hiddenSections")} />
              </p>
              {isLocked("hiddenSections") && <p className="text-[11px] text-muted-foreground">{MANAGED_HINT}</p>}
              {SIDEBAR_SECTIONS.map(([key, label]) => (
                <Row key={key} label={label}>
                  <Switch
                    aria-label={label}
                    checked={!(settings.hiddenSections ?? []).includes(key)}
                    disabled={isLocked("hiddenSections")}
                    onCheckedChange={(on) => {
                      const rest = (settings.hiddenSections ?? []).filter((k) => k !== key);
                      update({ hiddenSections: on ? rest : [...rest, key] });
                    }}
                  />
                </Row>
              ))}
            </TabsContent>

            <TabsContent value="about" className="mt-4 min-h-[27rem] space-y-5 text-xs">
              <div className="flex items-center justify-between rounded-lg border bg-card px-3 py-2">
                <div>
                  <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                    rolle {info?.version ?? "…"}
                    <OrgMark text={updateInfo?.state === "managed" ? "Managed by your organization" : undefined} />
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {checkFailed
                      ? "The last update check failed."
                      : updateInfo === null
                        ? "Updates are signed and verified before they install."
                        : updateInfo.state === "package-manager"
                          ? "Installed by a package manager. Update with your package manager."
                          : updateInfo.state === "managed"
                            ? "Your organization manages updates."
                            : !updateInfo.enabled
                              ? "Development build, updates disabled."
                              : updateInfo.available
                                ? `Version ${updateInfo.version} is ready to install.`
                                : "You're on the latest version."}
                  </p>
                </div>
                {updateInfo?.available ? (
                  <div className="flex items-center gap-1">
                    <WhatsNewLink />
                    <Button size="sm" className="gap-1.5" onClick={install} disabled={installing}>
                      {installing ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}{" "}
                      Install {updateInfo.version}
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="secondary" className="gap-1.5" onClick={checkUpdates} disabled={checking}>
                    {checking ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}{" "}
                    Check for updates
                  </Button>
                )}
              </div>
              <Row
                label="Update channel"
                org={orgFor("updateChannel")}
                hint={hintFor("updateChannel", "Beta installs pre-releases as they ship. Applies at the next check.")}
              >
                <Select
                  value={settings.updateChannel || "stable"}
                  onValueChange={(v) => update({ updateChannel: v === "beta" ? "beta" : "" })}
                  disabled={isLocked("updateChannel")}
                >
                  <SelectTrigger className="w-40" aria-label="Update channel">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="stable">Stable</SelectItem>
                    <SelectItem value="beta">Beta</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <div className="space-y-2">
                <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Files</p>
                <PathRow label="Workspace" value={info?.workspacePath ?? "…"} copy />
                <PathRow label="Credential cache" value={info?.cacheDir ?? "…"} copy />
                <PathRow label="AWS config" value={info?.awsConfigPath ?? "…"} copy />
                <p className="pt-1 text-[11px] text-muted-foreground">
                  Secrets live in the OS keychain. Short-lived credentials are cached with owner-only permissions and
                  expire on their own.
                </p>
              </div>
            </TabsContent>

            <TabsContent value="advanced" className="mt-4 min-h-[27rem] space-y-3">
              <p className="text-xs font-medium text-muted-foreground">Network</p>
              <Row
                label="HTTPS proxy"
                org={orgFor("proxyUrl")}
                hint={hintFor("proxyUrl", "Empty follows HTTPS_PROXY. Example: http://proxy.corp:3128")}
              >
                <Input
                  key={`proxy-${settings.proxyUrl ?? ""}`}
                  disabled={isLocked("proxyUrl")}
                  defaultValue={settings.proxyUrl ?? ""}
                  placeholder="http://host:port"
                  className="w-64 font-mono text-xs"
                  onBlur={(e) =>
                    e.target.value.trim() !== (settings.proxyUrl ?? "") && update({ proxyUrl: e.target.value.trim() })
                  }
                />
              </Row>
              <Row
                label="Extra CA bundle"
                org={orgFor("caBundle")}
                hint={hintFor("caBundle", "PEM file added to the OS trust store, for TLS inspection roots.")}
              >
                <Input
                  key={`ca-${settings.caBundle ?? ""}`}
                  disabled={isLocked("caBundle")}
                  defaultValue={settings.caBundle ?? ""}
                  placeholder="/path/to/corp-root.pem"
                  className="w-64 font-mono text-xs"
                  onBlur={(e) =>
                    e.target.value.trim() !== (settings.caBundle ?? "") && update({ caBundle: e.target.value.trim() })
                  }
                />
              </Row>
              <p className="pt-2 text-xs font-medium text-muted-foreground">Diagnostics</p>
              <Row label="Verbose logging" hint="Same as ROLLE_DEBUG=1. Prints diagnostics to the app log.">
                <Switch
                  aria-label="Verbose logging"
                  checked={settings.verboseLogging}
                  onCheckedChange={(v) => update({ verboseLogging: v })}
                />
              </Row>
              <p className="text-xs font-medium text-destructive">Danger zone</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  onClick={run("Onboarding will replay", () => api.ReplayOnboarding())}
                >
                  <RotateCcw className="size-3.5" /> Replay onboarding
                </Button>
                {confirmReset ? (
                  <Button
                    variant="destructive"
                    size="sm"
                    className="gap-1.5"
                    onClick={run("rolle was reset", () => api.Reset())}
                  >
                    <Check className="size-3.5" /> Yes, remove everything
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10"
                    onClick={() => setConfirmReset(true)}
                  >
                    <Trash2 className="size-3.5" /> Reset rolle
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Reset removes every session, integration, keychain secret, cached credential, and rolle-owned AWS
                profile.
              </p>
            </TabsContent>
          </Tabs>
        )}
        {ownershipDialog}
      </DialogContent>
    </Dialog>
  );
}

/** The building icon for what the organization's profile sets, with the text on hover and for screen readers. */
function OrgMark({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <span title={text} data-org className="inline-flex shrink-0">
      <Building2 aria-hidden className="size-3 text-muted-foreground/70" />
      <span className="sr-only">{text}</span>
    </span>
  );
}

function Row({
  label,
  hint,
  org,
  children,
}: {
  label: string;
  hint?: string;
  /** Marks a setting that the organization's profile sets: LOCKED_MARK or PRESET_MARK. */
  org?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <Label className="flex items-center gap-1.5 text-sm">
          {label}
          <OrgMark text={org} />
        </Label>
        {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function PathRow({ label, value, copy }: { label: string; value: string; copy?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-1 font-mono text-[11px] [scrollbar-width:thin]">
        {value}
      </code>
      {copy && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Copy ${label}`}
          onClick={() =>
            copyText(value)
              .then(() => toast.success(`${label} copied`))
              .catch((e) => toast.error(errorMessage(e)))
          }
        >
          <Copy className="size-3" />
        </Button>
      )}
    </div>
  );
}
