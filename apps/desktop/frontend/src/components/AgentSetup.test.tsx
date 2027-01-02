import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSetup } from "@/components/AgentSetup";
import { api, type AgentSkill } from "@/lib/api";

const claude: AgentSkill = {
  id: "claude",
  agents: ["Claude Code"],
  found: ["Claude Code"],
  path: "~/.claude/skills/rolle/SKILL.md",
};
const shared: AgentSkill = {
  id: "shared",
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

  it("checks the agents it found and writes nothing before Set up", async () => {
    const user = await open([claude, shared], [{ ...claude, state: "installed" }, shared]);
    expect(screen.getByRole("checkbox", { name: "Claude Code" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Codex, Cursor, OpenCode" })).not.toBeChecked();
    expect(screen.getByText("Not found on this computer.")).toBeInTheDocument();
    expect(install).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Set up" }));
    await waitFor(() => expect(install).toHaveBeenCalledWith(["claude"]));
    expect(await screen.findByRole("button", { name: "Remove from Claude Code" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Claude Code" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set up" })).toBeDisabled();
  });

  it("installs for an agent it did not find when the user picks it", async () => {
    const user = await open([claude, shared]);
    await user.click(screen.getByRole("checkbox", { name: "Claude Code" }));
    await user.click(screen.getByRole("checkbox", { name: "Codex, Cursor, OpenCode" }));
    await user.click(screen.getByRole("button", { name: "Set up" }));
    await waitFor(() => expect(install).toHaveBeenCalledWith(["shared"]));
  });

  it("removes what rolle installed", async () => {
    const remove = vi.spyOn(api, "RemoveAgentSkill").mockResolvedValue();
    const user = await open([{ ...claude, state: "installed" }, shared], [claude, shared]);
    await user.click(screen.getByRole("button", { name: "Remove from Claude Code" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("claude"));
    expect(await screen.findByRole("checkbox", { name: "Claude Code" })).toBeInTheDocument();
  });

  it("leaves a skill alone that is not its own copy", async () => {
    await open([
      { ...claude, state: "external" },
      { ...shared, state: "edited" },
    ]);
    expect(screen.getByText(/Installed another way/)).toBeInTheDocument();
    expect(screen.getByText(/Edited after rolle installed it/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove from/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set up" })).not.toBeInTheDocument();
  });

  it("offers the command only while it is missing", async () => {
    const status = vi.spyOn(api, "CLIStatus").mockResolvedValueOnce({ installed: false });
    status.mockResolvedValue({ installed: true, path: "/usr/local/bin/rolle" });
    vi.spyOn(api, "InstallCLI").mockResolvedValue({ installed: true });
    const user = await open([claude, shared]);
    expect(await screen.findByText("Agents need the rolle command.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Install command" }));
    await waitFor(() => expect(screen.queryByText("Agents need the rolle command.")).not.toBeInTheDocument());
  });

  it("reports a failed install and keeps the choice", async () => {
    install.mockRejectedValue(new Error("permission denied"));
    const error = vi.spyOn(toast, "error");
    const user = await open([claude, shared]);
    await user.click(screen.getByRole("button", { name: "Set up" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("permission denied"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Set up" })).toBeEnabled());
  });
});
