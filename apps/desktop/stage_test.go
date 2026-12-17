package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/sha512"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

// fakeFeed is a provider that serves body as the artifact of each release.
type fakeFeed struct{ body []byte }

func (f fakeFeed) Name() string { return "fake" }

func (f fakeFeed) Check(context.Context, updater.CheckRequest) (*updater.Release, error) {
	return nil, nil
}

func (f fakeFeed) Download(_ context.Context, _ *updater.Release, dst io.Writer, _ func(written, total int64)) error {
	_, err := dst.Write(f.body)
	return err
}

// zipEntry is one entry of a test archive. A link has its target as body.
type zipEntry struct {
	name string
	mode fs.FileMode
	body string
}

// zipOf builds a .zip archive.
func zipOf(t *testing.T, entries ...zipEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		h := &zip.FileHeader{Name: e.name}
		h.SetMode(e.mode)
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(e.body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// signedRelease is a release for the artifact body with the name filename,
// signed like `wails3 updater sign` signs it.
func signedRelease(t *testing.T, priv ed25519.PrivateKey, filename string, body []byte) *updater.Release {
	t.Helper()
	digest := sha512.Sum512(body)
	sig, err := priv.Sign(nil, digest[:], &ed25519.Options{Hash: crypto.SHA512})
	if err != nil {
		t.Fatal(err)
	}
	return &updater.Release{
		Version:  "1.2.3",
		Artifact: updater.Artifact{Filename: filename},
		Verification: &updater.Verification{
			DigestAlgo:    "sha512",
			Digest:        digest[:],
			SignatureAlgo: "ed25519ph",
			Signature:     sig,
		},
	}
}

func TestStageReleaseUnpacksASignedArchive(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the archive has a link and an executable bit")
	}
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	// The archive has no entry for the Contents folder.
	body := zipOf(t,
		zipEntry{"rolle.app/", fs.ModeDir | 0o755, ""},
		zipEntry{"rolle.app/Contents/MacOS/rolle", 0o755, "binary"},
		zipEntry{"rolle.app/Contents/Info.plist", 0o644, "plist"},
		zipEntry{"rolle.app/Contents/Current", fs.ModeSymlink | 0o777, "MacOS/../MacOS"},
	)
	dir := filepath.Join(t.TempDir(), "update")
	// An earlier install left a file.
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "old"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	staged, err := stageRelease(context.Background(), fakeFeed{body}, pub, signedRelease(t, priv, "rolle-update.zip", body), dir)
	if err != nil {
		t.Fatal(err)
	}
	if staged != filepath.Join(dir, "rolle.app") {
		t.Fatalf("staged = %s", staged)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("the staging folder has %d entries, not only the bundle", len(entries))
	}
	exe := filepath.Join(staged, "Contents", "MacOS", "rolle")
	if got, _ := os.ReadFile(exe); string(got) != "binary" {
		t.Fatalf("executable = %q", got)
	}
	if st, err := os.Stat(exe); err != nil || st.Mode().Perm() != 0o755 {
		t.Fatalf("executable mode = %v, %v", st.Mode(), err)
	}
	if link, err := os.Readlink(filepath.Join(staged, "Contents", "Current")); err != nil || link != "MacOS/../MacOS" {
		t.Fatalf("link = %q, %v", link, err)
	}
}

func TestStageReleaseKeepsAnArtifactThatIsNoArchive(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("\x7fELF image")
	dir := filepath.Join(t.TempDir(), "update")
	staged, err := stageRelease(context.Background(), fakeFeed{body}, pub, signedRelease(t, priv, "rolle-linux-amd64.AppImage", body), dir)
	if err != nil {
		t.Fatal(err)
	}
	if staged != filepath.Join(dir, "rolle-linux-amd64.AppImage") {
		t.Fatalf("staged = %s", staged)
	}
	if got, _ := os.ReadFile(staged); !bytes.Equal(got, body) {
		t.Fatalf("staged file = %q", got)
	}
}

func TestStageReleaseRefusesADownloadThatFailsTheCheck(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	otherPub, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	body := zipOf(t, zipEntry{"rolle.exe", 0o644, "MZ"})
	unsigned := signedRelease(t, priv, "rolle.zip", body)
	unsigned.Verification.Signature = nil
	noAlgo := signedRelease(t, priv, "rolle.zip", body)
	noAlgo.Verification.SignatureAlgo = "ed25519"
	// The signature is good for body, and the digest in the release is not
	// the digest of body.
	wrongDigest := signedRelease(t, priv, "rolle.zip", body)
	wrongDigest.Verification.Digest = make([]byte, sha512.Size)
	badName := signedRelease(t, priv, "..", body)
	cases := []struct {
		name string
		feed fakeFeed
		key  ed25519.PublicKey
		rel  *updater.Release
		want string
	}{
		{"changed bytes", fakeFeed{append([]byte("x"), body...)}, pub, signedRelease(t, priv, "rolle.zip", body), "digest"},
		{"wrong digest", fakeFeed{body}, pub, wrongDigest, "digest"},
		{"another key", fakeFeed{body}, otherPub, signedRelease(t, priv, "rolle.zip", body), "signature"},
		{"no signature", fakeFeed{body}, pub, unsigned, "no Ed25519ph signature"},
		{"another algorithm", fakeFeed{body}, pub, noAlgo, "no Ed25519ph signature"},
		{"no key", fakeFeed{body}, nil, signedRelease(t, priv, "rolle.zip", body), "no public key"},
		{"name is a folder", fakeFeed{body}, pub, badName, "not a file name"},
	}
	for _, c := range cases {
		dir := filepath.Join(t.TempDir(), "update")
		staged, err := stageRelease(context.Background(), c.feed, c.key, c.rel, dir)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: staged %q, err = %v, want an error with %q", c.name, staged, err, c.want)
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("%s: the staging folder stays after a failure", c.name)
		}
	}
}

func TestStageReleaseRefusesAnArchiveThatLeavesItsFolder(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	link := fs.ModeSymlink | 0o777
	cases := map[string][]zipEntry{
		"entry above the folder":   {{"../evil", 0o644, "x"}},
		"link above the folder":    {{"rolle.app/out", link, "../../evil"}},
		"link to an absolute path": {{"rolle.app/out", link, "/etc"}},
		"entry through a link":     {{"rolle.app/in", link, "."}, {"rolle.app/in/../../evil", 0o644, "x"}},
		"two entries at the top":   {{"rolle.app/a", 0o644, "x"}, {"other", 0o644, "x"}},
		"a device file":            {{"rolle.app/dev", fs.ModeDevice | 0o644, ""}},
	}
	for name, entries := range cases {
		if runtime.GOOS == "windows" && strings.Contains(name, "link") {
			continue
		}
		parent := t.TempDir()
		dir := filepath.Join(parent, "update")
		body := zipOf(t, entries...)
		staged, err := stageRelease(context.Background(), fakeFeed{body}, pub, signedRelease(t, priv, "rolle.zip", body), dir)
		if err == nil {
			t.Errorf("%s: staged %q, want an error", name, staged)
		}
		if left, _ := os.ReadDir(parent); len(left) != 0 {
			t.Errorf("%s: %d entries stay next to the staging folder", name, len(left))
		}
	}
}

func TestStageDirIsInTheCacheFolderOfTheAccount(t *testing.T) {
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Skip(err)
	}
	dir, err := stageDir()
	if err != nil {
		t.Fatal(err)
	}
	if rel, err := filepath.Rel(cache, dir); err != nil || !filepath.IsLocal(rel) {
		t.Fatalf("stageDir() = %s, not in %s", dir, cache)
	}
}
