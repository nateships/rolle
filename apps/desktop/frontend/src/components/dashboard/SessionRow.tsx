import { useState } from "react";
import {
  Clipboard,
  ExternalLink,
  Globe,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Plug,
  Square,
  SquareTerminal,
  Star,
  TriangleAlert,
  Terminal,
  Trash2,
  Eye,
  EyeOff,
  Check,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { motion } from "motion/react";
import { TableCell } from "@/components/ui/table";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { ActionItems, type Action } from "@/components/ActionMenu";
import { RegionDialog } from "@/components/dialogs/RegionDialog";
import { CloudGlyph } from "@/components/Brand";
import { MFADialog } from "@/components/dialogs/Dialogs";
import { RenameDialog, type RenameTarget } from "@/components/dialogs/RenameDialog";
import { RemoveKeysDialog, type RemoveKeysTarget } from "@/components/dialogs/RemoveKeysDialog";
import { ConnectToolsDialog } from "@/components/dialogs/ConnectToolsDialog";
import { TakeOverProfileDialog } from "@/components/dialogs/TakeOverProfileDialog";
import { api, errorMessage, Kind, Status, type Integration, type Session, type Workspace } from "@/lib/api";
import { celebrate } from "@/lib/celebrate";
import { copyText } from "@/lib/clipboard";
import { ago, cloudOf, hasConsole, kindLabel, remaining, sessionSubtitle, useNow } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SESSION_DRAG, setSessionDragImage } from "@/lib/drag";
import { TagGlyph } from "@/lib/tags";
import { COLUMN_KEYS, type ColumnKey } from "./columns";

const isAWSKind = (k: string) => cloudOf(k) === "aws";

/** The part of an "account/role" name after the account. A renamed session shows its own name. */
const roleLabel = (name: string) => name.split("/").slice(1).join("/") || name;

/** A session row. A nested row sits under its account row and shows the role name only. */
export function SessionRow({
  session: s,
  workspace,
  nested,
  lastRole,
  narrow,
  columns = COLUMN_KEYS,
  onNeedsLogin,
  onNeedsSessionLogin,
  onTagClick,
  shadows,
}: {
  session: Session;
  workspace: Workspace;
  nested?: boolean;
  lastRole?: boolean;
  /** Collect the active shortcuts in the row menu when space is tight. */
  narrow?: boolean;
  /** The optional columns on show, in table order. Every one by default. */
  columns?: ColumnKey[];
  onNeedsLogin?: (integration: Integration, startSessionId?: string) => void;
  /** A console login session needs its browser sign-in before it starts. */
  onNeedsSessionLogin?: (session: Session) => void;
  /** The name on a tag chip was clicked. */
  onTagClick?: (tag: string) => void;
  /** Profile name to the file whose static keys shadow it. */
  shadows?: Record<string, string | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const [mfaOpen, setMfaOpen] = useState(false);
  const [editing, setEditing] = useState<RenameTarget | null>(null);
  // The static keys to remove from ~/.aws/credentials, and whether to start after.
  const [removing, setRemoving] = useState<(RemoveKeysTarget & { thenStart: boolean }) | null>(null);
  // True while the user confirms the takeover of a profile that another tool configures in ~/.aws/config.
  const [takingOver, setTakingOver] = useState(false);
  const [regionOpen, setRegionOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const profileName = isAWSKind(s.kind) ? s.aws?.profile || "default" : "";
  // Static keys under the same profile name win over this session.
  const shadowedBy = isAWSKind(s.kind) ? shadows?.[profileName] : undefined;
  const shadowNote = shadowedBy ? `A profile with this name in ${shadowedBy} wins. Click to fix.` : "";
  const tags = workspace.tags ?? [];
  // Settings → Appearance: one line per row.
  const compact = !!workspace.settings?.compact;
  const active = s.status === Status.StatusActive;
  const needsMFA = s.kind === Kind.KindAWSIAMUser && !!s.aws?.mfaDevice;
  const source = s.aws?.sourceSessionId ? workspace.sessions.find((x) => x.id === s.aws?.sourceSessionId) : undefined;
  const subtitle = !nested && !compact ? sessionSubtitle(s) + (source ? ` · via ${source.name}` : "") : "";

  // conflictToast offers the fix, which starts the session after.
  function conflictToast(description: string, fix: () => void) {
    toast.error("Local profile conflict", { description, action: { label: "Fix", onClick: fix } });
  }

  // shadowToast offers to remove the static keys that shadow the profile.
  function shadowToast(description: string) {
    conflictToast(description, () => setRemoving({ profiles: [profileName], thenStart: true }));
  }

  // startAfterFix starts the session when a fix is done, or asks for the MFA code first.
  function startAfterFix() {
    if (needsMFA) setMfaOpen(true);
    else void start();
  }

  // begin starts the session, or asks for the MFA code first. A profile that
  // static keys shadow cannot start, so the toast comes before either.
  function begin() {
    if (shadowedBy) {
      shadowToast(`${profileName} in ${shadowedBy}`);
      return;
    }
    if (needsMFA) setMfaOpen(true);
    else void start();
  }

  // start runs the session.
  async function start(mfaCode = "") {
    if (busy) return;
    setBusy(true);
    // Start first; the backend may renew the portal token silently. A "login
    // required" error is the one signal that the browser is needed.
    const integration = workspace.integrations.find((i) => i.id === s.integrationId);
    try {
      await api.Start(s.id, mfaCode);
      const first = !workspace.sessions.some((x) => x.status === Status.StatusActive);
      if (first) celebrate("small");
      // The role is the title; the check mark says it started. The account
      // of an Identity Center role and the AWS profile follow.
      const [account, role] =
        s.kind === Kind.KindAWSSSORole && s.name.includes("/")
          ? [s.name.split("/")[0], roleLabel(s.name)]
          : ["", s.name];
      toast.success(role, {
        description: (
          <>
            {account && <span className="block">Account: {account}</span>}
            {isAWS && <span className="block">Profile: {profileName}</span>}
          </>
        ),
        action: { label: "Copy env", onClick: () => void copy("env") },
      });
    } catch (e) {
      const msg = errorMessage(e);
      if (/login required/i.test(msg) && s.kind === Kind.KindAWSLogin && onNeedsSessionLogin) {
        onNeedsSessionLogin(s);
      } else if (/login required/i.test(msg) && integration && onNeedsLogin) {
        onNeedsLogin(integration, s.id);
      } else if (/static keys/i.test(msg)) {
        shadowToast(msg);
      } else if (/configured by another tool/i.test(msg)) {
        conflictToast(msg, () => setTakingOver(true));
      } else {
        toast.error(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  // profileTarget opens the profile dialog. It warns when the typed name is
  // shadowed and offers to remove the keys.
  function profileTarget(): RenameTarget {
    return {
      kind: "profile",
      id: s.id,
      name: s.aws?.profile ?? "",
      save: (n) => api.SetProfile(s.id, n),
      check: async (n) => {
        const path = await api.ProfileShadow(n || "default");
        return path ? `${path} has a profile with this name.` : "";
      },
      onFix: (n) => {
        setEditing(null);
        setRemoving({ profiles: [n || "default"], thenStart: false });
      },
    };
  }

  async function stop() {
    if (busy) return;
    setBusy(true);
    try {
      await api.Stop(s.id);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const isAWS = cloudOf(s.kind) === "aws";
  // The provider mark already names the cloud; only less common kinds get a badge.
  const badge =
    s.kind === Kind.KindAWSAssumeRole || s.kind === Kind.KindAWSIAMUser || s.kind === Kind.KindAWSLogin
      ? kindLabel[s.kind]
      : "";

  async function copy(kind: "env" | "profile") {
    try {
      const text = kind === "profile" ? `aws --profile ${profileName}` : await api.EnvText(s.id);
      await copyText(text);
      toast.success("Copied", { description: kind === "profile" ? text : "Credentials for your shell" });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  // Set for an Identity Center role; its permission set can be renamed in every account.
  const roleName = s.kind === Kind.KindAWSSSORole ? s.aws?.roleName : undefined;
  // One action list feeds the row menu and the right-click menu.
  const common: Action[] = [
    { label: "Connect tools", icon: <Plug />, onSelect: () => setToolsOpen(true) },
    {
      label: s.favorite ? "Remove from favorites" : "Add to favorites",
      icon: <Star />,
      onSelect: () => void api.SetFavorite(s.id, !s.favorite).catch((e) => toast.error(errorMessage(e))),
    },
    {
      label: s.hidden ? "Unhide" : "Hide",
      icon: s.hidden ? <Eye /> : <EyeOff />,
      onSelect: () => void api.SetHidden(s.id, !s.hidden).catch((e) => toast.error(errorMessage(e))),
    },
    ...(tags.length > 0
      ? ([
          {
            label: "Tags",
            icon: <TagGlyph tag={{ color: "", icon: "tag" }} />,
            items: tags.map((t) => {
              const on = (s.tags ?? []).includes(t.name);
              return {
                label: t.name,
                icon: on ? <Check /> : <TagGlyph tag={t} />,
                onSelect: () => void api.SetSessionTag(s.id, t.name, !on).catch((e) => toast.error(errorMessage(e))),
              };
            }),
          },
        ] as Action[])
      : []),
    {
      label: "Rename",
      icon: <Pencil />,
      onSelect: () =>
        setEditing({
          kind: "session",
          id: s.id,
          name: s.name,
          save: (n) => api.RenameSession(s.id, n),
          // An Identity Center role can take the name in every account instead.
          everywhere: roleName
            ? {
                label: "Apply to this role in every account",
                name: roleLabel(s.name),
                save: (n) => api.SetAlias("role", roleName, n),
              }
            : undefined,
        }),
    },
    ...(isAWS
      ? ([
          {
            label: "Set AWS profile name",
            icon: <Terminal />,
            onSelect: () => setEditing(profileTarget()),
          },
          { label: "Change region", icon: <Globe />, onSelect: () => setRegionOpen(true) },
          { label: "Copy profile command", icon: <Terminal />, onSelect: () => void copy("profile") },
          "separator",
        ] as Action[])
      : []),
    {
      label: "Remove",
      icon: <Trash2 />,
      destructive: true,
      onSelect: () => void api.RemoveSession(s.id).catch((e) => toast.error(errorMessage(e))),
    },
  ];
  const contextActions: Action[] = [
    {
      label: active ? "Stop" : "Start",
      icon: active ? <Square /> : <Play />,
      onSelect: () => (active ? void stop() : begin()),
    },
    ...(active
      ? ([
          {
            label: "Open terminal here",
            icon: <SquareTerminal />,
            onSelect: () => void api.OpenTerminal(s.id).catch((e) => toast.error(errorMessage(e))),
          },
          {
            label: "Open console",
            icon: <ExternalLink />,
            disabled: !hasConsole(s.kind),
            onSelect: () => void api.OpenConsole(s.id).catch((e) => toast.error(errorMessage(e))),
          },
          { label: "Copy credentials as env", icon: <Clipboard />, onSelect: () => void copy("env") },
        ] as Action[])
      : []),
    "separator",
    ...common,
  ];

  // The optional cells. The table gives the ones on show and their order.
  const cells: Record<ColumnKey, React.ReactNode> = {
    profile: (
      <TableCell key="profile" className="pl-3">
        {isAWS ? (
          <button
            type="button"
            onClick={() => setEditing(profileTarget())}
            className={cn(
              "max-w-full truncate rounded-md bg-foreground/5 px-1.5 py-0.5 align-middle font-mono text-xs text-foreground/80 hover:bg-accent hover:text-foreground",
              // The warning color stays on hover; it wins over hover:text-foreground through tailwind-merge.
              shadowedBy && "text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300",
            )}
            title={shadowNote || `Change the AWS profile name (${profileName})`}
          >
            {shadowedBy && <TriangleAlert aria-label="Profile is shadowed" className="mr-1 inline-block size-3" />}
            {profileName}
          </button>
        ) : (
          <span className="text-xs text-muted-foreground/50">—</span>
        )}
      </TableCell>
    ),
    region: (
      <TableCell key="region" className="pl-3">
        {isAWS ? (
          <button
            type="button"
            title={s.region ? `Change the region (${s.region})` : "Change the region"}
            onClick={() => setRegionOpen(true)}
            className="-ml-1 max-w-full truncate rounded-md px-1 py-0.5 align-middle font-mono text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {s.region || "—"}
          </button>
        ) : (
          <span className="text-xs text-muted-foreground/50">—</span>
        )}
      </TableCell>
    ),
    state: (
      <TableCell key="state" className="pr-1">
        {active || s.expiredAt ? (
          <SessionTime active={active} at={active ? s.expires : s.expiredAt} settings={workspace.settings} />
        ) : (
          <span className="inline-flex items-center gap-1.5 pl-2 text-xs text-muted-foreground">
            <span className="size-1.5 rounded-full bg-muted-foreground/50" />
            Inactive
          </span>
        )}
      </TableCell>
    ),
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <motion.tr
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
          draggable
          // motion.tr owns onDragStart for its own gesture; the capture
          // variant is the native drag event.
          onDragStartCapture={(e) => {
            e.dataTransfer.setData(SESSION_DRAG, s.id);
            e.dataTransfer.effectAllowed = "link";
            setSessionDragImage(e, s.name);
          }}
          className={cn(
            "group border-b border-border/50 transition-colors hover:bg-muted/40 focus-within:bg-muted/40",
            active && "bg-emerald-500/[0.055] hover:bg-emerald-500/10 focus-within:bg-emerald-500/10",
            s.hidden && "opacity-60",
          )}
        >
          <TableCell className={cn("pl-3 pr-0", active && "shadow-[inset_3px_0_var(--color-brand-green)]")}>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={active ? "Stop" : "Start"}
                title={`${active ? "Stop" : "Start"} ${s.name}`}
                disabled={busy}
                onClick={() => (active ? void stop() : begin())}
                className={cn(
                  "relative inline-flex size-7 items-center justify-center rounded-full border shadow-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60",
                  compact && "size-6",
                  active
                    ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                    : "border-border bg-card text-muted-foreground hover:border-ring/60 hover:bg-ring/10 hover:text-ring dark:bg-muted/60",
                )}
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : active ? (
                  <Square className="size-2.5 fill-current" />
                ) : (
                  <Play className="ml-0.5 size-3 fill-current" />
                )}
              </button>
              <button
                type="button"
                aria-label={s.favorite ? "Remove from favorites" : "Add to favorites"}
                onClick={() => api.SetFavorite(s.id, !s.favorite).catch((e) => toast.error(errorMessage(e)))}
                className={cn(
                  "rounded p-1 transition-opacity",
                  s.favorite
                    ? "text-brand-orange"
                    : "text-muted-foreground/50 opacity-0 hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100",
                )}
              >
                <Star className={cn("size-4", s.favorite && "fill-current")} />
              </button>
            </div>
          </TableCell>
          <TableCell className={cn("relative pr-1.5 pl-3", !compact && "py-2.5")}>
            {nested && (
              <span aria-hidden className={cn("absolute inset-y-0 w-3.5", compact ? "left-6" : "left-7")}>
                <span className="absolute inset-x-0 top-0 h-1/2 rounded-bl-[3px] border-b border-l" />
                {!lastRole && <span className="absolute inset-y-0 left-0 border-l" />}
              </span>
            )}
            <div className={cn("flex items-center gap-2.5", nested && (compact ? "pl-8.5" : "pl-10.5"))}>
              {!nested && (
                <CloudGlyph
                  cloud={cloudOf(s.kind)}
                  className={compact ? "size-6 p-1" : "rounded-lg border-border/70 bg-muted/30 shadow-xs"}
                />
              )}
              <div className="min-w-0">
                <div
                  className={cn(
                    "flex items-center gap-x-2 gap-y-1",
                    compact ? "overflow-x-auto [scrollbar-width:none]" : "flex-wrap",
                  )}
                >
                  <p title={s.name} className="max-w-full shrink-0 truncate text-sm font-medium">
                    {nested ? roleLabel(s.name) : s.name}
                  </p>
                  {s.hidden && <EyeOff className="size-3 shrink-0 text-muted-foreground" aria-label="Hidden" />}
                  {badge && (
                    <Badge
                      variant="outline"
                      className="h-[18px] shrink-0 rounded-md border-border/60 bg-transparent px-1.5 text-[10px] font-medium text-muted-foreground"
                    >
                      {badge}
                    </Badge>
                  )}
                  {(s.tags ?? []).map((name) => {
                    const t = tags.find((x) => x.name === name) ?? { name, color: "", icon: "" };
                    return (
                      <motion.span
                        key={name}
                        initial={{ scale: 0.6, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ type: "spring", stiffness: 500, damping: 28 }}
                        className="inline-flex max-w-full"
                      >
                        <Badge
                          variant="secondary"
                          className="group/chip h-5 max-w-full gap-1 rounded-md px-1.5 text-[11px] font-normal"
                          style={
                            t.color ? { backgroundColor: `color-mix(in srgb, ${t.color} 12%, transparent)` } : undefined
                          }
                        >
                          <button
                            type="button"
                            onClick={() => onTagClick?.(name)}
                            title={name}
                            className="inline-flex min-w-0 items-center gap-1 hover:text-foreground"
                          >
                            <TagGlyph tag={t} className="size-2.5" /> <span className="truncate">{name}</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove tag ${name}`}
                            onClick={() =>
                              void api.SetSessionTag(s.id, name, false).catch((e) => toast.error(errorMessage(e)))
                            }
                            className="-mr-0.5 hidden rounded-full hover:text-foreground group-hover/chip:inline-flex group-focus-within/chip:inline-flex"
                          >
                            <X className="size-2.5" />
                          </button>
                        </Badge>
                      </motion.span>
                    );
                  })}
                </div>
                {subtitle && (
                  <p
                    title={subtitle}
                    className="mt-0.5 truncate font-mono text-[11px] tracking-[-0.01em] text-muted-foreground"
                  >
                    {subtitle}
                  </p>
                )}
              </div>
            </div>
          </TableCell>
          {columns.map((k) => cells[k])}
          <TableCell className="pr-3 text-right">
            <div className="flex items-center justify-end gap-1 text-muted-foreground">
              {active && !narrow && (
                <>
                  <IconBtn
                    label="Open terminal here"
                    onClick={() => api.OpenTerminal(s.id).catch((e) => toast.error(errorMessage(e)))}
                  >
                    <SquareTerminal />
                  </IconBtn>
                  <IconBtn
                    label="Open console"
                    disabledReason={
                      hasConsole(s.kind)
                        ? undefined
                        : "AWS opens the console for roles only. Add an assume-role session with this one as its source."
                    }
                    onClick={() => api.OpenConsole(s.id).catch((e) => toast.error(errorMessage(e)))}
                  >
                    <ExternalLink />
                  </IconBtn>
                  {isAWS && (
                    <IconBtn label="Copy profile command" onClick={() => copy("profile")}>
                      <Terminal />
                    </IconBtn>
                  )}
                  <IconBtn label="Copy credentials as env" onClick={() => copy("env")}>
                    <Clipboard />
                  </IconBtn>
                </>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-56">
                  <ActionItems actions={narrow ? contextActions : common} menu="dropdown" />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <MFADialog
              open={mfaOpen}
              onClose={() => setMfaOpen(false)}
              onSubmit={(code) => {
                setMfaOpen(false);
                void start(code);
              }}
            />
            <RenameDialog target={editing} onClose={() => setEditing(null)} />
            <RemoveKeysDialog
              target={removing}
              onClose={() => setRemoving(null)}
              onDone={() => removing?.thenStart && startAfterFix()}
            />
            <TakeOverProfileDialog
              profile={takingOver ? profileName : null}
              onClose={() => setTakingOver(false)}
              onDone={startAfterFix}
            />
            <ConnectToolsDialog
              session={toolsOpen ? s : null}
              defaultRegion={workspace.settings?.defaultRegion}
              starting={busy}
              onStart={begin}
              onClose={() => setToolsOpen(false)}
            />
            <RegionDialog session={regionOpen ? s : null} onClose={() => setRegionOpen(false)} />
          </TableCell>
        </motion.tr>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <ActionItems actions={contextActions} menu="context" />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function IconBtn({
  label,
  onClick,
  disabledReason,
  children,
}: {
  label: string;
  onClick: () => void;
  /** Grays out the button and replaces the tooltip. */
  disabledReason?: string;
  children: React.ReactNode;
}) {
  const disabled = !!disabledReason;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* aria-disabled, not disabled: a disabled button gets no hover or focus, so no tooltip. */}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={disabled ? undefined : onClick}
          aria-label={label}
          aria-disabled={disabled || undefined}
          className={cn(disabled && "cursor-not-allowed opacity-50")}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{disabledReason ?? label}</TooltipContent>
    </Tooltip>
  );
}

/** Only the time cell ticks. Use the same warning interval as the tray. */
function SessionTime({
  active,
  at,
  settings,
}: {
  active: boolean;
  at?: string | null;
  settings: Workspace["settings"];
}) {
  const now = useNow();
  const time = at ? Date.parse(at) : NaN;
  const lead = (settings?.notifyLeadMinutes || 2) * 60_000;
  const soon = active && !settings?.notifyOff && time > now && time - now <= lead;
  const label = active ? "Active" : "Expired";
  return (
    <span
      title={Number.isFinite(time) ? `${active ? "Expires" : "Expired"} ${new Date(time).toLocaleString()}` : undefined}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-mono text-[11px] tabular-nums",
        active && !soon
          ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
          : "bg-amber-500/10 text-amber-800 dark:text-amber-300",
      )}
    >
      {soon ? (
        <TriangleAlert aria-label="Expiring soon" className="size-3" />
      ) : (
        <span className={cn("size-1.5 rounded-full", active ? "bg-emerald-500 dark:bg-brand-green" : "bg-amber-500")} />
      )}
      <span className="font-sans text-xs font-medium">{label}</span>
      {at && <span>{active ? remaining(at, now) : ago(at, now)}</span>}
    </span>
  );
}
