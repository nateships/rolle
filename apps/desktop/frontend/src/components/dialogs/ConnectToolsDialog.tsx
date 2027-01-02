import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, Play, Plus } from "lucide-react";
import { toast } from "sonner";
import { CommandLineInstall, InstalledMark, SetupRow } from "@/components/CommandLine";
import { RegionSelect } from "@/components/RegionSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage, Status, type ClusterLink, type RegistryLink, type Session } from "@/lib/api";
import { cloudOf } from "@/lib/format";

const CODE = "whitespace-nowrap rounded bg-muted px-1 py-px font-mono text-[10px]";
const CLUSTERS: Record<string, string> = { aws: "EKS", azure: "AKS", gcp: "GKE" };

/** Sets up kubectl and docker to sign in with a session. */
export function ConnectToolsDialog({
  session,
  defaultRegion,
  starting,
  onStart,
  onClose,
}: {
  session: Session | null;
  /** The region of an AWS session that has none. */
  defaultRegion?: string;
  starting: boolean;
  onStart: () => void;
  onClose: () => void;
}) {
  const aws = cloudOf(session?.kind ?? "") === "aws";
  return (
    <Dialog open={!!session} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect tools</DialogTitle>
          <DialogDescription className="break-words">
            {aws ? "kubectl and docker sign" : "kubectl signs"} in with {session?.name} while it is active.
          </DialogDescription>
        </DialogHeader>
        {session?.status === Status.StatusActive ? (
          <Tools key={session.id} session={session} aws={aws} initialRegion={session.region || defaultRegion || ""} />
        ) : (
          <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">
              Start the session to see its {aws ? "clusters and registries" : "clusters"}.
            </p>
            <Button size="sm" className="shrink-0" disabled={starting} onClick={onStart}>
              {starting ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} Start
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Tools({ session, aws, initialRegion }: { session: Session; aws: boolean; initialRegion: string }) {
  const [region, setRegion] = useState(initialRegion);
  return (
    <>
      {aws && <RegionSelect value={region} onChange={setRegion} />}
      <Clusters key={`clusters-${region}`} session={session} region={aws ? region : ""} />
      {aws && <Registries key={`registries-${region}`} session={session} region={region} />}
      <div className="divide-y overflow-hidden rounded-lg border">
        <CommandLineInstall row hint={`${aws ? "docker" : "kubectl"} runs it to sign in.`} />
        <p className="bg-muted/40 px-3 py-2 text-[11px] leading-4 text-muted-foreground">
          If you set <code className={CODE}>KUBECONFIG</code>
          {aws && (
            <>
              {" "}
              or <code className={CODE}>DOCKER_CONFIG</code>
            </>
          )}
          , use <code className={CODE}>rolle kube add</code>
          {aws && (
            <>
              {" "}
              or <code className={CODE}>rolle docker add</code>
            </>
          )}{" "}
          in a terminal.
        </p>
      </div>
    </>
  );
}

/**
 * Loads a list, and runs one action at a time on its rows. busy is the row
 * that an action changes.
 */
function useList<T>(load: () => Promise<T>) {
  const [list, setList] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    try {
      const next = await load();
      if (!mounted.current) return;
      setList(next);
      setError("");
    } catch (e) {
      if (mounted.current) setError(errorMessage(e));
    }
  }, [load]);

  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  async function run(id: string, action: () => Promise<unknown>, done: string) {
    setBusy(id);
    try {
      await action();
      toast.success(done);
    } catch (e) {
      const msg = errorMessage(e);
      if (msg !== "cancelled") toast.error(msg);
    } finally {
      await reload();
      if (mounted.current) setBusy("");
    }
  }

  const retry = () => {
    setError("");
    setList(null);
    void reload();
  };
  return { list, error, busy, run, retry };
}

function Clusters({ session, region }: { session: Session; region: string }) {
  const load = useCallback(async () => (await api.SessionClusters(session.id, region)) ?? [], [session.id, region]);
  const { list, error, busy, run, retry } = useList<ClusterLink[]>(load);
  const kind = CLUSTERS[cloudOf(session.kind)];
  return (
    <Section title="Kubernetes clusters">
      {error ? (
        <Failed what="clusters" error={error} onRetry={retry} />
      ) : !list ? (
        <Loading what="clusters" />
      ) : !list.length ? (
        <Note>{region ? `No ${kind} clusters in ${region}.` : `No ${kind} clusters found.`}</Note>
      ) : (
        list.map((c) => (
          <ToolRow
            key={c.endpoint}
            label={c.name}
            hint={
              <p>
                {c.location}
                {c.current && " · Current context"}
                {c.context && !c.current && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className="rounded-sm underline underline-offset-3 hover:text-foreground disabled:opacity-50"
                      aria-label={`Make ${c.name} the current context`}
                      disabled={!!busy}
                      onClick={() =>
                        void run(`use ${c.endpoint}`, () => api.UseCluster(c.context!), `kubectl now uses ${c.context}`)
                      }
                    >
                      Make current
                    </button>
                  </>
                )}
              </p>
            }
            added={!!c.context}
            busy={busy === c.endpoint}
            disabled={!!busy}
            onAdd={() =>
              void run(
                c.endpoint,
                () => api.AddCluster(session.id, region, c.endpoint),
                `${c.name} added to your kubeconfig`,
              )
            }
            onRemove={() =>
              void run(c.endpoint, () => api.RemoveCluster(c.context!), `${c.name} removed from your kubeconfig`)
            }
          />
        ))
      )}
    </Section>
  );
}

function Registries({ session, region }: { session: Session; region: string }) {
  // The registry of the account, and the others that already use the session.
  const load = useCallback(async () => {
    const [host, all] = await Promise.all([api.SessionRegistry(session.id, region), api.Registries()]);
    const links = all ?? [];
    const own: RegistryLink = links.find((l) => l.host === host) ?? { host, ready: false };
    return [own, ...links.filter((l) => l.host !== host && l.sessionId === session.id)];
  }, [session.id, region]);
  const { list, error, busy, run, retry } = useList<RegistryLink[]>(load);
  return (
    <Section title="Container registries">
      {error ? (
        <Failed what="registries" error={error} onRetry={retry} />
      ) : !list ? (
        <Loading what="registries" />
      ) : (
        list.map((r) => {
          const added = r.ready && r.sessionId === session.id;
          return (
            <ToolRow
              key={r.host}
              label="Amazon ECR"
              name={r.host}
              hint={
                <>
                  <p className="truncate font-mono text-[11px] leading-4" title={r.host}>
                    {r.host}
                  </p>
                  {!added && r.session && r.sessionId !== session.id && <p>Now signs in with {r.session}.</p>}
                </>
              }
              added={added}
              busy={busy === r.host}
              disabled={!!busy}
              onAdd={() =>
                void run(r.host, () => api.AddRegistry(session.id, r.host), "docker now signs in to this registry")
              }
              onRemove={() =>
                void run(r.host, () => api.RemoveRegistry(r.host), "docker no longer signs in through rolle")
              }
            />
          );
        })
      )}
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 space-y-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="max-h-52 divide-y overflow-y-auto rounded-lg border">{children}</div>
    </section>
  );
}

/** One cluster or registry: Add, or Remove and the mark, as in the agent setup. */
function ToolRow({
  label,
  name = label,
  hint,
  added,
  busy,
  disabled,
  onAdd,
  onRemove,
}: {
  label: string;
  /** Tells the row from the others for a screen reader. */
  name?: string;
  hint: ReactNode;
  added: boolean;
  busy: boolean;
  disabled: boolean;
  onAdd: () => void;
  onRemove: () => void;
}) {
  const spinner = busy && <Loader2 className="size-3.5 animate-spin" />;
  return (
    <SetupRow label={label} hint={hint}>
      {added ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label={`Remove ${name}`}
            disabled={disabled}
            onClick={onRemove}
          >
            {spinner} Remove
          </Button>
          <InstalledMark label="Added" />
        </>
      ) : (
        <Button size="sm" aria-label={`Add ${name}`} disabled={disabled} onClick={onAdd}>
          {spinner || <Plus className="size-3.5" />} Add
        </Button>
      )}
    </SetupRow>
  );
}

// The notes have the height of a row, so the dialog does not jump.
const NOTE = "flex min-h-[62px] items-center gap-2 p-3 text-xs text-muted-foreground";

function Note({ children }: { children: ReactNode }) {
  return <p className={NOTE}>{children}</p>;
}

function Loading({ what }: { what: string }) {
  return (
    <p className={NOTE} role="status">
      <Loader2 className="size-3.5 animate-spin" /> Looking for {what}…
    </p>
  );
}

function Failed({ what, error, onRetry }: { what: string; error: string; onRetry: () => void }) {
  const denied = /access ?denied|not authorized|unauthorized|forbidden|\b403\b/i.test(error);
  return (
    <div className={`${NOTE} justify-between gap-4`} role="alert">
      <p className="line-clamp-3 min-w-0 break-words" title={error}>
        {denied ? `This session does not have permission to list ${what}.` : error}
      </p>
      <Button size="sm" variant="secondary" className="shrink-0" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
