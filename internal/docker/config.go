package docker

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/nateships/rolle/internal/atomicfile"
)

// helperName is the value in credHelpers. Docker runs docker-credential-rolle.
const helperName = "rolle"

// DefaultConfigPath returns the config.json that the docker command reads: in
// $DOCKER_CONFIG, else in ~/.docker.
func DefaultConfigPath() (string, error) {
	if dir := os.Getenv("DOCKER_CONFIG"); dir != "" {
		return filepath.Join(dir, "config.json"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".docker", "config.json"), nil
}

// Hosts returns the registries in the Docker config at path that use rolle.
func Hosts(path string) (map[string]bool, error) {
	_, helpers, err := loadConfig(path)
	if err != nil {
		return nil, err
	}
	hosts := map[string]bool{}
	for host, name := range helpers {
		if name == helperName {
			hosts[host] = true
		}
	}
	return hosts, nil
}

// CheckHosts returns an error when a host has a credential helper that is not
// rolle.
func CheckHosts(path string, hosts []string) error {
	_, helpers, err := loadConfig(path)
	if err != nil {
		return err
	}
	return checkHosts(path, helpers, hosts)
}

func checkHosts(path string, helpers map[string]string, hosts []string) error {
	for _, host := range hosts {
		if name, ok := helpers[host]; ok && name != helperName {
			return fmt.Errorf("%s already uses the credential helper %q; to use rolle, remove the registry from credHelpers in %s", host, name, path)
		}
	}
	return nil
}

// AddHosts makes the Docker config at path use rolle for hosts. Every other
// registry, helper, and setting stays. A host with another helper is an error,
// and then nothing changes.
func AddHosts(path string, hosts []string) error {
	doc, helpers, err := loadConfig(path)
	if err != nil {
		return err
	}
	if err := checkHosts(path, helpers, hosts); err != nil {
		return err
	}
	changed := false
	for _, host := range hosts {
		if helpers[host] != helperName {
			helpers[host] = helperName
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return saveConfig(path, doc, helpers)
}

// RemoveHosts undoes AddHosts. A host with another helper stays.
func RemoveHosts(path string, hosts []string) error {
	doc, helpers, err := loadConfig(path)
	if err != nil {
		return err
	}
	changed := false
	for _, host := range hosts {
		if helpers[host] == helperName {
			delete(helpers, host)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return saveConfig(path, doc, helpers)
}

// loadConfig returns the Docker config and its credHelpers. The other fields
// stay raw, so a write keeps them. A missing or empty file is an empty config.
func loadConfig(path string) (map[string]json.RawMessage, map[string]string, error) {
	doc, helpers := map[string]json.RawMessage{}, map[string]string{}
	data, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return doc, helpers, nil
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, nil, fmt.Errorf("parse %s: %w", path, err)
	}
	if doc == nil {
		doc = map[string]json.RawMessage{}
	}
	if raw, ok := doc["credHelpers"]; ok {
		if err := json.Unmarshal(raw, &helpers); err != nil {
			return nil, nil, fmt.Errorf("parse credHelpers in %s: %w", path, err)
		}
		if helpers == nil {
			helpers = map[string]string{}
		}
	}
	return doc, helpers, nil
}

// saveConfig writes the config with tabs, as Docker does, and keeps the mode
// of the file.
func saveConfig(path string, doc map[string]json.RawMessage, helpers map[string]string) error {
	delete(doc, "credHelpers")
	if len(helpers) > 0 {
		raw, err := json.Marshal(helpers)
		if err != nil {
			return err
		}
		doc["credHelpers"] = raw
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "\t")
	if err := enc.Encode(doc); err != nil {
		return err
	}
	mode := os.FileMode(0o600)
	if fi, err := os.Stat(path); err == nil {
		mode = fi.Mode().Perm()
	}
	return atomicfile.Write(path, buf.Bytes(), mode)
}
