import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectToolsDialog } from "@/components/dialogs/ConnectToolsDialog";
import { api, Kind, Status, type ClusterLink, type Session } from "@/lib/api";
import { session, ssoRole } from "@/test/fixtures";

const HOST = "123456789012.dkr.ecr.us-east-1.amazonaws.com";
const web: ClusterLink = { name: "web", location: "us-east-1", endpoint: "https://web", context: "web", current: true };
const jobs: ClusterLink = { name: "jobs", location: "us-east-1", endpoint: "https://jobs" };
const active = () => ssoRole("Acme", "123456789012", "Admin", { status: Status.StatusActive });

function open(s: Session, props: Partial<React.ComponentProps<typeof ConnectToolsDialog>> = {}) {
  const user = userEvent.setup();
  render(<ConnectToolsDialog session={s} starting={false} onStart={vi.fn()} onClose={vi.fn()} {...props} />);
  return user;
}

describe("ConnectToolsDialog", () => {
  let clusters: ReturnType<typeof vi.spyOn>;
  let registry: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clusters = vi.spyOn(api, "SessionClusters").mockResolvedValue([web, jobs]);
    registry = vi.spyOn(api, "SessionRegistry").mockResolvedValue(HOST);
    vi.spyOn(api, "Registries").mockResolvedValue([]);
  });

  it("asks to start a stopped session and lists nothing", async () => {
    const onStart = vi.fn();
    const user = open(ssoRole("Acme", "123456789012", "Admin"), { onStart });
    await user.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledOnce();
    expect(clusters).not.toHaveBeenCalled();
    expect(registry).not.toHaveBeenCalled();
  });

  it("adds a cluster, makes it current, and removes it", async () => {
    const add = vi.spyOn(api, "AddCluster").mockResolvedValue("jobs");
    const use = vi.spyOn(api, "UseCluster").mockResolvedValue();
    const remove = vi.spyOn(api, "RemoveCluster").mockResolvedValue();
    const s = active();
    const user = open(s);
    const list = within(screen.getByRole("region", { name: "Kubernetes clusters" }));
    expect(list.getByText("Looking for clusters…")).toBeInTheDocument();
    expect(await list.findByText(/Current context/)).toBeInTheDocument();

    clusters.mockResolvedValue([web, { ...jobs, context: "jobs-2" }]);
    await user.click(list.getByRole("button", { name: "Add jobs" }));
    expect(add).toHaveBeenCalledWith(s.id, "us-east-1", jobs.endpoint);

    await user.click(await list.findByRole("button", { name: "Make jobs the current context" }));
    expect(use).toHaveBeenCalledWith("jobs-2");
    await waitFor(() => expect(list.getByRole("button", { name: "Remove jobs" })).toBeEnabled());
    await user.click(list.getByRole("button", { name: "Remove jobs" }));
    expect(remove).toHaveBeenCalledWith("jobs-2");
  });

  it("names the session a registry uses now, then switches it", async () => {
    const s = active();
    const links = vi
      .spyOn(api, "Registries")
      .mockResolvedValue([{ host: HOST, sessionId: "other", session: "Acme/ReadOnly", ready: true }]);
    const add = vi.spyOn(api, "AddRegistry").mockResolvedValue();
    const user = open(s);
    expect(await screen.findByText("Now signs in with Acme/ReadOnly.")).toBeInTheDocument();

    links.mockResolvedValue([{ host: HOST, sessionId: s.id, session: s.name, ready: true }]);
    await user.click(screen.getByRole("button", { name: `Add ${HOST}` }));
    expect(add).toHaveBeenCalledWith(s.id, HOST);
    expect(await screen.findByRole("button", { name: `Remove ${HOST}` })).toBeInTheDocument();
  });

  it("shows a missing permission for one list and keeps the other", async () => {
    clusters.mockRejectedValueOnce(new Error("StatusCode: 403, AccessDeniedException: User is not authorized"));
    const user = open(active());
    expect(await screen.findByText("This session does not have permission to list clusters.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: `Add ${HOST}` })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("web")).toBeInTheDocument();
  });

  it("keeps the list when an action fails", async () => {
    vi.spyOn(api, "AddCluster").mockRejectedValue(new Error("kubeconfig is read-only"));
    const error = vi.spyOn(toast, "error");
    const user = open(active());
    await user.click(await screen.findByRole("button", { name: "Add jobs" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("kubeconfig is read-only"));
    expect(screen.getByRole("button", { name: "Add jobs" })).toBeInTheDocument();
  });

  it("shows the rolle command only if it was missing on open", async () => {
    const status = vi.spyOn(api, "CLIStatus").mockResolvedValue({ installed: false });
    vi.spyOn(api, "InstallCLI").mockResolvedValue({ installed: true });
    const user = open(active());
    const install = await screen.findByRole("button", { name: "Install command" });
    status.mockResolvedValue({ installed: true });
    await user.click(install);
    expect(await screen.findByText("Installed")).toBeInTheDocument();
  });

  it("leaves the rolle command out when it is installed", async () => {
    vi.spyOn(api, "CLIStatus").mockResolvedValue({ installed: true });
    open(active());
    expect(await screen.findByText("web")).toBeInTheDocument();
    expect(screen.queryByText("rolle command")).not.toBeInTheDocument();
  });

  it("offers only clusters for Azure, without a region", async () => {
    clusters.mockResolvedValue([]);
    const s = session({ kind: Kind.KindAzure, status: Status.StatusActive, region: "" });
    open(s);
    expect(await screen.findByText("No AKS clusters found.")).toBeInTheDocument();
    expect(clusters).toHaveBeenCalledWith(s.id, "");
    expect(screen.queryByText("Container registries")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});
