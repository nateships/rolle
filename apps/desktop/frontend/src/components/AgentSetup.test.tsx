import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSetup, AgentSetupCard } from "@/components/AgentSetup";
import { api, type AgentSkill } from "@/lib/api";

const claude: AgentSkill = {
  id: "claude",
  agents: ["Claude Code"],
  found: ["Claude Code"],
  path: "~/.claude/skills/rolle/SKILL.md",
};
const shared: AgentSkill = {
  id: "agents",
  agents: ["Codex", "Cursor", "OpenCode"],
  found: [],
  path: "~/.agents/skills/rolle/SKILL.md",
};

async function open(...skills: AgentSkill[][]) {
  const spy = vi.spyOn(api, "AgentSkills");
  for (const s of skills.slice(0, -1)) spy.mockResolvedValueOnce(s);
  spy.mockResolvedValue(skills[skills.length - 1]);
  const user = userEvent.setup();
  render(<AgentSetup />);
  await user.click(screen.getByRole("button", { name: "Set up agents" }));
  await screen.findByText(claude.path);
  return user;
}

describe("AgentSetup", () => {
  let install: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    install = vi.spyOn(api, "InstallAgentSkills").mockResolvedValue();
  });

  it("writes nothing on open, then installs only the chosen row", async () => {
    const user = await open([claude, shared], [{ ...claude, state: "installed" }, shared]);
    expect(install).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Install for Claude Code" }));
    await waitFor(() => expect(install).toHaveBeenCalledWith(["claude"]));
    expect(await screen.findByRole("button", { name: "Remove from Claude Code" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install for Claude Code" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install for Codex, Cursor, OpenCode" })).toBeEnabled();
  });

  it("still offers agents it did not find", async () => {
    const user = await open([claude, shared]);
    expect(screen.getByText("Not found on this computer.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Install for Codex, Cursor, OpenCode" }));
    await waitFor(() => expect(install).toHaveBeenCalledWith(["agents"]));
  });

  it("removes what rolle installed", async () => {
    const remove = vi.spyOn(api, "RemoveAgentSkill").mockResolvedValue();
    const user = await open([{ ...claude, state: "installed" }, shared], [claude, shared]);
    await user.click(screen.getByRole("button", { name: "Remove from Claude Code" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("claude"));
    expect(await screen.findByRole("button", { name: "Install for Claude Code" })).toBeInTheDocument();
  });

  it("leaves a skill alone that is not its own copy", async () => {
    await open([
      { ...claude, state: "other" },
      { ...shared, state: "installed" },
    ]);
    expect(screen.getByText(/Installed another way/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove from Claude Code" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Install for/ })).not.toBeInTheDocument();
  });

  it("leaves the command out when it is installed", async () => {
    vi.spyOn(api, "CLIStatus").mockResolvedValue({ installed: true });
    await open([claude, shared]);
    expect(screen.queryByText("rolle command")).not.toBeInTheDocument();
  });

  it("installs the missing command from the same list", async () => {
    const status = vi.spyOn(api, "CLIStatus").mockResolvedValueOnce({ installed: false });
    status.mockResolvedValue({ installed: true, path: "/usr/local/bin/rolle" });
    vi.spyOn(api, "InstallCLI").mockResolvedValue({ installed: true });
    const user = await open([claude, shared]);
    await user.click(await screen.findByRole("button", { name: "Install command" }));
    expect(await screen.findByText("Installed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install command" })).not.toBeInTheDocument();
  });

  it("reports a failed install and lets the user try again", async () => {
    install.mockRejectedValue(new Error("permission denied"));
    const error = vi.spyOn(toast, "error");
    const user = await open([claude, shared]);
    const button = screen.getByRole("button", { name: "Install for Claude Code" });
    await user.click(button);
    await waitFor(() => expect(error).toHaveBeenCalledWith("permission denied"));
    await waitFor(() => expect(button).toBeEnabled());
  });
});

describe("AgentSetupCard", () => {
  it("names the agents without the skill and reads Installed once they have it", async () => {
    const onClose = vi.fn();
    const spy = vi.spyOn(api, "AgentSkills").mockResolvedValue([claude, shared]);
    vi.spyOn(api, "InstallAgentSkills").mockResolvedValue();
    const user = userEvent.setup();
    render(<AgentSetupCard onClose={onClose} />);
    expect(await screen.findByText("Found Claude Code.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Set up agents" }));
    const install = await screen.findByRole("button", { name: "Install for Claude Code" });
    spy.mockResolvedValue([{ ...claude, state: "installed" }, shared]);
    await user.click(install);
    await screen.findByRole("button", { name: "Remove from Claude Code" });
    await user.keyboard("{Escape}");

    expect(await screen.findByText("Your agents know how to use rolle.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set up agents" })).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    ["no agent is found", [{ ...claude, found: [] }, shared]],
    ["every agent has the skill", [{ ...claude, state: "installed" }, shared]],
  ])("shows nothing when %s", async (_, skills) => {
    const spy = vi.spyOn(api, "AgentSkills").mockResolvedValue(skills);
    const { container } = render(<AgentSetupCard />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });
});
