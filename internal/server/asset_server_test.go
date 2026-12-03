package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"grido/internal/core/domain"
	"grido/internal/service"
)

func TestAssetHandler_UploadMedia_ReturnsDimensions(t *testing.T) {
	tempDir := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", tempDir)

	token := "test-session-token-12345"
	mediaSvc := service.NewMediaService()

	handler := NewAssetHandler(AssetServerDeps{
		SessionToken: token,
		MediaSvc:     mediaSvc,
	})

	// إنشاء صورة PNG اختبارية 200×100 (aspect ratio = 2.0)
	img := image.NewRGBA(image.Rect(0, 0, 200, 100))
	for y := 0; y < 100; y++ {
		for x := 0; x < 200; x++ {
			img.Set(x, y, color.RGBA{R: 255, G: 0, B: 0, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatalf("failed to encode png: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/upload-media", &pngBuf)
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Status      string  `json:"status"`
		ImageSrc    string  `json:"imageSrc"`
		Width       int     `json:"width"`
		Height      int     `json:"height"`
		AspectRatio float64 `json:"aspectRatio"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
		t.Fatalf("failed to decode json response: %v", err)
	}

	if resp.Status != "success" {
		t.Errorf("expected status 'success', got %q", resp.Status)
	}
	if !strings.HasPrefix(resp.ImageSrc, "/local-image/") {
		t.Errorf("expected imageSrc to start with /local-image/, got %q", resp.ImageSrc)
	}
	if resp.Width != 200 || resp.Height != 100 {
		t.Errorf("expected width 200, height 100, got %dx%d", resp.Width, resp.Height)
	}
	if resp.AspectRatio != 2.0 {
		t.Errorf("expected aspectRatio 2.0, got %f", resp.AspectRatio)
	}

	// التأكد من أن الملف موجود بالفعل على القرص
	mediaDir := mediaSvc.GetMediaDir()
	filename := strings.TrimPrefix(resp.ImageSrc, "/local-image/")
	if _, err := os.Stat(mediaDir + "/" + filename); err != nil {
		t.Errorf("expected file to exist in mediaDir, got error: %v", err)
	}
}

func TestAssetHandler_UploadPrintImage_SavesToExports(t *testing.T) {
	tempDir := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", tempDir)

	token := "test-session-token-12345"
	handler := NewAssetHandler(AssetServerDeps{SessionToken: token})

	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatalf("failed to encode png: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/upload-print-image", &pngBuf)
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Status   string `json:"status"`
		ImageSrc string `json:"imageSrc"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
		t.Fatalf("failed to decode json response: %v", err)
	}
	if resp.Status != "success" {
		t.Errorf("expected status 'success', got %q", resp.Status)
	}

	filename := strings.TrimPrefix(resp.ImageSrc, "/local-image/")
	if !strings.HasPrefix(filename, "print_upload_") || filepath.Ext(filename) != ".png" {
		t.Errorf("expected print_upload_*.png imageSrc, got %q", resp.ImageSrc)
	}
	if _, err := os.Stat(filepath.Join(tempDir, "Exports", filename)); err != nil {
		t.Errorf("expected file to exist in Exports dir, got error: %v", err)
	}
}

func TestAssetHandler_UploadPrintImage_RejectsNonImage(t *testing.T) {
	tempDir := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", tempDir)

	token := "test-session-token-12345"
	handler := NewAssetHandler(AssetServerDeps{SessionToken: token})

	req := httptest.NewRequest(http.MethodPost, "/api/upload-print-image", strings.NewReader("not an image"))
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected status 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "Uploaded content is not an image") {
		t.Errorf("expected non-image error message, got %s", rec.Body.String())
	}

	entries, err := os.ReadDir(filepath.Join(tempDir, "Exports"))
	if err != nil {
		t.Fatalf("expected Exports dir to exist, got error: %v", err)
	}
	if len(entries) != 0 {
		t.Errorf("expected no files written for a rejected upload, found %d", len(entries))
	}
}

func TestAssetHandler_UploadMedia_SanitizesSVGAndPrintRejectsSVG(t *testing.T) {
	tempDir := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", tempDir)

	token := "test-session-token-12345"
	mediaSvc := service.NewMediaService()
	handler := NewAssetHandler(AssetServerDeps{
		SessionToken: token,
		MediaSvc:     mediaSvc,
	})

	svgBody := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><script>alert(1)</script><rect width="400" height="200" fill="#2563eb" onload="alert(2)"/></svg>`

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("file", "brand-logo.svg")
	if err != nil {
		t.Fatalf("CreateFormFile: %v", err)
	}
	if _, err := fw.Write([]byte(svgBody)); err != nil {
		t.Fatalf("write form file: %v", err)
	}
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/upload-media", &body)
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)
	req.Header.Set("Content-Type", mw.FormDataContentType())

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 uploading svg to /api/upload-media, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Status      string  `json:"status"`
		ImageSrc    string  `json:"imageSrc"`
		Width       int     `json:"width"`
		Height      int     `json:"height"`
		AspectRatio float64 `json:"aspectRatio"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !strings.HasSuffix(resp.ImageSrc, ".svg") {
		t.Fatalf("expected .svg imageSrc, got %q", resp.ImageSrc)
	}
	if resp.Width != 1024 || resp.Height != 512 || resp.AspectRatio != 2.0 {
		t.Fatalf("unexpected svg dims: %+v", resp)
	}
	savedPath := filepath.Join(mediaSvc.GetMediaDir(), strings.TrimPrefix(resp.ImageSrc, "/local-image/"))
	savedBytes, err := os.ReadFile(savedPath)
	if err != nil {
		t.Fatalf("read saved svg: %v", err)
	}
	lower := strings.ToLower(string(savedBytes))
	if strings.Contains(lower, "<script") || strings.Contains(lower, "onload") {
		t.Fatalf("uploaded svg was not sanitized: %s", string(savedBytes))
	}

	// /api/upload-print-image must reject SVG (only raster PNG/JPEG print uploads allowed)
	printReq := httptest.NewRequest(http.MethodPost, "/api/upload-print-image", strings.NewReader(svgBody))
	printReq.Host = "localhost:9245"
	printReq.Header.Set("Origin", "http://localhost:9245")
	printReq.Header.Set(service.LocalApiSessionHeader, token)
	printRec := httptest.NewRecorder()
	handler.ServeHTTP(printRec, printReq)
	if printRec.Code != http.StatusBadRequest {
		t.Fatalf("expected /api/upload-print-image to reject SVG with 400, got %d", printRec.Code)
	}
}

type mockDialogBridge struct {
	domain.NoopRuntimeBridge
	calledTitle    string
	calledFilename string
	calledFilters  []domain.FileFilter
	returnPath     string
	returnErr      error
}

func (m *mockDialogBridge) SaveFileDialog(title, defaultFilename string, filters []domain.FileFilter) (string, error) {
	m.calledTitle = title
	m.calledFilename = defaultFilename
	m.calledFilters = filters
	return m.returnPath, m.returnErr
}

// TestAssetServer_SaveFile_NoRuntime_ReturnsErrorWithoutPanic يتحقق من أن استدعاء /api/save-file
// خارج تطبيق Wails (app == nil) لا يسبب ذعراً (panic) بل يعيد خطأ 500 واضحاً وآمناً.
func TestAssetServer_SaveFile_NoRuntime_ReturnsErrorWithoutPanic(t *testing.T) {
	token := "test-session-token"
	srv := NewAssetServer(AssetServerDeps{SessionToken: token})

	body := bytes.NewBufferString("sample image content")
	req := httptest.NewRequest(http.MethodPost, "/api/save-file?filename=exported.png", body)
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)

	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("expected status 500, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "Dialog error:") {
		t.Errorf("expected error message to contain 'Dialog error:', got %s", rec.Body.String())
	}
}

// TestAssetServer_SaveFile_SuccessWithMockBridge يتحقق من نجاح الحفظ وكتابة الملف الذري
// عند حقن جسر رنتايم مخصص يعيد مساراً صالحاً.
func TestAssetServer_SaveFile_SuccessWithMockBridge(t *testing.T) {
	tempDir := t.TempDir()
	targetPath := filepath.Join(tempDir, "saved_photo.png")

	mock := &mockDialogBridge{returnPath: targetPath}
	token := "test-session-token"
	srv := NewAssetServer(AssetServerDeps{
		SessionToken: token,
		Runtime:      mock,
	})

	content := "test image binary data"
	req := httptest.NewRequest(http.MethodPost, "/api/save-file?filename=saved_photo.png", bytes.NewBufferString(content))
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)

	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Status string `json:"status"`
		Path   string `json:"path"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if resp.Status != "success" || resp.Path != targetPath {
		t.Errorf("unexpected response: %+v", resp)
	}

	// التحقق من وصول المعاملات الصحيحة لحوار الحفظ
	if mock.calledTitle != "Save Image" {
		t.Errorf("expected title 'Save Image', got %q", mock.calledTitle)
	}
	if mock.calledFilename != "saved_photo.png" {
		t.Errorf("expected filename 'saved_photo.png', got %q", mock.calledFilename)
	}
	if len(mock.calledFilters) != 1 || mock.calledFilters[0].Pattern != "*.png" {
		t.Errorf("expected PNG filter, got %+v", mock.calledFilters)
	}

	// التحقق من كتابة المحتوى على القرص
	data, err := os.ReadFile(targetPath)
	if err != nil {
		t.Fatalf("failed to read saved file: %v", err)
	}
	if string(data) != content {
		t.Errorf("expected content %q, got %q", content, string(data))
	}
}

// TestAssetServer_SaveFile_CancelledByUser_Returns204 يتحقق من إعادة StatusNoContent عند إلغاء الحوار.
func TestAssetServer_SaveFile_CancelledByUser_Returns204(t *testing.T) {
	mock := &mockDialogBridge{returnPath: "", returnErr: nil}
	token := "test-session-token"
	srv := NewAssetServer(AssetServerDeps{
		SessionToken: token,
		Runtime:      mock,
	})

	req := httptest.NewRequest(http.MethodPost, "/api/save-file?filename=cancel.png", bytes.NewBufferString("data"))
	req.Host = "localhost:9245"
	req.Header.Set("Origin", "http://localhost:9245")
	req.Header.Set(service.LocalApiSessionHeader, token)

	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Errorf("expected status 204, got %d", rec.Code)
	}
}

// TestAssetServer_SaveFile_FiltersByExtension يتحقق من تحديد الفلاتر المناسبة حسب الامتداد.
func TestAssetServer_SaveFile_FiltersByExtension(t *testing.T) {
	token := "test-token"

	tests := []struct {
		filename    string
		wantPattern string
	}{
		{"image.tif", "*.tif;*.tiff"},
		{"image.tiff", "*.tif;*.tiff"},
		{"image.jpg", "*.jpg;*.jpeg"},
		{"image.jpeg", "*.jpg;*.jpeg"},
		{"image.png", "*.png"},
		{"sheet.pdf", "*.pdf"},
	}

	for _, tt := range tests {
		mock := &mockDialogBridge{returnPath: ""}
		srv := NewAssetServer(AssetServerDeps{
			SessionToken: token,
			Runtime:      mock,
		})

		req := httptest.NewRequest(http.MethodPost, "/api/save-file?filename="+tt.filename, bytes.NewBufferString("data"))
		req.Host = "localhost:9245"
		req.Header.Set("Origin", "http://localhost:9245")
		req.Header.Set(service.LocalApiSessionHeader, token)

		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)

		if len(mock.calledFilters) != 1 || mock.calledFilters[0].Pattern != tt.wantPattern {
			t.Errorf("filename %s: expected pattern %q, got %+v", tt.filename, tt.wantPattern, mock.calledFilters)
		}
	}
}

// TestAssetServer_SetRuntimeBridge_NilIgnored يتحقق من تجاهل تمرير nil لـ SetRuntimeBridge
func TestAssetServer_SetRuntimeBridge_NilIgnored(t *testing.T) {
	srv := NewAssetServer(AssetServerDeps{})
	orig := srv.runtime

	srv.SetRuntimeBridge(nil)
	if srv.runtime != orig {
		t.Error("SetRuntimeBridge(nil) should not overwrite existing runtime bridge")
	}
}

// TestAssetServer_LocalImage_DirectoryListingBlocked يتحقق من حظر سرد محتويات مجلد الوسائط
func TestAssetServer_LocalImage_DirectoryListingBlocked(t *testing.T) {
	tempDir := t.TempDir()
	t.Setenv("GRIDO_APP_DIR", tempDir)

	mediaSvc := service.NewMediaService()
	mediaDir := mediaSvc.GetMediaDir()
	_ = os.MkdirAll(mediaDir, 0o755)

	dummyPath := filepath.Join(mediaDir, "test.png")
	_ = os.WriteFile(dummyPath, []byte("fake-png-content"), 0o644)

	handler := NewAssetHandler(AssetServerDeps{
		MediaSvc: mediaSvc,
	})

	blockedPaths := []string{
		"/local-image/",
		"/local-image/.",
		"/local-image/..",
		"/local-image/%20%20%20",
	}

	for _, p := range blockedPaths {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if rec.Code == http.StatusOK {
			t.Errorf("path %q: expected non-200 status (blocked), got 200 with body: %s", p, rec.Body.String())
		}
	}

	reqValid := httptest.NewRequest(http.MethodGet, "/local-image/test.png", nil)
	recValid := httptest.NewRecorder()
	handler.ServeHTTP(recValid, reqValid)
	if recValid.Code != http.StatusOK {
		t.Errorf("expected 200 for valid file, got %d", recValid.Code)
	}
}
