import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SessionRow } from "@/components/dashboard/SessionRow";
import { api, Kind, Status, type Integration, type Session, type Workspace, type Tag } from "@/lib/api";
import { celebrate } from "@/lib/celebrate";
import { integration, session, ssoRole } from "@/test/fixtures";

// Confetti draws on a canvas that jsdom does not have.
vi.mock("@/lib/celebrate", () => ({ celebrate: vi.fn() }));

function renderRow(
  s: Session,
  opts: {
    integrations?: Integration[];
    tags?: Tag[];
    settings?: Partial<NonNullable<Workspace["settings"]>>;
    onNeedsLogin?: (i: Integration, id?: string) => void;
    onNeedsSessionLogin?: (s: Session) => void;
    onTagClick?: (tag: string) => void;
    shadows?: Record<string, string | undefined>;
    columns?: React.ComponentProps<typeof SessionRow>["columns"];
  } = {},
) {
  const ws = {
    version: 1,
    onboarded: true,
    sessions: [s],
    integrations: opts.integrations ?? [],
    tags: opts.tags ?? [],
    settings: opts.settings,
  } as unknown as Workspace;
  return render(
    <TooltipProvider>
      <table>
        <tbody>
          <SessionRow
            session={s}
            workspace={ws}
            columns={opts.columns}
            onNeedsLogin={opts.onNeedsLogin}
            onNeedsSessionLogin={opts.onNeedsSessionLogin}
            onTagClick={opts.onTagClick}
            shadows={opts.shadows}
          />
        </tbody>
      </table>
    </TooltipProvider>,
  );
}

const activeIAM = () =>
  session({
    name: "personal",
    kind: Kind.KindAWSIAMUser,
    status: Status.StatusActive,
    expires: new Date(Date.now() + 3600e3).toISOString(),
  });

const activeRole = () =>
  session({
    name: "deploy",
    kind: Kind.KindAWSAssumeRole,
    status: Status.StatusActive,
    expires: new Date(Date.now() + 3600e3).toISOString(),
  });

describe("SessionRow", () => {
  it("offers Start for an inactive session", () => {
    renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser }));
    expect(screen.getByRole("button", { name: /start/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /stop/i })).not.toBeInTheDocument();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
  });

  it("says when an inactive session ended by itself", () => {
    renderRow(
      session({
        name: "personal",
        kind: Kind.KindAWSIAMUser,
        expiredAt: new Date(Date.now() - 3 * 60e3).toISOString(),
      }),
    );
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("3m ago")).toBeInTheDocument();
    expect(screen.queryByText("Inactive")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start/i })).toBeInTheDocument();
  });

  it("offers Stop and a countdown for an active session", () => {
    renderRow(
      session({
        name: "personal",
        kind: Kind.KindAWSIAMUser,
        status: Status.StatusActive,
        expires: new Date(Date.now() + 3600e3 + 5 * 60e3 + 1e3).toISOString(),
      }),
    );
    expect(screen.getByRole("button", { name: /stop/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^start$/i })).not.toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("1h 5m")).toBeInTheDocument();
  });

  it("uses the tray warning interval for expiring sessions and respects the opt-out", () => {
    const s = { ...activeIAM(), expires: new Date(Date.now() + 4 * 60_000).toISOString() };
    const first = renderRow(s);
    expect(screen.queryByLabelText("Expiring soon")).not.toBeInTheDocument();
    first.unmount();
    const warning = renderRow(s, { settings: { notifyLeadMinutes: 5 } });
    expect(screen.getByLabelText("Expiring soon")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    warning.unmount();
    renderRow(s, { settings: { notifyLeadMinutes: 5, notifyOff: true } });
    expect(screen.queryByLabelText("Expiring soon")).not.toBeInTheDocument();
  });

  it("shows a kind badge only for IAM users and assume roles", () => {
    const iam = renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser }));
    expect(screen.getByText("IAM user")).toBeInTheDocument();
    iam.unmount();

    const assume = renderRow(
      session({ name: "prod-admin", kind: Kind.KindAWSAssumeRole, aws: { roleArn: "arn:aws:iam::1:role/x" } }),
    );
    expect(screen.getByText("Assume role")).toBeInTheDocument();
    assume.unmount();

    const sso = renderRow(ssoRole("Acme", "111", "Admin"));
    expect(screen.queryByText("SSO role")).not.toBeInTheDocument();
    sso.unmount();

    renderRow(session({ name: "Contoso", kind: Kind.KindAzure, azure: { subscriptionId: "sub", tenantId: "t" } }));
    expect(screen.queryByText("Azure")).not.toBeInTheDocument();
  });

  it("shows the profile and region only for AWS sessions", () => {
    const aws = renderRow(
      session({ name: "personal", kind: Kind.KindAWSIAMUser, region: "us-west-2", aws: { profile: "me" } }),
    );
    expect(screen.getByRole("button", { name: "me" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "us-west-2" })).toBeInTheDocument();
    aws.unmount();

    renderRow(session({ name: "data", kind: Kind.KindGCP, gcp: { projectId: "proj" } }));
    expect(screen.getAllByText("—")).toHaveLength(2);
  });

  it("opens the same actions from a right-click", async () => {
    renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser }));
    fireEvent.contextMenu(screen.getByText("personal"));
    expect(await screen.findByRole("menuitem", { name: /^start$/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /rename/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /change region/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /remove$/i })).toBeInTheDocument();
  });

  it("shows a nested row with the role name only and the source of a chained role", () => {
    const source = session({ name: "base", kind: Kind.KindAWSIAMUser });
    const chained = session({
      name: "prod-admin",
      kind: Kind.KindAWSAssumeRole,
      aws: { roleArn: "arn:aws:iam::1:role/x", sourceSessionId: source.id },
    });
    const ws = { version: 1, onboarded: true, sessions: [source, chained], integrations: [] } as unknown as Workspace;
    render(
      <TooltipProvider>
        <table>
          <tbody>
            <SessionRow session={chained} workspace={ws} />
            <SessionRow session={ssoRole("Acme", "111", "Admin")} workspace={ws} nested />
          </tbody>
        </table>
      </TooltipProvider>,
    );
    expect(screen.getByText(/via base/)).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.queryByText("Acme/Admin")).not.toBeInTheDocument();
  });
});

describe("SessionRow actions", () => {
  it("starts a session and offers to copy the env", async () => {
    const user = userEvent.setup();
    const start = vi.spyOn(api, "Start").mockResolvedValue({} as never);
    const success = vi.spyOn(toast, "success");
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(start).toHaveBeenCalledWith(s.id, ""));
    expect(success).toHaveBeenCalledWith("personal", expect.objectContaining({ action: expect.anything() }));
    // The first active session gets a small celebration.
    expect(celebrate).toHaveBeenCalledWith("small");
  });

  it("hands off to the login flow when the backend needs a browser sign-in", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "Start").mockRejectedValue(new Error("login required: token expired"));
    const error = vi.spyOn(toast, "error");
    const acme = integration({ id: "acme", alias: "acme" });
    const onNeedsLogin = vi.fn();
    const s = ssoRole("Acme", "111", "Admin");
    renderRow(s, { integrations: [acme], onNeedsLogin });

    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(onNeedsLogin).toHaveBeenCalledWith(acme, s.id));
    expect(error).not.toHaveBeenCalled();
  });

  it("hands a console login session to its own sign-in when the backend needs the browser", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "Start").mockRejectedValue(new Error("aws login: login required"));
    const error = vi.spyOn(toast, "error");
    const onNeedsLogin = vi.fn();
    const onNeedsSessionLogin = vi.fn();
    const s = session({ name: "console", kind: Kind.KindAWSLogin, aws: {} });
    renderRow(s, { onNeedsLogin, onNeedsSessionLogin });

    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(onNeedsSessionLogin).toHaveBeenCalledWith(s));
    expect(onNeedsLogin).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("shows other start errors as a toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "Start").mockRejectedValue(new Error("no credentials"));
    const error = vi.spyOn(toast, "error");
    renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser }));

    await user.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(error).toHaveBeenCalledWith("no credentials"));
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  it("asks for an MFA code first when the IAM user has a device", async () => {
    const user = userEvent.setup();
    const start = vi.spyOn(api, "Start").mockResolvedValue({} as never);
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser, aws: { mfaDevice: "arn:aws:iam::1:mfa/me" } });
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "Start" }));
    const dialog = await screen.findByRole("dialog", { name: "MFA code" });
    expect(start).not.toHaveBeenCalled();

    await user.type(screen.getByPlaceholderText("000000"), "123456");
    await user.click(screen.getByRole("button", { name: "Start session" }));

    await waitFor(() => expect(start).toHaveBeenCalledWith(s.id, "123456"));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("stops an active session", async () => {
    const user = userEvent.setup();
    const stop = vi.spyOn(api, "Stop").mockResolvedValue();
    const s = activeIAM();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stop).toHaveBeenCalledWith(s.id));
  });

  it("shows a stop error as a toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "Stop").mockRejectedValue(new Error("stop failed"));
    const error = vi.spyOn(toast, "error");
    renderRow(activeIAM());

    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("stop failed"));
  });

  it("hides and unhides from the context menu", async () => {
    const user = userEvent.setup();
    const hide = vi.spyOn(api, "SetHidden").mockResolvedValue();
    const plain = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const view = renderRow(plain);
    fireEvent.contextMenu(screen.getByText("personal"));
    await user.click(await screen.findByRole("menuitem", { name: /^hide$/i }));
    expect(hide).toHaveBeenCalledWith(plain.id, true);
    view.unmount();

    renderRow({ ...plain, hidden: true });
    expect(screen.getByLabelText("Hidden")).toBeInTheDocument();
    fireEvent.contextMenu(screen.getByText("personal"));
    await user.click(await screen.findByRole("menuitem", { name: /^unhide$/i }));
    expect(hide).toHaveBeenCalledWith(plain.id, false);
  });

  it("tags and untags from the Tags submenu and shows the chips", async () => {
    const user = userEvent.setup();
    const setTag = vi.spyOn(api, "SetSessionTag").mockResolvedValue();
    const plain = session({ name: "personal", kind: Kind.KindAWSIAMUser, tags: ["Production"] });
    const onTagClick = vi.fn();
    renderRow(plain, {
      tags: [{ name: "Production", color: "#e5484d", icon: "shield" }, { name: "Sandbox" }] as Tag[],
      onTagClick,
    });
    // The chip's name opens that tag's filter.
    await user.click(screen.getByRole("button", { name: /^Production$/ }));
    expect(onTagClick).toHaveBeenCalledWith("Production");
    // A submenu opens on hover, or with the right arrow from its trigger.
    // The chip's x takes the tag off.
    await user.click(screen.getByRole("button", { name: "Remove tag Production" }));
    expect(setTag).toHaveBeenCalledWith(plain.id, "Production", false);
    setTag.mockClear();

    // Keyboard: open the Tags submenu with the right arrow, move to Sandbox, choose it.
    fireEvent.contextMenu(screen.getByText("personal"));
    await user.hover(await screen.findByRole("menuitem", { name: /^tags$/i }));
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("menuitem", { name: /sandbox/i });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(setTag).toHaveBeenCalledWith(plain.id, "Sandbox", true));
    fireEvent.contextMenu(screen.getByText("personal"));
    await user.hover(await screen.findByRole("menuitem", { name: /^tags$/i }));
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("menuitem", { name: /production/i });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(setTag).toHaveBeenCalledWith(plain.id, "Production", false));
  });

  it("toggles the favorite star", async () => {
    const user = userEvent.setup();
    const fav = vi.spyOn(api, "SetFavorite").mockResolvedValue();
    const plain = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const view = renderRow(plain);
    await user.click(screen.getByRole("button", { name: "Add to favorites" }));
    expect(fav).toHaveBeenCalledWith(plain.id, true);
    view.unmount();

    const starred = session({ name: "personal", kind: Kind.KindAWSIAMUser, favorite: true });
    renderRow(starred);
    await user.click(screen.getByRole("button", { name: "Remove from favorites" }));
    expect(fav).toHaveBeenCalledWith(starred.id, false);
  });

  it("copies the credentials as env for an active session", async () => {
    const user = userEvent.setup();
    const s = activeIAM();
    const env = vi.spyOn(api, "EnvText").mockResolvedValue("export AWS_ACCESS_KEY_ID=X\n");
    const success = vi.spyOn(toast, "success");
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "Copy credentials as env" }));

    await waitFor(() =>
      expect(success).toHaveBeenCalledWith(
        "Copied",
        expect.objectContaining({ description: "Credentials for your shell" }),
      ),
    );
    expect(env).toHaveBeenCalledWith(s.id);
    expect(await navigator.clipboard.readText()).toBe("export AWS_ACCESS_KEY_ID=X\n");
  });

  it("copies the profile command", async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, "success");
    renderRow(session({ ...activeIAM(), aws: { profile: "work" } }));

    await user.click(screen.getByRole("button", { name: "Copy profile command" }));

    await waitFor(() =>
      expect(success).toHaveBeenCalledWith("Copied", expect.objectContaining({ description: "aws --profile work" })),
    );
    expect(await navigator.clipboard.readText()).toBe("aws --profile work");
  });

  it("shows a copy failure as a toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "EnvText").mockRejectedValue(new Error("session expired"));
    const error = vi.spyOn(toast, "error");
    renderRow(activeIAM());

    await user.click(screen.getByRole("button", { name: "Copy credentials as env" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("session expired"));
  });

  it("opens the console and a terminal for an active session", async () => {
    const user = userEvent.setup();
    const s = activeRole();
    const openConsole = vi.spyOn(api, "OpenConsole").mockResolvedValue();
    const terminal = vi.spyOn(api, "OpenTerminal").mockResolvedValue();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "Open console" }));
    expect(openConsole).toHaveBeenCalledWith(s.id);
    await user.click(screen.getByRole("button", { name: "Open terminal here" }));
    expect(terminal).toHaveBeenCalledWith(s.id);
  });

  it("shows an open console failure as a toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "OpenConsole").mockRejectedValue(new Error("no browser"));
    const error = vi.spyOn(toast, "error");
    renderRow(activeRole());

    await user.click(screen.getByRole("button", { name: "Open console" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("no browser"));
  });

  it.each([Kind.KindAWSIAMUser, Kind.KindAWSLogin])("grays out Open console for a %s session", async (kind) => {
    const user = userEvent.setup();
    const openConsole = vi.spyOn(api, "OpenConsole").mockResolvedValue();
    renderRow({ ...activeIAM(), kind });

    const button = screen.getByRole("button", { name: "Open console" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    expect(openConsole).not.toHaveBeenCalled();
    await user.unhover(button);
    await user.hover(button);
    expect((await screen.findAllByText(/Add an assume-role session/)).length).toBeGreaterThan(0);

    fireEvent.contextMenu(screen.getByText("personal"));
    expect(await screen.findByRole("menuitem", { name: "Open console" })).toHaveAttribute("aria-disabled", "true");
  });

  it("hides the credential actions for an inactive session", () => {
    renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser }));
    expect(screen.queryByRole("button", { name: "Open console" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy credentials as env" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More actions" })).toBeInTheDocument();
  });

  it("lists the active-only items in the context menu and stops from there", async () => {
    const user = userEvent.setup();
    const s = activeIAM();
    const stop = vi.spyOn(api, "Stop").mockResolvedValue();
    renderRow(s);

    fireEvent.contextMenu(screen.getByText("personal"));
    expect(await screen.findByRole("menuitem", { name: "Open terminal here" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open console" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Copy credentials as env" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Copy profile command" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Start" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: "Stop" }));
    await waitFor(() => expect(stop).toHaveBeenCalledWith(s.id));
  });

  it("runs the credential actions from the context menu", async () => {
    const user = userEvent.setup();
    const s = activeRole();
    const openConsole = vi.spyOn(api, "OpenConsole").mockResolvedValue();
    const env = vi.spyOn(api, "EnvText").mockResolvedValue("export X=1\n");
    renderRow(s);

    fireEvent.contextMenu(screen.getByText("deploy"));
    await user.click(await screen.findByRole("menuitem", { name: "Open console" }));
    expect(openConsole).toHaveBeenCalledWith(s.id);

    fireEvent.contextMenu(screen.getByText("deploy"));
    await user.click(await screen.findByRole("menuitem", { name: "Copy credentials as env" }));
    await waitFor(() => expect(env).toHaveBeenCalledWith(s.id));
    expect(await navigator.clipboard.readText()).toBe("export X=1\n");

    fireEvent.contextMenu(screen.getByText("deploy"));
    await user.click(await screen.findByRole("menuitem", { name: "Copy profile command" }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("aws --profile default"));
  });

  it("starts from the context menu", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const start = vi.spyOn(api, "Start").mockResolvedValue({} as never);
    renderRow(s);

    fireEvent.contextMenu(screen.getByText("personal"));
    await user.click(await screen.findByRole("menuitem", { name: "Start" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(s.id, ""));
  });

  it("removes a session from the row menu", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const remove = vi.spyOn(api, "RemoveSession").mockResolvedValue();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(s.id));
  });

  it("shows a remove failure as a toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "RemoveSession").mockRejectedValue(new Error("locked"));
    const error = vi.spyOn(toast, "error");
    renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser }));

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("locked"));
  });

  it("omits the AWS-only items for a GCP session", async () => {
    const user = userEvent.setup();
    renderRow(session({ name: "data", kind: Kind.KindGCP, gcp: { projectId: "proj" } }));

    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(await screen.findByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Set AWS profile name" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Change region" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Copy profile command" })).not.toBeInTheDocument();
  });

  it("renames a session from the row menu", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const rename = vi.spyOn(api, "RenameSession").mockResolvedValue();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename session" });
    const input = screen.getByDisplayValue("personal");
    await user.clear(input);
    await user.type(input, "work");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(rename).toHaveBeenCalledWith(s.id, "work"));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("names a permission set in every account from the rename dialog", async () => {
    const user = userEvent.setup();
    const s = ssoRole("Acme Prod", "111", "AWSAdministratorAccess");
    const setAlias = vi.spyOn(api, "SetAlias").mockResolvedValue();
    const rename = vi.spyOn(api, "RenameSession").mockResolvedValue();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await screen.findByRole("dialog", { name: "Rename session" });
    // The toggle swaps the field to the role part alone.
    await user.click(screen.getByRole("switch", { name: "Apply to this role in every account" }));
    const input = screen.getByDisplayValue("AWSAdministratorAccess");
    await user.clear(input);
    await user.type(input, "Admin");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setAlias).toHaveBeenCalledWith("role", "AWSAdministratorAccess", "Admin"));
    expect(rename).not.toHaveBeenCalled();
  });

  it("marks a shadowed profile and removes the keys before a retry", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const start = vi.spyOn(api, "Start").mockResolvedValue({} as never);
    vi.spyOn(api, "StaticProfiles").mockResolvedValue({
      path: "~/.aws/credentials",
      profiles: [{ name: "default", keys: [{ name: "aws_access_key_id", preview: "AKIA…" }], imported: false }],
    });
    renderRow(s, { shadows: { default: "~/.aws/credentials" } });
    // The profile cell carries the mark and the reason.
    expect(screen.getByLabelText("Profile is shadowed")).toBeInTheDocument();
    // The chip keeps its warning color on hover instead of the default hover:text-foreground.
    const chip = screen.getByLabelText("Profile is shadowed").closest("button")!;
    expect(chip.className).toContain("hover:text-amber-700");
    expect(chip.className).not.toContain("hover:text-foreground");
    expect(screen.getByRole("button", { name: /default/ })).toHaveAttribute(
      "title",
      "A profile with this name in ~/.aws/credentials wins. Click to fix.",
    );
    // Start does not try; the toast offers the fix, and the confirmation removes the keys and then starts.
    const remove = vi.spyOn(api, "RemoveStaticProfile").mockResolvedValue();
    const error = vi.spyOn(toast, "error");
    await user.click(screen.getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(error.mock.calls[0][0]).toBe("Local profile conflict");
    const opts = error.mock.calls[0][1] as { action?: { label: string; onClick: () => void } };
    expect(opts.action?.label).toBe("Fix");
    act(() => opts.action!.onClick());
    const confirm = await screen.findByRole("dialog", { name: "Remove profile from the credentials file?" });
    expect(confirm).toHaveTextContent("Cannot be undone.");
    expect(confirm).toHaveTextContent("aws_access_key_id = AKIA…");
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("default"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  });

  it("shows the conflict before the MFA prompt, and the prompt after the fix", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser, aws: { mfaDevice: "arn:aws:iam::1:mfa/me" } });
    const start = vi.spyOn(api, "Start").mockResolvedValue({} as never);
    vi.spyOn(api, "StaticProfiles").mockResolvedValue({
      path: "~/.aws/credentials",
      profiles: [{ name: "default", keys: [{ name: "aws_access_key_id", preview: "AKIA…" }], imported: false }],
    });
    vi.spyOn(api, "RemoveStaticProfile").mockResolvedValue();
    const error = vi.spyOn(toast, "error");
    renderRow(s, { shadows: { default: "~/.aws/credentials" } });
    await user.click(screen.getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("Local profile conflict", expect.anything()));
    expect(screen.queryByRole("dialog", { name: "MFA code" })).not.toBeInTheDocument();
    const opts = error.mock.calls[0][1] as { action?: { onClick: () => void } };
    act(() => opts.action!.onClick());
    const confirm = await screen.findByRole("dialog", { name: "Remove profile from the credentials file?" });
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    // The code is still needed; nothing starts without it.
    expect(await screen.findByRole("dialog", { name: "MFA code" })).toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();
  });

  it("takes over a profile that another tool configures, then starts", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser, aws: { profile: "prod" } });
    const refusal = 'profile "prod" in ~/.aws/config is configured by another tool (sso_session)';
    const start = vi
      .spyOn(api, "Start")
      .mockRejectedValueOnce(new Error(refusal))
      .mockResolvedValue({} as never);
    const listing = vi.spyOn(api, "ForeignProfile").mockResolvedValue({
      path: "~/.aws/config",
      keys: [
        { name: "sso_session", value: "acme" },
        { name: "sso_account_id", value: "111122223333" },
      ],
    });
    const remove = vi.spyOn(api, "RemoveForeignKeys").mockResolvedValue();
    const error = vi.spyOn(toast, "error");
    renderRow(s);
    // Nothing marks the profile before the start; the refusal offers the fix.
    await user.click(screen.getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("Local profile conflict", expect.anything()));
    const opts = error.mock.calls[0][1] as { description?: string; action?: { label: string; onClick: () => void } };
    expect(opts.description).toBe(refusal);
    expect(opts.action?.label).toBe("Fix");
    act(() => opts.action!.onClick());
    // The confirmation shows the section as it sits in the file.
    const confirm = await screen.findByRole("dialog", { name: "Take over profile prod?" });
    expect(listing).toHaveBeenCalledWith("prod");
    expect(confirm).toHaveTextContent("Cannot be undone.");
    await within(confirm).findByText("[profile prod]");
    expect(confirm).toHaveTextContent("~/.aws/config");
    expect(confirm).toHaveTextContent("sso_session = acme");
    expect(confirm).toHaveTextContent("sso_account_id = 111122223333");
    await user.click(within(confirm).getByRole("button", { name: "Take over" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("prod"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  });

  it("warns in the profile dialog when the typed name is shadowed", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    vi.spyOn(api, "StaticProfiles").mockResolvedValue({
      path: "/h/.aws/credentials",
      profiles: [{ name: "work", keys: [{ name: "aws_access_key_id", preview: "AKIA…" }], imported: false }],
    });
    vi.spyOn(api, "ProfileShadow").mockImplementation(((n: string) =>
      Promise.resolve(n === "work" ? "/h/.aws/credentials" : "")) as never);
    renderRow(s);
    await user.click(screen.getByRole("button", { name: /default/ }));
    await screen.findByRole("dialog", { name: "AWS profile name" });
    await user.type(screen.getByPlaceholderText("default"), "work");
    expect(await screen.findByRole("alert")).toHaveTextContent("/h/.aws/credentials has a profile with this name.");
    // The warning's button opens the confirmation for that name.
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("dialog", { name: "Remove profile from the credentials file?" })).toHaveTextContent(
      "[work]",
    );
  });

  it("sets the AWS profile name from the profile cell", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser });
    const setProfile = vi.spyOn(api, "SetProfile").mockResolvedValue();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "default" }));
    await screen.findByRole("dialog", { name: "AWS profile name" });
    await user.type(screen.getByPlaceholderText("default"), "work");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setProfile).toHaveBeenCalledWith(s.id, "work"));
  });

  it("changes the region from the region cell", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser, region: "us-east-1" });
    const setRegion = vi.spyOn(api, "SetRegion").mockResolvedValue();
    renderRow(s);

    await user.click(screen.getByRole("button", { name: "us-east-1" }));
    await screen.findByRole("dialog", { name: "Change region" });
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByText("eu-west-1"));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setRegion).toHaveBeenCalledWith(s.id, "eu-west-1"));
  });

  it("turns the backend's static keys refusal into the same fixable conflict", async () => {
    const user = userEvent.setup();
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser, aws: { profile: "work" } });
    // The file changed after the last scan, so the row carries no mark and
    // Start goes to the backend, which refuses.
    vi.spyOn(api, "Start").mockRejectedValue(new Error("static keys in ~/.aws/credentials shadow profile work"));
    vi.spyOn(api, "StaticProfiles").mockResolvedValue({
      path: "~/.aws/credentials",
      profiles: [{ name: "work", keys: [{ name: "aws_access_key_id", preview: "AKIA…" }], imported: false }],
    });
    const error = vi.spyOn(toast, "error");
    renderRow(s);
    await user.click(screen.getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(error.mock.calls[0][0]).toBe("Local profile conflict");
    const opts = error.mock.calls[0][1] as { description: string; action?: { label: string; onClick: () => void } };
    expect(opts.description).toBe("static keys in ~/.aws/credentials shadow profile work");
    act(() => opts.action!.onClick());
    // The fix targets the session's own profile, not default.
    const confirm = await screen.findByRole("dialog", { name: "Remove profile from the credentials file?" });
    expect(confirm).toHaveTextContent("[work]");
  });

  it("reports a failed favorite, hide, or tag toggle as a toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "SetFavorite").mockRejectedValue(new Error("favorite failed"));
    vi.spyOn(api, "SetHidden").mockRejectedValue(new Error("hide failed"));
    vi.spyOn(api, "SetSessionTag").mockRejectedValue(new Error("tag failed"));
    const error = vi.spyOn(toast, "error");
    const s = session({ name: "personal", kind: Kind.KindAWSIAMUser, tags: ["prod"] });
    renderRow(s, { tags: [{ name: "prod", color: "#ff0000", icon: "" }] });

    await user.click(screen.getByRole("button", { name: "Add to favorites" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("favorite failed"));
    await user.click(screen.getByRole("button", { name: "Remove tag prod" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("tag failed"));
    fireEvent.contextMenu(screen.getByText("personal"));
    await user.click(await screen.findByRole("menuitem", { name: /^hide$/i }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("hide failed"));
  });
});

describe("SessionRow appearance", () => {
  it("leaves out the cells of hidden columns", () => {
    renderRow(session({ name: "personal", kind: Kind.KindAWSIAMUser, region: "us-west-2" }), {
      columns: ["state"],
    });
    expect(screen.queryByTitle(/Change the AWS profile name/)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/Change the region/)).not.toBeInTheDocument();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
    // Start, Session, State, Actions.
    expect(screen.getAllByRole("cell")).toHaveLength(4);
  });
});
