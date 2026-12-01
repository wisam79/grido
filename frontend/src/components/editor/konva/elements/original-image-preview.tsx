import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image as KonvaImage } from 'react-konva';

import { useAsyncImage } from '@/hooks/use-async-image';
import { useDisplayImage } from '@/hooks/use-display-image';
import { useFilterCache } from '@/hooks/use-filter-cache';
import { useCanvasInteraction } from '@/lib/canvas/canvas-interaction-store';
import { getCachedImageDimensions, resolveImageDimensions } from '@/lib/canvas/image-dimensions';
import { bindOriginalPreviewImage } from '@/lib/canvas/original-image-preview';
import { getDocumentSession } from '@/lib/io/document-session';

import type { OriginalImagePreviewHold } from '@/lib/canvas/canvas-interaction-store';
import type Konva from 'konva';
import type { RefObject } from 'react';

interface OriginalImagePreviewProps {
  hold: OriginalImagePreviewHold;
  canonicalRef: RefObject<Konva.Image | null>;
  canvasWidth: number;
  sceneKey: string | number;
  imageProps: Konva.ShapeConfig & Pick<Konva.ImageConfig, 'cornerRadius'>;
  cropFor: (
    shown: HTMLImageElement | HTMLCanvasElement,
    srcToShown: number,
  ) => Pick<Konva.ImageConfig, 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'> | undefined;
}

/** Mount only for the hold; a pending/failed load leaves the edited bitmap in view. */
export function OriginalImagePreview({
  hold,
  canonicalRef,
  canvasWidth,
  sceneKey,
  imageProps,
  cropFor,
}: OriginalImagePreviewProps) {
  const [image] = useAsyncImage(hold.originalSrc);
  const shown = useDisplayImage(image) ?? image;
  const previewRef = useRef<Konva.Image | null>(null);
  const [resolvedWidth, setResolvedWidth] = useState(0);
  const cachedWidth = hold.kind === 'slot' ? getCachedImageDimensions(hold.originalSrc)?.width : 0;
  useEffect(() => {
    if (hold.kind !== 'slot' || cachedWidth) return;
    let current = true;
    void resolveImageDimensions(hold.originalSrc).then((dims) => {
      if (current && dims) setResolvedWidth(dims.width);
    });
    return () => {
      current = false;
    };
  }, [hold.kind, hold.originalSrc, cachedWidth]);

  const ready = Boolean(shown && shown.width > 0 && shown.height > 0);
  useLayoutEffect(() => {
    const canonical = canonicalRef.current;
    const preview = previewRef.current;
    if (!ready || !canonical || !preview) return;
    return bindOriginalPreviewImage(
      canonical,
      preview,
      () =>
        getDocumentSession() === hold.session &&
        useCanvasInteraction.getState().originalImagePreview === hold,
    );
  }, [canonicalRef, hold, ready]);

  useFilterCache({
    targetId: hold.id,
    nodeRef: previewRef,
    image: shown,
    hasFilters: Boolean(imageProps.filters?.length),
    canvasWidth,
    sceneKey,
    observeCropChanges: true,
  });

  if (!shown || !ready) return null;
  const originalWidth = cachedWidth || resolvedWidth || image?.naturalWidth || shown.width;
  return (
    <KonvaImage
      {...imageProps}
      {...cropFor(shown, shown.width / originalWidth)}
      ref={previewRef}
      image={shown}
      listening={false}
      visible={false}
    />
  );
}
