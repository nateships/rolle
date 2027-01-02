package cli

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"

	"github.com/nateships/rolle/internal/app"
	"github.com/nateships/rolle/internal/docker"
)

func dockerCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "docker", Short: "Docker registry logins that come from a session"}
	cmd.AddCommand(dockerAddCmd(), dockerListCmd(), dockerRemoveCmd(), dockerCredentialCmd())
	return cmd
}

func dockerAddCmd() *cobra.Command {
	var region string
	cmd := &cobra.Command{
		Use:   "add <session> [registry ...]",
		Short: "Make docker sign in to Amazon ECR registries with a session",
		Long: "Make docker sign in to Amazon ECR registries with a session. " +
			"Without a registry, this adds the registry of the session's own account, and the session must be started.",
		Args: cobra.MinimumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			registries := args[1:]
			if len(registries) > 0 && region != "" {
				return errors.New("--region applies to the session's own registry; a registry name has its region")
			}
			if len(registries) == 0 {
				host, err := svc.SessionRegistry(cmd.Context(), args[0], region)
				if err != nil {
					return err
				}
				registries = []string{host}
			}
			links, err := svc.LinkRegistries(args[0], registries)
			if err != nil {
				return err
			}
			if jsonFlag {
				return writeJSON(links)
			}
			for _, l := range links {
				fmt.Printf("docker now signs in to %s with %s\n", l.Host, l.Session)
			}
			fmt.Printf("next: docker pull %s/<repository>:<tag>\n", links[0].Host)
			return nil
		},
	}
	cmd.Flags().StringVar(&region, "region", "", "AWS region of the registry (defaults to the session region)")
	return cmd
}

func dockerListCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List the registries that docker signs in to through rolle",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			links, err := svc.Registries()
			if err != nil {
				return err
			}
			if jsonFlag {
				return writeJSON(links)
			}
			tw := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
			fmt.Fprintln(tw, "REGISTRY\tSESSION\tSTATUS")
			for _, l := range links {
				fmt.Fprintf(tw, "%s\t%s\t%s\n", l.Host, orDash(l.Session), registryStatus(l))
			}
			return tw.Flush()
		},
	}
}

func registryStatus(l app.RegistryLink) string {
	switch {
	case l.Session == "":
		return "no session"
	case !l.Ready:
		return "not in the docker config"
	}
	return "ready"
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

func dockerRemoveCmd() *cobra.Command {
	var all bool
	cmd := &cobra.Command{
		Use:   "remove [registry ...]",
		Short: "Stop docker from signing in to registries through rolle",
		RunE: func(_ *cobra.Command, args []string) error {
			if all == (len(args) > 0) {
				return errors.New("name one or more registries, or pass --all")
			}
			var hosts []string
			for _, a := range args {
				reg, err := docker.ParseRegistry(a)
				if err != nil {
					return err
				}
				hosts = append(hosts, reg.Host)
			}
			if all {
				links, err := svc.Registries()
				if err != nil {
					return err
				}
				for _, l := range links {
					hosts = append(hosts, l.Host)
				}
			}
			return svc.UnlinkRegistries(hosts)
		},
	}
	cmd.Flags().BoolVar(&all, "all", false, "remove every registry")
	return cmd
}

// dockerCredentialCmd is the credential helper protocol of Docker: the action
// is the argument, and the registry comes on stdin.
// https://docs.docker.com/reference/cli/docker/login/#credential-helper-protocol
func dockerCredentialCmd() *cobra.Command {
	return &cobra.Command{
		Use:       "credential <get|store|erase>",
		Short:     "Credential helper that docker runs for the registries docker add sets up",
		Hidden:    true,
		Args:      cobra.MatchAll(cobra.ExactArgs(1), cobra.OnlyValidArgs),
		ValidArgs: []string{"get", "store", "erase"},
		RunE: func(cmd *cobra.Command, args []string) error {
			in, err := io.ReadAll(cmd.InOrStdin())
			if err != nil {
				return err
			}
			switch args[0] {
			case "store":
				// Scripts run docker login with a password from the AWS CLI.
				// They keep working, and the session stays the only source.
				fmt.Fprintln(os.Stderr, "rolle: docker gets this login from a rolle session, so the password is not saved")
				return nil
			case "erase":
				fmt.Fprintln(os.Stderr, "rolle: docker still gets this login from a rolle session; rolle docker remove undoes that")
				return nil
			}
			ctx, cancel := credsContext(cmd)
			defer cancel()
			registry := strings.TrimSpace(string(in))
			login, err := svc.RegistryLogin(ctx, registry)
			if err != nil {
				// Clients read the reason from stdout. Older docker versions
				// drop it and show stderr, where main prints the error.
				fmt.Println(err)
				return err
			}
			return json.NewEncoder(os.Stdout).Encode(struct {
				ServerURL, Username, Secret string
			}{registry, login.Username, login.Password})
		},
	}
}
