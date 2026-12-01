package desktop

// window_sizing.go — حساب أبعاد النافذة وموضعها وفق مساحة العمل الفعلية.
//
// المصدر الوحيد للحجم المفضل هو window_state.go (DefaultWindowWidth/Height)
// وهو أيضاً صاحب منطق ترقية المقاسات الافتراضية القديمة؛ هذا الملف يضيف فوقه:
//   • تقليص الافتراضي ليدخل في مساحة العمل (شاشات صغيرة أو تكبير DPI مرتفع)،
//   • تنظيف مقاسات مستعادة تالفة أو مبالغاً فيها من شاشة أكبر،
//   • حصر نافذة مستعادة داخل مساحة عمل الشاشة التي كانت عليها.
//
// مساحة العمل = الشاشة كاملة ناقص شريط المهام والأشرطة المحجوزة للنظام، وهي
// ما يمنع اختفاء أسفل النافذة (شريط الحالة) خلف شريط مهام ويندوز.

// ScreenWorkArea هي مساحة العمل المتاحة في شاشة واحدة (بالبكسل المنطقي).
type ScreenWorkArea struct {
	X, Y, W, H int
}

const (
	// هامش أمان حول النافذة داخل مساحة العمل حتى لا تلتصق تماماً بحواف
	// الشاشة أو شريط المهام عند الإنشاء/الاستعادة
	WindowSafeMargin = 24

	// حدود دنيا مطلقة ضد قيم تالفة في ملف الحالة. أصغر من MinWidth/MinHeight
	// في خيارات النافذة (840×560) عمداً: Wails يطبّق حدّه فوقها، لكن لا نريد
	// إبطال مقاس محفوظ مشروع لمجرد أنه أصغر من الحد الأدنى للنافذة.
	AbsoluteMinWidth  = 320
	AbsoluteMinHeight = 240

	// سقف معقول لمقاس مستعاد (شاشات 8K وأعلى) — فوقه يُعاد للافتراضي
	MaxSaneWidth  = 7680
	MaxSaneHeight = 4320
)

// ResolveDefaultWindowSize يحسب حجم النافذة الافتراضي متكيفاً مع مساحة العمل:
// الحجم المفضل (1280×800)، ويتقلص فقط إذا كانت مساحة العمل أصغر منه، مع هامش
// أمان من كل الجهات.
// workW/workH <= 0 تعني "شاشة غير معروفة" فيُرجع الحجم المفضل كما هو.
func ResolveDefaultWindowSize(workW, workH int) (int, int) {
	w, h := DefaultWindowWidth, DefaultWindowHeight
	if workW > 0 {
		if maxW := workW - WindowSafeMargin*2; w > maxW {
			w = maxW
		}
	}
	if workH > 0 {
		if maxH := workH - WindowSafeMargin*2; h > maxH {
			h = maxH
		}
	}
	// لا ننزل تحت الحد الأدنى المطلق حتى على شاشة أصغر من الهامش مرتين
	if w < AbsoluteMinWidth {
		w = AbsoluteMinWidth
	}
	if h < AbsoluteMinHeight {
		h = AbsoluteMinHeight
	}
	return w, h
}

// SanitizeRestoredSize ينظف أبعاداً مستعادة من ملف الحالة قد تكون تالفة
// (صفر/سالبة من كتابة متقطعة، أو ضخمة من شاشة سابقة أكبر بكثير).
func SanitizeRestoredSize(w, h int) (int, int) {
	if w < AbsoluteMinWidth || w > MaxSaneWidth {
		w = DefaultWindowWidth
	}
	if h < AbsoluteMinHeight || h > MaxSaneHeight {
		h = DefaultWindowHeight
	}
	return w, h
}

// WindowScreen holds only logical coordinates from Wails. Bounds identify the
// monitor; WorkArea is used to fit the window outside taskbars and docks.
type WindowScreen struct {
	Bounds, WorkArea ScreenWorkArea
	Primary          bool
}

const (
	WindowMinWidth  = 840
	WindowMinHeight = 560
)

func (r ScreenWorkArea) valid() bool { return r.W > 0 && r.H > 0 }

func (r ScreenWorkArea) contains(x, y int) bool {
	return r.valid() && x >= r.X && x < r.X+r.W && y >= r.Y && y < r.Y+r.H
}

// ResolveInitialWindow resolves the full normal rectangle in Wails logical
// desktop coordinates. The returned screen index is -1 if Wails should center
// the window itself because it has no valid work areas.
func ResolveInitialWindow(saved *WindowState, screens []WindowScreen) (WindowState, int) {
	hasSavedBounds := saved != nil && saved.Width > 0 && saved.Height > 0
	target, fallback := -1, -1
	for index, screen := range screens {
		if !screen.WorkArea.valid() {
			continue
		}
		if fallback == -1 || screen.Primary {
			fallback = index
		}
		if hasSavedBounds && target == -1 &&
			(screen.Bounds.contains(saved.X, saved.Y) || screen.WorkArea.contains(saved.X, saved.Y)) {
			target = index
		}
	}
	index := target
	if index == -1 {
		index = fallback
	}

	var area ScreenWorkArea
	if index >= 0 {
		area = screens[index].WorkArea
	}
	w, h := ResolveDefaultWindowSize(area.W, area.H)
	if hasSavedBounds && !IsLegacyDefaultWindowSize(saved.Width, saved.Height) {
		w, h = SanitizeRestoredSize(saved.Width, saved.Height)
	}
	state := WindowState{Max: saved != nil && saved.Max}
	if index >= 0 {
		w, h = min(max(w, WindowMinWidth), area.W), min(max(h, WindowMinHeight), area.H)
		if target >= 0 {
			state.X = min(max(saved.X, area.X), area.X+area.W-w)
			state.Y = min(max(saved.Y, area.Y), area.Y+area.H-h)
		} else {
			state.X, state.Y = area.X+(area.W-w)/2, area.Y+(area.H-h)/2
		}
	}
	state.Width, state.Height = w, h
	return state, index
}
