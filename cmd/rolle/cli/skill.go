package cli

import (
	"errors"
	"fmt"
	"strings"

	"github.com/spf13/cobra"

	"github.com/nateships/rolle/internal/agentskill"
	"github.com/nateships/rolle/skills"
)

func skillCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "skill",
		Short: "Print the instructions for coding agents",
		Long:  "Print the instructions that teach a coding agent to use this version of rolle.\n\nAn installed skill tells the agent to run this command.",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			fmt.Print(skills.Guide)
			return nil
		},
	}
	folders := "\n\nclaude is Claude Code's own folder. agents is ~/.agents, which Codex, Cursor, Gemini CLI, GitHub Copilot, and OpenCode share."
	cmd.AddCommand(
		&cobra.Command{
			Use:       "install [claude] [agents]",
			Short:     "Add the skill to your coding agents",
			Long:      "Add the skill to the coding agents on this computer, or to the folders you name." + folders,
			ValidArgs: []string{"claude", "agents"},
			RunE: func(_ *cobra.Command, ids []string) error {
				return changeSkill(ids, "Added", agentskill.Env.Install,
					func(f agentskill.Folder) bool { return len(f.Found) > 0 },
					"no coding agent found; name a folder: rolle skill install claude agents")
			},
		},
		&cobra.Command{
			Use:       "remove [claude] [agents]",
			Short:     "Remove the skill from your coding agents",
			Long:      "Remove the skill from every folder that has it, or from the folders you name." + folders,
			ValidArgs: []string{"claude", "agents"},
			RunE: func(_ *cobra.Command, ids []string) error {
				return changeSkill(ids, "Removed", agentskill.Env.Remove,
					func(f agentskill.Folder) bool { return f.State == agentskill.Installed },
					"the skill is not installed")
			},
		},
	)
	return cmd
}

// changeSkill runs do on the named folders. Without names, it takes each
// folder that pick selects, and fails with none when there is no such folder.
func changeSkill(ids []string, verb string, do func(agentskill.Env, ...string) ([]agentskill.Folder, error), pick func(agentskill.Folder) bool, none string) error {
	env, err := agentskill.Live()
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		all, err := env.Folders()
		if err != nil {
			return err
		}
		for _, f := range all {
			if pick(f) {
				ids = append(ids, f.ID)
			}
		}
		if len(ids) == 0 {
			return errors.New(none)
		}
	}
	done, err := do(env, ids...)
	for _, f := range done {
		names := f.Found
		if len(names) == 0 {
			names = f.Agents
		}
		fmt.Printf("%s %s (%s)\n", verb, f.Path, strings.Join(names, ", "))
	}
	return err
}
