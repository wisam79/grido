import { useEffect } from 'react';
import { toast } from 'sonner';

import {
  AckFileOpenRequest,
  PeekFileOpenRequest,
  ProcessLocalImageFile,
} from '@bindings/grido/app';

import { loadImageAspect } from '@/lib/canvas/load-image';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';
import { createLogger } from '@/lib/logger';
import { toErrorMessage } from '@/lib/wails-error';

import { EventsOn } from '../../wailsjs/runtime/runtime';

const logger = createLogger('fileOpenInbox');
const INITIAL_RETRY_MS = 250;
const MAX_RETRY_MS = 4000;
const MAX_IMPORT_ATTEMPTS = 3;

// The desktop inbox outlives React mounts. Serialize all consumers within this
// webview and retain the one handled head whose acknowledgement may be pending.
let drainTail = Promise.resolve();
let handledID: string | null = null;

export function useFileOpenInbox(ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let running = false;
    let wakePending = false;
    let retryDelay = INITIAL_RETRY_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pending: { id: string; session: number; attempts: number } | undefined;

    const drain = async () => {
      try {
        while (!disposed) {
          wakePending = false;
          const session = getDocumentSession();
          const request = await PeekFileOpenRequest();
          if (disposed) return;
          if (!request) {
            handledID = null;
            pending = undefined;
            retryDelay = INITIAL_RETRY_MS;
            // A wake may have arrived after the server took the empty snapshot.
            if (wakePending) continue;
            return;
          }

          if (handledID !== request.id) {
            if (pending?.id !== request.id) pending = { id: request.id, session, attempts: 0 };
            const activeRequest = pending;
            const isCurrent = () => getDocumentSession() === activeRequest.session;
            if (isCurrent()) {
              try {
                const src = await ProcessLocalImageFile(request.path);
                if (disposed) return;
                if (isCurrent()) {
                  if (!src) throw new Error('File import returned no image');
                  const aspect = await loadImageAspect(src);
                  if (disposed) return;
                  if (isCurrent()) {
                    const store = useEditorStore.getState();
                    store.setMode('single');
                    store.addImageElement(src, aspect);
                  }
                }
              } catch (err) {
                if (disposed) return;
                if (isCurrent()) {
                  if (++activeRequest.attempts < MAX_IMPORT_ATTEMPTS) throw err;
                  logger.error('Failed to import shell-open image:', err);
                  toast.error(toErrorMessage(err, 'تعذّر فتح الصورة'));
                }
              }
            }
            if (!isCurrent()) {
              toast.info(
                'لم تُدرج الصورة لأن المشروع تغيّر. أعد فتحها لإدراجها في المشروع الحالي.',
              );
            }
            // A successful insert or a reported skip is terminal. A failed ack
            // leaves the same ID at the head, so retry the ack, not the import.
            handledID = request.id;
          }

          if (!(await AckFileOpenRequest(request.id))) {
            throw new Error('File-open acknowledgement did not match the queue head');
          }
          handledID = null;
          pending = undefined;
          retryDelay = INITIAL_RETRY_MS;
        }
      } catch (err) {
        if (disposed) return;
        logger.warn('Retrying the file-open inbox:', err);
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          wake();
        }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
      } finally {
        running = false;
      }
    };

    function wake() {
      if (disposed) return;
      wakePending = true;
      if (running || retryTimer !== undefined) return;
      running = true;
      drainTail = drainTail.then(drain);
    }

    let unbind: (() => void) | undefined;
    try {
      unbind = EventsOn('file-opened', wake);
    } catch (err) {
      logger.warn('File-open wake event unavailable:', err);
    }
    wake(); // Also handles cold starts and events emitted before subscription.

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      unbind?.();
    };
  }, [ready]);
}
