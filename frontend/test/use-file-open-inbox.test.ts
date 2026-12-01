import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useFileOpenInbox } from '@/hooks/use-file-open-inbox';

interface Request {
  id: string;
  path: string;
}

const mocks = vi.hoisted(() => ({
  queue: [] as Request[],
  session: 0,
  listener: undefined as (() => void) | undefined,
  peek: vi.fn<() => Promise<Request | null>>(),
  ack: vi.fn<(id: string) => Promise<boolean>>(),
  process: vi.fn<(path: string) => Promise<string>>(),
  aspect: vi.fn<(src: string) => Promise<number>>(),
  add: vi.fn(),
  setMode: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock('@bindings/grido/app', () => ({
  PeekFileOpenRequest: mocks.peek,
  AckFileOpenRequest: mocks.ack,
  ProcessLocalImageFile: mocks.process,
}));
vi.mock('@/lib/canvas/load-image', () => ({ loadImageAspect: mocks.aspect }));
vi.mock('@/lib/editor-store', () => ({
  useEditorStore: { getState: () => ({ setMode: mocks.setMode, addImageElement: mocks.add }) },
}));
vi.mock('@/lib/io/document-session', () => ({ getDocumentSession: () => mocks.session }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn(), error: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo } }));
vi.mock('../wailsjs/runtime/runtime', () => ({
  EventsOn: (name: string, listener: () => void) => {
    if (name !== 'file-opened') throw new Error(`unexpected event ${name}`);
    mocks.listener = listener;
    return () => {
      if (mocks.listener === listener) mocks.listener = undefined;
    };
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const first = { id: '1', path: 'first.png' };
const second = { id: '2', path: 'second.png' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.queue = [];
  mocks.session = 0;
  mocks.peek.mockImplementation(async () => mocks.queue[0] ?? null);
  mocks.ack.mockImplementation(async (id) => {
    if (id !== mocks.queue[0]?.id) return false;
    mocks.queue.shift();
    return true;
  });
  mocks.process.mockImplementation(async (path) => `/local-image/${path}`);
  mocks.aspect.mockResolvedValue(1.25);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('shell-open inbox', () => {
  it('waits for readiness, then drains pre-subscription requests in order with no event payload', async () => {
    const imported = deferred<string>();
    mocks.process.mockReturnValueOnce(imported.promise);
    mocks.queue.push(first, second);
    const view = renderHook(({ ready }) => useFileOpenInbox(ready), {
      initialProps: { ready: false },
    });
    expect(mocks.peek).not.toHaveBeenCalled();
    expect(mocks.listener).toBeUndefined();

    view.rerender({ ready: true });
    await act(async () => {});
    expect(mocks.process.mock.calls).toEqual([[first.path]]);
    expect(mocks.ack).not.toHaveBeenCalled();

    await act(async () => {
      mocks.listener?.();
      mocks.listener?.();
      imported.resolve('/local-image/first.png');
    });
    expect(mocks.process.mock.calls).toEqual([[first.path], [second.path]]);
    expect(mocks.add.mock.calls).toEqual([
      ['/local-image/first.png', 1.25],
      ['/local-image/second.png', 1.25],
    ]);
    expect(mocks.ack.mock.calls).toEqual([[first.id], [second.id]]);
  });

  it('probes again if a wake arrives during an in-flight empty peek', async () => {
    const empty = deferred<null>();
    mocks.peek.mockReturnValueOnce(empty.promise);
    renderHook(() => useFileOpenInbox(true));
    await act(async () => {});
    expect(mocks.peek).toHaveBeenCalledTimes(1);

    await act(async () => {
      mocks.queue.push(first);
      mocks.listener?.();
      empty.resolve(null);
    });
    expect(mocks.add).toHaveBeenCalledOnce();
    expect(mocks.ack).toHaveBeenCalledWith(first.id);
  });

  it('retries failed peeks and acks without repeating an insert even after a remount', async () => {
    vi.useFakeTimers();
    mocks.queue.push(first);
    mocks.peek.mockRejectedValueOnce('peek transport unavailable');
    mocks.ack.mockRejectedValueOnce('ack response lost');
    const view = renderHook(({ ready }) => useFileOpenInbox(ready), {
      initialProps: { ready: true },
    });
    await act(async () => {});
    expect(mocks.process).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(mocks.add).toHaveBeenCalledOnce();
    expect(mocks.queue).toEqual([first]);

    view.unmount();
    renderHook(() => useFileOpenInbox(true));
    await act(async () => {});
    expect(mocks.process).toHaveBeenCalledOnce();
    expect(mocks.add).toHaveBeenCalledOnce();
    expect(mocks.ack.mock.calls).toEqual([[first.id], [first.id]]);
    expect(mocks.queue).toEqual([]);
  });

  it('reports an exhausted import and continues draining the next file', async () => {
    vi.useFakeTimers();
    mocks.process.mockImplementation(async (path) => {
      if (path === first.path) throw new Error('file unavailable');
      return '/local-image/second.png';
    });
    mocks.queue.push(first, second);
    renderHook(() => useFileOpenInbox(true));
    await act(async () => {});
    expect(mocks.ack).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTimeAsync(750));
    expect(mocks.process.mock.calls).toEqual([
      [first.path],
      [first.path],
      [first.path],
      [second.path],
    ]);
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith('/local-image/second.png', 1.25);
    expect(mocks.ack.mock.calls).toEqual([[first.id], [second.id]]);
  });

  it('does not insert delayed image dimensions into a replacement document', async () => {
    const aspect = deferred<number>();
    mocks.aspect.mockReturnValueOnce(aspect.promise);
    mocks.queue.push(first);
    renderHook(() => useFileOpenInbox(true));
    await act(async () => {});
    expect(mocks.aspect).toHaveBeenCalledOnce();

    await act(async () => {
      mocks.session += 1;
      aspect.resolve(1.5);
    });
    expect(mocks.setMode).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.toastInfo).toHaveBeenCalledOnce();
    expect(mocks.ack).toHaveBeenCalledWith(first.id);
  });

  it('leaves a request pending when its consumer unmounts before import completes', async () => {
    const imported = deferred<string>();
    mocks.process.mockReturnValueOnce(imported.promise);
    mocks.queue.push(first);
    const view = renderHook(() => useFileOpenInbox(true));
    await act(async () => {});
    expect(mocks.process).toHaveBeenCalledOnce();
    view.unmount();

    await act(async () => imported.resolve('/local-image/first.png'));
    expect(mocks.listener).toBeUndefined();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.ack).not.toHaveBeenCalled();
    expect(mocks.queue).toEqual([first]);
  });
});
