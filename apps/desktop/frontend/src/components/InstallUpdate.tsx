import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api";
import { CHANGELOG } from "@/lib/site";

const LABEL = "Take ownership so future updates don't need an admin";

/** Opens the changelog page. Render it next to an install button. */
export function WhatsNewLink() {
  return (
    <Button variant="link" size="sm" onClick={() => void api.OpenURL(CHANGELOG)}>
      What's new
    </Button>
  );
}

/**
 * Installs the update. When macOS is going to ask for an administrator and the
 * app can change owner, a dialog with that option shows first. Render
 * `ownershipDialog` next to the button that calls `install`.
 */
export function useInstallUpdate(version?: string) {
  const [installing, setInstalling] = useState(false);
  const [asking, setAsking] = useState(false);
  const [take, setTake] = useState(false);

  // On a standard macOS account the download runs here, and an administrator
  // prompt can follow; the button waits meanwhile.
  const run = async (takeOwnership: boolean) => {
    setAsking(false);
    setInstalling(true);
    try {
      await api.InstallUpdate(takeOwnership);
    } catch (e) {
      const msg = errorMessage(e);
      if (msg !== "cancelled") toast.error(msg);
    } finally {
      setInstalling(false);
    }
  };

  const install = async () => {
    setInstalling(true);
    // Without an answer the update still installs, and the owner stays.
    const offer = await api.UpdateOwnership().catch(() => null);
    if (!offer?.available) return run(false);
    setInstalling(false);
    setTake(offer.default);
    setAsking(true);
  };

  const ownershipDialog = (
    <Dialog open={asking} onOpenChange={setAsking}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Install rolle {version}?</DialogTitle>
          <DialogDescription>macOS asks for an administrator to approve this update.</DialogDescription>
        </DialogHeader>
        <label className="flex items-center justify-between gap-4">
          <span>
            <span className="text-sm font-medium">{LABEL}</span>
            <span className="block text-xs text-muted-foreground">
              Your account becomes the owner of rolle.app in place of root.
            </span>
          </span>
          <Switch aria-label={LABEL} checked={take} onCheckedChange={setTake} />
        </label>
        <div className="flex items-center justify-end gap-2">
          <WhatsNewLink />
          <Button variant="outline" onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button onClick={() => void run(take)}>Install</Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return { installing, install, ownershipDialog };
}
