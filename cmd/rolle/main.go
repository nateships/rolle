// Command rolle is the rolle CLI.
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/nateships/rolle/cmd/rolle/cli"
	"github.com/nateships/rolle/internal/docker"
)

func main() {
	root := cli.Root()
	// Docker runs rolle through a link with the name of a credential helper.
	if strings.TrimSuffix(filepath.Base(os.Args[0]), ".exe") == docker.HelperCommand {
		root.SetArgs(append([]string{"docker", "credential"}, os.Args[1:]...))
	}
	if err := root.Execute(); err != nil {
		fmt.Fprintln(os.Stderr, "rolle:", err)
		os.Exit(cli.ExitCode(err))
	}
}
