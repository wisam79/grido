package desktop

import "testing"

func TestResolveDefaultWindowSize(t *testing.T) {
	tests := []struct {
		name         string
		workW, workH int
		wantW, wantH int
	}{
		{"شاشة كبيرة تحتفظ بالمفضل", 1920, 1040, 1280, 800},
		{"شاشة غير معروفة ترجع المفضل", 0, 0, 1280, 800},
		{"شاشة أصغر من المفضل تتقلص مع هامش", 1024, 640, 976, 592},
		{"شاشة صغيرة تتقلص مع هامش", 800, 600, 752, 552},
		{"شاشة ضيقة جداً تنزل للحد المطلق", 400, 300, 352, 252},
		{"مساحة أصغر من الهامش مرتين تلتصق بالحد المطلق", 40, 40, 320, 240},
		{"عرض كاف وطول ضيق", 1920, 500, 1280, 452},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if w, h := ResolveDefaultWindowSize(tt.workW, tt.workH); w != tt.wantW || h != tt.wantH {
				t.Fatalf("ResolveDefaultWindowSize(%d,%d) = %dx%d, want %dx%d",
					tt.workW, tt.workH, w, h, tt.wantW, tt.wantH)
			}
		})
	}
}

func TestSanitizeRestoredSize(t *testing.T) {
	if w, h := SanitizeRestoredSize(1200, 800); w != 1200 || h != 800 {
		t.Fatalf("valid size changed: %dx%d", w, h)
	}
	if w, h := SanitizeRestoredSize(0, -5); w != DefaultWindowWidth || h != DefaultWindowHeight {
		t.Fatalf("corrupt size not reset: %dx%d", w, h)
	}
	if w, h := SanitizeRestoredSize(9000, 5000); w != DefaultWindowWidth || h != DefaultWindowHeight {
		t.Fatalf("huge size not reset: %dx%d", w, h)
	}
}

func TestResolveInitialWindow(t *testing.T) {
	// Secondary precedes primary and has nonzero/negative logical origins.
	layout := []WindowScreen{
		{Bounds: ScreenWorkArea{X: -1440, Y: -180, W: 1440, H: 900}, WorkArea: ScreenWorkArea{X: -1440, Y: -140, W: 1440, H: 860}},
		{Bounds: ScreenWorkArea{W: 1920, H: 1080}, WorkArea: ScreenWorkArea{W: 1920, H: 1040}, Primary: true},
	}
	tests := []struct {
		name   string
		saved  *WindowState
		layout []WindowScreen
		want   WindowState
		screen int
	}{
		{"first launch centres on primary", nil, layout, WindowState{Width: 1280, Height: 800, X: 320, Y: 120}, 1},
		{"zero is a real saved position", &WindowState{Width: 1100, Height: 700}, layout, WindowState{Width: 1100, Height: 700}, 1},
		{"negative position is restored", &WindowState{Width: 1060, Height: 640, X: -1250, Y: -120}, layout, WindowState{Width: 1060, Height: 640, X: -1250, Y: -120}, 0},
		{"logical work area excludes taskbar", &WindowState{Width: 1800, Height: 1000, X: -1300, Y: -165, Max: true}, layout, WindowState{Width: 1440, Height: 860, X: -1440, Y: -140, Max: true}, 0},
		{"right and bottom edges clamped together", &WindowState{Width: 1100, Height: 700, X: 1700, Y: 1020}, layout, WindowState{Width: 1100, Height: 700, X: 820, Y: 340}, 1},
		{"removed monitor falls back to primary", &WindowState{Width: 1080, Height: 600, X: 3300, Y: -900, Max: true}, layout, WindowState{Width: 1080, Height: 600, X: 420, Y: 220, Max: true}, 1},
		{"legacy default sized on its monitor", &WindowState{Width: 960, Height: 640, X: -1300, Y: -140}, layout, WindowState{Width: 1280, Height: 800, X: -1300, Y: -140}, 0},
		{"tiny work area still fits", nil, []WindowScreen{{WorkArea: ScreenWorkArea{X: 40, W: 710, H: 420}}}, WindowState{Width: 710, Height: 420, X: 40}, 0},
		{"unknown layout defers centering to Wails", &WindowState{Width: 1100, Height: 700, X: -200, Max: true}, []WindowScreen{{Primary: true}}, WindowState{Width: 1100, Height: 700, Max: true}, -1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if actual, screen := ResolveInitialWindow(tt.saved, tt.layout); actual != tt.want || screen != tt.screen {
				t.Fatalf("ResolveInitialWindow = %+v on %d, want %+v on %d", actual, screen, tt.want, tt.screen)
			}
		})
	}
}

func TestObserveWindowBoundsPreservesNormalGeometry(t *testing.T) {
	initial := WindowState{Width: 1200, Height: 720, X: -1340, Y: -40}
	state := initial
	if !state.ObserveBounds(ScreenWorkArea{W: 1920, H: 1080}, true, false, false) || !state.Max {
		t.Fatal("maximize transition was not reported")
	}
	maximized := initial
	maximized.Max = true
	if state.ObserveBounds(ScreenWorkArea{X: -32000, Y: -32000, W: 160, H: 30}, false, true, false) || state != maximized {
		t.Fatalf("minimize overwrote normal bounds or maximized state: %+v", state)
	}
	if state.ObserveBounds(ScreenWorkArea{W: 1920, H: 1080}, false, false, true) || state != maximized {
		t.Fatalf("fullscreen overwrote normal bounds or maximized state: %+v", state)
	}
	if state.ObserveBounds(ScreenWorkArea{}, false, false, false) || state != maximized {
		t.Fatalf("unavailable bounds overwrote state: %+v", state)
	}
	if !state.ObserveBounds(ScreenWorkArea{X: 0, Y: -180, W: 1040, H: 640}, false, false, false) ||
		state != (WindowState{Width: 1040, Height: 640, X: 0, Y: -180}) {
		t.Fatalf("restore did not capture one complete rectangle: %+v", state)
	}
}
