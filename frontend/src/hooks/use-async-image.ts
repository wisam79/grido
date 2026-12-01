import { useState, useEffect } from 'react';

import { getCachedImageForSource, loadImageIntoCache } from '@/lib/canvas/image-cache';
import { createLogger } from '@/lib/logger';

const logger = createLogger('async-image');

export { invalidateImageCache, preloadImageIntoCache } from '@/lib/canvas/image-cache';

type ImageState = readonly [HTMLImageElement | undefined, 'loading' | 'loaded' | 'failed'];

export function useAsyncImage(src: string, crossOrigin?: string) {
  const [result, setResult] = useState<ImageState>(() => {
    if (!src) return [undefined, 'failed'];
    const cached = getCachedImageForSource(src, crossOrigin);
    return cached ? [cached, 'loaded'] : [undefined, 'loading'];
  });

  useEffect(() => {
    let isCurrent = true;
    const update = (image: HTMLImageElement | undefined, status: ImageState[1]) => {
      if (!isCurrent) return;
      setResult((previous) =>
        image === previous[0] && status === previous[1] ? previous : [image, status],
      );
    };

    if (!src) {
      queueMicrotask(() => update(undefined, 'failed'));
    } else {
      if (!getCachedImageForSource(src, crossOrigin)) {
        // Keep displaying the previous bitmap until the new one finishes.
        queueMicrotask(() => {
          if (isCurrent) {
            setResult((previous) =>
              previous[1] === 'loading' ? previous : [previous[0], 'loading'],
            );
          }
        });
      }
      void loadImageIntoCache(src, crossOrigin).then(
        (image) => update(image, 'loaded'),
        () => {
          if (!isCurrent) return;
          logger.error('[useAsyncImage] Failed to load image:', src);
          update(undefined, 'failed');
        },
      );
    }

    return () => {
      // Only this consumer goes away: other hooks/preloads can still use the job.
      isCurrent = false;
    };
  }, [src, crossOrigin]);

  return result;
}
