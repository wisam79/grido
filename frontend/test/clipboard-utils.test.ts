import { CancellablePromise } from '@wailsio/runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveImageAspectRatio } from '../src/lib/canvas/image-dimensions';
import { measureImageAspect } from '../src/lib/canvas/measure-image';
import { useEditorStore } from '../src/lib/editor-store';
import { pasteFromClipboardOrStore } from '../src/lib/io/clipboard-utils';
import { GRIDO_CLIPBOARD_TYPE } from '../src/lib/store/slices/element/clipboard';
import * as AppGo from '../wailsjs/go/main/App';

vi.mock('../wailsjs/go/main/App', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../wailsjs/go/main/App')>()),
  GetClipboardText: vi.fn().mockResolvedValue(''),
  SetClipboardText: vi.fn().mockResolvedValue(undefined),
  SaveImageFromBase64: vi.fn().mockResolvedValue('pasted.png'),
}));
vi.mock('../src/lib/canvas/image-dimensions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/canvas/image-dimensions')>()),
  resolveImageAspectRatio: vi.fn().mockResolvedValue(1),
}));
vi.mock('../src/lib/canvas/measure-image', () => ({
  measureImageAspect: vi.fn().mockResolvedValue(1),
}));
vi.mock('../src/lib/local-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/local-api')>()),
  isLocalApiAvailable: () => false,
}));

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
function setClipboard(clipboard: object) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new CancellablePromise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  useEditorStore.getState().reset();
  useEditorStore.getState().setMode('single');
  vi.mocked(AppGo.GetClipboardText).mockResolvedValue('');
  vi.mocked(AppGo.SaveImageFromBase64).mockResolvedValue('pasted.png');
  vi.mocked(resolveImageAspectRatio).mockResolvedValue(1);
  vi.mocked(measureImageAspect).mockResolvedValue(1);
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

describe('clipboard paste commit ownership', () => {
  it('preserves existing caller behavior when no optional gate is supplied', async () => {
    setClipboard({ readText: vi.fn().mockResolvedValue('Pasted text') });
    expect(await pasteFromClipboardOrStore()).toBe(true);
    expect(useEditorStore.getState().elements[0]).toMatchObject({
      type: 'text',
      text: 'Pasted text',
    });
  });

  it.each(['session', 'readiness'] as const)(
    'rejects a late system text read after %s changes',
    async (change) => {
      const text = deferred<string>();
      let ready = true;
      setClipboard({ readText: () => text.promise });
      const pending = pasteFromClipboardOrStore({ canCommit: () => ready });
      if (change === 'session') useEditorStore.getState().reset();
      else ready = false;
      const before = useEditorStore.getState();
      text.resolve('Stale text');
      expect(await pending).toBe(false);
      expect(useEditorStore.getState().elements).toBe(before.elements);
      expect(useEditorStore.getState().history).toBe(before.history);
      expect(AppGo.GetClipboardText).not.toHaveBeenCalled();
    },
  );

  it('rejects a late Wails fallback before falling through to the internal clipboard', async () => {
    const text = deferred<string>();
    setClipboard({ readText: vi.fn().mockResolvedValue('') });
    vi.mocked(AppGo.GetClipboardText).mockReturnValue(text.promise);
    const pending = pasteFromClipboardOrStore();
    await vi.waitFor(() => expect(AppGo.GetClipboardText).toHaveBeenCalled(), { timeout: 4000 });
    useEditorStore.getState().reset();
    const before = useEditorStore.getState();
    text.resolve('Stale fallback');
    expect(await pending).toBe(false);
    expect(useEditorStore.getState().elements).toBe(before.elements);
    expect(useEditorStore.getState().history).toBe(before.history);
  });

  it('rejects a late image save after document replacement', async () => {
    const saved = deferred<string>();
    vi.mocked(AppGo.SaveImageFromBase64).mockReturnValue(saved.promise);
    setClipboard({
      readText: vi.fn().mockResolvedValue(''),
      read: vi
        .fn()
        .mockResolvedValue([
          { types: ['image/png'], getType: async () => new Blob(['image'], { type: 'image/png' }) },
        ]),
    });
    const pending = pasteFromClipboardOrStore();
    await vi.waitFor(() => expect(AppGo.SaveImageFromBase64).toHaveBeenCalled(), { timeout: 4000 });
    useEditorStore.getState().reset();
    const before = useEditorStore.getState();
    saved.resolve('stale-image.png');
    expect(await pending).toBe(false);
    expect(useEditorStore.getState().elements).toBe(before.elements);
    expect(useEditorStore.getState().history).toBe(before.history);
    expect(resolveImageAspectRatio).not.toHaveBeenCalled();
  });

  it('rechecks readiness after the final image dimension await', async () => {
    const aspect = deferred<number>();
    vi.mocked(resolveImageAspectRatio).mockReturnValue(aspect.promise);
    let ready = true;
    setClipboard({
      readText: vi.fn().mockResolvedValue(''),
      read: vi
        .fn()
        .mockResolvedValue([
          { types: ['image/png'], getType: async () => new Blob(['image'], { type: 'image/png' }) },
        ]),
    });
    const pending = pasteFromClipboardOrStore({ canCommit: () => ready });
    await vi.waitFor(() => expect(resolveImageAspectRatio).toHaveBeenCalled(), { timeout: 4000 });
    ready = false;
    const before = useEditorStore.getState();
    aspect.resolve(1.5);
    expect(await pending).toBe(false);
    expect(useEditorStore.getState().elements).toBe(before.elements);
    expect(useEditorStore.getState().history).toBe(before.history);
  });
});

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

function structuredClipboard() {
  class TestClipboardItem {
    constructor(readonly data: Record<string, Blob>) {}
    get types() {
      return Object.keys(this.data);
    }
    async getType(type: string) {
      return { text: () => readBlob(this.data[type]) };
    }
  }
  vi.stubGlobal('ClipboardItem', TestClipboardItem);
  let items: TestClipboardItem[] = [];
  setClipboard({
    write: async (newItems: TestClipboardItem[]) => {
      items = newItems;
    },
    read: async () => items,
  });
  return () => items[0];
}

function seedStyledText() {
  const state = useEditorStore.getState();
  state.addTextElement('Same text');
  const id = useEditorStore.getState().elements[0].id;
  state.updateElement(id, { rotation: 32, fontSize: 79 });
  return id;
}

describe('clipboard provenance', () => {
  it.each(['copySelectedElements', 'cutSelectedElements'] as const)(
    '%s writes styled text as a validated private format and exports readable plain text',
    async (action) => {
      const clipboardItem = structuredClipboard();
      const id = seedStyledText();
      useEditorStore.getState()[action]([id]);
      expect(clipboardItem().types).toEqual(['text/plain', GRIDO_CLIPBOARD_TYPE]);
      expect(await readBlob(clipboardItem().data['text/plain'])).toBe('Same text');
      const beforePaste = useEditorStore.getState().historyIndex;
      expect(await pasteFromClipboardOrStore()).toBe(true);
      const state = useEditorStore.getState();
      expect(state.elements.at(-1)).toMatchObject({
        type: 'text',
        text: 'Same text',
        rotation: 32,
        fontSize: 79,
      });
      expect(state.elements.at(-1)?.id).not.toBe(id);
      expect(state.historyIndex).toBe(beforePaste + 1);
    },
  );

  it('treats identical external plain text as plain, including on unsupported browsers', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText, readText: async () => 'Same text' });
    const id = seedStyledText();
    useEditorStore.getState().copySelectedElements([id]);
    expect(writeText).toHaveBeenCalledWith('Same text');
    expect(await pasteFromClipboardOrStore()).toBe(true);
    expect(useEditorStore.getState().elements.at(-1)).toMatchObject({
      type: 'text',
      text: 'Same text',
      rotation: 0,
    });
  });

  it('does not interpret a plain legacy prefix or invalid custom format as editor elements', async () => {
    const id = seedStyledText();
    const [original] = useEditorStore.getState().elements;
    const text = `GRIDO_ELEMENTS:${JSON.stringify([original])}`;
    const item = {
      types: [GRIDO_CLIPBOARD_TYPE, 'text/plain'],
      getType: async (type: string) => ({
        text: async () =>
          type === 'text/plain' ? text : JSON.stringify([{ ...original, text: undefined }]),
      }),
    };
    setClipboard({ read: async () => [item] });
    expect(await pasteFromClipboardOrStore()).toBe(true);
    expect(useEditorStore.getState().elements.at(-1)).toMatchObject({
      type: 'text',
      text,
      rotation: 0,
    });
    expect(useEditorStore.getState().elements[0].id).toBe(id);
  });
});

function setupCollagePaste(src?: string, selectedId: string | null = 'slot-a') {
  const base = { cellIndex: 0, x: 0, y: 0, w: 0.5, h: 0.5 };
  useEditorStore.setState({
    mode: 'collage',
    slots: [
      { ...base, id: 'slot-a', imageSrc: src },
      { ...base, id: 'slot-b', cellIndex: 1, x: 0.5 },
    ],
    selectedId,
  });
}

function imageClipboard(native: boolean) {
  const file = new File(['pasted image'], 'clipboard.png', { type: 'image/png' });
  if (native) {
    return {
      getData: () => '',
      types: ['Files'],
      items: [{ type: file.type, getAsFile: () => file }],
    } as unknown as DataTransfer;
  }
  setClipboard({ read: async () => [{ types: [file.type], getType: async () => file }] });
}

describe('collage image paste', () => {
  it.each([true, false])(
    'keeps the actual receipt-time slot when selection changes: native=%s',
    async (native) => {
      setupCollagePaste(undefined, 'a-free-element-not-a-slot');
      const clipboardData = imageClipboard(native);
      const pending = pasteFromClipboardOrStore({ clipboardData });
      useEditorStore.setState({ selectedId: 'slot-b' });
      expect(await pending).toBe(true);
      expect(useEditorStore.getState().slots.map((slot) => slot.imageSrc)).toEqual([
        'pasted.png',
        undefined,
      ]);
    },
  );

  it.each(['readiness', 'removal', 'replacement', 'mode', 'session'] as const)(
    'does not place or report success when %s changes inside slot aspect measurement',
    async (change) => {
      setupCollagePaste('old.png');
      const aspect = deferred<number>();
      vi.mocked(measureImageAspect).mockReturnValue(aspect.promise);
      const clipboardData = imageClipboard(true);
      let ready = true;
      const pending = pasteFromClipboardOrStore({ clipboardData, canCommit: () => ready });
      await vi.waitFor(() => expect(measureImageAspect).toHaveBeenCalledTimes(2));
      const state = useEditorStore.getState();
      if (change === 'readiness') ready = false;
      if (change === 'removal') useEditorStore.setState({ slots: state.slots.slice(1) });
      if (change === 'replacement') state.updateSlot('slot-a', { imageSrc: 'newer.png' });
      if (change === 'mode') useEditorStore.setState({ mode: 'single' });
      if (change === 'session') {
        state.reset();
        setupCollagePaste('old.png');
      }
      const before = useEditorStore.getState();
      aspect.resolve(1.5);
      expect(await pending).toBe(false);
      expect(useEditorStore.getState().slots).toBe(before.slots);
      expect(useEditorStore.getState().history).toBe(before.history);
    },
  );

  it('does not report success or import a file with no valid target', async () => {
    useEditorStore.setState({ mode: 'collage', slots: [] });
    expect(await pasteFromClipboardOrStore({ clipboardData: imageClipboard(true) })).toBe(false);
    expect(AppGo.SaveImageFromBase64).not.toHaveBeenCalled();
  });
});
