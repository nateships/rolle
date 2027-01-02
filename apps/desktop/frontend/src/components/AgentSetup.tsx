import { useCallback, useEffect, useState } from "react";
import { Bot, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CommandLineInstall, InstalledMark, SetupRow } from "@/components/CommandLine";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage, type AgentSkill } from "@/lib/api";
import { cn } from "@/lib/utils";

// Monospace letters look larger than the text around them, so they are a step smaller.
const CODE = "rounded bg-muted px-1 py-px font-mono text-[10px]";

/** The button that opens the dialog for the agent skill. */
export function AgentSetup({ primary, onClose }: { primary?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant={primary ? "default" : "secondary"}
        className="shrink-0 gap-1.5"
        onClick={() => setOpen(true)}
      >
        <Bot className="size-3.5" /> Set up agents
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) onClose?.();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Set up coding agents</DialogTitle>
            <DialogDescription>
              Adds a short skill that teaches your agents to start rolle sessions and keep them alive.
            </DialogDescription>
          </DialogHeader>
          <AgentFolders />
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Offers the agent skill during onboarding. It renders nothing unless an agent
 * on this computer lacks the skill. Once shown it stays, and reads Installed
 * when every agent has the skill.
 */
export function AgentSetupCard({ className, onClose }: { className?: string; onClose?: () => void }) {
  const [missing, setMissing] = useState<string[] | null>(null);
  const [shown, setShown] = useState(false);
  const refresh = () =>
    void api
      .AgentSkills()
      .then((all) => {
        const names = (all ?? []).filter((f) => !f.state).flatMap((f) => f.found ?? []);
        setMissing(names);
        if (names.length) setShown(true);
      })
      // The card is optional, and Settings reports the same error.
      .catch(() => {});
  useEffect(refresh, []);

  if (!shown || !missing) return null;

  return (
    <div className={cn("flex w-full items-center gap-4 rounded-xl border bg-card p-4 text-left", className)}>
      <div className="shrink-0 rounded-lg bg-muted p-2.5">
        <Bot className="size-5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Use rolle from your coding agents</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {missing.length ? `Found ${missing.join(", ")}.` : "Your agents know how to use rolle."}
        </p>
      </div>
      {missing.length ? (
        <AgentSetup
          primary
          onClose={() => {
            refresh();
            onClose?.();
          }}
        />
      ) : (
        <InstalledMark />
      )}
    </div>
  );
}

/** The command and the folders agents read skills from, each with its own action. */
function AgentFolders() {
  const [folders, setFolders] = useState<AgentSkill[] | null>(null);
  // The folder that is being changed.
  const [busy, setBusy] = useState("");

  const load = useCallback(
    () =>
      api
        .AgentSkills()
        .then((all) => setFolders(all ?? []))
        .catch((e) => void toast.error(errorMessage(e))),
    [],
  );
  useEffect(() => void load(), [load]);

  async function run(id: string, action: () => Promise<unknown>, done: string) {
    setBusy(id);
    try {
      await action();
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      await load();
      setBusy("");
    }
  }

  if (!folders) return <div className="h-48" aria-busy="true" />;

  return (
    <div className="divide-y overflow-hidden rounded-lg border">
      <CommandLineInstall row />
      {folders.map((f) => {
        const found = f.found ?? [];
        const names = (found.length ? found : (f.agents ?? [])).join(", ");
        const spinner = busy === f.id && <Loader2 className="size-3.5 animate-spin" />;
        return (
          <SetupRow
            key={f.id}
            label={names}
            hint={
              <>
                <p className="font-mono text-[11px] leading-4 break-all">{f.path}</p>
                {!found.length && <p>Not found on this computer.</p>}
                {f.state === "other" && <p>Installed another way. rolle does not change it.</p>}
              </>
            }
          >
            {f.state === "installed" && (
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground"
                aria-label={`Remove from ${names}`}
                disabled={!!busy}
                onClick={() => void run(f.id, () => api.RemoveAgentSkill(f.id), "Agent skill removed")}
              >
                {spinner} Remove
              </Button>
            )}
            {f.state && <InstalledMark />}
            {!f.state && (
              <Button
                size="sm"
                aria-label={`Install for ${names}`}
                disabled={!!busy}
                onClick={() => void run(f.id, () => api.InstallAgentSkills([f.id]), "Agent skill installed")}
              >
                {spinner || <Download className="size-3.5" />} Install
              </Button>
            )}
          </SetupRow>
        );
      })}
      <p className="bg-muted/40 px-3 py-2 text-[11px] leading-4 text-muted-foreground">
        With <code className={CODE}>CLAUDE_CONFIG_DIR</code>, run <code className={CODE}>rolle skill install</code> in a
        terminal.
      </p>
    </div>
  );
}
