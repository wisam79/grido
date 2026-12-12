package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"grido/internal/core/domain"
	"grido/internal/utils"
)

//go:embed embedded/phone_camera_page.html
var phoneCameraPageHTML []byte

const (
	DefaultPhoneBridgePort = 8741
	MaxUploadSize          = 50 * 1024 * 1024 // 50MB

	// رسائل عربية واضحة تُبثّ للواجهة عبر حدث phone:cloud-error. بدونها يصمت
	// الجسر السحابي فيبقى المصوّر ينتظر صوراً لا تصل أبداً بلا سبب ظاهر.
	errPhoneBridgeSignInRequired = "يجب تسجيل الدخول إلى حساب Grido أولاً لتشغيل جسر الكاميرا عبر الإنترنت — استخرج رمز الـQR بعد الدخول، أو استخدم وضع الشبكة المحلية (LAN)"
	errPhoneBridgeSessionInvalid = "تعذّر التحقق من جلسة حسابك في Supabase (انتهت الصلاحية أو رُفض التوكن) — أعد تسجيل الدخول ثم شغّل جسر الكاميرا من جديد"
)

// phoneBridgeAuthClient — عميل محدود المهلة (5ث) لاشتقاق هوية المستخدم. لا
// يُشارَك مع عملاء AI (10-15ث) حتى لا تتجمّد واجهة فتح الجسر على شبكة بطيئة.
var phoneBridgeAuthClient = &http.Client{Timeout: 5 * time.Second}

// phoneBridgeHTTPClient — عميل اتصالات مشترك مع Transport محسّن و Keep-Alive
// لإعادة استخدام الاتصالات ومنع استنزاف منافذ TCP أثناء الاستقصاء وحذف الكائنات
var phoneBridgeHTTPClient = &http.Client{
	Timeout: 15 * time.Second,
	Transport: &http.Transport{
		MaxIdleConns:        20,
		MaxIdleConnsPerHost: 10,
		IdleConnTimeout:     90 * time.Second,
		DisableCompression:  false,
		DisableKeepAlives:   false,
	},
}

type BridgeInfo struct {
	IP        string `json:"ip"`
	Port      int    `json:"port"`
	Token     string `json:"token"`
	URL       string `json:"url"`
	CloudURL  string `json:"cloudUrl"`
	IsRunning bool   `json:"isRunning"`
}

type BridgeStatus struct {
	IsRunning     bool   `json:"isRunning"`
	URL           string `json:"url"`
	CloudURL      string `json:"cloudUrl"`
	PairedDevice  string `json:"pairedDevice"`
	ReceivedCount int    `json:"receivedCount"`
	LastReceived  string `json:"lastReceived"`
}

type PhoneBridgeService struct {
	mediaSvc *MediaService
	// runtime جسر بث أحداث الواجهة (phone:photo-received) — منفذ قابل للاستبدال
	runtime       domain.RuntimeBridge
	ctx           context.Context
	server        *http.Server
	listener      net.Listener
	ip            string
	port          int
	token         string
	url           string
	cloudURL      string
	cloudCancel   context.CancelFunc
	pairedDevice  string
	receivedCount int
	lastReceived  string
	// cloudUserID/cloudAccessToken هوية session المستخدم المسجّل: المفتاح العام
	// (anon) لم يعد يملك أي تفويض على الباكت — قائمة/سحب/حذف كائنات الجسر
	// تتطلب JWT المستخدم (`Authorization: Bearer`)، ومسار الكائنات الشخصي
	// `<uid>/<sessionToken>/...` هو ما تفرضه سياسات RLS على storage.objects.
	// 🔒 لا تُسجَّل حقول الهوية أبداً (سجلّ التطبيق ملف على قرص المستخدم).
	cloudUserID      string
	cloudAccessToken string
	// cloudErrMsg آخر رسالة خطأ سحابية عربية معروضة للمستخدم (تُمسح عند النجاح)
	cloudErrMsg         string
	processedCloudFiles sync.Map
	// generation جيل الجلسة الحالية: يُزاد عند كل Start لجلسة جديدة وعند كل Stop.
	// يلتقطه كل معالج (رفع LAN / سحب سحابي / WebSocket) عند الدخول ويُتحقق منه
	// قبل أي التزام ملف أو بثّ phone:photo-received/phone:status — 🛡️ RV-Bridge-02:
	// بدونه يُعيد معالج عالق بعد الإيقاف بثّ {isRunning:true} فيتجمّد مؤشر الواجهة
	// على حالة "قيد التشغيل" الزائفة، ويكتب في جلسة ميّتة.
	generation uint64
	mu         sync.RWMutex
}

// currentGeneration يقرأ جيل الجلسة الحيّ (لقطة المعالج عند الدخول)
func (s *PhoneBridgeService) currentGeneration() uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.generation
}

// buildPhotoReceivedPayload يبني حمولة حدث phone:photo-received مع أبعاد الصورة
// الموجهة بـ EXIF لتفادي طلب IPC إضافي من الواجهة قبل الإدراج في الكانفاس.
func (s *PhoneBridgeService) buildPhotoReceivedPayload(virtualPath string) map[string]interface{} {
	payload := map[string]interface{}{
		"path": virtualPath,
	}
	if s.mediaSvc != nil {
		if dims, err := s.mediaSvc.GetImageDimensions(virtualPath); err == nil && dims.Width > 0 && dims.Height > 0 {
			w, h := dims.Width, dims.Height
			if dims.IsRotated {
				w, h = h, w
			}
			payload["width"] = w
			payload["height"] = h
			payload["aspectRatio"] = float64(w) / float64(h)
		}
	}
	return payload
}

// generationMatches يتحقق أن الجيل الملتقط ما زال هو الجيل الحيّ — false تعني
// أن الجلسة توقفت (أو بدأت جلسة جديدة) فلا يصحّ الالتزام ولا البثّ
func (s *PhoneBridgeService) generationMatches(captured uint64) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.generation == captured
}

func NewPhoneBridgeService(mediaSvc *MediaService) *PhoneBridgeService {
	return &PhoneBridgeService{
		mediaSvc: mediaSvc,
		runtime:  NewWailsRuntimeBridge(),
	}
}

// SetRuntimeBridge يستبدل جسر بث الأحداث (اختبارات/بيئات أخرى) — nil يُتجاهل
func (s *PhoneBridgeService) SetRuntimeBridge(bridge domain.RuntimeBridge) {
	if s == nil || bridge == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.runtime = bridge
}

func (s *PhoneBridgeService) SetContext(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ctx = ctx
}

// resolveCloudIdentity يقرأ توكن الدخول من المخزن المشفّر المحلي
// (`utils.LoadEncryptedToken`) ويشتق معرّف المستخدم من Supabase Auth بنفس
// التوكن. القيم المعادة: (معرّف المستخدم، توكن الدخول، الخطأ).
// أخطاءٌ كلها عربية جاهزة للعرض في الواجهة، لأنها حالُ مستخدم لا خطأ نظام،
// وبدونها يصمت الجسر السحابي بلا سبب مفهوم.
func (s *PhoneBridgeService) resolveCloudIdentity() (string, string, error) {
	if SupabaseURL == "" || SupabaseAnonKey == "" {
		return "", "", errors.New(errPhoneBridgeSignInRequired)
	}

	accessToken, _, err := utils.LoadEncryptedToken()
	if err != nil || accessToken == "" {
		// لا ملف توكن/ملف تالف ⇒ لا جلسة حسّابة ⇒ لا تفويض سحابي
		return "", "", errors.New(errPhoneBridgeSignInRequired)
	}

	userID, err := fetchSupabaseBridgeUserID(accessToken)
	if err != nil || userID == "" {
		// سجلّ التشخيص بالأخطاء الشبكية فقط (حظر تسريب نص الاستجابة/التوكن)
		slog.Warn("phone bridge: unable to derive Supabase user id from stored session token")
		return "", "", errors.New(errPhoneBridgeSessionInvalid)
	}

	return userID, accessToken, nil
}

// fetchSupabaseBridgeUserID يشتق معرّف (`sub`) مستخدم Supabase عبر
// `/auth/v1/user` باستخدام JWT المستخدم — مرآة مصغّرة لـ fetchSupabaseUserInfo:
// نحتاج الهوية فقط لتشكيل مسار RLS، فلا داعي لطلب جدول `profiles`.
// 🔒 لا يُسجَّل جسم الاستجابة أبداً (قد يحمل توكنات)، فقط الحالة Code.
func fetchSupabaseBridgeUserID(accessToken string) (string, error) {
	if accessToken == "" {
		return "", errors.New("empty access token")
	}

	req, err := http.NewRequest(http.MethodGet, strings.TrimRight(SupabaseURL, "/")+"/auth/v1/user", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("apikey", SupabaseAnonKey)
	req.Header.Set("Authorization", "Bearer "+accessToken)

	resp, err := phoneBridgeAuthClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("supabase auth user lookup returned %d", resp.StatusCode)
	}

	var userData struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&userData); err != nil || userData.ID == "" {
		return "", errors.New("invalid user payload from supabase auth")
	}
	return userData.ID, nil
}

// cloudObjectPrefix مسار الجلسة السحابية الشخصي: `<uid>/<sessionToken>`.
// كل الكائنات (صور + مصافحة الاقتران) تُكتب ويُقرأ داخل هذا البادئة فقط.
func (s *PhoneBridgeService) cloudObjectPrefixLocked() string {
	if s.cloudUserID == "" || s.token == "" {
		return ""
	}
	return s.cloudUserID + "/" + s.token
}

// initCloudSyncLocked يبدأ (أو يُعيد) استقصاء الجسر السحابي. القفل ممسوك.
// 🛡️ لا يُطلق أي طلب سحابي بالمفتاح العام (anon): بلا جلسة مستخدم مُحقَّقة لا
// توجد مزامنة سحابية إطلاقاً، ويُبثّ خطأ عربي واضح للمستخدم بدل الصمت.
func (s *PhoneBridgeService) initCloudSyncLocked() {
	if s.cloudCancel != nil {
		return // المزامنة تعمل بالفعل
	}

	if s.cloudUserID == "" || s.cloudAccessToken == "" {
		s.emitCloudErrorLocked(s.cloudErrMsg)
		return
	}

	cloudPrefix := s.cloudObjectPrefixLocked()
	if cloudPrefix == "" {
		s.emitCloudErrorLocked(errPhoneBridgeSignInRequired)
		return
	}

	cloudCtx, cancel := context.WithCancel(context.Background())
	s.cloudCancel = cancel
	objectPrefix := cloudPrefix
	accessToken := s.cloudAccessToken
	sessionToken := s.token
	// قناة WebSocket اللحظية (Push Events مثل WhatsApp)
	utils.SafeGo("phone-bridge.realtime-sync", func() {
		s.startRealtimeSync(cloudCtx, sessionToken, objectPrefix, accessToken)
	})
	// استقصاء احتياطي هادئ وطويل الأمد لضمان عدم فقدان أي لقطة
	utils.SafeGo("phone-bridge.cloud-fallback-poll", func() {
		s.pollCloudBridge(cloudCtx, sessionToken, objectPrefix, accessToken)
	})
}

// emitCloudErrorLocked يبثّ خطأ الجسر السحابي للواجهة (حدث phone:cloud-error).
// القفل ممسوك — يتوافق مع بقية بثّ الأحداث داخل Start/Stop.
func (s *PhoneBridgeService) emitCloudErrorLocked(message string) {
	if message == "" {
		message = errPhoneBridgeSignInRequired
	}
	if s.cloudErrMsg == "" {
		s.cloudErrMsg = message
	}
	s.runtime.Emit("phone:cloud-error", map[string]string{"message": message})
}

// disableCloudSync يوقف المزامنة السحابية ويسمح بإعادة تشغيلها لاحقاً (يُستدعى
// عند رفض الجلسة: انتهت صلاحية JWT مثلاً) ثم يبثّ رسالة عربية واضحة.
func (s *PhoneBridgeService) disableCloudSync(message string) {
	s.mu.Lock()
	if s.cloudCancel != nil {
		s.cloudCancel()
		s.cloudCancel = nil
	}
	alreadyReported := s.cloudErrMsg
	s.mu.Unlock()

	if message != "" && message != alreadyReported {
		s.runtime.Emit("phone:cloud-error", map[string]string{"message": message})
	}
}

func (s *PhoneBridgeService) Start() (*BridgeInfo, error) {
	// 0. اشتقاق هوية المستخدم (المطلوبة للمسار السحابي المقصور بالمستخدم) — يُقرأ
	// **قبل** مسك القفل: نداء Auth محدود المهلة، ولا يصحّ تجميد الحالة/الإيقاف
	// على شبكة بطيئة. الهوية لا تمنع وضع الشبكة المحلية (LAN)، بل تمنع فقط
	// المزامنة السحابية التي كانت تعمل بالمفتاح العام قبل تأمين RLS.
	cloudUserID, cloudToken, cloudErr := s.resolveCloudIdentity()

	s.mu.Lock()
	defer s.mu.Unlock()

	// If already running, return current info
	if s.server != nil && s.listener != nil {
		// الجسر يعمل: نُعيد الجلسة القائمة كما هي (نفس التوكن/المنفذ) ونُعيد
		// تهيئة المزامنة السحابية إن كانت متوقفة (مثلاً دخل المستخدم لحسابه بعد
		// محاولة سابقة وهو خارج الحساب).
		if cloudUserID != "" {
			s.cloudUserID = cloudUserID
			if s.token != "" {
				s.cloudURL = fmt.Sprintf("https://grido.cloud-ip.cc/cam#session=%s/%s", cloudUserID, s.token)
			}
		}
		if cloudToken != "" {
			s.cloudAccessToken = cloudToken
		}
		if cloudErr != nil {
			s.cloudErrMsg = cloudErr.Error()
		} else {
			s.cloudErrMsg = ""
		}
		s.initCloudSyncLocked()
		return &BridgeInfo{
			IP:        s.ip,
			Port:      s.port,
			Token:     s.token,
			URL:       s.url,
			CloudURL:  s.cloudURL,
			IsRunning: true,
		}, nil
	}

	// 1. Discover outbound local IP
	localIP, err := s.discoverLocalIP()
	if err != nil {
		localIP = "127.0.0.1"
	}
	s.ip = localIP

	// 2. Generate secure session token (16 bytes = 32 hex chars)
	tokenBytes := make([]byte, 16)
	if _, err := rand.Read(tokenBytes); err != nil {
		return nil, fmt.Errorf("generate session token: %w", err)
	}
	s.token = hex.EncodeToString(tokenBytes)

	// 🛡️ RV-Bridge-02: جيل جديد لجلسة جديدة — كل معالجات الجلسات السابقة تصبح
	// باطلة ولا تستطيع الالتزام أو البثّ في الجلسة الحالية. (مسار "يعمل بالفعل"
	// أعلاه لا يزيد الجيل: هي الجلسة نفسها.)
	s.generation++

	// 2b. تجهيز رابط الجسر السحابي: يجب أن يحمل بادئة المستخدم
	// `<uid>/<sessionToken>` لأن سياسات storage.objects تحصر القراءة والحذف على
	// `(storage.foldername(name))[1] = auth.uid()`. الهاتف يرفع بالمفتاح العام
	// (INSERT فقط) داخل هذا المسار، والتطبيق يسحبه بـ JWT المستخدم.
	if cloudErr == nil && cloudUserID != "" {
		s.cloudUserID = cloudUserID
		s.cloudAccessToken = cloudToken
		s.cloudErrMsg = ""
		s.cloudURL = fmt.Sprintf("https://grido.cloud-ip.cc/cam#session=%s/%s", cloudUserID, s.token)
	} else {
		s.cloudUserID = ""
		s.cloudAccessToken = ""
		s.cloudURL = ""
		if cloudErr != nil {
			s.cloudErrMsg = cloudErr.Error()
		} else {
			s.cloudErrMsg = errPhoneBridgeSignInRequired
		}
	}

	// 3. Listen on preferred port (8741) or fallback to dynamic port (:0)
	// 🛡️ RV-Bridge-03: كان الربط الافتراضي 0.0.0.0 يكشف الجسر (وتوكن الرفع في
	// رابط الـQR) على كل واجهات الشبكة — نربط الآن على عنوان LAN المكتشف وحده
	// عندما يكون IPv4 صالحًا غير حلقي (loopback)، مع الرجوع إلى 0.0.0.0 والتحذير
	// في السجلّ عند فشل الربط (تجاوز عنوان، تغيّر واجهة، إلخ).
	var listener net.Listener
	if bindIP := net.ParseIP(s.ip); bindIP != nil && bindIP.To4() != nil && !bindIP.IsLoopback() {
		listener, err = net.Listen("tcp", fmt.Sprintf("%s:%d", s.ip, DefaultPhoneBridgePort))
		if err != nil {
			slog.Warn("phone bridge: bind to LAN IP failed, falling back to all interfaces", "ip", s.ip, "error", err)
			listener = nil
		}
	}
	if listener == nil {
		preferredAddr := fmt.Sprintf("0.0.0.0:%d", DefaultPhoneBridgePort)
		listener, err = net.Listen("tcp", preferredAddr)
		if err != nil {
			slog.Warn("Preferred phone bridge port unavailable, using dynamic port", "preferred", DefaultPhoneBridgePort, "error", err)
			listener, err = net.Listen("tcp", "0.0.0.0:0")
			if err != nil {
				return nil, fmt.Errorf("listen on network: %w", err)
			}
		}
	}

	tcpAddr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		_ = listener.Close()
		return nil, errors.New("failed to acquire TCP listener address")
	}
	s.port = tcpAddr.Port
	// ℹ️ RV-Bridge-03: مخاطرة مقبولة — التوكن في رابط الـQR ضروري لتحميل صفحة
	// الهاتف بلا تسجيل دخول، ومن يرى الرابط على الشبكة المحلية يملك الرفع أصلًا
	s.url = fmt.Sprintf("http://%s:%d?token=%s", s.ip, s.port, s.token)
	s.listener = listener

	// 4. Setup HTTP Mux
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleMobilePage)
	mux.HandleFunc("/upload", s.handlePhotoUpload)
	mux.HandleFunc("/ping", s.handlePing)
	mux.HandleFunc("/manifest.json", s.handleManifest)

	s.server = &http.Server{
		Handler:      mux,
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 30 * time.Second,
	}

	srv := s.server
	// ⚠️ لا نُسجّل s.url أبداً: يحتوي توكن الجلسة في سلسلة الاستعلام، وسجلّ
	// التطبيق ملف على القرص (تسريب توكن الجسر لكل من يقرأ السجلّات)
	listenAddress := fmt.Sprintf("%s:%d", s.ip, s.port)
	utils.SafeGo("phone-bridge.server", func() {
		slog.Info("Phone bridge server listening", "address", listenAddress)
		if serveErr := srv.Serve(listener); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			slog.Error("Phone bridge server stopped unexpectedly", "error", serveErr)
		}
	})

	// 5. بدء مزامنة الجسر السحابي الذكي الفورية في الخلفية
	s.initCloudSyncLocked()

	s.runtime.Emit("phone:status", map[string]interface{}{
		"isRunning": true,
		"token":     s.token,
	})

	return &BridgeInfo{
		IP:        s.ip,
		Port:      s.port,
		Token:     s.token,
		URL:       s.url,
		CloudURL:  s.cloudURL,
		IsRunning: true,
	}, nil
}

func (s *PhoneBridgeService) Stop() error {
	// 🛡️ RV-Bridge-02: كان القفل الكتابي مسوكًا عبر server.Shutdown — معالج رفع
	// أثناء الطيران يطلب tokenMatches (RLock) فيحجب خلف القفل بينما Shutdown
	// ينتظر انتهاء ذلك المعالج: انعكاس ترتيب أقفال يجمد Stop ثوانٍ ويعيد
	// "context deadline exceeded". كذلك كان cleanCloudSession (شبكة، مهلة 15ث)
	// يعمل داخل القفل فيجمّد GetStatus/Start/tokenMatches والمزامنة السحابية.
	// الآن: القفل يُمسك فقط لالتقاط لقطة الحالة وقلبها، ويُطلَق قبل Shutdown
	// والتنظيف السحابي؛ ومعالجات الطيران تُسكت بحارس الجيل (generation).
	s.mu.Lock()
	if s.cloudCancel != nil {
		s.cloudCancel()
		s.cloudCancel = nil
	}

	// تنظيف الكائنات السحابية المتبقية في المسار الشخصي للجلسة
	// (`<uid>/<sessionToken>` — يتطلب JWT المستخدم وفق سياسات RLS).
	cloudPrefixToClean := s.cloudObjectPrefixLocked()
	cloudTokenToClean := s.cloudAccessToken
	s.cloudUserID = ""
	s.cloudAccessToken = ""
	s.cloudErrMsg = ""

	srv := s.server
	s.server = nil
	s.listener = nil
	s.url = ""
	s.cloudURL = ""
	s.token = ""
	s.pairedDevice = ""

	// زيادة الجيل تُبطل فورًا أي معالج رفع/سحب أثناء الطيران قبل أي التزام أو بثّ
	s.generation++
	s.processedCloudFiles.Clear()
	s.mu.Unlock()

	if srv == nil {
		if cloudPrefixToClean != "" && cloudTokenToClean != "" {
			s.cleanCloudSession(cloudPrefixToClean, cloudTokenToClean)
		}
		s.runtime.Emit("phone:status", map[string]interface{}{
			"isRunning":     false,
			"pairedDevice":  "",
			"receivedCount": 0,
		})
		return nil
	}

	// الإيقاف الناعم خارج القفل — أي معالج أثناء الطيران يأخذ القفل بحرية ويكمل
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		// 🛡️ RV-Bridge-02: انتهت المهلة واتصالات ما زالت حيّة — إغلاق قسري فلا
		// يبقى أي معالج على قيد الحياة أصلًا (مع حارس الجيل: حزام وأحذية مطاطية).
		// الإغلاق القسري علاجٌ مُطبَّق لا فشل: لا نُعيد خطأ زائفًا للمسار الشائع.
		slog.Warn("phone bridge: graceful shutdown timed out, force-closing active connections", "error", err)
		_ = srv.Close()
	}

	if cloudPrefixToClean != "" && cloudTokenToClean != "" {
		s.cleanCloudSession(cloudPrefixToClean, cloudTokenToClean)
	}

	s.runtime.Emit("phone:status", map[string]interface{}{
		"isRunning":     false,
		"pairedDevice":  "",
		"receivedCount": 0,
	})

	slog.Info("Phone bridge server stopped")
	return nil
}

func (s *PhoneBridgeService) GetStatus() *BridgeStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()

	return &BridgeStatus{
		IsRunning:     s.server != nil,
		URL:           s.url,
		CloudURL:      s.cloudURL,
		PairedDevice:  s.pairedDevice,
		ReceivedCount: s.receivedCount,
		LastReceived:  s.lastReceived,
	}
}

// tokenMatches يتحقق من توكن جلسة الجسر (ترويسة X-Bridge-Token أو معامل
// استعلام) بمقارنة زمن ثابت. صفحة الهاتف تقرأ التوكن من رابط الـQR وتُرسله
// في الترويسة، لذا لا يمنع التحقّق أي مسار مشروع للاستخدام.
func (s *PhoneBridgeService) tokenMatches(r *http.Request) bool {
	reqToken := r.URL.Query().Get("token")
	if reqToken == "" {
		reqToken = r.Header.Get("X-Bridge-Token")
	}

	s.mu.RLock()
	activeToken := s.token
	s.mu.RUnlock()

	if activeToken == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(reqToken), []byte(activeToken)) == 1
}

func (s *PhoneBridgeService) handleMobilePage(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}

	// ℹ️ الصفحة **مقصود** أن تكون عامة: الهاتف يفتح رابط الـQR أولاً ثم يقرأ
	// التوكن من سلسلة الاستعلام، ولا تحمل الصفحة أي سر (الرفع وحده محميّ
	// بتوكن زمن-ثابت). لا نضيف بوابة توكن هنا لأنها لا تحمي شيئاً وتمنع
	// الاستخدام اليدوي، والتوثيق في phone_bridge_service_test.go يشترط 200.

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0, post-check=0, pre-check=0")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")

	_, _ = w.Write(phoneCameraPageHTML)
}

func (s *PhoneBridgeService) handlePing(w http.ResponseWriter, r *http.Request) {
	// ℹ️ عام عن عمد: يُستخدم لاختبار الوصول من الهاتف قبل الاقتران، ولا يكشف
	// شيئاً غير "ok" (تعقّب الجهاز/إصدار التوكن يقع في GetStatus المحلي).
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status": "ok",
		"time":   time.Now().Unix(),
	})
}

func (s *PhoneBridgeService) handleManifest(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/manifest+json")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	manifest := map[string]interface{}{
		"name":             "Grido Studio Camera",
		"short_name":       "Grido Cam",
		"start_url":        "/",
		"display":          "standalone",
		"orientation":      "portrait",
		"background_color": "#090b10",
		"theme_color":      "#090b10",
		"icons": []map[string]string{
			{
				"src":   "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='20' fill='%232563eb'/><text x='50' y='68' font-size='50' font-weight='bold' fill='white' text-anchor='middle'>G</text></svg>",
				"sizes": "192x192 512x512",
				"type":  "image/svg+xml",
			},
		},
	}
	_ = json.NewEncoder(w).Encode(manifest)
}

func (s *PhoneBridgeService) handlePhotoUpload(w http.ResponseWriter, r *http.Request) {
	// 🛡️ RV-Bridge-02: لقطة جيل الجلسة عند الدخول — تُفحص قبل الالتزام وقبل البثّ
	// حتى لا يُحيي معالج نجا من إيقافٍ متزامن حالة "قيد التشغيل" أو يكتب في جلسة ميّتة
	uploadGen := s.currentGeneration()

	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}

	// 1. Verify token
	if !s.tokenMatches(r) {
		http.Error(w, "Unauthorized: invalid session token", http.StatusUnauthorized)
		return
	}

	// 2. Bound payload size (LimitReader for Unbounded IO rule)
	r.Body = http.MaxBytesReader(w, r.Body, MaxUploadSize)

	// 3. Parse multipart form — 10MB في RAM والباقي لملفات مؤقتة تلقائياً
	// (الحد الكلي ما زال MaxUploadSize عبر MaxBytesReader أعلاه)
	if err := r.ParseMultipartForm(10 << 20); err != nil {
		http.Error(w, "File payload too large or invalid multipart form", http.StatusBadRequest)
		return
	}

	file, _, err := r.FormFile("photo")
	if err != nil {
		file, _, err = r.FormFile("file")
		if err != nil {
			http.Error(w, "Missing photo file in request", http.StatusBadRequest)
			return
		}
	}
	defer file.Close()

	// 4. Sniff MIME header to ensure valid image
	headerBuf := make([]byte, 512)
	n, err := file.Read(headerBuf)
	if err != nil && err != io.EOF {
		http.Error(w, "Failed to read file header", http.StatusBadRequest)
		return
	}

	detectedMime := http.DetectContentType(headerBuf[:n])
	if !strings.HasPrefix(detectedMime, "image/") {
		http.Error(w, "Invalid content type: only images are accepted", http.StatusBadRequest)
		return
	}

	// Seek back to start
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		http.Error(w, "Failed to seek file buffer", http.StatusInternalServerError)
		return
	}

	// 5. Store atomically in Media directory
	// 🛡️ RV-Bridge-02: لا التزام بعد الإيقاف — الجلسة انتهت فلا قيمة للملف
	if !s.generationMatches(uploadGen) {
		http.Error(w, "Session ended during upload", http.StatusServiceUnavailable)
		return
	}

	mediaDir := s.mediaSvc.GetMediaDir()
	ext := s.mediaSvc.GetExtensionFromMime(detectedMime)
	filename := fmt.Sprintf("img_%d%s", time.Now().UnixNano(), ext)
	finalPath := filepath.Join(mediaDir, filename)

	// كتابة ذرية موحّدة (utils.AtomicFile): ملف مؤقت + fsync + rename
	af, err := utils.CreateAtomic(finalPath, 0o644)
	if err != nil {
		slog.Error("Failed to create temporary upload file", "error", err)
		http.Error(w, "Internal server error creating file", http.StatusInternalServerError)
		return
	}
	defer af.Abort()

	if _, err := io.Copy(af, file); err != nil {
		slog.Error("Failed to write temporary upload file", "error", err)
		http.Error(w, "Failed writing file data", http.StatusInternalServerError)
		return
	}

	if err := af.Commit(); err != nil {
		slog.Error("Failed to commit uploaded file", "error", err)
		http.Error(w, "Atomic rename error", http.StatusInternalServerError)
		return
	}

	virtualPath := "/local-image/" + filename

	// 🛡️ RV-Bridge-02: بثّ phone:status {isRunning:true} بعد Stop كان يُجمّد
	// الواجهة على حالة زائفة — ملتقط الجيل صار باطلًا ⇒ لا عدّاد ولا بثّ
	if !s.generationMatches(uploadGen) {
		slog.Warn("phone bridge: upload committed but session already stopped, skipping event emission")
	} else {
		s.mu.Lock()
		s.receivedCount++
		s.lastReceived = time.Now().Format("15:04:05")
		count := s.receivedCount
		lastRec := s.lastReceived
		s.mu.Unlock()

		s.runtime.Emit("phone:photo-received", s.buildPhotoReceivedPayload(virtualPath))
		s.runtime.Emit("phone:status", map[string]interface{}{
			"isRunning":     true,
			"receivedCount": count,
			"lastReceived":  lastRec,
		})
	}

	slog.Info("Phone bridge received photo successfully", "path", virtualPath)

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status":  "success",
		"message": "Photo uploaded successfully",
		"path":    virtualPath,
	})
}

func (s *PhoneBridgeService) discoverLocalIP() (string, error) {
	// 1. Attempt outbound UDP connection to determine primary routing interface
	conn, err := net.DialTimeout("udp", "8.8.8.8:80", 500*time.Millisecond)
	if err == nil {
		defer conn.Close()
		if udpAddr, ok := conn.LocalAddr().(*net.UDPAddr); ok {
			ip := udpAddr.IP.To4()
			if ip != nil && !ip.IsLoopback() {
				return ip.String(), nil
			}
		}
	}

	// 2. Intelligent physical interface scanning:
	// Prioritize active (UP), non-loopback physical network adapters (Wi-Fi, Ethernet).
	// On Windows, virtual adapters (WSL vEthernet, Hyper-V, Docker, VirtualBox, VMware)
	// frequently hijack fallback selection if InterfaceAddrs() is read naively.
	interfaces, ifErr := net.Interfaces()
	if ifErr == nil {
		var preferredIP string
		var fallbackIP string

		for _, ifi := range interfaces {
			// Must be UP and not Loopback
			if ifi.Flags&net.FlagUp == 0 || ifi.Flags&net.FlagLoopback != 0 {
				continue
			}

			nameLower := strings.ToLower(ifi.Name)
			// Skip known virtual / container / tunnel adapter names
			isVirtual := strings.Contains(nameLower, "vethernet") ||
				strings.Contains(nameLower, "wsl") ||
				strings.Contains(nameLower, "docker") ||
				strings.Contains(nameLower, "virtual") ||
				strings.Contains(nameLower, "vbox") ||
				strings.Contains(nameLower, "vmnet") ||
				strings.Contains(nameLower, "tailscale") ||
				strings.Contains(nameLower, "zerotier") ||
				strings.Contains(nameLower, "tap") ||
				strings.Contains(nameLower, "tun")

			addrs, err := ifi.Addrs()
			if err != nil {
				continue
			}

			for _, addr := range addrs {
				ipNet, ok := addr.(*net.IPNet)
				if !ok || ipNet.IP.IsLoopback() {
					continue
				}
				ipv4 := ipNet.IP.To4()
				if ipv4 == nil {
					continue
				}

				ipStr := ipv4.String()
				// Check for private subnet ranges (192.168.x.x, 10.x.x.x)
				isClassC := ipv4[0] == 192 && ipv4[1] == 168
				isClassA := ipv4[0] == 10

				if !isVirtual && (isClassC || isClassA) {
					// Physical Wi-Fi or LAN subnet: immediate best choice
					return ipStr, nil
				} else if !isVirtual && preferredIP == "" {
					preferredIP = ipStr
				} else if fallbackIP == "" {
					fallbackIP = ipStr
				}
			}
		}

		if preferredIP != "" {
			return preferredIP, nil
		}
		if fallbackIP != "" {
			return fallbackIP, nil
		}
	}

	// 3. Last-resort fallback: iterate network interface addresses
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return "127.0.0.1", err
	}

	for _, addr := range addrs {
		if ipNet, ok := addr.(*net.IPNet); ok && !ipNet.IP.IsLoopback() {
			if ipNet.IP.To4() != nil {
				return ipNet.IP.String(), nil
			}
		}
	}

	return "127.0.0.1", nil
}

type cloudStorageItem struct {
	Name string `json:"name"`
	Id   string `json:"id"`
}

// downloadAndSaveCloudPhoto يقوم بسحب كائن صورة محدد من Supabase Storage وحفظه ذرياً
// في مسار Media المحلي وبثه للكانفاس، ثم حذفه فورياً من السحابة بتفويض المستخدم
func (s *PhoneBridgeService) downloadAndSaveCloudPhoto(ctx context.Context, objectPath, userJWT string) error {
	// 🛡️ RV-Bridge-02: لقطة جيل الجلسة عند الدخول — السحب يستغرق ثوانٍ (مهلة
	// العميل 15ث) وقد يتقاطع مع Stop؛ بلا حارس يُلتزم ملف ويُبثّ {isRunning:true}
	// لجلسة ميّتة. (لا حاجة لمسح processedCloudFiles عند الرفض: نهاية الجلسة
	// توقف المزامنة وتنظّف مسارها السحابي كاملًا عبر cleanCloudSession.)
	cloudGen := s.currentGeneration()

	if objectPath == "" || userJWT == "" || SupabaseURL == "" || SupabaseAnonKey == "" {
		return errors.New("invalid arguments or credentials")
	}

	// تفادي المعالجة المزدوجة بين WebSocket والـ Polling الاحتياطي مع تقليم الإدخالات القديمة
	now := time.Now()
	s.processedCloudFiles.Range(func(k, v any) bool {
		if ts, ok := v.(time.Time); ok && now.Sub(ts) > 10*time.Minute {
			s.processedCloudFiles.Delete(k)
		}
		return true
	})
	if _, loaded := s.processedCloudFiles.LoadOrStore(objectPath, now); loaded {
		return nil
	}

	bucketBase := strings.TrimRight(SupabaseURL, "/") + "/storage/v1/object/phone-bridge"
	downloadURL := bucketBase + "/" + objectPath

	downReq, err := http.NewRequestWithContext(ctx, http.MethodGet, downloadURL, nil)
	if err != nil {
		s.processedCloudFiles.Delete(objectPath)
		return err
	}
	downReq.Header.Set("apikey", SupabaseAnonKey)
	downReq.Header.Set("Authorization", "Bearer "+userJWT)

	downResp, err := phoneBridgeHTTPClient.Do(downReq)
	if err != nil {
		s.processedCloudFiles.Delete(objectPath)
		return err
	}
	defer downResp.Body.Close()

	if downResp.StatusCode != http.StatusOK {
		s.processedCloudFiles.Delete(objectPath)
		return fmt.Errorf("download returned status %d", downResp.StatusCode)
	}

	// 🛡️ RV-Bridge-01: كان خطأ io.ReadFull مُهملًا — انقطاع الاتصال بعد ترويسات
	// الـ200 يجعل n صفرًا/جزئيًا فيفشل كشف النوع ويُحذف **الأصل السحابي** دون أن
	// يُحفظ أي شيء محليًا (فقدان دائم للصورة). الآن: خطأ القراءة (أو n == 0)
	// يعيد خطأ **بدون حذف** — الكائن يُعاد سحبه في الاستقصاء التالي، والحذف يبقى
	// حصريًا لجسمٍ قُرئ كاملًا وتحقّق أنه ليس صورة.
	headerBuf := make([]byte, 512)
	n, readErr := io.ReadFull(downResp.Body, headerBuf)
	if readErr != nil && !(readErr == io.EOF || readErr == io.ErrUnexpectedEOF) {
		// خطأ نقل حقيقي (إعادة ضبط اتصال/مهلة) — عابر، لا يُحذف الكائن السحابي
		s.processedCloudFiles.Delete(objectPath)
		return fmt.Errorf("download interrupted after %d bytes: %w", n, readErr)
	}
	if n == 0 {
		// جسم فارغ: لا يمكن كشف نوعه بأمان — لا يُحذف الكائن، تُجرد المعالجة ويُعاد المحاولة
		s.processedCloudFiles.Delete(objectPath)
		return errors.New("downloaded object body is empty")
	}
	if readErr != nil {
		// io.EOF/io.ErrUnexpectedEOF مع n>0: إمّا صورة صغيرة (<512B) اكتملت سليمًا
		// وإمّا جسم مقطوع. نميّزهما بقراءة بايت إضافي: EOF نظيف ⇒ الجسم اكتمل فعلًا
		// (net/http لا يُرجع EOF قبل استهلاك Content-Length كاملًا)، وغير ذلك ⇒
		// جسم مقطوع — عابر، لا يُحذف الكائن السحابي.
		var probe [1]byte
		if _, probeErr := downResp.Body.Read(probe[:]); probeErr != io.EOF {
			s.processedCloudFiles.Delete(objectPath)
			return fmt.Errorf("download truncated after %d bytes: %w", n, readErr)
		}
	}
	detectedMime := http.DetectContentType(headerBuf[:n])

	if !strings.HasPrefix(detectedMime, "image/") {
		// جسم قُرئ كاملًا وتحقّق أنه ليس صورة ⇒ الحذف مقصود (تنظيف نفايات الرفع)
		deleteURL := bucketBase
		s.deleteCloudObject(deleteURL, objectPath, userJWT)
		return errors.New("downloaded object is not an image")
	}

	fullReader := io.MultiReader(bytes.NewReader(headerBuf[:n]), downResp.Body)

	// 🛡️ RV-Bridge-02: لا التزام بعد الإيقاف — الجلسة انتهت والكائن سيمسح معها
	if !s.generationMatches(cloudGen) {
		return errors.New("phone bridge session ended during cloud download")
	}

	mediaDir := s.mediaSvc.GetMediaDir()
	ext := s.mediaSvc.GetExtensionFromMime(detectedMime)
	filename := fmt.Sprintf("cloud_%d%s", time.Now().UnixNano(), ext)
	finalPath := filepath.Join(mediaDir, filename)

	af, createErr := utils.CreateAtomic(finalPath, 0o644)
	if createErr != nil {
		s.processedCloudFiles.Delete(objectPath)
		return createErr
	}
	defer af.Abort()

	written, copyErr := io.Copy(af, io.LimitReader(fullReader, MaxUploadSize+1))
	if copyErr != nil {
		s.processedCloudFiles.Delete(objectPath)
		slog.Warn("phone bridge: aborted streaming oversized cloud object", "object", objectPath, "written", written)
		return copyErr
	}

	if written > MaxUploadSize {
		s.processedCloudFiles.Delete(objectPath)
		slog.Warn("phone bridge: cloud object exceeds upload budget", "object", objectPath, "written", written)
		return errors.New("file exceeds max upload size")
	}

	if commitErr := af.Commit(); commitErr != nil {
		s.processedCloudFiles.Delete(objectPath)
		return commitErr
	}

	virtualPath := "/local-image/" + filename

	// 🛡️ RV-Bridge-02: بثّ {isRunning:true} بعد Stop كان يُجمّد الواجهة على حالة
	// زائفة — ملتقط الجيل صار باطلًا ⇒ لا عدّاد ولا بثّ (الملف الملتزم يبقى بلا ضرر)
	if s.generationMatches(cloudGen) {
		s.mu.Lock()
		s.receivedCount++
		s.lastReceived = time.Now().Format("15:04:05")
		cloudCount := s.receivedCount
		cloudLastRec := s.lastReceived
		s.mu.Unlock()

		s.runtime.Emit("phone:photo-received", s.buildPhotoReceivedPayload(virtualPath))
		s.runtime.Emit("phone:status", map[string]interface{}{
			"isRunning":     true,
			"receivedCount": cloudCount,
			"lastReceived":  cloudLastRec,
		})
	}

	slog.Info("Phone bridge received cloud photo successfully", "path", virtualPath)

	deleteURL := bucketBase
	utils.SafeGo("phone-bridge.delete-cloud-object", func() {
		s.deleteCloudObject(deleteURL, objectPath, userJWT)
	})

	return nil
}

// startRealtimeSync يتصل بقناة Supabase Realtime (WebSocket) بنمط Phoenix Channels
// ويستمع فورياً لأحداث اقتران الجهاز والتقاط الصور (Push Events مثل WhatsApp) بصفر استقصاء
func (s *PhoneBridgeService) startRealtimeSync(ctx context.Context, sessionToken, objectPrefix, userJWT string) {
	if SupabaseURL == "" || SupabaseAnonKey == "" {
		return
	}

	// 🛡️ RV-Bridge-02: لقطة جيل الجلسة — اتصال WebSocket قد يظل حيًا لحظة الإيقاف
	// فيُبثّ {isRunning:true} بعد {isRunning:false} فيتجمّد مؤشر الواجهة
	sessionGen := s.currentGeneration()

	wsURL := strings.Replace(strings.TrimRight(SupabaseURL, "/"), "https://", "wss://", 1)
	wsURL = strings.Replace(wsURL, "http://", "ws://", 1)
	wsURL = fmt.Sprintf("%s/realtime/v1/websocket?apikey=%s&vsn=1.0.0", wsURL, url.QueryEscape(SupabaseAnonKey))

	topic := "realtime:phone-bridge:" + sessionToken
	backoff := 1 * time.Second

	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		s.mu.RLock()
		running := s.server != nil && s.token == sessionToken
		s.mu.RUnlock()
		if !running {
			return
		}

		dialCtx, dialCancel := context.WithTimeout(ctx, 10*time.Second)
		conn, wsResp, err := websocket.Dial(dialCtx, wsURL, nil)
		dialCancel()
		// 🛡️ RV-Bridge-04 (bodyclose): جسم استجابة المصافحة مملوك لـ conn عند
		// النجاح (يُغلق مع conn.Close أسفل الحلقة، وresp.Body يبقى nil هناك)،
		// وعند الفشل تُغلقه المكتبة نفسها بعد تصريفه — الإغلاق الصريح هنا حارس
		// بلا ضرر يضمن عدم بقاء أي جسم استجابة مفتوحًا على كل المسارات
		if wsResp != nil && wsResp.Body != nil {
			_ = wsResp.Body.Close()
		}

		if err != nil {
			slog.Debug("Phone bridge realtime dial failed, retrying", "error", err, "backoff", backoff)
			retryTimer := time.NewTimer(backoff)
			select {
			case <-ctx.Done():
				retryTimer.Stop()
				return
			case <-retryTimer.C:
				if backoff < 10*time.Second {
					backoff *= 2
				}
				continue
			}
		}

		backoff = 1 * time.Second
		slog.Info("Phone bridge realtime WebSocket connected", "topic", topic)

		// الانضمام لغرفة الجلسة
		joinMsg := map[string]interface{}{
			"topic": topic,
			"event": "phx_join",
			"payload": map[string]interface{}{
				"config": map[string]interface{}{
					"broadcast": map[string]interface{}{
						"self": false,
						"ack":  false,
					},
				},
			},
			"ref":      "1",
			"join_ref": "1",
		}
		joinBytes, _ := json.Marshal(joinMsg)
		if writeErr := conn.Write(ctx, websocket.MessageText, joinBytes); writeErr != nil {
			_ = conn.Close(websocket.StatusInternalError, "join failed")
			continue
		}

		hbCtx, hbCancel := context.WithCancel(ctx)
		utils.SafeGo("phone-bridge.realtime-heartbeat", func() {
			ticker := time.NewTicker(25 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-hbCtx.Done():
					return
				case <-ticker.C:
					hbMsg := map[string]interface{}{
						"topic":   "phoenix",
						"event":   "heartbeat",
						"payload": map[string]interface{}{},
						"ref":     "hb",
					}
					hbBytes, _ := json.Marshal(hbMsg)
					if err := conn.Write(hbCtx, websocket.MessageText, hbBytes); err != nil {
						return
					}
				}
			}
		})

		for {
			_, msgBytes, readErr := conn.Read(ctx)
			if readErr != nil {
				slog.Debug("Phone bridge realtime read error, reconnecting", "error", readErr)
				break
			}

			var envelope struct {
				Event   string `json:"event"`
				Topic   string `json:"topic"`
				Payload struct {
					Event   string `json:"event"`
					Type    string `json:"type"`
					Payload struct {
						Path   string `json:"path"`
						Device string `json:"device"`
					} `json:"payload"`
				} `json:"payload"`
			}

			if err := json.Unmarshal(msgBytes, &envelope); err != nil {
				continue
			}

			if envelope.Event == "broadcast" && envelope.Payload.Type == "broadcast" {
				switch envelope.Payload.Event {
				case "paired":
					device := envelope.Payload.Payload.Device
					// 🛡️ RV-Bridge-02: لا بثّ اقتران/حالة من اتصال نجا بعد الإيقاف
					if device != "" && s.generationMatches(sessionGen) {
						s.mu.Lock()
						s.pairedDevice = device
						s.mu.Unlock()
						s.runtime.Emit("phone:paired", map[string]interface{}{
							"device": device,
							"time":   time.Now().Format("15:04:05"),
						})
						s.runtime.Emit("phone:status", map[string]interface{}{
							"isRunning":    true,
							"pairedDevice": device,
						})
						slog.Info("Phone bridge paired instantly via WebSocket", "device", device)
					}
				case "photo-ready":
					photoPath := envelope.Payload.Payload.Path
					if photoPath != "" {
						slog.Info("Phone bridge received photo-ready notification via WebSocket", "path", photoPath)
						pathCopy := photoPath
						utils.SafeGo("phone-bridge.realtime-download", func() {
							_ = s.downloadAndSaveCloudPhoto(ctx, pathCopy, userJWT)
						})
					}
				}
			}
		}

		hbCancel()
		_ = conn.Close(websocket.StatusNormalClosure, "reconnecting")
	}
}

// pollCloudBridge شبكة أمان واستقصاء احتياطي هادئ وطويل الأمد (كل 12 ثانية)
// لضمان عدم ضياع أي صورة في حال انقطاع اتصال الـ WebSocket المؤقت
func (s *PhoneBridgeService) pollCloudBridge(ctx context.Context, sessionToken, objectPrefix, userJWT string) {
	if SupabaseURL == "" || SupabaseAnonKey == "" {
		slog.Debug("Supabase credentials not configured, skipping cloud bridge sync")
		return
	}
	if objectPrefix == "" || userJWT == "" {
		slog.Warn("phone bridge cloud sync skipped: missing authenticated user identity")
		s.disableCloudSync(errPhoneBridgeSignInRequired)
		return
	}

	// 🛡️ RV-Bridge-02: لقطة جيل الجلسة — لا بثّ اقتران من استقصاء نجا بعد الإيقاف
	sessionGen := s.currentGeneration()

	client := phoneBridgeHTTPClient
	pollInterval := 4 * time.Second
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()

	bucketBase := strings.TrimRight(SupabaseURL, "/") + "/storage/v1/object/phone-bridge"
	listURL := bucketBase + "/list"
	deleteURL := bucketBase
	processedFiles := make(map[string]time.Time)

	for {
		select {
		case <-ctx.Done():
			s.cleanCloudSession(objectPrefix, userJWT)
			return
		case <-timer.C:
			s.mu.RLock()
			running := s.server != nil && s.token == sessionToken
			s.mu.RUnlock()
			if !running {
				s.cleanCloudSession(objectPrefix, userJWT)
				return
			}

			// تنظيف السجلات القديمة لتفادي استهلاك الذاكرة (أقدم من 5 دقائق)
			now := time.Now()
			for name, t := range processedFiles {
				if now.Sub(t) > 5*time.Minute {
					delete(processedFiles, name)
				}
			}

			// 1. فحص وجود كائنات في المسار المؤقت لجلسة المستخدم الحالية
			listPayload, err := json.Marshal(map[string]interface{}{
				"prefix": objectPrefix + "/",
				"limit":  10,
			})
			if err != nil {
				timer.Reset(pollInterval)
				continue
			}

			req, err := http.NewRequestWithContext(ctx, "POST", listURL, bytes.NewBuffer(listPayload))
			if err != nil {
				timer.Reset(pollInterval)
				continue
			}
			req.Header.Set("apikey", SupabaseAnonKey)
			req.Header.Set("Authorization", "Bearer "+userJWT)
			req.Header.Set("Content-Type", "application/json")

			resp, err := client.Do(req)
			if err != nil {
				timer.Reset(pollInterval)
				continue
			}

			if resp.StatusCode == http.StatusTooManyRequests {
				resp.Body.Close()
				slog.Warn("phone bridge cloud poll rate limited, backing off 15s")
				timer.Reset(15 * time.Second)
				continue
			}

			if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
				resp.Body.Close()
				slog.Warn("phone bridge cloud session rejected by supabase storage", "status", resp.StatusCode)
				s.disableCloudSync(errPhoneBridgeSessionInvalid)
				return
			}

			if resp.StatusCode != http.StatusOK {
				resp.Body.Close()
				timer.Reset(pollInterval)
				continue
			}

			var items []cloudStorageItem
			decodeErr := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&items)
			resp.Body.Close()
			if decodeErr != nil || len(items) == 0 {
				timer.Reset(pollInterval)
				continue
			}

			for _, item := range items {
				if item.Name == "" {
					continue
				}

				if _, seen := processedFiles[item.Name]; seen {
					continue
				}
				processedFiles[item.Name] = now

				objectPath := objectPrefix + "/" + item.Name

				// معالجة مصافحة اقتران الجهاز الاحتياطية (Handshake)
				if strings.HasSuffix(item.Name, ".handshake.json") || strings.HasSuffix(item.Name, ".handshake") {
					downURL := bucketBase + "/" + objectPath
					downReq, _ := http.NewRequestWithContext(ctx, "GET", downURL, nil)
					if downReq != nil {
						downReq.Header.Set("apikey", SupabaseAnonKey)
						downReq.Header.Set("Authorization", "Bearer "+userJWT)
						if dResp, err := client.Do(downReq); err == nil && dResp.StatusCode == http.StatusOK {
							var hsData struct {
								Device string `json:"device"`
							}
							_ = json.NewDecoder(io.LimitReader(dResp.Body, 16*1024)).Decode(&hsData)
							dResp.Body.Close()
							// 🛡️ RV-Bridge-02: لا بثّ حالة من جيل جلسة باطل
							if hsData.Device != "" && s.generationMatches(sessionGen) {
								s.mu.Lock()
								s.pairedDevice = hsData.Device
								s.mu.Unlock()
								s.runtime.Emit("phone:paired", map[string]interface{}{
									"device": hsData.Device,
									"time":   time.Now().Format("15:04:05"),
								})
								s.runtime.Emit("phone:status", map[string]interface{}{
									"isRunning":    true,
									"pairedDevice": hsData.Device,
								})
							}
						}
					}
					s.deleteCloudObject(deleteURL, objectPath, userJWT)
					continue
				}

				if strings.HasPrefix(item.Name, ".") {
					s.deleteCloudObject(deleteURL, objectPath, userJWT)
					continue
				}

				// سحب ومعالجة الصورة الاحتياطية
				_ = s.downloadAndSaveCloudPhoto(ctx, objectPath, userJWT)
			}
			timer.Reset(pollInterval)
		}
	}
}

// deleteCloudObject يحذف الملف من باكت التخزين السحابي فوراً بتفويض JWT المستخدم
// (سياسة DELETE على storage.objects مقصورة على `authenticated` داخل مسار
// `<uid>/...` — المفتاح العام لم يبق له أي تفويض على الباكت).
func (s *PhoneBridgeService) deleteCloudObject(deleteURL, objectPath, userJWT string) {
	if objectPath == "" || userJWT == "" || SupabaseURL == "" || SupabaseAnonKey == "" {
		return
	}
	delPayload, err := json.Marshal(map[string]interface{}{
		"prefixes": []string{objectPath},
	})
	if err != nil {
		return
	}
	req, err := http.NewRequest(http.MethodDelete, deleteURL, bytes.NewBuffer(delPayload))
	if err != nil {
		return
	}
	req.Header.Set("apikey", SupabaseAnonKey)
	req.Header.Set("Authorization", "Bearer "+userJWT)
	req.Header.Set("Content-Type", "application/json")

	resp, err := phoneBridgeHTTPClient.Do(req)
	if err == nil && resp != nil {
		_ = resp.Body.Close()
	}
}

// cleanCloudSession ينظف كافة ملفات الجلسة السحابية عند إغلاق الجسر.
// توقيعه الجديد يقبل بادئة المسار الشخصي `<uid>/<sessionToken>` و JWT تفويضها،
// لأن حذف الباكت يستدعي الآن دور `authenticated` بنفس هوية المستخدم.
func (s *PhoneBridgeService) cleanCloudSession(objectPrefix, userJWT string) {
	if objectPrefix == "" || userJWT == "" || SupabaseURL == "" || SupabaseAnonKey == "" {
		return
	}
	deleteURL := strings.TrimRight(SupabaseURL, "/") + "/storage/v1/object/phone-bridge"
	s.deleteCloudObject(deleteURL, objectPrefix, userJWT)
}
