package handlers

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"grido/internal/core/domain"
	"grido/internal/service"
)

type backupDialogs interface {
	OpenFileDialog(title string, filters []domain.FileFilter) (string, error)
	SaveFileDialog(title, defaultFilename string, filters []domain.FileFilter) (string, error)
}

type BackupHandler struct {
	ctx           context.Context
	backupService *service.BackupService
	dialogs       backupDialogs
}

func NewBackupHandler(s *service.BackupService) *BackupHandler {
	return &BackupHandler{backupService: s, dialogs: service.NewWailsRuntimeBridge()}
}

func (h *BackupHandler) Startup(ctx context.Context) {
	h.ctx = ctx
}

func (h *BackupHandler) ExportBackup() (string, error) {
	return h.backupService.ExportBackup()
}

// ExportBackupToFile retains the legacy JSON format. Use ExportBackupToPath
// for portable backups that include the referenced managed images.
func (h *BackupHandler) ExportBackupToFile(filePath string) error {
	return h.backupService.ExportBackupToFile(filePath)
}

var archiveFilter = domain.FileFilter{DisplayName: "Grido Backup (*.grido-backup)", Pattern: "*.grido-backup"}

// ExportBackupToPath opens a native save dialog and writes the archive in Go.
// An empty result means the user canceled.
func (h *BackupHandler) ExportBackupToPath(defaultFilename string) (string, error) {
	if defaultFilename == "" {
		defaultFilename = "grido_backup.grido-backup"
	} else if !strings.EqualFold(filepath.Ext(defaultFilename), ".grido-backup") {
		defaultFilename = strings.TrimSuffix(defaultFilename, filepath.Ext(defaultFilename)) + ".grido-backup"
	}
	filePath, err := h.dialogs.SaveFileDialog("Export Backup", defaultFilename, []domain.FileFilter{archiveFilter})
	if err != nil {
		return "", fmt.Errorf("save dialog: %w", err)
	}
	if filePath == "" {
		return "", nil
	}
	if !strings.EqualFold(filepath.Ext(filePath), ".grido-backup") {
		return "", fmt.Errorf("backup export filename must end in .grido-backup")
	}
	if err := h.backupService.ExportBackupArchive(filePath); err != nil {
		return "", err
	}
	return filePath, nil
}

// PickBackupFile selects a path without reading or transferring file contents.
func (h *BackupHandler) PickBackupFile() (string, error) {
	filePath, err := h.dialogs.OpenFileDialog("Import Backup", []domain.FileFilter{
		archiveFilter,
		{DisplayName: "Legacy Grido Backup (*.json)", Pattern: "*.json"},
	})
	if err != nil {
		return "", fmt.Errorf("open dialog: %w", err)
	}
	return filePath, nil
}

func (h *BackupHandler) ImportBackupFromPath(filePath, mode, currentProjectID string) (service.BackupImportResult, error) {
	return h.backupService.ImportBackupFromPath(filePath, mode, currentProjectID)
}

func (h *BackupHandler) ImportBackup(jsonData string, mode string) (string, error) {
	err := h.backupService.ImportBackup(jsonData, mode)
	if err != nil {
		return "", err
	}
	return "success", nil
}

func (h *BackupHandler) ResetLibrary() (string, error) {
	err := h.backupService.ResetLibrary()
	if err != nil {
		return "", err
	}
	return "success", nil
}
