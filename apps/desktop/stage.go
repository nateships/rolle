package main

import (
	"archive/zip"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/sha512"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

// stageDir is the folder that holds a downloaded update until the swap. It
// is in the cache folder of the account. The Wails updater stages next to
// the app instead, and a standard account cannot make a folder in
// /Applications or in Program Files.
func stageDir() (string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(cache, "rolle", "update"), nil
}

// stageRelease downloads the artifact of rel from p into dir, checks it
// against the signature in rel with key, and unpacks a .zip archive. It
// returns the path of the staged app: the one entry at the top of the
// archive, or the artifact itself when it is not an archive. It deletes dir
// first, so the files of an earlier install do not stay. It deletes dir
// again when it fails.
func stageRelease(ctx context.Context, p updater.Provider, key ed25519.PublicKey, rel *updater.Release, dir string) (staged string, err error) {
	name := filepath.Base(rel.Artifact.Filename)
	if name == "." || !filepath.IsLocal(name) {
		return "", fmt.Errorf("update: artifact name %q is not a file name", rel.Artifact.Filename)
	}
	if err := os.RemoveAll(dir); err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	defer func() {
		if err != nil {
			_ = os.RemoveAll(dir)
		}
	}()
	artifact := filepath.Join(dir, name)
	f, err := os.OpenFile(artifact, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	hash := sha512.New()
	err = p.Download(ctx, rel, io.MultiWriter(f, hash), nil)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", err
	}
	if err := verifyArtifact(hash.Sum(nil), rel.Verification, key); err != nil {
		return "", err
	}
	if !strings.EqualFold(filepath.Ext(name), ".zip") {
		return artifact, nil
	}
	if err := unzip(artifact, dir); err != nil {
		return "", err
	}
	if err := os.Remove(artifact); err != nil {
		return "", err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	if len(entries) != 1 {
		return "", fmt.Errorf("update: the archive has %d entries at the top, not 1", len(entries))
	}
	return filepath.Join(dir, entries[0].Name()), nil
}

// verifyArtifact checks the SHA-512 digest of a downloaded artifact. The
// release must carry an Ed25519ph signature of that digest from key, the
// form that `wails3 updater sign` writes.
func verifyArtifact(digest []byte, v *updater.Verification, key ed25519.PublicKey) error {
	if v == nil || v.SignatureAlgo != "ed25519ph" || len(v.Signature) == 0 {
		return errors.New("update: the release has no Ed25519ph signature")
	}
	if len(key) != ed25519.PublicKeySize {
		return errors.New("update: no public key")
	}
	if v.DigestAlgo == "sha512" && subtle.ConstantTimeCompare(digest, v.Digest) != 1 {
		return errors.New("update: the download does not match the digest of the release")
	}
	if err := ed25519.VerifyWithOptions(key, digest, v.Signature, &ed25519.Options{Hash: crypto.SHA512}); err != nil {
		return errors.New("update: the signature of the download did not verify")
	}
	return nil
}

// unzip unpacks archive into dir. It writes through an os.Root, so no entry
// can go outside dir, also not through a link from an earlier entry. A link
// that points outside dir is an error.
func unzip(archive, dir string) error {
	zr, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer func() { _ = zr.Close() }()
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for _, f := range zr.File {
		if err := unzipEntry(root, f); err != nil {
			return fmt.Errorf("update: unpack %s: %w", f.Name, err)
		}
	}
	return nil
}

// unzipEntry writes one archive entry into root.
func unzipEntry(root *os.Root, f *zip.File) error {
	name := filepath.FromSlash(strings.TrimSuffix(f.Name, "/"))
	mode := f.Mode()
	if mode.IsDir() {
		return root.MkdirAll(name, 0o755)
	}
	// An archive does not always have an entry for each folder.
	if err := root.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		return err
	}
	src, err := f.Open()
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	switch {
	case mode&fs.ModeSymlink != 0:
		// The content of a link entry is the path that the link points to.
		link, err := io.ReadAll(io.LimitReader(src, 4096))
		if err != nil {
			return err
		}
		if filepath.IsAbs(string(link)) || !filepath.IsLocal(filepath.Join(filepath.Dir(name), string(link))) {
			return fmt.Errorf("the link points outside the archive: %s", link)
		}
		return root.Symlink(string(link), name)
	case mode.IsRegular():
		dst, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode.Perm())
		if err != nil {
			return err
		}
		_, err = io.Copy(dst, src)
		if closeErr := dst.Close(); err == nil {
			err = closeErr
		}
		return err
	}
	return fmt.Errorf("file type %v is not supported", mode.Type())
}
