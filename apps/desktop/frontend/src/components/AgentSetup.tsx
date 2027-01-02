import { useCallback, useEffect, useState } from "react";
import { Bot, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CommandLineInstall } from "@/components/CommandLine";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage, type AgentSkill } from "@/lib/api";

/** The button that opens the dialog for the agent skill. */
export function AgentSetup() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" className="gap-1.5" onClick={() => setOpen(true)}>
        <Bot className="size-3.5" /> Set up agents
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Set up coding agents</DialogTitle>
            <DialogDescription>
              Adds a skill file that teaches your agents to start rolle sessions and keep them alive. It updates with
              rolle.
            </DialogDescription>
          </DialogHeader>
          <AgentFolders />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The folders agents read skills from, with what was found checked. */
function AgentFolders() {
  const [folders, setFolders] = useState<AgentSkill[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api
        .AgentSkills()
        .then((all) => {
          const next = all ?? [];
          setFolders(next);
          return next;
        })
        .catch((e) => {
          toast.error(errorMessage(e));
          return [];
        }),
    [],
  );
  useEffect(() => {
    void load().then((all) => setPicked(all.filter((f) => !f.state && f.found?.length).map((f) => f.id)));
  }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await action();
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      // A failed install can have written one of the folders.
      const all = await load();
      setPicked((ids) => ids.filter((id) => all.some((f) => f.id === id && !f.state)));
      setBusy(false);
    }
  }

  if (!folders) return <div className="h-40" aria-busy="true" />;

  return (
    <>
      <div className="divide-y rounded-lg border">
        {folders.map((f) => {
          const found = f.found ?? [];
          const names = (found.length ? found : (f.agents ?? [])).join(", ");
          return (
            <div key={f.id} className="flex items-center gap-3 p-3">
              <label className="flex min-w-0 flex-1 items-start gap-3">
                {!f.state && (
                  <Checkbox
                    className="mt-0.5"
                    aria-label={names}
                    checked={picked.includes(f.id)}
                    disabled={busy}
                    onCheckedChange={(on) =>
                      setPicked((ids) => (on === true ? [...ids, f.id] : ids.filter((id) => id !== f.id)))
                    }
                  />
                )}
                <span className="min-w-0">
                  <span className="block font-medium">{names}</span>
                  <span className="block font-mono text-[11px] break-all text-muted-foreground">{f.path}</span>
                  {!found.length && (
                    <span className="block text-[11px] text-muted-foreground">Not found on this computer.</span>
                  )}
                  {f.state === "external" && (
                    <span className="block text-[11px] text-muted-foreground">
                      Installed another way. rolle does not update or remove it.
                    </span>
                  )}
                  {f.state === "edited" && (
                    <span className="block text-[11px] text-muted-foreground">
                      Edited after rolle installed it. rolle does not update or remove it.
                    </span>
                  )}
                </span>
              </label>
              {f.state && (
                <span className="flex shrink-0 items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <Check className="size-3.5" /> Installed
                </span>
              )}
              {f.state === "installed" && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  aria-label={`Remove from ${names}`}
                  disabled={busy}
                  onClick={() => void run(() => api.RemoveAgentSkill(f.id), "Agent skill removed")}
                >
                  Remove
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <CommandLineInstall prompt="Agents need the rolle command." />
      {folders.some((f) => !f.state) && (
        <div className="flex justify-end">
          <Button
            className="gap-1.5"
            disabled={busy || picked.length === 0}
            onClick={() => void run(() => api.InstallAgentSkills(picked), "Agents set up")}
          >
            {busy && <Loader2 className="size-4 animate-spin" />} Set up
          </Button>
        </div>
      )}
    </>
  );
}
