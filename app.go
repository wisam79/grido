package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"time"

	"grido/internal/core/domain"
	"grido/internal/repository"
	"grido/internal/service"
	"grido/internal/utils"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type App struct {
	ctx             context.Context
	mediaSvc        *service.MediaService
	phoneBridgeSvc  *service.PhoneBridgeService
	aiSvc           *service.AIService
	imageProc       *service.ImageProcessorService
	autosaveSvc     *service.AutosaveService
	aiLogsSvc       *service.AiLogsService
	licenseSvc      *service.LicenseService
	desktopSvc      *service.DesktopService
	crashGuardSvc   *service.CrashGuardService
	memorySvc       *service.MemoryService
	bgRemovalSvc    *service.BgRemovalService
	scannerSvc      *service.ScannerDetectorService
	quitCoordinator *service.QuitCoordinator
	fileOpenInbox   fileOpenInbox
	prepareDesktop  func()
}

func NewApp(templates domain.CustomTemplateRepository) *App {
	mediaSvc := service.NewMediaService()
	phoneBridgeSvc := service.NewPhoneBridgeService(mediaSvc)
	desktopSvc := service.NewDesktopService()
	memorySvc := service.NewMemoryService()
	imageProc := service.NewImageProcessorService(mediaSvc)
	bgRemovalSvc := service.NewBgRemovalService(imageProc, mediaSvc)
	scannerDetector := service.NewScannerDetectorService(imageProc, mediaSvc)
	return &App{
		mediaSvc:       mediaSvc,
		phoneBridgeSvc: phoneBridgeSvc,
		aiSvc:          service.NewAIService(),
		imageProc:      imageProc,
		bgRemovalSvc:   bgRemovalSvc,
		scannerSvc:     scannerDetector,
		autosaveSvc:    service.NewAutosaveService(templates),
		aiLogsSvc:      service.NewAiLogsService(),
		desktopSvc:     desktopSvc,
		crashGuardSvc:  service.DefaultCrashGuard(),
		memorySvc:      memorySvc,
	}
}

// ServiceStartup يتم استدعاؤها تلقائياً بواسطة Wails v3 عند بدء تشغيل الخدمة
func (a *App) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	// Run has initialized the platform and has not launched deferred windows yet.
	if a.prepareDesktop != nil {
		a.prepareDesktop()
	}
	a.ctx = ctx
	a.phoneBridgeSvc.SetContext(ctx)
	if a.memorySvc != nil {
		a.memorySvc.StartAutoTrim(ctx)
	}
	service.InitLogger()
	utils.SafeGo("service.CleanupTempUpdates", service.CleanupTempUpdates)
	// ⚡ محرك عزل الخلفية الأصلي لا يُسخَّن عند الإقلاع: التهيئة (تحميل نموذج
	// ONNX وحجز الـ tensors) تحدث عند أول استخدام فعلي داخل RemoveBackground
	// عبر ensureInitialized (bg_removal_service_windows.go) — Zero Early
	// Allocation: إقلاع أخف واستهلاك ذاكرة أدنى، والنموذج يُدفع ثمنه فقط
	// عندما يحتاجه المستخدم. Warmup يبقى متاحاً كربط واجهة صريح عند الحاجة.
	return nil
}

// ServiceShutdown يتم استدعاؤها تلقائياً بواسطة Wails v3 عند إغلاق التطبيق
func (a *App) ServiceShutdown() error {
	shutdownStart := time.Now()
	var errs []error

	if a.phoneBridgeSvc != nil {
		t0 := time.Now()
		if err := a.phoneBridgeSvc.Stop(); err != nil {
			slog.Warn("Shutdown stage failed", "stage", "phoneBridgeSvc.Stop", "duration", time.Since(t0).String(), "error", err)
			errs = append(errs, fmt.Errorf("phoneBridgeSvc.Stop: %w", err))
		} else {
			slog.Info("Shutdown stage completed", "stage", "phoneBridgeSvc.Stop", "duration", time.Since(t0).String())
		}
	}
	if a.memorySvc != nil {
		t0 := time.Now()
		a.memorySvc.Stop()
		slog.Info("Shutdown stage completed", "stage", "memorySvc.Stop", "duration", time.Since(t0).String())
	}
	if a.bgRemovalSvc != nil {
		t0 := time.Now()
		if err := a.bgRemovalSvc.Close(); err != nil {
			slog.Warn("Shutdown stage failed", "stage", "bgRemovalSvc.Close", "duration", time.Since(t0).String(), "error", err)
			errs = append(errs, fmt.Errorf("bgRemovalSvc.Close: %w", err))
		} else {
			slog.Info("Shutdown stage completed", "stage", "bgRemovalSvc.Close", "duration", time.Since(t0).String())
		}
	}
	if a.scannerSvc != nil {
		t0 := time.Now()
		if err := a.scannerSvc.Close(); err != nil {
			slog.Warn("Shutdown stage failed", "stage", "scannerSvc.Close", "duration", time.Since(t0).String(), "error", err)
			errs = append(errs, fmt.Errorf("scannerSvc.Close: %w", err))
		} else {
			slog.Info("Shutdown stage completed", "stage", "scannerSvc.Close", "duration", time.Since(t0).String())
		}
	}
	if a.desktopSvc != nil {
		t0 := time.Now()
		if err := a.desktopSvc.ServiceShutdown(); err != nil {
			slog.Warn("Shutdown stage failed", "stage", "desktopSvc.ServiceShutdown", "duration", time.Since(t0).String(), "error", err)
			errs = append(errs, fmt.Errorf("desktopSvc.ServiceShutdown: %w", err))
		} else {
			slog.Info("Shutdown stage completed", "stage", "desktopSvc.ServiceShutdown", "duration", time.Since(t0).String())
		}
	}

	slog.Info("App ServiceShutdown completed", "total_duration", time.Since(shutdownStart).String(), "error_count", len(errs))
	return errors.Join(errs...)
}

func (a *App) setQuitCoordinator(qc *service.QuitCoordinator) {
	a.quitCoordinator = qc
}

// RequestGracefulQuit يوجّه طلب الإغلاق من زر النافذة المخصّص عبر منسق الإغلاق الموحّد.
func (a *App) RequestGracefulQuit() uint64 {
	if a.quitCoordinator != nil {
		return a.quitCoordinator.RequestQuit()
	}
	service.NewWailsRuntimeBridge().Quit()
	return 0
}

// RespondGracefulQuit يحدّث مرحلة طلب الإغلاق من الواجهة ("saving" | "failed" | "cancel" | "confirm").
func (a *App) RespondGracefulQuit(requestID uint64, action string) bool {
	if a.quitCoordinator != nil {
		return a.quitCoordinator.Respond(requestID, action)
	}
	if action == "confirm" {
		service.NewWailsRuntimeBridge().Quit()
		return true
	}
	return false
}

func (a *App) LogFrontendError(level, message, stackTrace string) {
	if service.GlobalLogger == nil {
		return
	}
	switch level {
	case "info":
		service.GlobalLogger.Info(message, "source", "frontend", "stack", stackTrace)
	case "warn":
		service.GlobalLogger.Warn(message, "source", "frontend", "stack", stackTrace)
	case "error":
		service.GlobalLogger.Error(message, "source", "frontend", "stack", stackTrace)
	default:
		service.GlobalLogger.Error(message, "source", "frontend", "stack", stackTrace)
	}
}

func (a *App) ExportSupportLogs() (string, error) {
	appDir := utils.GetAppDir()
	logDir := filepath.Join(appDir, "logs")

	savePath, err := service.NewWailsRuntimeBridge().SaveFileDialog("تصدير سجلات الأخطاء", "grido_support_logs.zip", []domain.FileFilter{
		{DisplayName: "Zip Files (*.zip)", Pattern: "*.zip"},
	})
	if err != nil || savePath == "" {
		return "", nil // user cancelled
	}

	err = service.ZipDirectory(logDir, savePath)
	if err != nil {
		return "", fmt.Errorf("failed to zip logs: %w", err)
	}

	return savePath, nil
}

// LoadAiUsageLogs يسترجع سجلات استخدام الذكاء الاصطناعي من AppData
func (a *App) LoadAiUsageLogs() (string, error) {
	return a.aiLogsSvc.LoadAiUsageLogs()
}

// SaveAiUsageLogs يحفظ سجلات استخدام الذكاء الاصطناعي ذرياً في AppData
func (a *App) SaveAiUsageLogs(jsonData string) error {
	return a.aiLogsSvc.SaveAiUsageLogs(jsonData)
}

func (a *App) OpenFile() (string, error) {
	filePath, err := service.NewWailsRuntimeBridge().OpenFileDialog("Select an Image", []domain.FileFilter{
		{DisplayName: "Images (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.svg)", Pattern: "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.svg"},
	})
	if err != nil {
		return "", fmt.Errorf("open dialog: %w", err)
	}
	if filePath == "" {
		return "", nil
	}
	return a.mediaSvc.ProcessOpenedFile(filePath)
}

func (a *App) OpenMultipleFiles() ([]string, error) {
	filePaths, err := service.NewWailsRuntimeBridge().OpenFilesDialog("Select Images", []domain.FileFilter{
		{DisplayName: "Images (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.svg)", Pattern: "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.svg"},
	})
	if err != nil {
		return nil, fmt.Errorf("open multiple dialog: %w", err)
	}
	if len(filePaths) == 0 {
		return []string{}, nil
	}
	return a.mediaSvc.ProcessMultipleOpenedFiles(filePaths)
}

func (a *App) OpenDirectoryDialog() ([]string, error) {
	dirPath, err := service.NewWailsRuntimeBridge().OpenDirectoryDialog("Select Folder Containing Images")
	if err != nil {
		return nil, fmt.Errorf("open directory dialog: %w", err)
	}
	if dirPath == "" {
		return []string{}, nil
	}
	return a.mediaSvc.ProcessDirectoryImages(dirPath)
}

func (a *App) SaveImageFromBase64(base64Data string) (string, error) {
	return a.mediaSvc.SaveImageFromBase64(base64Data)
}

func (a *App) GetImageDimensions(localPath string) (service.ImageDimensions, error) {
	return a.mediaSvc.GetImageDimensions(localPath)
}

func (a *App) GetMediaStorageStats() (service.MediaStorageStats, error) {
	return a.mediaSvc.GetStorageStats()
}

func (a *App) CleanUnusedMediaNow() (*service.MediaCleanupResult, error) {
	cleanedCount, freedBytes, err := repository.CleanUnusedMediaNow()
	if err != nil {
		return nil, err
	}
	return &service.MediaCleanupResult{
		CleanedCount: cleanedCount,
		FreedBytes:   freedBytes,
	}, nil
}

func (a *App) EmptyMediaTrash() (*service.MediaTrashResult, error) {
	deletedCount, freedBytes, err := repository.EmptyMediaTrash()
	if err != nil {
		return nil, err
	}
	return &service.MediaTrashResult{
		DeletedCount: deletedCount,
		FreedBytes:   freedBytes,
	}, nil
}

func (a *App) SaveFileDialog(base64Data string, defaultFilename string, displayName string, pattern string) (string, error) {
	if int64(len(base64Data)) > int64(service.MaxFileSize)*4/3+16 {
		return "", fmt.Errorf("file size too large: payload %d bytes (max %d raw)", len(base64Data), service.MaxFileSize)
	}

	var decoded []byte
	var err error

	if strings.HasPrefix(base64Data, "data:") {
		decoded, _, err = a.mediaSvc.DecodeBase64Image(base64Data)
		if err != nil {
			return "", err
		}
	} else {
		decoded = []byte(base64Data)
	}

	if len(decoded) > service.MaxFileSize {
		return "", fmt.Errorf("file size too large: %d bytes (max %d)", len(decoded), service.MaxFileSize)
	}

	var filters []domain.FileFilter
	if displayName != "" && pattern != "" {
		filters = append(filters, domain.FileFilter{DisplayName: displayName, Pattern: pattern})
	}
	filePath, err := service.NewWailsRuntimeBridge().SaveFileDialog("Save File", defaultFilename, filters)
	if err != nil {
		return "", fmt.Errorf("save dialog: %w", err)
	}
	if filePath == "" {
		return "", nil
	}

	if err := utils.AtomicWriteFile(filePath, decoded, 0o644); err != nil {
		return "", fmt.Errorf("commit file: %w", err)
	}

	return "success", nil
}

func (a *App) SaveCustomTemplate(name string, slots int, cellsJSON string) (domain.CustomTemplate, error) {
	return a.autosaveSvc.SaveCustomTemplate(name, slots, cellsJSON)
}

func (a *App) SaveCustomTemplateWithMetadata(name string, slots int, cellsJSON string, metadataJSON string) (domain.CustomTemplate, error) {
	return a.autosaveSvc.SaveCustomTemplateWithMetadata(name, slots, cellsJSON, metadataJSON)
}

func (a *App) GetCustomTemplates() ([]domain.CustomTemplate, error) {
	return a.autosaveSvc.GetCustomTemplates()
}

func (a *App) DeleteCustomTemplate(id uint) error {
	return a.autosaveSvc.DeleteCustomTemplate(id)
}

func (a *App) LoadAutoSave() (string, error) {
	return a.autosaveSvc.LoadAutoSave()
}

func (a *App) SaveAutoSave(jsonData string) error {
	return a.autosaveSvc.SaveAutoSave(jsonData)
}

func (a *App) ClearAutoSave() error {
	return a.autosaveSvc.ClearAutoSave()
}

func (a *App) CheckPendingCrashReport() (*service.CrashReport, error) {
	if a.crashGuardSvc == nil {
		return nil, nil
	}
	return a.crashGuardSvc.GetPendingCrashReport()
}

func (a *App) DismissCrashReport() error {
	if a.crashGuardSvc == nil {
		return nil
	}
	return a.crashGuardSvc.DismissCrashReport()
}

func (a *App) ApplyMaskToImage(localImagePath string, maskBase64 string, maskW int, maskH int) (string, error) {
	return a.imageProc.ApplyMaskToImage(localImagePath, maskBase64, maskW, maskH)
}

func (a *App) ApplyMaskRaw(localImagePath string, maskBytes []byte, maskW int, maskH int) (string, error) {
	return a.imageProc.ApplyMaskRaw(localImagePath, maskBytes, maskW, maskH)
}

// RemoveBackground يعزل خلفية الصورة محلياً 100% عبر نماذج MODNet و ONNX Runtime في Go
func (a *App) RemoveBackground(imageSrc string) (string, error) {
	return a.bgRemovalSvc.RemoveBackground(imageSrc)
}

// WarmupBgRemoval يجهّز ويسخن محرك عزل الخلفية ونموذج ONNX في الخلفية
func (a *App) WarmupBgRemoval() error {
	return a.bgRemovalSvc.Warmup()
}

func (a *App) EnhanceImageWithAI(base64Image string, token string, limit int) (string, error) {
	return a.aiSvc.EnhanceImageWithAI(base64Image, token, limit)
}

func (a *App) CheckForUpdate() (*service.UpdateInfo, error) {
	updater := service.NewUpdaterService()
	return updater.CheckForUpdate()
}

// GetLocalApiToken يعيد توكن جلسة مسارات /api المحلية لهذه العملية (يُولَّد في
// main عند الإقلاع). القناة الوحيدة لتسليمه هي ربط Wails — IPC داخل العملية -
// فلا تصل إليه صفحة ويب ولا عملية خارجية، وعليه تعتمد مسارات /api في رفض
// الطلبات التي لا تحمل ترويسة X-Grido-Session المطابقة.
func (a *App) GetLocalApiToken() string {
	return localApiSessionToken
}

// signature يُمرّر من بيانات الإصدار (حقل `signature`)؛ يُفرض التحقق منه في
// الخلفية متى كان مفتاح عام مثبّتاً في البناء (انظر service.UpdaterPublicKey).
func (a *App) DownloadAndInstallUpdate(url string, sha256 string, signature string) error {
	updater := service.NewUpdaterService()
	return updater.DownloadAndInstall(a.ctx, url, sha256, signature)
}

func (a *App) SelectExportDirectory() (string, error) {
	dirPath, err := service.NewWailsRuntimeBridge().OpenDirectoryDialog("اختر مجلد تصدير الصور")
	if err != nil {
		return "", fmt.Errorf("select export directory: %w", err)
	}
	return dirPath, nil
}

// GetStartupFile is retained for older bindings. File-open requests are only
// consumed by AckFileOpenRequest, never by this legacy one-shot endpoint.
func (a *App) GetStartupFile() (string, error) { return "", nil }

// PeekFileOpenRequest returns the oldest pending shell-open request without removing it.
func (a *App) PeekFileOpenRequest() *FileOpenRequest { return a.fileOpenInbox.peek() }

// AckFileOpenRequest removes the oldest request only when its ID matches.
func (a *App) AckFileOpenRequest(id string) bool { return a.fileOpenInbox.ack(id) }

func (a *App) StartPhoneBridge() (*service.BridgeInfo, error) {
	return a.phoneBridgeSvc.Start()
}

func (a *App) StopPhoneBridge() error {
	return a.phoneBridgeSvc.Stop()
}

func (a *App) GetPhoneBridgeStatus() *service.BridgeStatus {
	return a.phoneBridgeSvc.GetStatus()
}

func (a *App) ProcessLocalImageFile(filePath string) (string, error) {
	return a.mediaSvc.ProcessOpenedFile(filePath)
}

func (a *App) GetClipboardText() (string, error) {
	text, _ := application.Get().Clipboard.Text()
	return text, nil
}

func (a *App) SetClipboardText(text string) error {
	application.Get().Clipboard.SetText(text)
	return nil
}

func (a *App) GetScreensInfo() ([]*application.Screen, error) {
	return application.Get().Screen.GetAll(), nil
}

func (a *App) GetBatchImageDimensions(localPaths []string) map[string]service.ImageDimensions {
	return a.mediaSvc.GetBatchImageDimensions(localPaths)
}

func (a *App) SetTaskbarProgress(percent int, state string) error {
	return a.desktopSvc.SetTaskbarProgress(percent, state)
}

func (a *App) ShowInFolder(filePath string) error {
	return a.desktopSvc.ShowInFolder(filePath)
}

func (a *App) OpenFolder(folderPath string) error {
	return a.desktopSvc.OpenFolder(folderPath)
}

func (a *App) SendNotification(title, body, imagePath string) error {
	return a.desktopSvc.SendToast(title, body, imagePath)
}
