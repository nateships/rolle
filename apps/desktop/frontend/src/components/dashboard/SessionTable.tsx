import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns3,
  Copy,
  Eye,
  EyeOff,
} from "lucide-react";
import { toast } from "sonner";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ActionItems, type Action } from "@/components/ActionMenu";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyText } from "@/lib/clipboard";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CloudGlyph } from "@/components/Brand";
import { SessionRow } from "./SessionRow";
import { COLUMN_KEYS, DEFAULT_COLUMNS, type ColumnKey, type Columns } from "./columns";
import { api, errorMessage, Kind, Status, type Integration, type Session, type Workspace } from "@/lib/api";
import { cloudOf } from "@/lib/format";
import { cn } from "@/lib/utils";

const cloudOrder = { aws: 0, azure: 1, gcp: 2 } as const;

/** An account with its SSO roles, or a session that stands alone. */
type Row =
  | { key: string; label: string; group: true; integrationId: string; accountId: string; sessions: Session[] }
  | { key: string; label: string; group: false; session: Session };

/** SSO roles group under their account; other sessions stand alone. A flat list puts every session alone. */
export function groupSessions(sessions: Session[], flat = false): Row[] {
  const groups = new Map<string, Row & { group: true }>();
  const rows: Row[] = [];
  for (const s of sessions) {
    if (flat || s.kind !== Kind.KindAWSSSORole || !s.aws?.accountId) {
      rows.push({ key: s.id, label: s.name, group: false, session: s });
      continue;
    }
    const key = `${s.integrationId}:${s.aws.accountId}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        label: s.aws.accountId,
        group: true,
        integrationId: s.integrationId ?? "",
        accountId: s.aws.accountId,
        sessions: [],
      };
      groups.set(key, g);
      rows.push(g);
    }
    g.sessions.push(s);
  }
  for (const g of groups.values()) {
    // The account name is the prefix of any role that still carries its "account/role" name.
    g.label =
      g.sessions
        .map((s) => s.name)
        .find((n) => n.includes("/"))
        ?.split("/")[0] || g.accountId;
    g.sessions.sort((a, b) => (a.aws?.roleName ?? a.name).localeCompare(b.aws?.roleName ?? b.name));
  }
  const cloud = (r: Row) => cloudOf(r.group ? r.sessions[0].kind : r.session.kind);
  return rows.sort((a, b) => cloudOrder[cloud(a)] - cloudOrder[cloud(b)] || a.label.localeCompare(b.label));
}

/** Column widths in pixels for the resizable columns. */
export type ColumnWidths = { profile: number; region: number; state: number };
/** The widths that the user set. A column without one fits its content. */
export type SetWidths = Partial<ColumnWidths>;
/** Starting widths before adapting to a small window or unusually wide content. */
const DEFAULT_WIDTHS: ColumnWidths = { profile: 150, region: 130, state: 130 };
const NARROW_WIDTHS: ColumnWidths = { profile: 86, region: 100, state: 130 };
/** A column never leaves this range. Cells clip what does not fit. */
const MIN_WIDTHS: ColumnWidths = { profile: 70, region: 90, state: 120 };
const MAX_WIDTH = 320;
/** The Session column takes the rest of the row. Keep this much of it for a name. */
const SESSION_MIN = 160;
/** The play and star column, and the Actions column. */
const LEAD_WIDTH = 84;
const ACTIONS_WIDTH = 184;
const MENU_WIDTH = 52;
const COLUMN_LABELS = { session: "Session", profile: "Profile", region: "Region", state: "State" } as const;
const WIDTHS_KEY = "rolle.columns";
const COLUMNS_KEY = "rolle.columns.shown";
const ORDER_KEY = "rolle.columns.order";
const COLLAPSED_KEY = "rolle.collapsed";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Reads stored widths. Earlier builds stored the default width for a column
 * that the user never moved, so a stored default counts as not set. Other
 * widths go into range.
 */
function storedWidths(raw: SetWidths): SetWidths {
  const out: SetWidths = {};
  for (const k of COLUMN_KEYS) {
    const w = raw[k];
    if (typeof w === "number" && w !== DEFAULT_WIDTHS[k]) out[k] = clamp(w, MIN_WIDTHS[k], MAX_WIDTH);
  }
  return out;
}

/** The width that shows the widest cell of a table column in full. It is 0 when there is no layout. */
function contentWidth(table: HTMLTableElement, column: number): number {
  let widest = 0;
  // An account row spans these columns with one cell, so it has no cell at this position.
  for (const cell of table.querySelectorAll(`tr > :nth-child(${column + 1})`)) {
    // Measure the full value even when the column is currently clipped.
    const child = cell.firstElementChild;
    const content = child ? Math.max(child.getBoundingClientRect().width, child.scrollWidth) : 0;
    const style = getComputedStyle(cell);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    widest = Math.max(widest, Math.ceil(content + padding));
  }
  return widest;
}

/**
 * The widths of the columns that the user did not set. Each column grows from
 * its default width until its widest cell shows in full. The growth stops at
 * MAX_WIDTH, and it stops when the Session column is down to SESSION_MIN.
 */
function fitWidths(table: HTMLTableElement, shown: ColumnKey[], set: SetWidths) {
  // Measure the viewport even if the user's widths made the table scroll.
  // Use the defaults for the breakpoint so dragging a divider never moves the actions.
  const available = table.parentElement!.clientWidth;
  const full = LEAD_WIDTH + ACTIONS_WIDTH + SESSION_MIN + shown.reduce((n, k) => n + DEFAULT_WIDTHS[k], 0);
  const narrow = available > 0 && available < full;
  const fit = { ...(narrow ? NARROW_WIDTHS : DEFAULT_WIDTHS) };
  // Give names priority over unused space around a short profile. A long
  // profile can still grow during the measurement pass below.
  if (available >= full) fit.profile = Math.min(NARROW_WIDTHS.profile + available - full, DEFAULT_WIDTHS.profile);
  let room = available - LEAD_WIDTH - (narrow ? MENU_WIDTH : ACTIONS_WIDTH) - SESSION_MIN;
  for (const k of shown) room -= set[k] ?? fit[k];
  shown.forEach((k, i) => {
    if (set[k] !== undefined) return;
    // The first two table columns are the play column and the Session column.
    const grow = clamp(Math.min(contentWidth(table, i + 2), MAX_WIDTH) - fit[k], 0, Math.max(0, room));
    fit[k] += grow;
    room -= grow;
  });
  return { ...fit, narrow };
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

/** The column widths that the user set, shared by every table on the page and kept between launches. */
export function useColumnWidths() {
  const [widths, setWidths] = useState<SetWidths>(() => storedWidths(readJSON<SetWidths>(WIDTHS_KEY, {})));
  useEffect(() => {
    try {
      localStorage.setItem(WIDTHS_KEY, JSON.stringify(widths));
    } catch {
      /* storage is optional */
    }
  }, [widths]);
  return [widths, setWidths] as const;
}

/** Which optional columns show, kept between launches. */
function useColumns() {
  const [columns, setColumns] = useState<Columns>(() => readJSON(COLUMNS_KEY, DEFAULT_COLUMNS));
  useEffect(() => {
    try {
      localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns));
    } catch {
      /* storage is optional */
    }
  }, [columns]);
  return [columns, setColumns] as const;
}

/** The order of the optional columns, kept between launches. */
function useColumnOrder() {
  const [order, setOrder] = useState<ColumnKey[]>(() => {
    const stored = readJSON<{ order: ColumnKey[] }>(ORDER_KEY, { order: COLUMN_KEYS }).order;
    // Only an order that has each column one time is valid.
    const valid =
      Array.isArray(stored) && stored.length === COLUMN_KEYS.length && COLUMN_KEYS.every((k) => stored.includes(k));
    return valid ? stored : COLUMN_KEYS;
  });
  useEffect(() => {
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify({ order }));
    } catch {
      /* storage is optional */
    }
  }, [order]);
  return [order, setOrder] as const;
}

function useCollapsed() {
  const [collapsed, setCollapsed] = useState<string[]>(
    () => readJSON<{ keys: string[] }>(COLLAPSED_KEY, { keys: [] }).keys,
  );
  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify({ keys: collapsed }));
    } catch {
      /* storage is optional */
    }
  }, [collapsed]);
  const toggle = (keys: string[]) =>
    setCollapsed((current) => {
      const next = new Set(current);
      const expand = keys.every((key) => next.has(key));
      for (const key of keys) {
        if (expand) next.delete(key);
        else next.add(key);
      }
      return [...next];
    });
  return [collapsed, toggle] as const;
}

/** A column to sort by and the direction; null keeps the default order. */
export type Sort = { key: "session" | "profile" | "region" | "state"; dir: "asc" | "desc" } | null;
const SORT_KEY = "rolle.sort";

function useSort() {
  const [sort, setSort] = useState<Sort>(() => readJSON<{ sort: Sort }>(SORT_KEY, { sort: null }).sort);
  useEffect(() => {
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify({ sort }));
    } catch {
      /* storage is optional */
    }
  }, [sort]);
  return [sort, setSort] as const;
}

/**
 * Orders rows by a column. An account row takes the place of its first role in
 * that order, and its roles follow the same order. Sorting by state puts the
 * active sessions first, soonest to expire on top, then the rest by name.
 */
export function sortRows(rows: Row[], sort: Sort): Row[] {
  if (!sort) return rows;
  const dir = sort.dir === "asc" ? 1 : -1;
  const text = (s: Session) =>
    sort.key === "profile"
      ? s.aws
        ? s.aws.profile || "default"
        : ""
      : sort.key === "region"
        ? (s.region ?? "")
        : s.name;
  const due = (s: Session) =>
    s.status === Status.StatusActive ? Date.parse(s.expires ?? "") || Number.MAX_SAFE_INTEGER : Number.MAX_VALUE;
  const cmp = (a: Session, b: Session) =>
    (sort.key === "state" ? due(a) - due(b) : text(a).localeCompare(text(b))) || a.name.localeCompare(b.name);
  const sorted = rows.map((r) => (r.group ? { ...r, sessions: [...r.sessions].sort((a, b) => cmp(a, b) * dir) } : r));
  const first = (r: Row) => (r.group ? r.sessions[0] : r.session);
  return sorted.sort((a, b) => cmp(first(a), first(b)) * dir);
}

type TableProps = {
  sessions: Session[];
  scrollBox?: React.Ref<HTMLDivElement>;
  workspace: Workspace;
  /** A search is in progress: every account shows its matching roles. */
  searching?: boolean;
  /** The widths that the user set. The table fits the other columns to their content. */
  widths: SetWidths;
  onWidths: (w: SetWidths) => void;
  onNeedsLogin: (i: Integration, startId?: string) => void;
  /** A console login session needs its browser sign-in before it starts. */
  onNeedsSessionLogin?: (s: Session) => void;
  /** A tag chip on a row was clicked; the dashboard filters by it. */
  onTagClick?: (tag: string) => void;
  /** Profile name to the file whose static keys shadow it. */
  shadows?: Record<string, string | undefined>;
};

export function SessionTable({
  sessions,
  scrollBox,
  workspace,
  searching,
  widths,
  onWidths,
  onNeedsLogin,
  onNeedsSessionLogin,
  onTagClick,
  shadows,
}: TableProps) {
  const [collapsed, toggle] = useCollapsed();
  const [sort, setSort] = useSort();
  const [columns, setColumns] = useColumns();
  const [order, setOrder] = useColumnOrder();
  // Settings → Appearance: one row per role, and one line per row.
  const flat = !!workspace.settings?.flatList;
  const compact = !!workspace.settings?.compact;
  const rows = useMemo(() => sortRows(groupSessions(sessions, flat), sort), [sessions, sort, flat]);
  const accounts = rows.filter((r) => r.group).map((r) => r.key);
  const closed = useMemo(() => new Set(collapsed), [collapsed]);
  const allClosed = accounts.every((key) => closed.has(key));
  const toggleLabel = allClosed ? "Expand all accounts" : "Collapse all accounts";
  // The optional columns on show, in table order.
  const shown = order.filter((k) => columns[k]);
  // A hidden column stops sorting the table; the header could not show it.
  const showColumn = (key: ColumnKey, on: boolean) => {
    setColumns({ ...columns, [key]: on });
    if (!on && sort?.key === key) setSort(null);
  };

  // Fit the columns when the table mounts, when it changes size, and when the
  // content of a cell changes.
  const tableRef = useRef<HTMLTableElement>(null);
  const [fit, setFit] = useState({ ...DEFAULT_WIDTHS, narrow: false });
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const measure = () => {
      const next = fitWidths(
        table,
        order.filter((k) => columns[k]),
        widths,
      );
      setFit((prev) => (next.narrow === prev.narrow && COLUMN_KEYS.every((k) => next[k] === prev[k]) ? prev : next));
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(table.parentElement!);
    const changed = new MutationObserver(measure);
    changed.observe(table, { childList: true, characterData: true, subtree: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [columns, order, widths]);
  // The width of each column on screen.
  const actual: ColumnWidths = { ...fit, ...widths };
  const actionsWidth = fit.narrow ? MENU_WIDTH : ACTIONS_WIDTH;
  const minWidth = LEAD_WIDTH + SESSION_MIN + actionsWidth + shown.reduce((sum, k) => sum + actual[k], 0);

  // A header click sorts ascending, again descending, a third time clears it.
  function sortButton(key: NonNullable<Sort>["key"]) {
    const on = sort?.key === key;
    const Arrow = !on ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => setSort(!on ? { key, dir: "asc" } : sort.dir === "asc" ? { key, dir: "desc" } : null)}
        className={cn(
          "group -mx-1 inline-flex items-center gap-1 rounded px-1 hover:text-foreground",
          on && "text-ring",
        )}
      >
        {COLUMN_LABELS[key]}
        <Arrow className={cn("size-3", !on && "opacity-0 group-hover:opacity-70 group-focus-visible:opacity-70")} />
      </button>
    );
  }
  const ariaSort = (key: NonNullable<Sort>["key"]) =>
    sort?.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none";

  // A divider between two columns. Dragging it moves the boundary under the
  // pointer. The left column grows by the amount the right column loses, so no
  // other column moves. Both columns stay in range. The Session column has no
  // fixed width, so its divider (no `left`) only sets Profile and keeps
  // SESSION_MIN of Session. A dragged column keeps its width. Double-click
  // makes both columns fit their content again.
  function resizer(right: keyof ColumnWidths, left?: keyof ColumnWidths) {
    return (
      <span
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${COLUMN_LABELS[left ?? "session"]} column`}
        aria-valuenow={left && actual[left]}
        onDoubleClick={() => {
          const next = { ...widths };
          delete next[right];
          if (left) delete next[left];
          onWidths(next);
        }}
        onMouseDown={(e) => {
          e.preventDefault();
          const startX = e.clientX;
          const start = actual;
          // The bounds on dx do not change during a drag. Compute them once.
          let lo = start[right] - MAX_WIDTH;
          let hi = start[right] - MIN_WIDTHS[right];
          if (left) {
            lo = Math.max(lo, MIN_WIDTHS[left] - start[left]);
            hi = Math.min(hi, MAX_WIDTH - start[left]);
          } else {
            // The header cell is as wide as the Session column. An unmeasured
            // header (no layout yet) puts no ceiling on Profile. A column that
            // is already too narrow can still grow, so the floor is at most 0.
            const session = e.currentTarget.parentElement?.clientWidth || Infinity;
            lo = Math.max(lo, Math.min(0, SESSION_MIN - session));
          }
          const move = (ev: MouseEvent) => {
            const dx = clamp(ev.clientX - startX, lo, hi);
            onWidths({ ...widths, ...(left && { [left]: start[left] + dx }), [right]: start[right] - dx });
          };
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
        className="absolute inset-y-2 -right-1.5 z-10 w-3 cursor-col-resize select-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-border/60 before:transition-colors hover:before:w-0.5 hover:before:bg-border active:before:w-0.5 active:before:bg-ring"
      />
    );
  }

  // Drag a header sideways to move its column. The column changes places with
  // a neighbor when the pointer goes past the middle of that neighbor. Session
  // and Actions do not move.
  const [dragging, setDragging] = useState<ColumnKey | null>(null);
  function reorder(key: ColumnKey) {
    return (e: React.MouseEvent<HTMLTableCellElement>) => {
      // The dividers have their own drag.
      if (e.button !== 0 || (e.target as Element).closest("[role=separator]")) return;
      e.preventDefault();
      const row = e.currentTarget.parentElement;
      const startX = e.clientX;
      let current = order;
      let moved = false;
      const middle = (k: ColumnKey) => {
        const r = row?.querySelector(`[data-column=${k}]`)?.getBoundingClientRect();
        return r ? r.left + r.width / 2 : NaN;
      };
      const move = (ev: MouseEvent) => {
        // A small movement is a click, which sorts.
        if (!moved && Math.abs(ev.clientX - startX) < 4) return;
        moved = true;
        setDragging(key);
        const on = current.filter((k) => columns[k]);
        const i = on.indexOf(key);
        const other = ev.clientX > middle(on[i + 1]) ? on[i + 1] : ev.clientX < middle(on[i - 1]) ? on[i - 1] : null;
        if (!other) return;
        current = current.map((k) => (k === key ? other : k === other ? key : k));
        setOrder(current);
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        setDragging(null);
        if (!moved) return;
        // The mouseup can end in a click on the header button. Stop that click, so the drag does not sort.
        const stop = (ev: MouseEvent) => ev.stopPropagation();
        window.addEventListener("click", stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", stop, { capture: true }));
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    };
  }

  // Actions have a fixed width, so the last divider only marks the boundary.
  const divider = <span aria-hidden="true" className="absolute inset-y-2 -right-px w-px bg-border/60" />;

  // Both pickers stay open for multiple changes.
  const columnProps = (key: ColumnKey) => ({
    checked: columns[key],
    onCheckedChange: (on: boolean) => showColumn(key, on),
    onSelect: (e: Event) => e.preventDefault(),
  });

  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/75 bg-card shadow-xs">
      {/* Cells clip what does not fit. `clip` (not `hidden`) keeps a cell from scrolling when a clipped child takes focus. */}
      <Table
        ref={tableRef}
        containerRef={scrollBox}
        style={{ minWidth }}
        className={cn("table-fixed [&_td]:overflow-clip", compact && "[&_td]:py-1")}
      >
        <colgroup>
          <col style={{ width: LEAD_WIDTH }} />
          <col />
          {shown.map((k) => (
            <col key={k} style={{ width: actual[k] }} />
          ))}
          <col style={{ width: actionsWidth }} />
        </colgroup>
        <TableHeader className="sticky top-0 z-10 bg-card shadow-[0_1px_var(--border)] [&_th]:bg-muted/45 [&_th]:px-3 [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground">
          {/* Right-click the header row to choose the columns. */}
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <TableRow className="hover:bg-transparent">
                <TableHead>
                  {accounts.length > 0 && !searching && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title={toggleLabel}
                      aria-label={toggleLabel}
                      onClick={() => toggle(accounts)}
                    >
                      {allClosed ? <ChevronsUpDown /> : <ChevronsDownUp />}
                    </Button>
                  )}
                </TableHead>
                <TableHead aria-sort={ariaSort("session")} className="relative">
                  {sortButton("session")}
                  {shown.length > 0 ? resizer(shown[0]) : divider}
                </TableHead>
                {shown.map((k, i) => (
                  <TableHead
                    key={k}
                    data-column={k}
                    aria-sort={ariaSort(k)}
                    onMouseDown={reorder(k)}
                    className={cn("relative", dragging === k && "bg-accent/60")}
                  >
                    {sortButton(k)}
                    {i + 1 < shown.length ? resizer(shown[i + 1], k) : divider}
                  </TableHead>
                ))}
                <TableHead>
                  <div className="flex items-center justify-end gap-2">
                    <span className={fit.narrow ? "sr-only" : undefined}>Actions</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" title="Choose columns" aria-label="Choose columns">
                          <Columns3 className="size-[15px]" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-40">
                        <DropdownMenuLabel>Columns</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        {COLUMN_KEYS.map((k) => (
                          <DropdownMenuCheckboxItem key={k} {...columnProps(k)}>
                            {COLUMN_LABELS[k]}
                          </DropdownMenuCheckboxItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </TableHead>
              </TableRow>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-40">
              <ContextMenuLabel>Columns</ContextMenuLabel>
              <ContextMenuSeparator />
              {COLUMN_KEYS.map((k) => (
                <ContextMenuCheckboxItem key={k} {...columnProps(k)}>
                  {COLUMN_LABELS[k]}
                </ContextMenuCheckboxItem>
              ))}
            </ContextMenuContent>
          </ContextMenu>
        </TableHeader>
        <TableBody>
          {rows.flatMap((r) => {
            if (!r.group)
              return [
                <SessionRow
                  key={r.key}
                  session={r.session}
                  narrow={fit.narrow}
                  workspace={workspace}
                  columns={shown}
                  onNeedsLogin={onNeedsLogin}
                  onNeedsSessionLogin={onNeedsSessionLogin}
                  onTagClick={onTagClick}
                  shadows={shadows}
                />,
              ];
            const open = searching || !closed.has(r.key);
            const out = [
              <AccountRow
                key={r.key}
                row={r}
                open={open}
                compact={compact}
                span={shown.length + 2}
                onToggle={searching ? undefined : () => toggle([r.key])}
              />,
            ];
            if (open)
              out.push(
                ...r.sessions.map((s, index) => (
                  <SessionRow
                    key={s.id}
                    session={s}
                    workspace={workspace}
                    columns={shown}
                    nested
                    lastRole={index === r.sessions.length - 1}
                    narrow={fit.narrow}
                    onNeedsLogin={onNeedsLogin}
                    onNeedsSessionLogin={onNeedsSessionLogin}
                    onTagClick={onTagClick}
                    shadows={shadows}
                  />
                )),
              );
            return out;
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function AccountRow({
  row,
  open,
  compact,
  span,
  onToggle,
}: {
  row: Row & { group: true };
  open: boolean;
  compact: boolean;
  /** How many columns the label spans: Session, the optional columns, and Actions. */
  span: number;
  /** Search keeps matches open without changing the stored collapse state. */
  onToggle?: () => void;
}) {
  const active = row.sessions.filter((s) => s.status === Status.StatusActive).length;
  const allHidden = row.sessions.every((s) => s.hidden);
  const actions: Action[] = [
    {
      label: "Copy account ID",
      icon: <Copy />,
      onSelect: () =>
        void copyText(row.accountId)
          .then(() => toast.success("Copied", { description: row.accountId }))
          .catch((e) => toast.error(errorMessage(e))),
    },
    {
      label: allHidden ? "Unhide account" : "Hide account",
      icon: allHidden ? <Eye /> : <EyeOff />,
      onSelect: () =>
        void api
          .SetAccountHidden(row.integrationId, row.accountId, !allHidden)
          .catch((e) => toast.error(errorMessage(e))),
    },
  ];
  if (onToggle)
    actions.unshift({
      label: open ? "Collapse" : "Expand",
      icon: open ? <ChevronsDownUp /> : <ChevronsUpDown />,
      onSelect: onToggle,
    });
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <motion.tr
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.15 }}
          onClick={onToggle}
          className={cn(
            "select-none border-b border-border/50 bg-muted/55 transition-colors",
            onToggle && "cursor-pointer hover:bg-muted",
          )}
        >
          <TableCell className="pl-3 pr-0">
            {/* The row toggles on click; this button gives the keyboard the same control. */}
            <button
              type="button"
              disabled={!onToggle}
              aria-expanded={open}
              aria-label={`${open ? "Collapse" : "Expand"} ${row.label}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggle?.();
              }}
              className="flex size-7 items-center justify-center rounded-md text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
            </button>
          </TableCell>
          <TableCell colSpan={span} className="px-3">
            <div className="flex items-center gap-2.5">
              <CloudGlyph cloud="aws" className={compact ? "size-6 p-1" : "rounded-lg border-border/70 shadow-xs"} />
              <p className="truncate text-sm font-semibold" title={row.label}>
                {row.label}
              </p>
              <p className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {row.accountId} · {row.sessions.length} {row.sessions.length === 1 ? "role" : "roles"}
              </p>
              {active > 0 && (
                <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <span className="size-1.5 rounded-full bg-emerald-500 dark:bg-brand-green" />
                  {active} active
                </span>
              )}
            </div>
          </TableCell>
        </motion.tr>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        <ActionItems actions={actions} menu="context" />
      </ContextMenuContent>
    </ContextMenu>
  );
}
