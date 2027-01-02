package main

import (
	"path/filepath"

	"github.com/nateships/rolle/internal/agentskill"
)

// agentEnv is the real machine, or the demo directory with demo data.
func (r *RolleService) agentEnv() (agentskill.Env, error) {
	if r.DemoMode() {
		return agentskill.Env{
			Home:     filepath.Dir(r.svc.WorkspacePath),
			Getenv:   func(string) string { return "" },
			AllFound: true,
		}, nil
	}
	return agentskill.Live()
}

// AgentSkills reports the folders that coding agents read skills from, with ~
// for the home directory.
func (r *RolleService) AgentSkills() ([]agentskill.Folder, error) {
	env, err := r.agentEnv()
	if err != nil {
		return nil, err
	}
	all, err := env.Folders()
	for i := range all {
		if rel, err := filepath.Rel(env.Home, all[i].Path); err == nil && filepath.IsLocal(rel) {
			all[i].Path = filepath.Join("~", rel)
		}
	}
	return all, err
}

// InstallAgentSkills adds the rolle skill to the folders with these IDs.
func (r *RolleService) InstallAgentSkills(ids []string) error {
	env, err := r.agentEnv()
	if err != nil {
		return err
	}
	_, err = env.Install(ids...)
	return err
}

// RemoveAgentSkill deletes the rolle skill from the folder with this ID.
func (r *RolleService) RemoveAgentSkill(id string) error {
	env, err := r.agentEnv()
	if err != nil {
		return err
	}
	_, err = env.Remove(id)
	return err
}
