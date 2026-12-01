package service

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"grido/internal/core/domain"
	"grido/internal/utils"
)

const (
	backupJSONLimit         = 50 * 1024 * 1024 // The legacy native IPC and JSON file limit (50 MiB).
	backupProjectCountLimit = 50000            // Bounds allocations even for exceptionally small input rows.
)

var errBackupJSONLimit = errors.New("الملف كبير جداً، الحد الأقصى لبيانات المشاريع هو 50 ميغابايت")

type BackupService struct {
	repo        domain.ProjectRepository
	licenseRepo domain.LicenseRepository
	mutationMu  sync.Mutex
}

// BackupImportResult describes committed library changes, not the canvas itself.
// Affected means the submitted current ID was replaced or removed.
type BackupImportResult struct {
	CurrentProjectAffected bool `json:"currentProjectAffected"`
	Changed                bool `json:"changed"`
}

func NewBackupService(repo domain.ProjectRepository, licenseRepo domain.LicenseRepository) *BackupService {
	return &BackupService{repo: repo, licenseRepo: licenseRepo}
}

type backupLimitWriter struct {
	io.Writer
	remaining int64
	limitErr  error
}

func (w *backupLimitWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > w.remaining {
		return 0, w.limitErr
	}
	n, err := w.Writer.Write(p)
	w.remaining -= int64(n)
	return n, err
}

func (s *BackupService) backupProjects() ([]domain.Project, error) {
	projects, err := s.repo.FindAll()
	if err != nil {
		return nil, fmt.Errorf("failed to retrieve projects for backup: %w", err)
	}
	return projects, nil
}

// writeBackupJSON emits the historical MarshalIndent format one row at a time.
// Even when streaming to disk, do not emit a payload that the reader would refuse.
func writeBackupJSON(w io.Writer, projects []domain.Project) error {
	if len(projects) > backupProjectCountLimit {
		return fmt.Errorf("backup contains too many projects (limit %d)", backupProjectCountLimit)
	}
	bounded := &backupLimitWriter{Writer: w, remaining: backupJSONLimit, limitErr: errBackupJSONLimit}
	if len(projects) == 0 {
		payload := "[]"
		if projects == nil {
			payload = "null"
		}
		_, err := io.WriteString(bounded, payload)
		return err
	}
	if _, err := io.WriteString(bounded, "[\n"); err != nil {
		return err
	}
	for i := range projects {
		p := &projects[i]
		// Reject rows whose raw text alone cannot fit before allocating the encoded row.
		if int64(projectBackupRawSize(p)) > bounded.remaining {
			return errBackupJSONLimit
		}
		if i > 0 {
			if _, err := io.WriteString(bounded, ",\n"); err != nil {
				return err
			}
		}
		if _, err := io.WriteString(bounded, "  "); err != nil {
			return err
		}
		element, err := json.MarshalIndent(p, "  ", "  ")
		if err != nil {
			return fmt.Errorf("failed to marshal project %q to JSON: %w", p.ID, err)
		}
		if _, err := bounded.Write(element); err != nil {
			return err
		}
	}
	_, err := io.WriteString(bounded, "\n]")
	return err
}

func projectBackupRawSize(p *domain.Project) int {
	size := len(p.ID) + len(p.Name) + len(p.Mode) + len(p.BackgroundColor) + len(p.BackgroundGradientColor2) +
		len(p.GridColor) + len(p.GridType) + len(p.ColumnsColor) + len(p.CollageStrokeColor) + len(p.RulerUnit) +
		len(p.CutShapeType) + len(p.CreatedAtStr) + len(p.UpdatedAtStr)
	for _, field := range backupProjectFields(p) {
		size += len(*field.value)
	}
	return size
}

// ExportBackup returns the bounded legacy JSON format for compatibility.
func (s *BackupService) ExportBackup() (string, error) {
	projects, err := s.backupProjects()
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := writeBackupJSON(&buf, projects); err != nil {
		return "", err
	}
	return buf.String(), nil
}

// ExportBackupToFile atomically writes the same bounded JSON as ExportBackup.
func (s *BackupService) ExportBackupToFile(filePath string) error {
	projects, err := s.backupProjects()
	if err != nil {
		return err
	}
	return writeAtomicBackup(filePath, func(w io.Writer) error { return writeBackupJSON(w, projects) })
}

func writeAtomicBackup(path string, write func(io.Writer) error) error {
	if strings.TrimSpace(path) == "" {
		return fmt.Errorf("backup export path is empty")
	}
	f, err := utils.CreateAtomic(path, 0o600)
	if err != nil {
		return err
	}
	defer f.Abort()
	if err := write(f); err != nil {
		return err
	}
	return f.Commit()
}

// readBackupJSON streams the array one project at a time. Read one extra byte
// so a valid prefix, including trailing whitespace, cannot mask oversize data.
func readBackupJSON(r io.Reader) ([]domain.Project, error) {
	limited := &io.LimitedReader{R: r, N: backupJSONLimit + 1}
	decoder := json.NewDecoder(limited)
	first, err := decoder.Token()
	if err != nil {
		return nil, fmt.Errorf("failed to parse backup JSON data: %w", err)
	}
	var projects []domain.Project
	switch first {
	case nil: // Legacy null represents an absent library, not an empty replacement.
	case json.Delim('['):
		projects = []domain.Project{}
		for decoder.More() {
			if len(projects) == backupProjectCountLimit {
				return nil, fmt.Errorf("backup contains too many projects (limit %d)", backupProjectCountLimit)
			}
			var project domain.Project
			if err := decoder.Decode(&project); err != nil {
				if limited.N == 0 {
					return nil, errBackupJSONLimit
				}
				return nil, fmt.Errorf("failed to parse backup project %d: %w", len(projects)+1, err)
			}
			projects = append(projects, project)
		}
		if end, err := decoder.Token(); err != nil || end != json.Delim(']') {
			return nil, fmt.Errorf("backup JSON contains an incomplete project array")
		}
	default:
		return nil, fmt.Errorf("backup JSON must contain a project array or null")
	}
	_, err = decoder.Token()
	if limited.N == 0 {
		return nil, errBackupJSONLimit
	}
	if err != io.EOF {
		if err != nil && !errors.As(err, new(*json.SyntaxError)) {
			return nil, fmt.Errorf("failed to read backup JSON: %w", err)
		}
		return nil, fmt.Errorf("backup JSON must contain exactly one value")
	}
	if err := validateBackupProjects(projects); err != nil {
		return nil, err
	}
	return projects, nil
}

// ImportBackup retains the local-reference semantics of old JSON backups.
func (s *BackupService) ImportBackup(jsonData string, mode string) error {
	if len(jsonData) > backupJSONLimit {
		return errBackupJSONLimit
	}
	if err := validateBackupMode(mode); err != nil {
		return err
	}
	projects, err := readBackupJSON(strings.NewReader(jsonData))
	if err != nil {
		return err
	}
	s.mutationMu.Lock()
	defer s.mutationMu.Unlock()
	result, err := s.prepareBackupImport(projects, mode, "")
	if err != nil || !result.Changed {
		return err
	}
	return s.commitBackupProjects(projects, mode)
}

// ImportBackupFromPath reads in Go. Legacy JSON does not reinterpret or require
// its references; .grido-backup archives must be complete and portable.
func (s *BackupService) ImportBackupFromPath(filePath, mode, currentProjectID string) (BackupImportResult, error) {
	if err := validateBackupMode(mode); err != nil {
		return BackupImportResult{}, err
	}
	ext := strings.ToLower(filepath.Ext(filePath))
	if ext != ".json" && ext != ".grido-backup" {
		return BackupImportResult{}, fmt.Errorf("unsupported backup extension: %q", ext)
	}
	f, info, err := openRegularBackupFile(filePath, os.Stat, os.Open)
	if err != nil {
		return BackupImportResult{}, fmt.Errorf("open backup file: %w", err)
	}
	defer f.Close()
	s.mutationMu.Lock()
	defer s.mutationMu.Unlock()
	if ext == ".grido-backup" {
		return s.importBackupArchive(f, info.Size(), mode, currentProjectID)
	}
	if info.Size() > backupJSONLimit {
		return BackupImportResult{}, errBackupJSONLimit
	}
	projects, err := readBackupJSON(f)
	if err != nil {
		return BackupImportResult{}, err
	}
	result, err := s.prepareBackupImport(projects, mode, currentProjectID)
	if err != nil || !result.Changed {
		return result, err
	}
	if err := s.commitBackupProjects(projects, mode); err != nil {
		return BackupImportResult{}, err
	}
	return result, nil
}

func validateBackupMode(mode string) error {
	if mode != "merge" && mode != "overwrite" {
		return fmt.Errorf("invalid backup import mode: %q (expected %q or %q)", mode, "merge", "overwrite")
	}
	return nil
}

// prepareBackupImport computes the disposition and checks the plan before any
// managed media or DB writes. The caller returns it only after a successful commit.
func (s *BackupService) prepareBackupImport(projects []domain.Project, mode, currentID string) (BackupImportResult, error) {
	if projects == nil || (len(projects) == 0 && mode == "merge") {
		return BackupImportResult{}, nil
	}
	profile, err := s.licenseRepo.Get()
	isFree := err != nil || profile == nil || !profile.IsEntitled()
	ids := make(map[string]struct{}, len(projects))
	for _, p := range projects {
		ids[p.ID] = struct{}{}
	}
	_, affected := ids[currentID]
	if (isFree && mode == "merge") || (mode == "overwrite" && currentID != "" && !affected) {
		find := s.repo.FindAll
		if summaries, ok := s.repo.(interface {
			FindAllSummaries() ([]domain.Project, error)
		}); ok {
			find = summaries.FindAllSummaries
		}
		existing, err := find()
		if err != nil {
			return BackupImportResult{}, fmt.Errorf("failed to check the current project library: %w", err)
		}
		for _, p := range existing {
			if mode == "merge" {
				ids[p.ID] = struct{}{}
			} else if p.ID == currentID {
				affected = true
				break
			}
		}
	}
	if isFree && len(ids) > 3 {
		return BackupImportResult{}, fmt.Errorf("لقد تجاوزت الحد الأقصى للمشاريع في الخطة المجانية (3 مشاريع). يرجى الترقية لباقة Pro للاستيراد")
	}
	return BackupImportResult{CurrentProjectAffected: affected, Changed: true}, nil
}

func (s *BackupService) commitBackupProjects(projects []domain.Project, mode string) error {
	if err := s.repo.ImportProjects(projects, mode == "overwrite"); err != nil {
		return fmt.Errorf("failed to import projects to repository: %w", err)
	}
	return nil
}

type backupProjectField struct {
	name  string
	value *domain.JSONText
}

func backupProjectFields(p *domain.Project) [7]backupProjectField {
	return [...]backupProjectField{
		{"elements", &p.Elements}, {"slots", &p.Slots}, {"template", &p.Template},
		{"collageTemplate", &p.CollageTemplate}, {"printSettings", &p.PrintSettings},
		{"editorState", &p.EditorState}, {"userGuides", &p.UserGuides},
	}
}

// Keep legacy optional fields and object/array envelopes without requiring local
// files or imposing a newer DTO schema.
func validateBackupProjects(projects []domain.Project) error {
	ids := make(map[string]struct{}, len(projects))
	for i := range projects {
		p := &projects[i]
		if strings.TrimSpace(p.ID) == "" {
			return fmt.Errorf("backup project %d: ID cannot be empty", i+1)
		}
		if _, exists := ids[p.ID]; exists {
			return fmt.Errorf("backup project %d: duplicate ID %q", i+1, p.ID)
		}
		ids[p.ID] = struct{}{}
		for _, field := range backupProjectFields(p) {
			value := strings.TrimSpace(string(*field.value))
			if value == "" || value == "null" {
				continue
			}
			if (value[0] != '{' && value[0] != '[') || !json.Valid([]byte(value)) {
				return fmt.Errorf("backup project %d (%q): %s must contain a JSON object, array, or null", i+1, p.ID, field.name)
			}
		}
	}
	return nil
}

func (s *BackupService) ResetLibrary() error {
	s.mutationMu.Lock()
	defer s.mutationMu.Unlock()
	if err := s.repo.ImportProjects([]domain.Project{}, true); err != nil {
		return fmt.Errorf("failed to clear projects library: %w", err)
	}
	return nil
}
