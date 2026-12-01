package service

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"grido/internal/core/domain"
	"grido/internal/repository"
)

func TestBackupArchiveRoundTrip(t *testing.T) {
	sourceDir, destDir := t.TempDir(), t.TempDir()
	t.Setenv("GRIDO_APP_DIR", sourceDir)
	sourceDB, cleanup := setupBackupTestDB(t)
	defer cleanup()
	source := repository.NewProjectRepository(sourceDB)
	if err := os.Mkdir(filepath.Join(sourceDir, "Media"), 0o755); err != nil {
		t.Fatal(err)
	}
	assets := map[string]string{"a.jpg": "full jpg", "fill.avif": "avif", "pending.png": "pending image", "unused.png": "do not package"}
	for name, data := range assets {
		if err := os.WriteFile(filepath.Join(sourceDir, "Media", name), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	original := &domain.Project{
		ID: "p1", Name: "Portable", CreatedAt: time.Date(2026, 1, 2, 3, 4, 5, 1234, time.UTC),
		Elements:    `[ {"imageSrc" : "/local-image/a.jpg?revision=1", "originalImageSrc":"/local-image/%61.jpg", "nested":{"fillImageSrc":"/local-image/fill.avif"}, "text":"/local-image/a.jpg", "number":9007199254740999} ]`,
		Slots:       `[{"imageSrc":"https://example.invalid/a.jpg"},{"imageSrc":"/local-image/print_preview.jpg"},{"imageSrc":"/local-image/thumb/a.jpg?w=128"}]`,
		EditorState: `{"autofillImages":["/local-image/a.jpg"],"collagePendingImages":["/local-image/pending.png"]}`,
	}
	if err := source.Save(original); err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(t.TempDir(), "roundtrip.grido-backup")
	if err := NewBackupService(source, &MockLicenseRepository{}).ExportBackupArchive(archive); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.OpenReader(archive)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range zr.File {
		names = append(names, entry.Name)
	}
	zr.Close()
	if !reflect.DeepEqual(names, []string{"manifest.json", "projects.json", "media/a.jpg", "media/fill.avif", "media/pending.png"}) {
		t.Fatalf("unexpected entries %v", names)
	}

	t.Setenv("GRIDO_APP_DIR", destDir)
	destDB, cleanup := setupBackupTestDB(t)
	defer cleanup()
	dest := repository.NewProjectRepository(destDB)
	if err := dest.Save(&domain.Project{ID: "p1", Name: "Original library row"}); err != nil {
		t.Fatal(err)
	}
	media := filepath.Join(destDir, "Media")
	if err := os.Mkdir(media, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(media, "a.jpg"), []byte("keep existing"), 0o600); err != nil {
		t.Fatal(err)
	}
	svc := NewBackupService(dest, &MockLicenseRepository{})
	result, err := svc.ImportBackupFromPath(archive, "merge", "p1")
	if err != nil || result != (BackupImportResult{Changed: true, CurrentProjectAffected: true}) {
		t.Fatalf("restore result %+v, err %v", result, err)
	}
	p, err := dest.FindByID("p1")
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != original.Name || p.Slots != original.Slots {
		t.Fatalf("incorrect restored project: %+v", p)
	}
	var elements []struct {
		ImageSrc string                        `json:"imageSrc"`
		Original string                        `json:"originalImageSrc"`
		Nested   struct{ FillImageSrc string } `json:"nested"`
	}
	var editor struct{ AutofillImages, CollagePendingImages []string }
	if err := json.Unmarshal([]byte(p.Elements), &elements); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(p.EditorState), &editor); err != nil {
		t.Fatal(err)
	}
	if elements[0].ImageSrc != elements[0].Original+"?revision=1" || editor.AutofillImages[0] != elements[0].Original ||
		!strings.Contains(string(p.Elements), `"text":"/local-image/a.jpg", "number":9007199254740999`) {
		t.Fatalf("incorrect rewrites: %s / %s", p.Elements, p.EditorState)
	}
	for ref, expected := range map[string]string{
		elements[0].Original: assets["a.jpg"], elements[0].Nested.FillImageSrc: assets["fill.avif"], editor.CollagePendingImages[0]: assets["pending.png"], "/local-image/a.jpg": "keep existing",
	} {
		name := strings.TrimPrefix(ref, backupMediaURL)
		data, err := os.ReadFile(filepath.Join(media, name))
		if err != nil || string(data) != expected {
			t.Fatalf("%s: got %q, %v; want %q", name, data, err, expected)
		}
	}
	if _, err := svc.ImportBackupFromPath(archive, "overwrite", "unrelated"); err != nil {
		t.Fatal(err)
	}
	again, err := dest.FindByID("p1")
	if err != nil || again.Elements == p.Elements || !again.CreatedAt.Equal(original.CreatedAt) {
		t.Fatalf("second restore did not allocate fresh names and preserve original creation time: %v", err)
	}
	if _, err := os.Stat(filepath.Join(media, strings.TrimPrefix(elements[0].Original, backupMediaURL))); err != nil {
		t.Fatalf("second restore removed previously installed media: %v", err)
	}
}

type testArchiveEntry struct{ name, data string }

func writeTestArchive(t *testing.T, manifest, projects string, media ...testArchiveEntry) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "archive.grido-backup")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for _, entry := range append([]testArchiveEntry{{backupManifestEntry, manifest}, {backupProjectsEntry, projects}}, media...) {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: entry.name, Method: zip.Store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(w, entry.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestBackupArchiveRejectsInvalidBeforeMutation(t *testing.T) {
	const manifest = `{"format":"grido-backup","version":1}`
	const projects = `[{"id":"new","elements":"[{\"imageSrc\":\"/local-image/a.jpg\"}]"}]`
	valid := testArchiveEntry{"media/a.jpg", "UNIQUE_MEDIA_PAYLOAD"}
	for _, tc := range []struct {
		name, manifest, projects string
		entries                  []testArchiveEntry
		corrupt                  bool
	}{
		{"missing media", manifest, projects, nil, false},
		{"unreferenced media", manifest, `[]`, []testArchiveEntry{valid}, false},
		{"duplicate case", manifest, projects, []testArchiveEntry{valid, {"media/A.JPG", "two"}}, false},
		{"traversal", manifest, projects, []testArchiveEntry{valid, {"media/../escape.jpg", "two"}}, false},
		{"bad version", `{"format":"grido-backup","version":2}`, projects, []testArchiveEntry{valid}, false},
		{"bad checksum", manifest, projects, []testArchiveEntry{valid}, true},
		{"oversized row metadata", strings.Repeat(" ", backupManifestLimit+1), projects, []testArchiveEntry{valid}, false},
		{"incomplete project rows", manifest, projects + `[]`, []testArchiveEntry{valid}, false},
		{"free plan overflow", manifest, `[{"id":"a"},{"id":"b"},{"id":"c"},{"id":"d"}]`, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			appDir := t.TempDir()
			t.Setenv("GRIDO_APP_DIR", appDir)
			db, cleanup := setupBackupTestDB(t)
			defer cleanup()
			repo := &recordingBackupRepository{ProjectRepository: repository.NewProjectRepository(db)}
			if err := repo.Save(&domain.Project{ID: "old", Name: "Keep"}); err != nil {
				t.Fatal(err)
			}
			path := writeTestArchive(t, tc.manifest, tc.projects, tc.entries...)
			if tc.corrupt {
				b, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				b[bytes.Index(b, []byte(valid.data))] ^= 1
				if err := os.WriteFile(path, b, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			res, err := NewBackupService(repo, &MockLicenseRepository{}).ImportBackupFromPath(path, "overwrite", "old")
			if err == nil || res != (BackupImportResult{}) || repo.importCalls != 0 {
				t.Fatalf("unexpected import: %+v, %v, calls %d", res, err, repo.importCalls)
			}
			if all, _ := repo.FindAll(); len(all) != 1 || all[0].ID != "old" {
				t.Fatalf("library changed: %+v", all)
			}
			if files, _ := os.ReadDir(appDir); len(files) != 0 {
				t.Fatalf("left files on validation failure: %v", files)
			}
		})
	}
}

func TestBackupArchiveRollbackLeavesExistingMediaAndRows(t *testing.T) {
	appDir := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", appDir)
	media := filepath.Join(appDir, "Media")
	if err := os.Mkdir(media, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(media, "a.jpg"), []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	db, cleanup := setupBackupTestDB(t)
	defer cleanup()
	repo := repository.NewProjectRepository(db)
	if err := repo.Save(&domain.Project{ID: "old", Name: "Keep"}); err != nil {
		t.Fatal(err)
	}
	// Fail inside the transaction after DELETE, not before project mutation.
	if err := db.Exec(`CREATE TRIGGER fail_restore BEFORE INSERT ON projects WHEN NEW.id = 'new' BEGIN SELECT RAISE(ABORT, 'forced import failure'); END;`).Error; err != nil {
		t.Fatal(err)
	}
	path := writeTestArchive(t, `{"format":"grido-backup","version":1}`,
		`[{"id":"new","elements":"[{\"imageSrc\":\"/local-image/a.jpg\"}]"}]`, testArchiveEntry{"media/a.jpg", "new"})
	res, err := NewBackupService(repo, &MockLicenseRepository{}).ImportBackupFromPath(path, "overwrite", "old")
	if err == nil || !strings.Contains(err.Error(), "forced import failure") || res != (BackupImportResult{}) {
		t.Fatalf("import result %+v, %v", res, err)
	}
	projects, err := repo.FindAll()
	if err != nil || len(projects) != 1 || projects[0].ID != "old" {
		t.Fatalf("transaction did not roll back: %+v, %v", projects, err)
	}
	entries, _ := os.ReadDir(media)
	data, err := os.ReadFile(filepath.Join(media, "a.jpg"))
	if len(entries) != 1 || err != nil || string(data) != "old" {
		t.Fatalf("media rollback affected old files or left new files: %v, %q, %v", entries, data, err)
	}
	if files, _ := os.ReadDir(appDir); len(files) != 1 || files[0].Name() != "Media" {
		t.Fatalf("left staging files behind: %v", files)
	}
}

func TestBackupArchiveFailedExportPreservesTarget(t *testing.T) {
	app := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", app)
	media := filepath.Join(app, "Media")
	if err := os.Mkdir(media, 0o755); err != nil {
		t.Fatal(err)
	}
	db, cleanup := setupBackupTestDB(t)
	defer cleanup()
	repo := repository.NewProjectRepository(db)
	if err := repo.Save(&domain.Project{ID: "p", Elements: `[{"imageSrc":"/local-image/missing.jpg"}]`}); err != nil {
		t.Fatal(err)
	}
	svc := NewBackupService(repo, &MockLicenseRepository{})
	path := filepath.Join(t.TempDir(), "previous.grido-backup")
	if err := os.WriteFile(path, []byte("previous archive"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.ExportBackupArchive(path); err == nil {
		t.Fatal("expected a missing media error")
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "previous archive" {
		t.Fatalf("target changed: %q, %v", data, err)
	}
	if _, err := os.Stat(path + ".tmp"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected no temporary file, got %v", err)
	}
}

func TestBackupArchiveRejectsOversizeClaimsAndLegacyFiles(t *testing.T) {
	path := writeTestArchive(t, `{"format":"grido-backup","version":1}`, `[]`, testArchiveEntry{"media/a.jpg", "image"})
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	dir, _, err := backupZIPDirectory(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		t.Fatal(err)
	}
	u16 := binary.LittleEndian.Uint16
	for range 2 {
		dir += 46 + int64(u16(b[dir+28:])) + int64(u16(b[dir+30:])) + int64(u16(b[dir+32:]))
	}
	binary.LittleEndian.PutUint16(b[dir+10:], zip.Deflate)
	binary.LittleEndian.PutUint32(b[dir+24:], backupMediaSizeLimit+1)
	if _, err := readBackupArchive(bytes.NewReader(b), int64(len(b))); err == nil || !strings.Contains(err.Error(), "expanded size") {
		t.Fatalf("oversize ZIP entry was not refused: %v", err)
	}
	legacy := filepath.Join(t.TempDir(), "oversize.json")
	if err := os.WriteFile(legacy, []byte("[]"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(legacy, backupJSONLimit+1); err != nil {
		t.Fatal(err)
	}
	svc := NewBackupService(nil, nil) // The cap must be enforced before touching any repo.
	if _, err := svc.ImportBackupFromPath(legacy, "overwrite", ""); !errors.Is(err, errBackupJSONLimit) {
		t.Fatalf("oversize legacy file was not refused: %v", err)
	}
}
