package main

import (
	"embed"
	"log/slog"
	"net/http"
	"os"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"grido/internal/desktop"
	"grido/internal/handlers"
	"grido/internal/repository"
	"grido/internal/server"
	"grido/internal/service"
	"grido/internal/utils"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

//go:embed all:frontend/dist
var assets embed.FS

// ─────────────────────────────────────────────────────────────────────────────
// 🔑 توكن جلسة مسارات /api المحلية (Local API Session Token)
//
// مسارات /api/* تُنفّذ كتابة ملفات داخل مجلدات التطبيق (Media/Exports) وقد
// تُظهر حوارات نظام — أي أنها تحمل امتيازات التطبيق لا امتيازات صفحة ويب.
// فحص الأصل (Origin == Host) يحجب المتصفحات عملياً، لأن لا صفحة تستطيع إرسال
// Origin مطابق لمضيف الخادم؛ لكنه لا يحجب أي **عملية محلية** تستطيع إرسال طلب
// HTTP مباشر. التوكن يسدّ هذا الباب: عشوائي لكل تشغيل، ويُسلَّم للواجهة عبر
// ربط Wails وحده (IPC داخل العملية، غير قابل للوصول من خارجها)، ولا يُسجَّل
// في أي سجلّ (توكن في اللوج = توكن مسروق).
// ─────────────────────────────────────────────────────────────────────────────

// localApiSessionToken التوكن الساري لهذه العملية (يُولَّد في main قبل إنشاء
// خادم الأصول)، ويُقرأ عبر App.GetLocalApiToken. الحارس نفسه في
// service.LocalApiGuard، وهو المشمول باختبارات CI.
var localApiSessionToken string

func main() {
	// Release builds compile a no-op; e2e builds validate isolation before I/O.
	if err := prepareRuntimeHarness(); err != nil {
		println("Runtime harness configuration error:", err.Error())
		os.Exit(1)
	}
	// 🪵 تهيئة نظام التسجيل الموحد الوحيد (lumberjack + slog) — ملف واحد داخل logs/
	service.InitLogger()

	// 🧠 سقف ذاكرة ناعم لـ Go: مسار الطباعة يخصّص كانفس الورقة + كانفس
	// التركيب + دفعات الصور (قد تبلغ ~2GB ذروة مشروعة). السقف 3GiB يجعل
	// جامع القمامة يعمل قبل أن يصل التطبيق إلى حد النظام، بدل أن تفاجئه
	// نافذة 144MP على جهاز بذاكرة محدودة. الحد الناعم لا يرفض التخصيص، لكنه
	// يمنع تضخّم الكومة غير المستخدمة.
	debug.SetMemoryLimit(3 << 30)

	// 🔑 توكن جلسة مسارات /api المحلية — قبل إنشاء خادم الأصول (المستهلك له).
	// لا يُسجَّل أبداً: أي سطر لوج يحمله يُسرّبه لكل من يقرأ السجلّات.
	if token, err := utils.GenerateSecureToken(32); err != nil {
		slog.Error("Failed to generate local API session token — /api routes will reject all requests", "error", err.Error())
	} else {
		localApiSessionToken = token
	}

	// 🧯 ربط panics الـ goroutines بمسار الانهيار الموحّد — قبل إطلاق أي
	// goroutine محمية أدناه؛ فـ PanicHandler في Wails لا يرى إلا مساراته المُدارة.
	utils.SetPanicReporter(service.ReportGoroutinePanic)

	// 🧯 التعافي من الانهيار: العملية الجديدة تحمل وسم --crash-relaunch، فتنتظر
	// قليلاً حتى تُفلت العملية المنهارة قفل النسخة الواحدة قبل تهيئة Wails؛
	// وإلا ظنّت نفسها نسخة ثانية وهربت صامتة. أي إقلاع بلا الوسم إقلاع يدوي ⇒
	// انتهت سلسلة الانهيارات السابقة فتُصفّر حارس إعادات التشغيل.
	if service.IsCrashRelaunch(os.Args[1:]) {
		slog.Info("Crash relaunch detected — waiting for the previous instance lock to be released",
			"delay", service.CrashRelaunchSettleDelay.String())
		time.Sleep(service.CrashRelaunchSettleDelay)
	} else if err := service.ClearCrashRestartGuard(); err != nil {
		slog.Warn("Failed to clear crash restart guard", "error", err.Error())
	}

	// 🗄️ تهيئة قاعدة بيانات SQLite المحلية
	db, err := repository.InitDB()
	if err != nil {
		slog.Error("Failed to initialize SQLite database", "error", err.Error())
		os.Exit(1)
	}

	// تشغيل تنظيف الصور غير المستخدمة في الخلفية لتفادي تراكمها
	utils.SafeGo("repository.CleanupUnusedMedia", repository.CleanupUnusedMedia)

	// 🧹 تهيئة (وتنظيف في التطوير) مجلد كاش WebView2 الموحد داخل AppData
	webviewCacheDir := desktop.GetWebviewCacheDir()
	if isDevMode() && webviewCacheDir != "" {
		_ = os.RemoveAll(webviewCacheDir)
	}
	if webviewCacheDir != "" {
		if mkErr := os.MkdirAll(webviewCacheDir, 0o755); mkErr != nil {
			slog.Warn("Failed to ensure WebView2 cache directory — falling back to Wails default", "dir", webviewCacheDir, "error", mkErr)
			webviewCacheDir = ""
		}
	}

	// تهيئة طبقات المعمارية النظيفة
	licenseRepo := repository.NewLicenseRepository(db)
	licenseSvc := service.NewLicenseService(licenseRepo)
	licenseHandler := handlers.NewLicenseHandler(licenseSvc)

	projectRepo := repository.NewProjectRepository(db)
	projectSvc := service.NewProjectService(projectRepo, licenseRepo)
	projectHandler := handlers.NewProjectHandler(projectSvc)

	printSvc := service.NewPrintService()
	printHandler := handlers.NewPrintHandler(printSvc)

	backupSvc := service.NewBackupService(projectRepo, licenseRepo)
	backupHandler := handlers.NewBackupHandler(backupSvc)

	appInstance := NewApp(repository.NewCustomTemplateRepository(db))
	appInstance.licenseSvc = licenseSvc
	// 🧠 جسر العمل الثقيل: توليد ورقة الطباعة يمنع تقليم الذاكرة التلقائي أثناءه
	service.SetPrintMemoryBridge(appInstance.memorySvc)

	workingDir, _ := os.Getwd()
	appInstance.fileOpenInbox.enqueue(shellOpenPaths(os.Args, workingDir))

	// Only the activation signal is coalesced. Every file is queued before
	// signaling, including launches that arrive before the platform is ready.
	secondInstanceWake := make(chan struct{}, 1)

	// 🔔 تهيئة خدمة الإشعارات التفاعلية لويندوز
	notifSvc := notifications.New()
	notifSvc.OnNotificationResponse(func(result notifications.NotificationResult) {
		if result.Error != nil {
			slog.Warn("Notification response error", "error", result.Error)
			return
		}
		if result.Response.UserInfo != nil {
			if path, ok := result.Response.UserInfo["filePath"].(string); ok && path != "" {
				_ = appInstance.ShowInFolder(path)
			} else if dir, ok := result.Response.UserInfo["folderPath"].(string); ok && dir != "" {
				_ = appInstance.OpenFolder(dir)
			}
		}
	})
	appInstance.desktopSvc.SetNotificationService(notifSvc)

	wailsLogLevel := slog.LevelInfo
	if isDevMode() {
		wailsLogLevel = slog.LevelDebug
	}

	// تهيئة تطبيق Wails v3
	appOptions := application.Options{
		Name:        "Grido Studio",
		Description: "Professional Photo & Collage Studio",
		Logger:      service.GlobalLogger,
		LogLevel:    wailsLogLevel,
		WarningHandler: func(msg string) {
			slog.Warn("Wails runtime warning", "source", "wails", "message", msg)
		},
		ErrorHandler: func(err error) {
			if err != nil {
				slog.Error("Wails runtime error", "source", "wails", "error", err)
			}
		},
		PanicHandler: func(panicDetails *application.PanicDetails) {
			slog.Error("Fatal panic intercepted by Wails PanicHandler",
				"error", panicDetails.Error,
				"time", panicDetails.Time,
			)
			if appInstance != nil && appInstance.crashGuardSvc != nil {
				stack := panicDetails.FullStackTrace
				if stack == "" {
					stack = panicDetails.StackTrace
				}
				// حفظ ذري ثم إعادة تشغيل تلقائية (بحدود حارس الحلقات) ثم إنهاء
				// فوري: تسجيل PanicHandler مخصص يُلغي مسار الانهيار الافتراضي في
				// Wails، ولا يجوز الاستمرار بحالة فاسدة.
				appInstance.crashGuardSvc.HandleFatalPanic(panicDetails.Error, stack)
			}
			// شبكة أمان أخيرة: أي panic يصل إلى هنا يُنهي العملية بالرمز 1 كما
			// يفعل Wails افتراضياً — حتى لو تعذّر الحفظ أو غابت خدمة الرصد.
			os.Exit(1)
		},
		Services: []application.Service{
			application.NewService(appInstance),
			application.NewService(projectHandler),
			application.NewService(printHandler),
			application.NewService(backupHandler),
			application.NewService(licenseHandler),
			application.NewService(notifSvc),
		},
		Assets: application.AssetOptions{
			Handler:        createAssetHandler(appInstance),
			Middleware:     createCSPMiddleware(),
			DisableLogging: !isDevMode(),
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "grido-studio-single-instance-lock-v1",
			OnSecondInstanceLaunch: func(secondInstanceData application.SecondInstanceData) {
				appInstance.fileOpenInbox.enqueue(shellOpenPaths(secondInstanceData.Args, secondInstanceData.WorkingDir))
				select {
				case secondInstanceWake <- struct{}{}:
				default:
				}
			},
		},
		Windows: application.WindowsOptions{
			WebviewUserDataPath: webviewCacheDir,
		},
		PostShutdown: func() {
			// إغلاق قاعدة البيانات بعد اكتمال OnShutdown وServiceShutdown لكافة الخدمات.
			if err := repository.CloseDB(); err != nil {
				slog.Error("Failed to close database during shutdown", "error", err)
			}
		},
	}
	configureRuntimeHarness(&appOptions)
	wailsApp := application.New(appOptions)

	appInstance.prepareDesktop = func() {
		setupDesktop(wailsApp, appInstance, secondInstanceWake)
	}
	if err := wailsApp.Run(); err != nil {
		repository.StopCleanupUnusedMedia()
		_ = repository.CloseDB()
		slog.Error("Wails run encountered an error", "error", err.Error())
		os.Exit(1)
	}
}

// setupDesktop runs from ServiceStartup, after Wails initializes the platform
// and its logical screens, but before Wails runs the deferred window and tray.
func setupDesktop(wailsApp *application.App, appInstance *App, secondInstanceWake <-chan struct{}) {
	var saved *desktop.WindowState
	if state, err := desktop.LoadWindowState(); err == nil {
		saved = &state
	}
	screens := wailsApp.Screen.GetAll()
	layout := make([]desktop.WindowScreen, len(screens))
	for i, screen := range screens {
		if screen != nil {
			layout[i] = desktop.WindowScreen{
				Bounds: windowArea(screen.Bounds), WorkArea: windowArea(screen.WorkArea), Primary: screen.IsPrimary,
			}
		}
	}
	initial, screenIndex := desktop.ResolveInitialWindow(saved, layout)
	minWidth, minHeight := desktop.WindowMinWidth, desktop.WindowMinHeight
	if screenIndex >= 0 {
		minWidth = min(minWidth, layout[screenIndex].WorkArea.W)
		minHeight = min(minHeight, layout[screenIndex].WorkArea.H)
	}

	// إعداد خيارات النافذة الرئيسية مع خامة Mica الأصلية وسحب بدون تأخير
	// ملاحظة: DefaultContextMenuDisabled يُترك false عمداً لأن الواجهة
	// (frontend/src/main.tsx) تمنع قائمة السياق في الإنتاج مع السماح بها داخل حقول النص للنسخ واللصق.
	winOptions := application.WebviewWindowOptions{
		Name:      "main",
		Title:     "Grido Studio",
		Width:     initial.Width,
		Height:    initial.Height,
		MinWidth:  minWidth,
		MinHeight: minHeight,
		Frameless: true,
		// 🪟 قاعدة دورة حياة Wails v3: لا `Hidden: true` + انتظار غير متزامن
		// لإظهار النافذة من خيط مختلف (سباق مع Win32/WebView2 قد يُلغي
		// الإظهار نهائياً — انظر .agents/rules/backend-wails-runtime.md وقاعدة
		// نجمة SKILL wails-v3-runtime-mastery §1.2). البديل الصحيح: Hidden
		// مخفي افتراضياً (false) مع تمرير حالة البدء صراحةً عبر StartState
		// (WindowStateMaximised أو WindowStateNormal) — يطبّقها Wails على خيط
		// الواجهة أثناء التهيئة فلا يرى المستخدم وميض حجم أو قفزة تكبير.
		Hidden:             false,
		DevToolsEnabled:    isDevMode(),
		ZoomControlEnabled: false,
		EnableFileDrop:     true,
		BackgroundType:     application.BackgroundTypeTranslucent,
		BackgroundColour:   application.NewRGBA(20, 20, 20, 255), // مطابقة لون bg-background الفحمي (#141414) لمنع ظهور فراغ أسود أثناء التوسيع والتكبير
		Windows: application.WindowsWindow{
			BackdropType:                      application.Mica,
			DisableFramelessWindowDecorations: false,
			DisableMenu:                       true,
			NonClientRegionSupport:            true,
			WindowDidMoveDebounceMS:           100,
		},
		URL: "/",
	}

	if initial.Max {
		winOptions.StartState = application.WindowStateMaximised
	} else {
		winOptions.StartState = application.WindowStateNormal
	}

	if screenIndex >= 0 {
		// With no Screen override, WindowXY is an absolute logical desktop
		// coordinate, including a secondary monitor left/above the primary.
		winOptions.InitialPosition = application.WindowXY
		winOptions.X, winOptions.Y = initial.X, initial.Y
	} else {
		winOptions.InitialPosition = application.WindowCentered
	}

	mainWindow := wailsApp.Window.NewWithOptions(winOptions)
	appInstance.desktopSvc.SetMainWindow(mainWindow)

	// 🧹 تفريغ ذاكرة العمل عند تصغير النافذة فقط — وبخنق زمني 5 دقائق:
	// فقدان التركيز أُزيل تماماً لأنه لا يعني ضغط ذاكرة إطلاقاً؛ المستخدم
	// ينتقل بين نوافذ أخرى باستمرار، وكل فقدان كان يُطلق دورة GC كاملة
	// (stop-the-world) + EmptyWorkingSet لكل عمليات WebView2 التابعة، فتُجمِّد
	// الواجهة للحظات بلا سبب. التنظيف الدوري (StartAutoTrim) يحمي الذاكرة.
	mainWindow.OnWindowEvent(events.Common.WindowMinimise, func(_ *application.WindowEvent) {
		if appInstance != nil && appInstance.memorySvc != nil {
			appInstance.memorySvc.TrimThrottled()
		}
	})

	// 🧹 الاستماع لأحداث تفريغ الذاكرة القادمة من الواجهة
	wailsApp.Event.On("app:trim-memory", func(_ *application.CustomEvent) {
		if appInstance != nil && appInstance.memorySvc != nil {
			appInstance.memorySvc.TrimNow()
		}
	})

	// 🔋 تمرير حدث استيقاظ نظام التشغيل الرسمي (SystemDidWake) للواجهة
	// لتحديث حالة الترخيص عند العودة من وضع السكون (use-app-bootstrap.ts).
	wailsApp.Event.OnApplicationEvent(events.Common.SystemDidWake, func(_ *application.ApplicationEvent) {
		wailsApp.Event.Emit("app:resume")
	})

	// 📂 معالجة سحب وإفلات الملفات من نظام التشغيل مباشرة
	mainWindow.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		ctx := e.Context()
		if ctx == nil {
			return
		}
		paths := ctx.DroppedFiles()
		if len(paths) == 0 {
			return
		}
		var coordinates *nativeImageDropCoordinates
		if target := ctx.DropTargetDetails(); target != nil {
			coordinates = &nativeImageDropCoordinates{X: target.X, Y: target.Y}
		}
		if err := processNativeImageDrop(
			paths,
			coordinates,
			appInstance.mediaSvc.ProcessMultipleOpenedFiles,
			func(payload any) { wailsApp.Event.Emit("native-file-drop", payload) },
		); err != nil {
			slog.Error("Failed to process native file drop", "error", err)
		}
	})

	// Wails dispatches event listeners concurrently. Read the state and full
	// logical Bounds together on the UI thread, then publish one snapshot.
	var geometryMu sync.Mutex
	geometry := initial
	updateGeometry := func(_ *application.WindowEvent) {
		application.InvokeSync(func() {
			isMax := mainWindow.IsMaximised()
			isMin := mainWindow.IsMinimised()
			isFull := mainWindow.IsFullscreen()
			var bounds desktop.ScreenWorkArea
			if !isMax && !isMin && !isFull {
				bounds = windowArea(mainWindow.Bounds())
			}
			geometryMu.Lock()
			maxChanged := geometry.ObserveBounds(bounds, isMax, isMin, isFull)
			geometryMu.Unlock()
			if maxChanged {
				wailsApp.Event.Emit("window-maximized-changed", isMax)
			}
		})
	}
	for _, event := range []events.WindowEventType{
		events.Common.WindowDidResize, events.Common.WindowDidMove,
		events.Common.WindowMaximise, events.Common.WindowUnMaximise,
		events.Common.WindowMinimise, events.Common.WindowUnMinimise,
		events.Common.WindowFullscreen, events.Common.WindowUnFullscreen,
	} {
		mainWindow.OnWindowEvent(event, updateGeometry)
	}

	// Hidden stays false; the first RuntimeReady confirms focus and releases
	// activation signals that arrived before there was a native window.
	var runtimeReadyOnce sync.Once
	mainWindow.OnWindowEvent(events.Common.WindowRuntimeReady, func(event *application.WindowEvent) {
		updateGeometry(event)
		runtimeReadyOnce.Do(func() {
			mainWindow.Show()
			mainWindow.Focus()
			utils.SafeGo("main.second-instance-wake", func() {
				ctx := wailsApp.Context()
				for {
					select {
					case <-ctx.Done():
						return
					case <-secondInstanceWake:
						if ctx.Err() != nil {
							return
						}
						if mainWindow.IsMinimised() {
							mainWindow.UnMinimise()
						}
						mainWindow.Show()
						mainWindow.Focus()
						wailsApp.Event.Emit("file-opened") // wake only; the inbox owns payloads
					}
				}
			})
		})
	})

	// Disk writes take no dependency on the UI thread, so shutdown can safely
	// join the autosave loop even while it is persisting a snapshot.
	var saveStateMu sync.Mutex
	saveWindowStateNow := func() {
		saveStateMu.Lock()
		defer saveStateMu.Unlock()
		geometryMu.Lock()
		state := geometry
		geometryMu.Unlock()
		_ = desktop.SaveWindowState(state)
	}
	windowStateDone := make(chan struct{})
	utils.SafeGo("main.window-state-autosave", func() {
		defer close(windowStateDone)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				saveWindowStateNow()
			case <-wailsApp.Context().Done():
				return
			}
		}
	})

	// ── منسق الإغلاق النظيف الموحد لكل نقاط الدخول ──
	quitCoordinator := service.NewQuitCoordinator(service.QuitCoordinatorHooks{
		SaveWindowState: func() {
			updateGeometry(nil)
			saveWindowStateNow()
		},
		EmitQuitRequested: func(requestID uint64) {
			wailsApp.Event.Emit(appQuitEvent, map[string]any{"requestId": requestID})
		},
		PerformQuit: func() {
			wailsApp.Quit()
		},
	})
	appInstance.setQuitCoordinator(quitCoordinator)

	// 🗂️ أيقونة صينية النظام: نقطة استعادة دائمة للنافذة (إظهار/تركيز) ومسار
	// خروج سريع، فتبقى واجهة التطبيق قابلة للوصول أثناء عمليات الخلفية.
	// Wails defers native tray creation until the platform event loop starts.
	SetupSystemTray(wailsApp, mainWindow, quitCoordinator)

	// ── إغلاق النافذة: حفظ الحالة ثم خروج نظيف (عقد app:quit-requested) ──
	//
	// ⚠️ سجل SDK (v3.0.0): `Windows.WindowClosing` لا يُلغى من مسار
	// الإغلاق الأصلي (زر X / Alt+F4): معالج WM_CLOSE يبثّ الحدث فقط ويعيد 0،
	// والمستمع الافتراضي في NewWindow هو من يُغلق النافذة فعلياً. لكن
	// RegisterHook يعمل **متزامناً قبل** كل المستمعين، ونداء event.Cancel()
	// يُسقط توزيعهم بالكامل — أي أن إلغاء الحدث يمنع المستمع الافتراضي من
	// الإغلاق فيبقى الإغلاق تحت سيطرتنا (نُمرّر الحالة للواجهة لتفريغ الحفظ
	// التلقائي أولاً، ومهلة الأمان تضمن الخروج لو تعذّر ذلك).
	mainWindow.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		if event != nil {
			event.Cancel()
		}
		quitCoordinator.RequestQuit()
	})

	// إيقاف الخدمات وتنظيف الموارد عند إغلاق التطبيق
	wailsApp.OnShutdown(func() {
		// 🛑 الخروج المؤكَّد: نُلغي مؤقت أمان الخروج المعلّق، ثم نوقف الحلقات
		// الخلفية قبل ServiceShutdown ثم إغلاق DB في PostShutdown.
		quitCoordinator.CancelOnShutdown()
		<-windowStateDone
		updateGeometry(nil)
		saveWindowStateNow()
		repository.StopCleanupUnusedMedia()
	})
}

func windowArea(bounds application.Rect) desktop.ScreenWorkArea {
	return desktop.ScreenWorkArea{X: bounds.X, Y: bounds.Y, W: bounds.Width, H: bounds.Height}
}

func createAssetHandler(app *App) http.Handler {
	var memorySvc *service.MemoryService
	var imageProc *service.ImageProcessorService
	var mediaSvc *service.MediaService
	var scannerWarp *service.ScannerWarpService
	var scannerDetector *service.ScannerDetectorService
	if app != nil {
		memorySvc = app.memorySvc
		imageProc = app.imageProc
		mediaSvc = app.mediaSvc
		if mediaSvc != nil {
			scannerWarp = service.NewScannerWarpService(mediaSvc)
			scannerDetector = app.scannerSvc
		}
	}

	return server.NewAssetHandler(server.AssetServerDeps{
		FileServer:      application.AssetFileServerFS(assets),
		SessionToken:    localApiSessionToken,
		MemorySvc:       memorySvc,
		ImageProc:       imageProc,
		MediaSvc:        mediaSvc,
		ScannerWarp:     scannerWarp,
		ScannerDetector: scannerDetector,
	})
}

func createCSPMiddleware() application.Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			devScriptSrc := "'self' 'wasm-unsafe-eval'"
			// 🔒 تفخيخ CSP مقصور على بيئة التطوير: خادم الأصول في الإنتاج
			// يستقبل كل طلباته على المضيف wails.localhost، فالمطابقة الجزئية
			// `Contains("localhost")` كانت تُضعف سياسة الإنتاج برمّتها
			// (unsafe-inline + unsafe-eval) لكل صفحة — أي أن CSP الإنتاج
			// كانت ملغاة عملياً. مطابقة المضيف الآن حرفية بلا Contains.
			if isDevMode() || isDevAssetHost(r.Host) {
				devScriptSrc = "'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'"
			}
			w.Header().Set("Content-Security-Policy",
				"default-src 'self'; "+
					"script-src "+devScriptSrc+"; "+
					"style-src 'self' 'unsafe-inline'; "+
					"img-src 'self' data: blob: https:; "+
					"font-src 'self' data:; "+
					"connect-src 'self' ws: wss: http://localhost:* http://127.0.0.1:* https://*.supabase.co https://*.modal.run https://api.modal.com; "+
					"worker-src 'self' blob:; "+
					"object-src 'none'; "+
					"base-uri 'self'; "+
					"frame-ancestors 'none';")

			if strings.HasSuffix(r.URL.Path, ".wasm") {
				w.Header().Set("Content-Type", "application/wasm")
			} else if strings.HasSuffix(r.URL.Path, ".onnx") || strings.HasSuffix(r.URL.Path, ".ort") || strings.HasSuffix(r.URL.Path, ".bin") {
				w.Header().Set("Content-Type", "application/octet-stream")
			}

			next.ServeHTTP(w, r)
		})
	}
}

func isDevMode() bool {
	// كشف بيئة التطوير موحّد في utils (يُستخدَم أيضًا لتقييد قراءة .env من مجلد
	// العمل في internal/service) — وسم البناء هو الحاكم، والكشف بالبيئة يكمّله.
	return isDevBuild || utils.IsDevEnvironment()
}

// isDevAssetHost يطابق مضيف خادم تطوير Vite حرفياً (منفذ 9245 كما في
// Taskfile.yml → WAILS_VITE_PORT و frontend/vite.config.ts). المقارنة تتم على
// المضيف كاملاً (بمنفذه) وبعد تصغير الأحرف — فلا تُطابق "localhost" اسم مضيف
// أطول يحتويها مثل wails.localhost الذي يُقدّم خادم أصول الإنتاج.
func isDevAssetHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "localhost:9245", "127.0.0.1:9245", "[::1]:9245":
		return true
	default:
		return false
	}
}
