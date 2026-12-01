import { DEFAULT_COLLAGE_STATE } from './collage-slice';
import {
  DEFAULT_HISTORY_ENTRY_EXTRAS,
  SNAPSHOT_KEYS,
  captureHistoryEntry,
  snapshotValuesEqual,
  type SnapshotSource,
  type SnapshotValues,
} from '../history-snapshot';

import type { CanvasElement, CanvasSlot, HistoryEntry } from '../types';
import type { StateCreator } from 'zustand';

// إعادة تصدير المصدر الوحيد للقيم الافتراضية (يستهلكها core-slice لبذرة reset)
export { DEFAULT_HISTORY_ENTRY_EXTRAS };

export interface HistorySlice {
  history: HistoryEntry[];
  historyIndex: number;
  /**
   * لقطة آخر حفظ — مرساة اشتقاق isDirty بال مقارنة بدل الأعمى:
   * null تعني «لم يُحفظ شيئاً بعد» فتُقارن الرأس ببذرة المستند الجديد،
   * ويضبطها markHistorySaved عند نجاح الحفظ وseedHistorySnapshot عند
   * تحميل مشروع (المحمّل نقطة حفظ نظيفة).
   */
  lastSavedEntry: HistoryEntry | null;
  markHistorySaved: () => void;
  pushHistory: () => void;
  replaceCurrentHistoryEntry: () => void;
  registerNudgeHistoryFlush: (flush: () => void) => () => void;
  undo: () => void;
  redo: () => void;
}

export const DEFAULT_HISTORY_STATE = {
  history: [
    {
      elements: [] as CanvasElement[],
      // نفس مرجع خانات الحالة الابتدائية — بذرة لا تطابق الحالة الفعلية كانت
      // تجعل أول Ctrl+Z يستعيد خانات فارغة ويمحو شبكة الكولاج (إصلاح Bug#1)
      slots: DEFAULT_COLLAGE_STATE.slots,
      ...DEFAULT_HISTORY_ENTRY_EXTRAS,
    },
  ],
  historyIndex: 0,
  lastSavedEntry: null,
};

/**
 * مرساة اشتقاق isDirty — آخر حفظ إن وُجد وإلا بذرة المستند الجديد
 * (مساحة عمل لم تُحفظ قط تكون نظيفة عند مطابقة البذرة فقط).
 */
const dirtyAnchor = (lastSavedEntry: HistoryEntry | null): HistoryEntry =>
  lastSavedEntry ?? DEFAULT_HISTORY_STATE.history[0];

// حقول اللقطة (mode..printSettings) مشتقة من سجل history-snapshot — مطلوبة
// كاملة في نوع الحالة (لا optional) فلا يسقط حقل جديد من اللقطة بصمت.
export type HistoryCross = HistorySlice &
  SnapshotValues & {
    elements: CanvasElement[];
    slots: CanvasSlot[];
    selectedId: string | null;
    selectedIds: string[];
    editingTextId: string | null;
    /** علامة التعديل منذ آخر حفظ — تُشتق الآن بمقارنة اللقطة مع lastSavedEntry */
    isDirty: boolean;
  };

// استعادة حقول اللقطة — الحقول غير المعرفة (undefined) لا تُفرض على الحالة الحالية
type RestoredSnapshot = Partial<SnapshotValues> & {
  elements: CanvasElement[];
  slots: CanvasSlot[];
};

const restoreEntry = (entry: HistoryEntry): RestoredSnapshot => {
  const restored: Record<string, unknown> = {
    elements: entry.elements.map((el) => ({ ...el })),
    slots: entry.slots.map((sl) => ({ ...sl })),
  };
  for (const key of SNAPSHOT_KEYS) {
    if (entry[key] !== undefined) {
      restored[key] = entry[key];
    }
  }
  return restored as RestoredSnapshot;
};

/**
 * يبذر رأس سجل التراجع من حالة كاملة بعد التسوية (loadProject) — اللقطة الأولى
 * تطابق الحالة الفعلية بالضبط فتبقى قابلة للعكس كاملاً ويمر الـ dedupe أول مرة.
 */
export const seedHistorySnapshot = (source: SnapshotSource) => {
  const entry = captureHistoryEntry(source);
  return {
    history: [entry],
    historyIndex: 0,
    // المشروع المحمّل نقطة حفظ نظيفة — المرساة تصبح لقطة بذرة السجل نفسها
    lastSavedEntry: entry as HistoryEntry,
  };
};

/**
 * 🚀 مقارنة عميقة بلا تسلسل JSON — كانت pushHistory تُسلسل اللقطة كاملة
 * (JSON.stringify لميغابايتات صور) في كل عملية سحب/تعديل للمقارنة مع الإدخال
 * الحالي. الحقول العددية تُقارن مباشرة، والسلاسل الضخمة (imageSrc) تُقارن
 * بالطول أولاً (رفض O(1) سريع) ثم بالقيمة عند تطابق الطول.
 */
const isSameSnapshot = (a: HistoryEntry, b: HistoryEntry): boolean => {
  if (a === b) return true;
  if (a.elements.length !== b.elements.length) return false;
  if (a.slots.length !== b.slots.length) return false;

  // كل حقول اللقطة عبر السجل الموحّد: عددية/نصية مباشرة مع تسوية null،
  // القوالب والأدلة بالمرجع، وإعدادات الطباعة بحقولها (انظر history-snapshot.ts)
  if (!snapshotValuesEqual(a, b)) return false;

  const valuesEqual = (x: unknown, y: unknown): boolean => {
    if (typeof x === 'string' && typeof y === 'string') {
      // رفض سريع بالطول قبل مقارنة القيم — يستثني صور Base64 الضخمة فوراً
      if (x.length !== y.length) return false;
      return x === y;
    }
    return x === y;
  };

  // مقارنة ضحلة للكائنات بدل JSON.stringify: الستور immutable بالـ spread
  // فاختلاف المرجع مع تساوي الحقول الضحلة نادر — والتحفظ هنا آمن (لقطة زائدة فقط)
  const shallowEqualObjects = (x: object, y: object): boolean => {
    if (x === y) return true;
    const kx = Object.keys(x);
    if (kx.length !== Object.keys(y).length) return false;
    const rx = x as Record<string, unknown>;
    const ry = y as Record<string, unknown>;
    for (const k of kx) {
      if (rx[k] !== ry[k]) return false;
    }
    return true;
  };

  // مقارنة عناصر حقل بحقل — مراجع السلاسل المشتركة (imageSrc نفس المرجع بين
  // لقطتين متتاليتين) تُقارن بـ === فوري دون مسح المحتوى
  for (let i = 0; i < a.elements.length; i++) {
    const ea = a.elements[i];
    const eb = b.elements[i];
    if (ea === eb) continue;
    const ka = Object.keys(ea) as (keyof typeof ea)[];
    const kb = Object.keys(eb) as (keyof typeof eb)[];
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      const va = ea[k];
      const vb = eb[k];
      if (typeof va === 'object' && va !== null) {
        if (typeof vb !== 'object' || vb === null) return false;
        if (!shallowEqualObjects(va, vb)) return false;
      } else if (!valuesEqual(va, vb)) {
        return false;
      }
    }
  }

  for (let i = 0; i < a.slots.length; i++) {
    const sa = a.slots[i];
    const sb = b.slots[i];
    if (sa === sb) continue;
    const ka = Object.keys(sa) as (keyof typeof sa)[];
    const kb = Object.keys(sb) as (keyof typeof sb)[];
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      const va = sa[k];
      const vb = sb[k];
      if (typeof va === 'object' && va !== null) {
        if (typeof vb !== 'object' || vb === null) return false;
        if (!shallowEqualObjects(va, vb)) return false;
      } else if (!valuesEqual(va, vb)) {
        return false;
      }
    }
  }

  return true;
};

// سقف مزدوج للأرشيف: عدد اللقطات + حجم تقديري للذاكرة (بايت).
// اللقطات القديمة تُسقط أولاً حتى يهبط الحجم تحت السقف — يمنع تضخم الذاكرة
// مع صور عالية الدقة كثيرة العناصر (كل لقطة تحمل مراجع عناصر ضخمة).
const HISTORY_MAX_ENTRIES = 30;
const HISTORY_MAX_BYTES = 50 * 1024 * 1024;

// تقدير الحجم دون تسلسل كامل: نحصي أطوال سلاسل الصور (imageSrc/originalImageSrc)
// لأنها تهيمن على الذاكرة أمام الحقول العددية والمراجع الصغيرة.
// 🚀 كل سلسلة صورة فريدة تُحتسب مرة واحدة لكل لقطة عبر Set — الصورة الواحدة
// المشاركة بين عدة عناصر/خانات تُخزَّن في الذاكرة بمرجع واحد، وكانت تُجمع بكل
// مرات تكرارها فيتضخم التقدير فوق الحجم الفعلي ويُسقط السقف أرشيفاً سليماً
// أبكر من اللازم.
const estimateEntryBytes = (entry: HistoryEntry): number => {
  let total = 2048; // مصروف إداري لكل لقطة (مصفوفات + حقول عددية)
  const counted = new Set<string>();
  const addImageBytes = (src: unknown): void => {
    if (typeof src !== 'string' || counted.has(src)) return;
    counted.add(src);
    total += src.length;
  };
  for (const el of entry.elements) {
    if (el.type === 'image') {
      addImageBytes(el.imageSrc);
      addImageBytes(el.originalImageSrc);
    }
  }
  for (const sl of entry.slots) {
    addImageBytes(sl.imageSrc);
    // كانت مُهمَلة فيقدّر السقف نصف الحجم الفعلي عند وجود صورة أصلية محفوظة
    addImageBytes(sl.originalImageSrc);
  }
  for (const src of entry.autofillImages ?? []) addImageBytes(src);
  for (const src of entry.collagePendingImages ?? []) addImageBytes(src);
  return total;
};

// اللقطات immutable بعد دفعها فسعة التقدير تُحفظ بأمان دون تغيير شكل HistoryEntry
const entryBytesCache = new WeakMap<HistoryEntry, number>();
const cachedEntryBytes = (entry: HistoryEntry): number => {
  const hit = entryBytesCache.get(entry);
  if (hit !== undefined) return hit;
  const v = estimateEntryBytes(entry);
  entryBytesCache.set(entry, v);
  return v;
};

// Flusher registration is store-local and never part of the undo snapshots.
const nudgeFlushersByStore = new WeakMap<() => HistoryCross, Set<() => void>>();
const flushNudges = (get: () => HistoryCross) =>
  nudgeFlushersByStore.get(get)?.forEach((flush) => flush());

export const createHistorySlice: StateCreator<HistoryCross, [], [], HistorySlice> = (set, get) => ({
  ...DEFAULT_HISTORY_STATE,

  registerNudgeHistoryFlush: (flush) => {
    const flushers = nudgeFlushersByStore.get(get) ?? new Set();
    flushers.add(flush);
    nudgeFlushersByStore.set(get, flushers);
    return () => {
      flushers.delete(flush);
    };
  },

  pushHistory: () => {
    const state = get();
    const { history, historyIndex } = state;

    const snapshot = captureHistoryEntry(state);

    // Avoid pushing identical states with fast structural check
    // 🚀 مقارنة عميقة بلا JSON.stringify — التسلسل كان يستهلك ميغابايتات
    // في كل pushHistory (نهاية كل سحب/تعديل) على الخيط الرئيسي
    if (history.length > 0 && historyIndex >= 0) {
      const current = history[historyIndex];
      if (isSameSnapshot(current, snapshot)) {
        return; // No change
      }
    }

    const newHistory = history.slice(0, historyIndex + 1);

    newHistory.push(snapshot);

    // سقف العدد أولاً، ثم سقف الحجم بإسقاط الأقدم حتى يهبط الاستهلاك تحت الحد.
    // التقدير مُخزن مؤقتاً (WeakMap) لأن اللقطات immutable بعد الدفع — كان يُعاد
    // حسابه لـ 30 لقطة في كل pushHistory
    if (newHistory.length > HISTORY_MAX_ENTRIES) newHistory.shift();
    let totalBytes = newHistory.reduce((sum, e) => sum + cachedEntryBytes(e), 0);
    while (newHistory.length > 1 && totalBytes > HISTORY_MAX_BYTES) {
      const dropped = newHistory.shift();
      if (dropped) totalBytes -= cachedEntryBytes(dropped);
    }
    // اشتقاق بال مقارنة مع مرساة آخر حفظ — كانت true أعمى فتبقى العلامة
    // مضاءة حتى بعد التراجع إلى الحالة المحفوظة نفسها
    set({
      history: newHistory,
      historyIndex: newHistory.length - 1,
      isDirty: !isSameSnapshot(snapshot, dirtyAnchor(state.lastSavedEntry)),
    });
  },

  replaceCurrentHistoryEntry: () => {
    const state = get();
    const { history, historyIndex, lastSavedEntry } = state;
    if (historyIndex < 0 || historyIndex >= history.length) return;
    const snapshot = captureHistoryEntry(state);
    const nextHistory = history.map((entry, idx) => (idx === historyIndex ? snapshot : entry));
    set({
      history: nextHistory,
      isDirty: !isSameSnapshot(snapshot, dirtyAnchor(lastSavedEntry)),
    });
  },

  markHistorySaved: () => {
    set({ lastSavedEntry: captureHistoryEntry(get()) });
  },

  undo: () => {
    flushNudges(get);
    const { history, historyIndex, lastSavedEntry } = get();
    if (historyIndex <= 0) return;
    const prev = history[historyIndex - 1];
    set({
      ...restoreEntry(prev),
      historyIndex: historyIndex - 1,
      selectedId: null,
      selectedIds: [],
      editingTextId: null,
      // العودة إلى لقطة تطابق آخر حفظ (أو بذرة المستند الجديد) = نظيف
      isDirty: !isSameSnapshot(prev, dirtyAnchor(lastSavedEntry)),
    } as Partial<HistoryCross>);
  },

  redo: () => {
    flushNudges(get);
    const { history, historyIndex, lastSavedEntry } = get();
    if (historyIndex >= history.length - 1) return;
    const next = history[historyIndex + 1];
    set({
      ...restoreEntry(next),
      historyIndex: historyIndex + 1,
      selectedId: null,
      selectedIds: [],
      editingTextId: null,
      isDirty: !isSameSnapshot(next, dirtyAnchor(lastSavedEntry)),
    } as Partial<HistoryCross>);
  },
});
