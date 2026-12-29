import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowUpCircle,
  Building2,
  ChevronDown,
  Cloud,
  Import,
  Keyboard,
  KeyRound,
  LayoutList,
  SlidersHorizontal,
  LogIn,
  LogOut,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Star,
  Trash2,
  UserCog,
  UserRound,
  Waypoints,
  Eye,
  EyeOff,
  Loader2,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Events } from "@wailsio/runtime";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { ActionItems, type Action } from "@/components/ActionMenu";
import { CloudMark, GopherLockup, GopherMark } from "@/components/Brand";
import { HelpMenu } from "@/components/dashboard/HelpMenu";
import { SessionTable, useColumnWidths } from "./SessionTable";
import { DevTools } from "@/components/DevTools";
import { SettingsDialog } from "@/components/dialogs/SettingsDialog";
import { RenameDialog } from "@/components/dialogs/RenameDialog";
import { ImportDialog } from "@/components/dialogs/ImportDialog";
import { Key, ShortcutsDialog, combo, isMac } from "@/components/dialogs/ShortcutsDialog";
import { EMPTY_REFINE, FilterBar, matchesRefine, refineCount, type Refine } from "./FilterBar";
import { useModifierHeld } from "@/lib/modifier";
import {
  AddSSODialog,
  AddAssumeRoleDialog,
  AddAWSLoginDialog,
  AddIAMUserDialog,
  AddAzureDialog,
  AddGCPDialog,
  AddGCPImpersonationDialog,
  LoginDialog,
  SessionLoginDialog,
} from "@/components/dialogs/Dialogs";
import {
  api,
  errorMessage,
  inWails,
  Cloud as CloudKind,
  Kind,
  Status,
  type Integration,
  type Session,
  type Workspace,
  OPEN_SETTINGS,
  UPDATE_AVAILABLE,
  type UpdateInfo,
  START_NEEDS_LOGIN,
} from "@/lib/api";
import { isLoggedIn } from "@/lib/format";
import { SESSION_DRAG, TAG_DRAG } from "@/lib/drag";
import { TagGlyph } from "@/lib/tags";
import { TagDialog, type TagTarget } from "@/components/dialogs/TagDialog";
import { cn } from "@/lib/utils";

type Dialog =
  | null
  | { kind: "sso" }
  | { kind: "assume" }
  | { kind: "iam" }
  | { kind: "aws-login" }
  | { kind: "session-login"; session: Session }
  | { kind: "azure" }
  | { kind: "gcp" }
  | { kind: "gcp-impersonate" }
  | { kind: "login"; integration: Integration }
  | { kind: "settings"; tab?: string }
  | { kind: "rename"; integration: Integration }
  | { kind: "tag"; target: TagTarget }
  | { kind: "import" }
  | { kind: "shortcuts" };

const SIDEBAR_KEY = "rolle.sidebar";
const SIDEBAR_HIDDEN_KEY = "rolle.sidebar.hidden";
const SIDEBAR_DEFAULT = 256;
// Keep the lockup clear of the traffic lights on macOS.
const SIDEBAR_MIN = 228;
const SIDEBAR_MAX = 420;
// Reserve room for the narrow table, including its margins, on small windows.
const sidebarLimit = () => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, window.innerWidth - 700));

const VIEW_NAMES: Record<string, string> = {
  all: "All sessions",
  active: "Active",
  favorites: "Favorites",
  "iam-users": "Users",
  "assumed-roles": "Assumed roles",
  hidden: "Hidden",
};

/** Sidebar width in pixels, kept between launches. */
function useSidebarWidth() {
  const [limit, setLimit] = useState(sidebarLimit);
  useEffect(() => {
    const resize = () => setLimit(sidebarLimit());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const [width, setWidth] = useState(() => {
    try {
      const n = Number(localStorage.getItem(SIDEBAR_KEY));
      return n >= SIDEBAR_MIN && n <= SIDEBAR_MAX ? n : SIDEBAR_DEFAULT;
    } catch {
      return SIDEBAR_DEFAULT;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(width));
    } catch {
      /* storage is optional */
    }
  }, [width]);
  // Keep the preferred width so it returns when the window grows.
  return [Math.min(width, limit), setWidth, limit] as const;
}

/** Whether the sidebar is out of view, kept between launches. */
function useSidebarHidden() {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_HIDDEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_HIDDEN_KEY, hidden ? "1" : "0");
    } catch {
      /* storage is optional */
    }
  }, [hidden]);
  return [hidden, setHidden] as const;
}

// key matches core.SidebarSections; Settings → Appearance hides a section by it.
const CLOUD_SECTIONS: { key: string; cloud: string; mark: "aws" | "azure" | "gcp"; title: string; addKind: Dialog }[] =
  [
    { key: "aws-sso", cloud: CloudKind.CloudAWS, mark: "aws", title: "AWS Identity Center", addKind: { kind: "sso" } },
    { key: "azure", cloud: CloudKind.CloudAzure, mark: "azure", title: "Azure tenants", addKind: { kind: "azure" } },
    { key: "gcp", cloud: CloudKind.CloudGCP, mark: "gcp", title: "Google Cloud", addKind: { kind: "gcp" } },
  ];

export function Dashboard({ workspace }: { workspace: Workspace }) {
  // Says that the organization's profile adds the integration, or undefined.
  const orgNote = (integ: Integration) =>
    workspace.managedIntegrations?.includes(integ.id)
      ? `Your organization manages this ${integ.cloud === CloudKind.CloudAzure ? "tenant" : "portal"}.`
      : undefined;
  const [query, setQuery] = useState("");
  const [widths, setWidths] = useColumnWidths();
  const [sidebarWidth, setSidebarWidth, maxSidebarWidth] = useSidebarWidth();
  const [sidebarHidden, setSidebarHidden] = useSidebarHidden();
  // The chip row under the header, and the values picked in it. Closing the
  // row drops the picks, so a hidden filter never narrows the table.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [refine, setRefine] = useState<Refine>(EMPTY_REFINE);
  const toggleFilters = () => {
    if (filtersOpen) setRefine(EMPTY_REFINE);
    setFiltersOpen((o) => !o);
  };
  const [chosenFilter, setFilter] = useState<string | null>(() =>
    !inWails ? new URLSearchParams(location.search).get("filter") : null,
  );
  // ?settings=1 opens the settings dialog in the browser preview.
  // A session that waits for a sign-in. It starts when the login completes.
  // The session to start once a sign-in completes. A ref, so the login
  // dialog's completion handler reads the latest value, not the one from
  // the render that opened it.
  const pendingStart = useRef<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(() => {
    if (inWails) return null;
    const q = new URLSearchParams(location.search);
    return q.get("settings") ? { kind: "settings" } : q.get("import") ? { kind: "import" } : null;
  });
  // A dialog can replace the sign-in without a close. Then no sign-in waits,
  // so a later sign-in must not start the old session.
  useEffect(() => {
    if (dialog?.kind !== "login" && dialog?.kind !== "session-login") pendingStart.current = null;
  }, [dialog]);
  async function run(label: string, fn: () => Promise<unknown>) {
    try {
      await fn();
      toast.success(label);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  // A console login session signs in on its own; the session starts after.
  function needsSessionLogin(sess: Session) {
    pendingStart.current = sess.id;
    setDialog({ kind: "session-login", session: sess });
  }

  // A Google Cloud integration has no sign-in dialog: a sync re-reads the gcloud credentials.
  function needsLogin(integ: Integration, startId?: string) {
    if (integ.cloud !== CloudKind.CloudGCP) {
      pendingStart.current = startId ?? null;
      setDialog({ kind: "login", integration: integ });
      return;
    }
    void run(startId ? "Started" : "Synced", async () => {
      await api.SyncGCP(integ.id);
      if (startId) await api.Start(startId, "");
    });
  }

  // The tray's Settings entry opens the dialog.
  useEffect(() => {
    if (!inWails) return;
    return Events.On(OPEN_SETTINGS, () => setDialog({ kind: "settings" }));
  }, []);
  // The tray asked to start a session that needs a sign-in first.
  useEffect(() => {
    if (!inWails) return;
    return Events.On(START_NEEDS_LOGIN, (e) => {
      const integ = workspace.integrations.find((i) => i.id === e.data.integrationId);
      if (integ) {
        needsLogin(integ, e.data.sessionId);
        return;
      }
      const sess = workspace.sessions.find((s) => s.id === e.data.sessionId);
      if (sess?.kind === Kind.KindAWSLogin) needsSessionLogin(sess);
    });
  });

  // A background check found a newer release. The footer offers it; the
  // updater window opens on click. The first check runs at launch, so the
  // mount asks for a result the event may have delivered before this listened.
  // ?update=1 previews it in the browser.
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    void api.PendingUpdate().then((u) => u?.available && setUpdate(u));
    if (inWails) return Events.On(UPDATE_AVAILABLE, (e) => setUpdate(e.data));
  }, []);

  const searchRef = useRef<HTMLInputElement>(null);
  // Holding the modifier shows each shortcut as a badge next to its control.
  const held = useModifierHeld();
  const hint = (key: string) => (held ? combo(key) : undefined);

  const active = workspace.sessions.filter((s) => s.status === Status.StatusActive).length;
  // Hidden sessions leave every list but Hidden, so the counts skip them too.
  // IAM users, console logins, and assumed roles have no integration; they get their own AWS section.
  const iamCount = workspace.sessions.filter(
    (s) => !s.hidden && (s.kind === Kind.KindAWSIAMUser || s.kind === Kind.KindAWSLogin),
  ).length;
  const roleCount = workspace.sessions.filter((s) => !s.hidden && s.kind === Kind.KindAWSAssumeRole).length;
  // Sections the user hid in Settings → Appearance. Their filters leave the shortcut order too.
  const hiddenSections = useMemo(() => workspace.settings?.hiddenSections ?? [], [workspace.settings?.hiddenSections]);
  const showSection = (key: string) => !hiddenSections.includes(key);
  const iamKeys = useMemo(
    () =>
      hiddenSections.includes("aws-iam")
        ? []
        : [...(iamCount > 0 ? ["iam-users"] : []), ...(roleCount > 0 ? ["assumed-roles"] : [])],
    [iamCount, roleCount, hiddenSections],
  );
  const favoriteCount = workspace.sessions.filter((s) => !s.hidden && s.favorite).length;
  const hiddenCount = workspace.sessions.filter((s) => s.hidden).length;
  const tags = useMemo(() => workspace.tags ?? [], [workspace.tags]);
  const tagCount = (tag: string) => workspace.sessions.filter((s) => !s.hidden && (s.tags ?? []).includes(tag)).length;
  // The tag a drag hovers over; the item lights up as a drop target.
  const [dropTag, setDropTag] = useState<string | null>(null);
  // The tag that just took a drop; it pops for a moment.
  const [poppedTag, setPoppedTag] = useState<string | null>(null);
  // Where a dragged tag would land: a line above or below the hovered tag.
  const [dropLine, setDropLine] = useState<{ tag: string; side: "before" | "after" } | null>(null);
  // The tag being dragged; it cannot land on itself.
  const draggingTag = useRef<string | null>(null);
  // The pointer's half of the row picks the side of the line.
  const lineSide = (e: React.DragEvent): "before" | "after" => {
    const box = e.currentTarget.getBoundingClientRect();
    return e.clientY < box.top + box.height / 2 ? "before" : "after";
  };
  const pop = (key: string) => {
    setPoppedTag(key);
    window.setTimeout(() => setPoppedTag((cur) => (cur === key ? null : cur)), 600);
  };
  // Favorites and Hidden take a dropped session like a tag does.
  const sessionDrop = (key: string, done: string, act: (id: string) => Promise<unknown>) => ({
    dropping: dropTag === key,
    popped: poppedTag === key,
    onDragOver: (e: React.DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes(SESSION_DRAG)) return;
      e.preventDefault();
      setDropTag(key);
    },
    onDragLeave: () => setDropTag((cur) => (cur === key ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDropTag(null);
      const id = e.dataTransfer.getData(SESSION_DRAG);
      if (!id) return;
      pop(key);
      void run(done, () => act(id));
    },
  });
  // Sidebar filters in display order. Cmd+1 through Cmd+9 pick them, and the
  // hold-modifier badges show each item's number.
  const filterKeys = useMemo<(string | null)[]>(
    () => [
      null,
      ...(active > 0 ? ["active"] : []),
      ...(favoriteCount > 0 ? ["favorites"] : []),
      ...tags.map((t) => `tag:${t.name}`),
      ...CLOUD_SECTIONS.flatMap((sec) => [
        ...(hiddenSections.includes(sec.key)
          ? []
          : workspace.integrations.filter((i) => i.cloud === sec.cloud).map((i) => i.id)),
        ...(sec.cloud === CloudKind.CloudAWS ? iamKeys : []),
      ]),
      ...(hiddenCount > 0 ? ["hidden"] : []),
    ],
    [active, favoriteCount, iamKeys, tags, workspace.integrations, hiddenCount, hiddenSections],
  );
  const hintFor = (key: string | null) => {
    const i = filterKeys.indexOf(key);
    return i >= 0 && i < 9 ? hint(String(i + 1)) : undefined;
  };
  // Keyboard shortcuts. ShortcutsDialog lists them; keep the two in step.
  useEffect(() => {
    // The same key closes the dialog it opened.
    const toggle = (kind: "settings" | "import" | "shortcuts") =>
      setDialog((d) => (d?.kind === kind ? null : { kind }));
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      // Digits pick the sidebar filters in the order they show, top to bottom.
      if (/^[1-9]$/.test(e.key)) {
        const key = filterKeys[Number(e.key) - 1];
        if (key !== undefined) {
          e.preventDefault();
          setFilter(key);
        }
        return;
      }
      const actions: Record<string, () => void> = {
        ",": () => toggle("settings"),
        f: () => searchRef.current?.select(),
        i: () => toggle("import"),
        "/": () => toggle("shortcuts"),
        "\\": () => setSidebarHidden((h) => !h),
      };
      const action = actions[e.key.toLowerCase()];
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterKeys, setSidebarHidden]);
  const visibleCount = workspace.sessions.length - hiddenCount;
  // A filter whose sidebar item is gone, or whose section is hidden, falls
  // back to "All sessions". filterKeys holds exactly the items on show.
  const filterExists = filterKeys.includes(chosenFilter);
  const filter = filterExists ? chosenFilter : null;
  const integration = workspace.integrations.find((i) => i.id === filter);
  // A tag filter is "tag:<name>"; the other filters are keywords or integration ids.
  const tagFilter = filter?.startsWith("tag:") ? filter.slice(4) : null;
  const title = tagFilter ?? integration?.alias ?? VIEW_NAMES[filter ?? "all"];
  const picked = refineCount(refine);
  // The list is not remounted between filters, so the scroll box goes back to the top itself.
  const scrollBox = useRef<HTMLDivElement>(null);
  const shownFilter = useRef(filter);
  useEffect(() => {
    if (shownFilter.current === filter) return;
    shownFilter.current = filter;
    if (scrollBox.current) scrollBox.current.scrollTop = 0;
  }, [filter]);

  const sessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (
      workspace.sessions
        // Hidden sessions show under their own filter, while they run, or when a
        // search names them.
        .filter((s) => (filter === "hidden" ? s.hidden : !s.hidden || s.status === Status.StatusActive || q !== ""))
        .filter((s) =>
          filter === null || filter === "hidden"
            ? true
            : filter === "iam-users"
              ? s.kind === Kind.KindAWSIAMUser || s.kind === Kind.KindAWSLogin
              : filter === "assumed-roles"
                ? s.kind === Kind.KindAWSAssumeRole
                : filter === "favorites"
                  ? s.favorite
                  : filter === "active"
                    ? s.status === Status.StatusActive
                    : tagFilter !== null
                      ? (s.tags ?? []).includes(tagFilter)
                      : s.integrationId === filter,
        )
        .filter(
          (s) =>
            !q ||
            [
              s.name,
              s.aws?.accountId,
              s.aws?.accountName,
              s.aws?.roleName,
              s.aws?.profile,
              s.azure?.subscriptionId,
              s.gcp?.projectId,
              s.region,
              ...(s.tags ?? []),
            ].some((v) => (v ?? "").toLowerCase().includes(q)),
        )
        .filter((s) => matchesRefine(s, refine))
    );
  }, [workspace.sessions, query, filter, tagFilter, refine]);
  // The chips offer values from the sessions the sidebar pick lets through, so
  // no chip names a value that cannot match.
  const refinable = useMemo(
    () => workspace.sessions.filter((s) => (filter === "hidden" ? s.hidden : !s.hidden)),
    [workspace.sessions, filter],
  );

  return (
    <div className="flex h-full">
      {!sidebarHidden && (
        <aside
          style={{ width: sidebarWidth }}
          className="relative flex shrink-0 flex-col border-r border-sidebar-border/70 bg-sidebar text-sidebar-foreground"
        >
          <div className={cn("drag flex h-[4.5rem] shrink-0 items-center px-5", isMac && "justify-end")}>
            <GopherLockup className="h-10" />
          </div>
          <nav aria-label="Session views" className="flex-1 space-y-4 overflow-y-auto px-3 pb-3">
            <div className="space-y-0.5 border-b border-sidebar-border/60 pb-3">
              <SideItem
                active={filter === null}
                onClick={() => setFilter(null)}
                label={VIEW_NAMES.all}
                hint={hintFor(null)}
                count={visibleCount}
                icon={<LayoutList className="size-4" />}
              />
              {active > 0 && (
                <SideItem
                  active={filter === "active"}
                  onClick={() => setFilter("active")}
                  label={VIEW_NAMES.active}
                  hint={hintFor("active")}
                  count={active}
                  icon={<Activity className="size-4 text-emerald-600 dark:text-brand-green" />}
                />
              )}
              {favoriteCount > 0 && (
                <SideItem
                  active={filter === "favorites"}
                  onClick={() => setFilter("favorites")}
                  label={VIEW_NAMES.favorites}
                  hint={hintFor("favorites")}
                  count={favoriteCount}
                  icon={<Star className="size-4 fill-current text-brand-orange" />}
                  accent="var(--color-brand-orange)"
                  {...sessionDrop("favorites", "Added to favorites", (id) => api.SetFavorite(id, true))}
                />
              )}
            </div>
            <div>
              <div className="flex items-center pr-1">
                <p className="flex-1 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  Tags
                </p>
                <span className="flex size-6 items-center justify-center">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground"
                    onClick={() => setDialog({ kind: "tag", target: { kind: "new" } })}
                    title="New tag"
                    aria-label="New tag"
                  >
                    <Plus className="size-3.5" />
                  </Button>
                </span>
              </div>
              {tags.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground/60">None yet</p>}
              {tags.map((t, index) => {
                const tag = t.name;
                const key = `tag:${tag}`;
                const actions: Action[] = [
                  {
                    label: "Edit tag",
                    icon: <Pencil />,
                    onSelect: () => setDialog({ kind: "tag", target: { kind: "edit", tag: t } }),
                  },
                  "separator",
                  {
                    label: "Remove tag",
                    icon: <Trash2 />,
                    destructive: true,
                    onSelect: () => void run(`Tag ${tag} removed`, () => api.RemoveTag(tag)),
                  },
                ];
                // A dropped session tags itself; a dropped tag reorders the list.
                const drop = sessionDrop(key, `Tagged ${tag}`, (id) => api.SetSessionTag(id, tag, true));
                return (
                  <ContextMenu key={key}>
                    <ContextMenuTrigger asChild>
                      <SideItem
                        active={filter === key}
                        onClick={() => setFilter(key)}
                        label={tag}
                        hint={hintFor(key)}
                        count={tagCount(tag)}
                        icon={<TagGlyph tag={t} className="size-3.5" />}
                        {...drop}
                        accent={t.color || undefined}
                        draggable
                        onDragStart={(e) => {
                          draggingTag.current = tag;
                          e.dataTransfer.setData(TAG_DRAG, tag);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          draggingTag.current = null;
                        }}
                        dropLine={dropLine?.tag === tag ? dropLine.side : undefined}
                        onDragOver={(e) => {
                          if (!Array.from(e.dataTransfer.types).includes(TAG_DRAG)) return drop.onDragOver(e);
                          if (draggingTag.current === tag) return;
                          e.preventDefault();
                          const side = lineSide(e);
                          // Dragover fires on every pointer move; keep the old state when nothing changed.
                          setDropLine((cur) => (cur?.tag === tag && cur.side === side ? cur : { tag, side }));
                        }}
                        onDragLeave={() => {
                          drop.onDragLeave();
                          setDropLine((cur) => (cur?.tag === tag ? null : cur));
                        }}
                        onDrop={(e) => {
                          setDropLine(null);
                          const moved = e.dataTransfer.getData(TAG_DRAG);
                          if (!moved) return drop.onDrop(e);
                          e.preventDefault();
                          if (moved === tag) return;
                          // The tag lands on the side of the row the pointer is in.
                          const after = lineSide(e) === "after";
                          // The list shifts once the moved tag leaves its old slot.
                          const from = tags.findIndex((x) => x.name === moved);
                          let to = after ? index + 1 : index;
                          if (from >= 0 && from < to) to -= 1;
                          if (to === from) return;
                          void api.MoveTag(moved, to).catch((err) => toast.error(errorMessage(err)));
                        }}
                      />
                    </ContextMenuTrigger>
                    <ContextMenuContent className="min-w-48">
                      <ActionItems actions={actions} menu="context" />
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </div>
            {CLOUD_SECTIONS.map((sec) => {
              const items = workspace.integrations.filter((i) => i.cloud === sec.cloud);
              return (
                // A fragment: a hidden section must not leave an empty box that
                // still takes the nav's spacing.
                <Fragment key={sec.cloud}>
                  {showSection(sec.key) && (
                    <div>
                      <div className="flex items-center pr-1">
                        <p className="flex flex-1 items-center gap-2.5 pl-2.5 py-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                          <CloudMark cloud={sec.mark} className="size-4" />
                          {sec.title}
                        </p>
                        <span className="flex size-6 items-center justify-center">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground"
                            onClick={() => setDialog(sec.addKind)}
                            title="Add"
                          >
                            <Plus className="size-3.5" />
                          </Button>
                        </span>
                      </div>
                      {items.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground/60">None yet</p>}
                      {items.map((integ) => {
                        const loggedIn = isLoggedIn(integ);
                        const sync =
                          integ.cloud === CloudKind.CloudAzure
                            ? api.SyncAzure
                            : integ.cloud === CloudKind.CloudGCP
                              ? api.SyncGCP
                              : api.SyncSSO;
                        const logout = integ.cloud === CloudKind.CloudAzure ? api.AzureLogout : api.SSOLogout;
                        const actions: Action[] = [
                          {
                            label: "Edit",
                            icon: <Pencil />,
                            onSelect: () => setDialog({ kind: "rename", integration: integ }),
                          },
                          ...(loggedIn
                            ? ([
                                {
                                  label: "Sync",
                                  icon: <RefreshCw />,
                                  onSelect: () => void run("Synced", () => sync(integ.id)),
                                },
                                ...(integ.cloud !== CloudKind.CloudGCP
                                  ? [
                                      {
                                        label: "Sign out",
                                        icon: <LogOut />,
                                        onSelect: () => void run("Signed out", () => logout(integ.id)),
                                      },
                                    ]
                                  : []),
                              ] as Action[])
                            : [
                                {
                                  label: "Sign in",
                                  icon: <LogIn />,
                                  onSelect: () =>
                                    integ.cloud === CloudKind.CloudGCP
                                      ? void run("Synced", () => api.SyncGCP(integ.id))
                                      : setDialog({ kind: "login", integration: integ }),
                                },
                              ]),
                          ...(integ.cloud === CloudKind.CloudGCP
                            ? [
                                {
                                  label: "Impersonate service account",
                                  icon: <UserCog />,
                                  onSelect: () => setDialog({ kind: "gcp-impersonate" }),
                                },
                              ]
                            : []),
                          "separator",
                          {
                            label: "Remove",
                            icon: <Trash2 />,
                            destructive: true,
                            onSelect: () => void run("Removed", () => api.RemoveIntegration(integ.id)),
                          },
                        ];
                        return (
                          <ContextMenu key={integ.id}>
                            <ContextMenuTrigger asChild>
                              <SideItem
                                active={filter === integ.id}
                                onClick={() => setFilter(integ.id)}
                                label={integ.alias}
                                hint={hintFor(integ.id)}
                                dot={loggedIn ? "ok" : "off"}
                                managed={orgNote(integ) && "Managed by your organization"}
                                trailing={
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        className="text-muted-foreground opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                                        aria-label={`${integ.alias} options`}
                                      >
                                        <MoreHorizontal className="size-3.5" />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="start" side="right" className="min-w-56">
                                      <ActionItems actions={actions} menu="dropdown" />
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                }
                              />
                            </ContextMenuTrigger>
                            <ContextMenuContent className="min-w-56">
                              <ActionItems actions={actions} menu="context" />
                            </ContextMenuContent>
                          </ContextMenu>
                        );
                      })}
                    </div>
                  )}
                  {sec.cloud === CloudKind.CloudAWS && showSection("aws-iam") && (
                    <div>
                      <div className="flex items-center pr-1">
                        <p className="flex flex-1 items-center gap-2.5 pl-2.5 py-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                          <CloudMark cloud="aws" className="size-4" />
                          AWS IAM
                        </p>
                        <span className="flex size-6 items-center justify-center">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground"
                            onClick={() => setDialog({ kind: "iam" })}
                            title="Add an IAM user"
                          >
                            <Plus className="size-3.5" />
                          </Button>
                        </span>
                      </div>
                      {iamCount + roleCount === 0 && (
                        <p className="px-2 py-1 text-xs text-muted-foreground/60">None yet</p>
                      )}
                      {iamCount > 0 && (
                        <SideItem
                          active={filter === "iam-users"}
                          onClick={() => setFilter("iam-users")}
                          label={VIEW_NAMES["iam-users"]}
                          icon={<UserRound className="size-3.5" />}
                          hint={hintFor("iam-users")}
                          count={iamCount}
                        />
                      )}
                      {roleCount > 0 && (
                        <SideItem
                          active={filter === "assumed-roles"}
                          onClick={() => setFilter("assumed-roles")}
                          label={VIEW_NAMES["assumed-roles"]}
                          icon={<Waypoints className="size-3.5" />}
                          hint={hintFor("assumed-roles")}
                          count={roleCount}
                        />
                      )}
                    </div>
                  )}
                </Fragment>
              );
            })}
            {/* Hidden sits last: out of the way, like its sessions. */}
            {hiddenCount > 0 && (
              <div>
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <div>
                      <SideItem
                        active={filter === "hidden"}
                        onClick={() => setFilter("hidden")}
                        label={VIEW_NAMES.hidden}
                        hint={hintFor("hidden")}
                        count={hiddenCount}
                        icon={<EyeOff className="size-3.5" />}
                        {...sessionDrop("hidden", "Hidden", (id) => api.SetHidden(id, true))}
                      />
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent className="min-w-40">
                    <ActionItems
                      menu="context"
                      actions={[
                        {
                          label: "Unhide all",
                          icon: <Eye />,
                          onSelect: () => void run("Every session is visible again", () => api.UnhideAll()),
                        },
                      ]}
                    />
                  </ContextMenuContent>
                </ContextMenu>
              </div>
            )}
          </nav>
          <div className="flex flex-wrap items-center justify-between gap-y-2 border-t border-sidebar-border/60 py-3 pr-3 pl-5 text-xs text-muted-foreground">
            <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap font-medium tabular-nums">
              <span
                className={cn(
                  "relative inline-block size-2 rounded-full",
                  active > 0
                    ? "bg-emerald-500 ring-4 ring-emerald-500/15 dark:bg-brand-green"
                    : "bg-muted-foreground/40",
                )}
              />
              {active} active
            </div>
            <div className="flex items-center gap-1">
              {update?.available && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-2 text-xs text-ring hover:text-ring"
                  aria-label={`Update to ${update.version}`}
                  disabled={installing}
                  onClick={() => {
                    // On a standard macOS account the download runs here, and an
                    // administrator prompt can follow; the button waits meanwhile.
                    setInstalling(true);
                    api
                      .InstallUpdate()
                      .catch((e) => {
                        const msg = errorMessage(e);
                        if (msg !== "cancelled") toast.error(msg);
                      })
                      .finally(() => setInstalling(false));
                  }}
                >
                  {installing ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUpCircle className="size-3.5" />}{" "}
                  Update
                </Button>
              )}
              <DevTools />
              <HelpMenu onAbout={() => setDialog({ kind: "settings", tab: "about" })} />
              <span className="relative">
                {held && <Key className="absolute -top-7 right-0 h-5 text-[10px]">{combo("/")}</Key>}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Keyboard shortcuts"
                  onClick={() => setDialog({ kind: "shortcuts" })}
                >
                  <Keyboard className="size-4" />
                </Button>
              </span>
              <span className="relative">
                {held && <Key className="absolute -top-7 right-0 h-5 text-[10px]">{combo(",")}</Key>}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Settings"
                  onClick={() => setDialog({ kind: "settings" })}
                >
                  <SettingsIcon className="size-4" />
                </Button>
              </span>
            </div>
          </div>
          {/* Drag the edge to resize the sidebar; double-click puts it back. */}
          <span
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuenow={sidebarWidth}
            aria-valuemin={SIDEBAR_MIN}
            aria-valuemax={maxSidebarWidth}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT)}
            onMouseDown={(e) => {
              e.preventDefault();
              const startX = e.clientX;
              const startW = sidebarWidth;
              const move = (ev: MouseEvent) =>
                setSidebarWidth(Math.max(SIDEBAR_MIN, Math.min(maxSidebarWidth, startW + ev.clientX - startX)));
              const up = () => {
                window.removeEventListener("mousemove", move);
                window.removeEventListener("mouseup", up);
              };
              window.addEventListener("mousemove", move);
              window.addEventListener("mouseup", up);
            }}
            className="no-drag absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize select-none border-r border-transparent hover:border-border active:border-ring"
          />
        </aside>
      )}

      <section className="flex min-w-0 flex-1 flex-col">
        {/* With the sidebar away the header starts under the macOS traffic lights,
            which end near x=70. The padding clears them with the same gap the
            toolbar keeps between its own buttons. */}
        <header
          className={cn("drag flex h-[4.5rem] shrink-0 items-center gap-2 px-5", sidebarHidden && isMac && "pl-24")}
        >
          <span className="no-drag relative">
            {/* The header meets the window's top edge, so the badge hangs below the button. */}
            {held && (
              <Key className="absolute -bottom-6 left-1/2 z-10 h-5 -translate-x-1/2 text-[10px]">{combo("\\")}</Key>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              className="-ml-1 text-muted-foreground"
              aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
              aria-pressed={!sidebarHidden}
              onClick={() => setSidebarHidden((h) => !h)}
            >
              <PanelLeft className="size-[18px]" />
            </Button>
          </span>
          <div className="mr-2 flex min-w-0 flex-1 items-center gap-2.5">
            <span className="mx-1 h-4 w-px shrink-0 bg-border" />
            <h1 className="truncate text-xl font-semibold tracking-tight" title={title}>
              {title}
            </h1>
            <span
              role="status"
              aria-label="Matching sessions"
              className="min-w-5 rounded-md bg-muted px-1.5 text-center text-xs leading-5 font-medium tabular-nums text-muted-foreground"
            >
              {sessions.length}
            </span>
          </div>
          <div className="no-drag relative w-[32%] max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
              aria-label="Search sessions"
              placeholder="Search sessions"
              className={cn(
                "h-9 border-border/80 bg-card pr-9 pl-9 shadow-xs md:text-[13px] dark:bg-card/80",
                !query && !isMac && "pr-16",
              )}
            />
            {query ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-label="Clear search"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
              >
                <X />
              </Button>
            ) : (
              <Key
                className={cn(
                  "pointer-events-none absolute right-2 top-1/2 h-5 -translate-y-1/2 text-[10px]",
                  !held && "bg-transparent text-muted-foreground shadow-none",
                )}
              >
                {combo("F")}
              </Key>
            )}
          </div>
          <Button
            variant="outline"
            size="lg"
            className={cn(
              "no-drag gap-2 border-border/80 bg-card px-3 text-[13px] shadow-xs dark:bg-card/80",
              filtersOpen &&
                "border-ring/40 bg-ring/10 text-ring hover:bg-ring/15 hover:text-ring dark:border-ring/40 dark:bg-ring/10",
            )}
            aria-label="Filters"
            aria-pressed={filtersOpen}
            onClick={toggleFilters}
          >
            <SlidersHorizontal className="size-[15px]" />
            <span>Filters</span>
            {picked > 0 && <span className="text-xs tabular-nums">{picked}</span>}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="lg"
                className="no-drag gap-1.5 bg-brand-blue px-3 text-[13px] text-white shadow-xs hover:bg-brand-blue/90 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                <Plus className="size-4" /> Add <ChevronDown className="size-3.5 opacity-80" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-72">
              <DropdownMenuItem onClick={() => setDialog({ kind: "import" })}>
                <Import /> Import from this machine
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setDialog({ kind: "sso" })}>
                <ShieldCheck /> AWS Identity Center portal
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setDialog({ kind: "assume" })}
                disabled={!workspace.sessions.some((s) => s.aws)}
              >
                <Waypoints /> AWS assume role
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog({ kind: "iam" })}>
                <KeyRound /> AWS IAM user access key
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog({ kind: "aws-login" })}>
                <LogIn /> AWS console login
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setDialog({ kind: "azure" })}>
                <Cloud /> Azure tenant
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setDialog({ kind: "gcp" })}>
                <Cloud /> Google Cloud account
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setDialog({ kind: "gcp-impersonate" })}
                disabled={!workspace.integrations.some((i) => i.gcp)}
              >
                <UserCog /> GCP service account impersonation
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* The sidebar footer holds Settings; with the sidebar away the header takes it. */}
          {sidebarHidden && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="no-drag"
              aria-label="Settings"
              onClick={() => setDialog({ kind: "settings" })}
            >
              <SettingsIcon className="size-4" />
            </Button>
          )}
        </header>
        {filtersOpen && (
          <FilterBar
            sessions={refinable}
            integrations={workspace.integrations}
            tags={tags}
            value={refine}
            onChange={setRefine}
          />
        )}

        {/* The scroll box stays put. Between two lists the table stays mounted
            and only rows that change fade, so the header holds still. An empty
            state crossfades in and out; popLayout lifts the old content out of
            the flow so the new content never jumps. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={sessions.length === 0 ? `empty:${filter ?? "all"}` : "list"}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: [0.25, 0.1, 0.25, 1] }}
              className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-5"
            >
              {integration && !isLoggedIn(integration) && sessions.length > 0 && (
                <p className="mb-3 px-1 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{integration.alias}</span> is signed out. Start a role
                  to sign in.
                </p>
              )}
              {sessions.length === 0 ? (
                <Empty
                  hasAny={workspace.sessions.length > 0}
                  integration={integration ?? null}
                  onImport={() => setDialog({ kind: "import" })}
                  onConnect={() => setDialog({ kind: "sso" })}
                  onSignIn={(integ) =>
                    integ.cloud === CloudKind.CloudGCP
                      ? run("Synced", () => api.SyncGCP(integ.id))
                      : setDialog({ kind: "login", integration: integ })
                  }
                  onSync={(integ) =>
                    run("Synced", () =>
                      integ.cloud === CloudKind.CloudAzure
                        ? api.SyncAzure(integ.id)
                        : integ.cloud === CloudKind.CloudGCP
                          ? api.SyncGCP(integ.id)
                          : api.SyncSSO(integ.id),
                    )
                  }
                />
              ) : (
                <SessionTable
                  scrollBox={scrollBox}
                  sessions={sessions}
                  workspace={workspace}
                  searching={query.trim() !== ""}
                  widths={widths}
                  onWidths={setWidths}
                  onNeedsLogin={needsLogin}
                  onNeedsSessionLogin={needsSessionLogin}
                  onTagClick={(tag) => setFilter(`tag:${tag}`)}
                  shadows={workspace.shadowedProfiles ?? undefined}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </section>

      <AddSSODialog
        open={dialog?.kind === "sso"}
        onClose={() => setDialog(null)}
        onLogin={(integ) => setDialog({ kind: "login", integration: integ })}
      />
      <AddAssumeRoleDialog open={dialog?.kind === "assume"} onClose={() => setDialog(null)} workspace={workspace} />
      <AddIAMUserDialog
        open={dialog?.kind === "iam"}
        onClose={() => setDialog(null)}
        defaultRegion={workspace.settings?.defaultRegion ?? "us-east-1"}
      />
      <AddAWSLoginDialog
        open={dialog?.kind === "aws-login"}
        onClose={() => setDialog(null)}
        defaultRegion={workspace.settings?.defaultRegion ?? "us-east-1"}
      />
      <SessionLoginDialog
        session={dialog?.kind === "session-login" ? dialog.session : null}
        onClose={() => {
          setDialog(null);
          pendingStart.current = null;
        }}
        onDone={() => {
          const id = pendingStart.current;
          if (id) {
            pendingStart.current = null;
            api
              .Start(id, "")
              .then(() => toast.success("Started"))
              .catch((e) => toast.error(errorMessage(e)));
          }
        }}
      />
      <AddAzureDialog
        open={dialog?.kind === "azure"}
        onClose={() => setDialog(null)}
        onLogin={(integ) => setDialog({ kind: "login", integration: integ })}
      />
      <AddGCPDialog open={dialog?.kind === "gcp"} onClose={() => setDialog(null)} />
      <AddGCPImpersonationDialog
        open={dialog?.kind === "gcp-impersonate"}
        onClose={() => setDialog(null)}
        workspace={workspace}
      />
      <LoginDialog
        integration={dialog?.kind === "login" ? dialog.integration : null}
        onClose={() => {
          setDialog(null);
          pendingStart.current = null;
        }}
        onDone={(integ) => {
          // A sign-in that a session start asked for keeps the current filter;
          // a direct sign-in shows the integration's sessions.
          const id = pendingStart.current;
          if (!id) {
            setFilter(integ.id);
            return;
          }
          pendingStart.current = null;
          api
            .Start(id, "")
            .then(() => toast.success("Started"))
            .catch((e) => toast.error(errorMessage(e)));
        }}
      />
      <SettingsDialog
        open={dialog?.kind === "settings"}
        tab={dialog?.kind === "settings" ? dialog.tab : undefined}
        onClose={() => setDialog(null)}
      />
      <ShortcutsDialog open={dialog?.kind === "shortcuts"} onClose={() => setDialog(null)} />
      <ImportDialog
        open={dialog?.kind === "import"}
        onClose={() => setDialog(null)}
        workspace={workspace}
        onLogin={(integ) => setDialog({ kind: "login", integration: integ })}
      />
      <RenameDialog
        target={
          dialog?.kind === "rename"
            ? {
                kind: "integration",
                id: dialog.integration.id,
                name: dialog.integration.alias,
                save: (n) => api.RenameIntegration(dialog.integration.id, n),
                description:
                  [
                    orgNote(dialog.integration),
                    dialog.integration.awsSso
                      ? "Change the name or the start URL of the portal."
                      : orgNote(dialog.integration) && "Only the display name changes.",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined,
                ...(dialog.integration.awsSso && {
                  details: [
                    {
                      label: "Start URL",
                      value: dialog.integration.awsSso.startUrl,
                      save: (u) => api.SetStartURL(dialog.integration.id, u),
                      note: "A different portal signs you out. After you sign in and sync, rolle removes the sessions that the new portal does not have.",
                    },
                  ],
                }),
              }
            : null
        }
        onClose={() => setDialog(null)}
      />
      <TagDialog
        target={dialog?.kind === "tag" ? dialog.target : null}
        onClose={() => setDialog(null)}
        onRenamed={(from, to) => setFilter((f) => (f === `tag:${from}` ? `tag:${to}` : f))}
      />
    </div>
  );
}

function SideItem({
  active,
  onClick,
  label,
  count,
  dot,
  icon,
  trailing,
  hint,
  managed,
  dropping,
  popped,
  accent,
  dropLine,
  ...rest
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count?: number;
  dot?: "ok" | "off";
  icon?: React.ReactNode;
  trailing?: React.ReactNode;
  /** Shortcut badge shown while the modifier is held. */
  hint?: string;
  /** Says that the organization manages the item: shows a building icon with this text as its hover title. */
  managed?: string;
  /** A drag hovers over this item. */
  dropping?: boolean;
  /** A drop just landed here; plays the pop. */
  popped?: boolean;
  /** Color of the pop's ring. Defaults to the focus ring. */
  accent?: string;
  /** A dragged item would land above or below this one; draws the line. */
  dropLine?: "before" | "after";
} & React.ComponentProps<"div">) {
  // The count before the drop. The bump waits for the new number instead of
  // playing on the old one and again when the new one arrives.
  const [countAtPop, setCountAtPop] = useState(count);
  if (!popped && countAtPop !== count) setCountAtPop(count);
  // The dot alone is colour only. Its slot's title names the state on hover,
  // and the hidden text below describes the button for assistive tech.
  const state = dot && (dot === "ok" ? "Signed in" : "Signed out");
  const describedBy = useId();
  return (
    <div
      {...rest}
      style={accent ? ({ "--pop-color": accent } as React.CSSProperties) : undefined}
      className={cn(
        "group relative flex items-center rounded-lg transition-colors",
        active
          ? "bg-brand-blue/10 font-semibold text-brand-blue dark:bg-ring/15 dark:text-ring"
          : "text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
        dropping && "bg-sidebar-accent/60 text-foreground ring-1 ring-ring",
        popped && "drop-pop",
      )}
    >
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "page" : undefined}
        aria-describedby={state || managed ? describedBy : undefined}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
      >
        {/* Fixed slot for the icon or the dot keeps every label in one column. */}
        <span title={state || undefined} className="flex size-4 shrink-0 items-center justify-center">
          {icon}
          {dot && (
            <span
              aria-hidden
              className={cn(
                "size-[7px] rounded-full",
                dot === "ok" ? "bg-emerald-500 dark:bg-brand-green" : "border border-muted-foreground/70",
              )}
            />
          )}
        </span>
        <span className="truncate">{label}</span>
        {/* Out of the button's name; the hidden description says the same. */}
        {managed && (
          <span aria-hidden title={managed} data-managed className="flex shrink-0">
            <Building2 className="size-3 text-muted-foreground/70" />
          </span>
        )}
        {count !== undefined && (
          <span
            // The key remounts the badge when the count changes, so the bump
            // plays on the new number.
            key={count}
            className={cn(
              "ml-auto min-w-5 rounded-md px-1.5 text-center text-[11px] leading-[18px] font-medium tabular-nums",
              active ? "bg-brand-blue/10 dark:bg-ring/15" : "text-muted-foreground",
              hint && "invisible",
              popped && count !== countAtPop && "count-bump",
            )}
          >
            {count}
          </span>
        )}
      </button>
      {(state || managed) && (
        <span id={describedBy} hidden>
          {[state, managed].filter(Boolean).join(". ")}
        </span>
      )}
      {trailing && <span className="mr-1 flex size-6 shrink-0 items-center justify-center">{trailing}</span>}
      {hint && (
        <Key className="pointer-events-none absolute right-1.5 top-1/2 h-5 -translate-y-1/2 text-[10px]">{hint}</Key>
      )}
      {dropLine && (
        <span
          aria-hidden
          data-drop-line={dropLine}
          className={cn(
            "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-ring",
            dropLine === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      )}
    </div>
  );
}

function Empty({
  hasAny,
  integration,
  onImport,
  onConnect,
  onSignIn,
  onSync,
}: {
  hasAny: boolean;
  integration: Integration | null;
  onImport: () => void;
  onConnect: () => void;
  onSignIn: (i: Integration) => void;
  onSync: (i: Integration) => void;
}) {
  // A selected integration gets its own guidance: sign in, or sync when signed in but empty.
  if (integration) {
    const signedIn = isLoggedIn(integration);
    return (
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <GopherMark className="size-24" autoplay />
        <h3 className="mt-5 text-lg font-medium">
          {signedIn ? `No sessions in ${integration.alias}` : `${integration.alias} is signed out`}
        </h3>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">
          {signedIn ? "Sync to discover what this account can reach." : "Sign in to discover its sessions."}
        </p>
        <div className="mt-5 flex gap-2">
          {signedIn ? (
            <Button className="gap-1.5" onClick={() => onSync(integration)}>
              <RefreshCw className="size-4" /> Sync {integration.alias}
            </Button>
          ) : (
            <Button className="gap-1.5" onClick={() => onSignIn(integration)}>
              <LogIn className="size-4" /> Sign in to {integration.alias}
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-1 flex-col items-center justify-center text-center">
      <GopherMark className="size-24" autoplay />
      <h3 className="mt-5 text-lg font-medium">{hasAny ? "Nothing matches" : "No sessions yet"}</h3>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        {hasAny
          ? "Try a different search or filter."
          : "Bring in what your cloud CLIs already know, or connect a cloud from the Add menu."}
      </p>
      {!hasAny && (
        <div className="mt-5 flex gap-2">
          <Button className="gap-1.5" onClick={onImport}>
            <Import className="size-4" /> Import from this machine
          </Button>
          <Button variant="secondary" className="gap-1.5" onClick={onConnect}>
            <ShieldCheck className="size-4" /> Connect AWS Identity Center
          </Button>
        </div>
      )}
    </div>
  );
}
