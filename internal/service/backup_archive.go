package service

import (
	"archive/zip"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"grido/internal/core/domain"
	"grido/internal/utils"
)

// Version 1 is a single-disk ZIP without ZIP64 or comments. manifest.json
// identifies the format, projects.json holds the rows, and media/ holds exactly
// the full managed assets referenced by those rows, once per basename.
const (
	backupArchiveFormat   = "grido-backup"
	backupArchiveVersion  = 1
	backupManifestEntry   = "manifest.json"
	backupProjectsEntry   = "projects.json"
	backupMediaPrefix     = "media/"
	backupMediaCountLimit = 4096
	backupMediaSizeLimit  = 256 << 20
	backupExpandedLimit   = 2 << 30
	backupFileLimit       = backupExpandedLimit + 8<<20 // ZIP headers and compression overhead.
	backupManifestLimit   = 4096
	backupDirectoryLimit  = 2 << 20
)

var errBackupArchiveLimit = errors.New("backup archive exceeds its size limit")

type backupManifest struct {
	Format  string `json:"format"`
	Version int    `json:"version"`
}

func (s *BackupService) ExportBackupArchive(path string) error {
	projects, err := s.backupProjects()
	if err != nil {
		return err
	}
	if projects == nil {
		projects = []domain.Project{}
	}
	if err := validateBackupProjects(projects); err != nil {
		return err
	}
	for i := range projects {
		p := &projects[i]
		if !p.CreatedAt.IsZero() {
			p.CreatedAtStr = p.CreatedAt.Format(time.RFC3339Nano)
		}
		if !p.UpdatedAt.IsZero() {
			p.UpdatedAtStr = p.UpdatedAt.Format(time.RFC3339Nano)
		}
	}
	if err := restoreBackupTimestamps(projects); err != nil {
		return err
	}

	return writeAtomicBackup(path, func(w io.Writer) error {
		bounded := &backupLimitWriter{Writer: w, remaining: backupFileLimit, limitErr: errBackupArchiveLimit}
		zw := zip.NewWriter(bounded)
		metadata := &backupLimitWriter{remaining: backupExpandedLimit, limitErr: errBackupArchiveLimit}
		if metadata.Writer, err = zw.Create(backupManifestEntry); err != nil {
			return err
		}
		if err := json.NewEncoder(metadata).Encode(backupManifest{backupArchiveFormat, backupArchiveVersion}); err != nil {
			return err
		}
		if metadata.Writer, err = zw.Create(backupProjectsEntry); err != nil {
			return err
		}
		if err := writeBackupJSON(metadata, projects); err != nil {
			return err
		}
		names, err := collectBackupMedia(projects)
		if err != nil {
			return err
		}
		if len(names) > 0 {
			if err := writeBackupMedia(zw, names, metadata.remaining); err != nil {
				return err
			}
		}
		return zw.Close()
	})
}

func openBackupMediaRoot() (*os.Root, error) {
	path := filepath.Join(utils.GetAppDir(), "Media")
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("managed Media is not a real directory")
	}
	return os.OpenRoot(path)
}

// Validate before opening (e.g. never block on a FIFO) and check that the
// handle still identifies the file that was inspected.
func openRegularBackupFile(name string, stat func(string) (fs.FileInfo, error), open func(string) (*os.File, error)) (*os.File, fs.FileInfo, error) {
	before, err := stat(name)
	if err != nil {
		return nil, nil, err
	}
	if !before.Mode().IsRegular() {
		return nil, nil, fmt.Errorf("%q is not a regular file", name)
	}
	f, err := open(name)
	if err != nil {
		return nil, nil, err
	}
	after, err := f.Stat()
	if err != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) {
		f.Close()
		return nil, nil, fmt.Errorf("%q changed while opening", name)
	}
	return f, after, nil
}

func writeBackupMedia(zw *zip.Writer, names []string, remaining int64) error {
	root, err := openBackupMediaRoot()
	if err != nil {
		return fmt.Errorf("open managed media directory: %w", err)
	}
	defer root.Close()
	for _, name := range names {
		size, err := writeBackupMediaEntry(zw, root, name, remaining)
		if err != nil {
			return fmt.Errorf("backup media %q: %w", name, err)
		}
		remaining -= size
	}
	return nil
}

func writeBackupMediaEntry(zw *zip.Writer, root *os.Root, name string, remaining int64) (int64, error) {
	f, info, err := openRegularBackupFile(name, root.Lstat, root.Open)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	size := info.Size()
	if size <= 0 || size > backupMediaSizeLimit || size > remaining {
		return 0, fmt.Errorf("invalid media size %d", size)
	}
	entry, err := zw.CreateHeader(&zip.FileHeader{Name: backupMediaPrefix + name, Method: zip.Store})
	if err != nil {
		return 0, err
	}
	if err := copyBackupEntry(entry, f, size); err != nil {
		return 0, err
	}
	if current, err := f.Stat(); err != nil || current.Size() != size || !current.ModTime().Equal(info.ModTime()) {
		return 0, fmt.Errorf("file changed while reading")
	}
	return size, nil
}

// Copy through EOF to force ZIP size/CRC validation, while allowing no more
// than size bytes to reach the destination, even if the source grows.
func copyBackupEntry(w io.Writer, r io.Reader, size int64) error {
	n, err := io.Copy(w, io.LimitReader(r, size))
	if err != nil {
		return err
	}
	if n != size {
		return fmt.Errorf("expected %d bytes, read %d", size, n)
	}
	var extra [1]byte
	if _, err := io.ReadFull(r, extra[:]); err != io.EOF {
		if err == nil {
			return fmt.Errorf("entry exceeds its declared size")
		}
		return err
	}
	return nil
}

// Bound central-directory parsing before archive/zip allocates its file table.
// archive/zip intentionally scans records beyond a forged EOCD entry count.
func backupZIPDirectory(r io.ReaderAt, size int64) (offset int64, count int, err error) {
	if size > backupFileLimit {
		return 0, 0, errBackupArchiveLimit
	}
	var eocd [22]byte
	if size < int64(len(eocd)) {
		return 0, 0, zip.ErrFormat
	}
	eocdOffset := size - int64(len(eocd))
	if _, err := r.ReadAt(eocd[:], eocdOffset); err != nil {
		return 0, 0, err
	}
	u16, u32 := binary.LittleEndian.Uint16, binary.LittleEndian.Uint32
	if string(eocd[:4]) != "PK\x05\x06" || u32(eocd[4:8]) != 0 || u16(eocd[8:10]) != u16(eocd[10:12]) || u16(eocd[20:]) != 0 {
		return 0, 0, zip.ErrFormat
	}
	count = int(u16(eocd[10:12]))
	offset = int64(u32(eocd[16:20]))
	length := int64(u32(eocd[12:16]))
	if count < 2 || count > backupMediaCountLimit+2 || length > backupDirectoryLimit || offset+length != eocdOffset {
		return 0, 0, zip.ErrFormat
	}
	cursor := offset
	var header [46]byte
	for range count {
		if cursor+int64(len(header)) > eocdOffset {
			return 0, 0, zip.ErrFormat
		}
		if _, err := r.ReadAt(header[:], cursor); err != nil {
			return 0, 0, err
		}
		if string(header[:4]) != "PK\x01\x02" || u16(header[34:36]) != 0 {
			return 0, 0, zip.ErrFormat
		}
		cursor += int64(len(header)) + int64(u16(header[28:30])) + int64(u16(header[30:32])) + int64(u16(header[32:34]))
	}
	if cursor != eocdOffset {
		return 0, 0, zip.ErrFormat
	}
	return offset, count, nil
}

func readBackupArchive(r io.ReaderAt, size int64) (map[string]*zip.File, error) {
	directoryOffset, count, err := backupZIPDirectory(r, size)
	if err != nil {
		return nil, err
	}
	zr, err := zip.NewReader(r, size)
	if err != nil {
		return nil, err
	}
	if len(zr.File) != count {
		return nil, zip.ErrFormat
	}
	entries := make(map[string]*zip.File, count)
	type span struct{ start, end int64 }
	spans := make([]span, 0, count)
	remaining := uint64(backupExpandedLimit)
	for _, f := range zr.File {
		key := strings.ToLower(f.Name)
		if !f.Mode().IsRegular() || f.Flags&1 != 0 || (f.Method != zip.Store && f.Method != zip.Deflate) {
			return nil, fmt.Errorf("invalid backup entry %q", f.Name)
		}
		if _, duplicate := entries[key]; duplicate {
			return nil, fmt.Errorf("duplicate backup entry %q", f.Name)
		}
		var max uint64
		switch f.Name {
		case backupManifestEntry:
			max = backupManifestLimit
		case backupProjectsEntry:
			max = backupJSONLimit
		default:
			name, ok := strings.CutPrefix(f.Name, backupMediaPrefix)
			if !ok || !validBackupMediaName(name) {
				return nil, fmt.Errorf("unexpected backup entry %q", f.Name)
			}
			max = backupMediaSizeLimit
		}
		offset, err := f.DataOffset()
		if err != nil || offset < 0 || offset >= directoryOffset || f.CompressedSize64 == 0 || f.CompressedSize64 > uint64(directoryOffset-offset) {
			return nil, fmt.Errorf("invalid compressed extent for %q", f.Name)
		}
		if f.UncompressedSize64 == 0 || f.UncompressedSize64 > max || f.UncompressedSize64 > remaining ||
			(f.Method == zip.Store && f.CompressedSize64 != f.UncompressedSize64) {
			return nil, fmt.Errorf("invalid expanded size for %q", f.Name)
		}
		spans = append(spans, span{offset, offset + int64(f.CompressedSize64)})
		remaining -= f.UncompressedSize64
		entries[key] = f
	}
	sort.Slice(spans, func(i, j int) bool { return spans[i].start < spans[j].start })
	for i := 1; i < len(spans); i++ {
		if spans[i].start < spans[i-1].end {
			return nil, fmt.Errorf("backup contains overlapping entries")
		}
	}
	if entries[backupManifestEntry] == nil || entries[backupProjectsEntry] == nil {
		return nil, fmt.Errorf("backup manifest or project rows are missing")
	}
	return entries, nil
}

func readArchiveProjects(entries map[string]*zip.File) ([]domain.Project, error) {
	manifest := entries[backupManifestEntry]
	r, err := manifest.Open()
	if err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(r, backupManifestLimit+1))
	r.Close()
	if err != nil || uint64(len(data)) != manifest.UncompressedSize64 {
		return nil, fmt.Errorf("invalid backup manifest contents")
	}
	var version backupManifest
	if err := json.Unmarshal(data, &version); err != nil {
		return nil, fmt.Errorf("invalid backup manifest: %w", err)
	}
	if version.Format != backupArchiveFormat || version.Version != backupArchiveVersion {
		return nil, fmt.Errorf("unsupported backup format %q version %d", version.Format, version.Version)
	}
	r, err = entries[backupProjectsEntry].Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	projects, err := readBackupJSON(r)
	if err != nil {
		return nil, err
	}
	return projects, restoreBackupTimestamps(projects)
}

func restoreBackupTimestamps(projects []domain.Project) error {
	for i := range projects {
		p := &projects[i]
		for _, field := range []struct {
			raw string
			out *time.Time
		}{{p.CreatedAtStr, &p.CreatedAt}, {p.UpdatedAtStr, &p.UpdatedAt}} {
			if field.raw != "" {
				parsed, err := time.Parse(time.RFC3339Nano, field.raw)
				if err != nil {
					return fmt.Errorf("invalid timestamps for project %q: %w", p.ID, err)
				}
				*field.out = parsed
			}
		}
	}
	return nil
}

func (s *BackupService) importBackupArchive(r io.ReaderAt, size int64, mode, currentID string) (BackupImportResult, error) {
	entries, err := readBackupArchive(r, size)
	if err != nil {
		return BackupImportResult{}, fmt.Errorf("invalid backup archive: %w", err)
	}
	projects, err := readArchiveProjects(entries)
	if err != nil {
		return BackupImportResult{}, err
	}
	names, err := collectBackupMedia(projects)
	if err != nil {
		return BackupImportResult{}, err
	}
	for _, name := range names {
		if entries[backupMediaPrefix+strings.ToLower(name)] == nil {
			return BackupImportResult{}, fmt.Errorf("backup is missing referenced media %q", name)
		}
	}
	if len(entries) != len(names)+2 {
		return BackupImportResult{}, fmt.Errorf("backup includes unreferenced media")
	}
	result, err := s.prepareBackupImport(projects, mode, currentID)
	if err != nil || !result.Changed {
		return result, err
	}
	commit := func() error { return s.commitBackupProjects(projects, mode) }
	if len(names) == 0 {
		err = commit()
	} else {
		err = restoreBackupMedia(entries, names, projects, commit)
	}
	if err != nil {
		return BackupImportResult{}, err
	}
	return result, nil
}

func restoreBackupMedia(entries map[string]*zip.File, names []string, projects []domain.Project, commit func() error) (err error) {
	appDir := utils.GetAppDir()
	stage, err := os.MkdirTemp(appDir, ".backup-stage-")
	if err != nil {
		return fmt.Errorf("stage backup media: %w", err)
	}
	defer func() {
		if cleanupErr := os.RemoveAll(stage); cleanupErr != nil {
			slog.Warn("failed to remove backup staging directory", "path", stage, "error", cleanupErr)
		}
	}()
	replacements := make(map[string]string, len(names))
	for _, name := range names {
		// Use an application-generated filename, never a name supplied by the ZIP.
		fresh := "img_restore_" + strings.ToLower(rand.Text()) + strings.ToLower(filepath.Ext(name))
		if err := stageBackupMediaEntry(entries[backupMediaPrefix+strings.ToLower(name)], filepath.Join(stage, fresh)); err != nil {
			return fmt.Errorf("restore media %q: %w", name, err)
		}
		replacements[strings.ToLower(name)] = fresh
	}
	if err := visitBackupMedia(projects, func(name string) (string, error) {
		return replacements[strings.ToLower(name)], nil
	}); err != nil {
		return err
	}

	// Nothing has been written into Media or the DB before every entry passes
	// validation and the references can be rewritten. Link publishes a complete
	// staged file atomically and fails if the destination already exists.
	root, err := os.OpenRoot(appDir)
	if err != nil {
		return err
	}
	defer root.Close()
	createdDir := false
	if err := root.Mkdir("Media", 0o755); err == nil {
		createdDir = true
	} else if !errors.Is(err, fs.ErrExist) {
		return err
	}
	info, err := root.Lstat("Media")
	if err != nil || !info.IsDir() {
		return fmt.Errorf("managed Media is not a real directory")
	}
	published := make([]string, 0, len(names))
	defer func() {
		if err == nil {
			return
		}
		for _, path := range published {
			if rollbackErr := root.Remove(path); rollbackErr != nil && !errors.Is(rollbackErr, fs.ErrNotExist) {
				err = errors.Join(err, fmt.Errorf("rollback restored media: %w", rollbackErr))
			}
		}
		if createdDir {
			_ = root.Remove("Media") // Only if still empty; never remove another writer's files.
		}
	}()
	for _, name := range names {
		fresh := replacements[strings.ToLower(name)]
		dst := filepath.Join("Media", fresh)
		if err := root.Link(filepath.Join(filepath.Base(stage), fresh), dst); err != nil {
			return fmt.Errorf("publish restored media: %w", err)
		}
		published = append(published, dst)
	}
	return commit()
}

func stageBackupMediaEntry(entry *zip.File, path string) error {
	r, err := entry.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	return writeAtomicBackup(path, func(w io.Writer) error {
		return copyBackupEntry(w, r, int64(entry.UncompressedSize64))
	})
}

const backupMediaURL = "/local-image/"

func validBackupMediaName(name string) bool {
	if len(name) == 0 || len(name) > 200 || name[0] == '.' || strings.HasPrefix(strings.ToLower(name), "print_") {
		return false
	}
	for _, c := range name {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	// Windows device aliases, including CON.png, are not portable basenames.
	stem, _, _ := strings.Cut(strings.ToLower(name), ".")
	switch stem {
	case "con", "prn", "aux", "nul", "com0", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
		"lpt0", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9":
		return false
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".svg", ".avif", ".heic", ".heif", ".jxl", ".ico", ".jfif":
		return true
	}
	return false
}

func collectBackupMedia(projects []domain.Project) ([]string, error) {
	names := make(map[string]string)
	err := visitBackupMedia(projects, func(name string) (string, error) {
		key := strings.ToLower(name)
		if previous, ok := names[key]; ok && previous != name {
			return "", fmt.Errorf("ambiguous managed media names %q and %q", previous, name)
		}
		names[key] = name
		if len(names) > backupMediaCountLimit {
			return "", fmt.Errorf("backup references too many media files")
		}
		return "", nil
	})
	if err != nil {
		return nil, err
	}
	sorted := make([]string, 0, len(names))
	for _, name := range names {
		sorted = append(sorted, name)
	}
	sort.Strings(sorted)
	return sorted, nil
}

func visitBackupMedia(projects []domain.Project, visit func(string) (string, error)) error {
	for i := range projects {
		p := &projects[i]
		for _, field := range backupProjectFields(p) {
			raw := string(*field.value)
			if strings.TrimSpace(raw) == "" {
				continue
			}
			text := backupReferenceJSON{raw: raw, decoder: json.NewDecoder(strings.NewReader(raw)), visit: visit}
			text.decoder.UseNumber()
			if err := text.value(""); err != nil {
				return fmt.Errorf("backup project %q %s: %w", p.ID, field.name, err)
			}
			if text.last > 0 {
				text.rewritten.WriteString(raw[text.last:])
				*field.value = domain.JSONText(text.rewritten.String())
			}
		}
	}
	return nil
}

// Walk only actual image properties/lists, not captions or user text. Patch
// just the matching JSON string tokens so unrelated fields (and their exact
// number/string encodings) are preserved even in unknown nested objects.
type backupReferenceJSON struct {
	raw       string
	decoder   *json.Decoder
	visit     func(string) (string, error)
	rewritten strings.Builder
	last      int
}

func (j *backupReferenceJSON) value(field string) error {
	start := int(j.decoder.InputOffset())
	token, err := j.decoder.Token()
	if err != nil {
		return err
	}
	switch token := token.(type) {
	case json.Delim:
		for j.decoder.More() {
			child := ""
			if token == '{' {
				key, err := j.decoder.Token()
				if err != nil {
					return err
				}
				child, _ = key.(string)
			} else if field == "autofillImages" || field == "collagePendingImages" {
				child = field
			}
			if err := j.value(child); err != nil {
				return err
			}
		}
		_, err := j.decoder.Token()
		return err
	case string:
		switch field {
		case "imageSrc", "originalImageSrc", "fillImageSrc", "autofillImages", "collagePendingImages":
			return j.reference(start, token)
		}
	}
	return nil
}

func (j *backupReferenceJSON) reference(start int, value string) error {
	local, ok := strings.CutPrefix(value, backupMediaURL)
	if !ok {
		return nil
	}
	suffix := ""
	if at := strings.IndexAny(local, "?#"); at >= 0 {
		local, suffix = local[:at], local[at:]
	}
	name, err := url.PathUnescape(local)
	if err != nil {
		return fmt.Errorf("invalid managed media reference %q", value)
	}
	if strings.HasPrefix(name, "thumb/") || strings.HasPrefix(name, "print_") {
		return nil // Derived previews are not persistent full media.
	}
	if !validBackupMediaName(name) {
		return fmt.Errorf("invalid managed media reference %q", value)
	}
	fresh, err := j.visit(name)
	if err != nil || fresh == "" {
		return err
	}
	end := int(j.decoder.InputOffset())
	for j.raw[start] != '"' { // Decoder skips separators and whitespace.
		start++
	}
	encoded, err := json.Marshal(backupMediaURL + fresh + suffix)
	if err != nil {
		return err
	}
	j.rewritten.WriteString(j.raw[j.last:start])
	j.rewritten.Write(encoded)
	j.last = end
	return nil
}
