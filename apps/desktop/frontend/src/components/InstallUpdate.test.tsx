import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useInstallUpdate } from "@/components/InstallUpdate";
import { api } from "@/lib/api";

function Harness() {
  const { installing, install, ownershipDialog } = useInstallUpdate("0.2.0");
  return (
    <>
      <button onClick={install} disabled={installing}>
        Update
      </button>
      {ownershipDialog}
    </>
  );
}

describe("useInstallUpdate", () => {
  let install: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    install = vi.spyOn(api, "InstallUpdate").mockResolvedValue();
  });

  async function start(offer: { available: boolean; default: boolean } | Error) {
    const user = userEvent.setup();
    const spy = vi.spyOn(api, "UpdateOwnership");
    if (offer instanceof Error) spy.mockRejectedValue(offer);
    else spy.mockResolvedValue(offer);
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Update" }));
    return user;
  }

  it("installs without a question when there is no offer", async () => {
    await start({ available: false, default: false });
    await waitFor(() => expect(install).toHaveBeenCalledExactlyOnceWith(false));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("still installs when the offer fails to load", async () => {
    await start(new Error("no offer"));
    await waitFor(() => expect(install).toHaveBeenCalledExactlyOnceWith(false));
  });

  it("starts with the option on for a Homebrew install and lets the user turn it off", async () => {
    const user = await start({ available: true, default: true });
    const option = await screen.findByRole("switch", { name: /take ownership/i });
    expect(option).toBeChecked();
    await user.click(option);
    await user.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(install).toHaveBeenCalledExactlyOnceWith(false));
  });

  it("is opt-in for other installs", async () => {
    const user = await start({ available: true, default: false });
    const option = await screen.findByRole("switch", { name: /take ownership/i });
    expect(option).not.toBeChecked();
    await user.click(option);
    await user.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(install).toHaveBeenCalledExactlyOnceWith(true));
  });

  it("opens the changelog from the dialog and keeps the dialog open", async () => {
    const openURL = vi.spyOn(api, "OpenURL").mockResolvedValue();
    const user = await start({ available: true, default: true });
    await user.click(await screen.findByRole("button", { name: "What's new" }));
    expect(openURL).toHaveBeenCalledExactlyOnceWith("https://rolle.nateships.dev/changelog");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(install).not.toHaveBeenCalled();
  });

  it("installs nothing when the user cancels", async () => {
    const user = await start({ available: true, default: true });
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(install).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Update" })).toBeEnabled();
  });
});
