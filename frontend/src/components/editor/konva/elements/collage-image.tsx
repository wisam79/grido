import React, { useRef, useEffect, useMemo, useState } from 'react';
import { Image as KonvaImage, Group } from 'react-konva';

import { useAsyncImage } from '@/hooks/use-async-image';
import { useDisplayImage } from '@/hooks/use-display-image';
import { useFilterCache } from '@/hooks/use-filter-cache';
import { useCanvasInteraction } from '@/lib/canvas/canvas-interaction-store';
import { getCachedImageDimensions, resolveImageDimensions } from '@/lib/canvas/image-dimensions';
import { useRenderQuality } from '@/lib/canvas/render-quality';
import {
  clampSlotZoom,
  computeSlotCrop,
  getSlotLocalSize,
  resolveSlotCropMode,
  type SlotCropMode,
} from '@/lib/export/export-primitives';
import { getKonvaFilters } from '@/lib/filters/konva-filters';

import { liftToDragLayer, dropFromDragLayer, findLiftRoot } from '../drag-layer';
import { MagicAiScanner } from './magic-ai-scanner';
import { OriginalImagePreview } from './original-image-preview';

import type Konva from 'konva';

export const KonvaCollageImage = React.memo(
  function KonvaCollageImage({
    id,
    imageSrc,
    width,
    height,
    canvasWidth,
    filter,
    brightness,
    contrast,
    saturation,
    zoom = 1,
    dragX = 0,
    dragY = 0,
    flipX = false,
    flipY = false,
    rotation = 0,
    cropMode,
    draggable = false,
    cornerRadius = 0,
    onUpdateOffsets,
    onDragEnd,
    onClick,
    onDblClick,
  }: {
    id?: string;
    imageSrc: string;
    width: number;
    height: number;
    canvasWidth: number;
    filter?: string;
    brightness?: number;
    contrast?: number;
    saturation?: number;
    zoom?: number;
    dragX?: number;
    dragY?: number;
    flipX?: boolean;
    flipY?: boolean;
    rotation?: number;
    cropMode?: SlotCropMode;
    draggable?: boolean;
    cornerRadius?: number;
    onUpdateOffsets?: (x: number, y: number) => void;
    onDragEnd?: () => void;
    onClick?: () => void;
    onDblClick?: () => void;
  }) {
    const [image] = useAsyncImage(imageSrc);
    // 🚀 نسخة عرض مخفّضة للرسم التفاعلي — المصدر الكامل للتصدير فقط.
    const displayImage = useDisplayImage(image);
    // 🛡️ ملكية الصور: العنصر المُحمَّل صار مشتق العرض 2048px من Go لا الأصل،
    // بينما تبقى إزاحات الستور (dragX/dragY) بفضاء الأصل الموجّه بـEXIF
    // (تُفسَّر في drawSlotImage على أبعاد الأصل). srcToShown يجب أن يقيس
    // ما يُعرض فعلاً على أبعاد الأصل إذن: الكاش المتزامن من image-dimensions
    // (يُملأ عند الإدراج) أولاً، وقياس Go واحد مخبأ عند غيابه — لا تفكيك
    // كامل للأصل هنا إطلاقاً. انظر توثيق EXIF في display-image.ts.
    const [asyncDims, setAsyncDims] = useState<{
      src: string;
      width: number;
      height: number;
    } | null>(null);
    const cachedDims = imageSrc ? getCachedImageDimensions(imageSrc) : undefined;
    const asyncValid = asyncDims && asyncDims.src === imageSrc ? asyncDims : null;
    const originalDims = cachedDims ?? asyncValid;
    useEffect(() => {
      if (!imageSrc || cachedDims) return;
      let cancelled = false;
      void resolveImageDimensions(imageSrc).then((dims) => {
        if (!cancelled && dims) setAsyncDims({ src: imageSrc, ...dims });
      });
      return () => {
        cancelled = true;
      };
    }, [imageSrc, cachedDims]);
    // ⚖️ فضاء الإحداثيات الموحّد: نسبة الأصل → العرض. قبل اكتمال التحميل
    // (naturalWidth = 0) تكون النسبة 1 فلا يحدث أي تحويل.
    const naturalW = originalDims?.width || image?.naturalWidth || 0;
    const shownForScale = displayImage ?? image;
    const displayW = shownForScale ? shownForScale.width : 0;
    const srcToShown = naturalW > 0 && displayW > 0 ? displayW / naturalW : 1;
    const imageRef = useRef<Konva.Image | null>(null);
    // 🧭 كل حالة السحب التفاعلي أدناه (accumulatedDrag/dragStartRef) تعمل في
    // فضاء نسخة العرض حصراً — تُزامَن من props (فضاء الأصل) عبر effect أدناه.
    const accumulatedDrag = useRef<{ dragX: number; dragY: number }>({ dragX, dragY });
    const dragStartRef = useRef<{ dragX: number; dragY: number }>({ dragX, dragY });
    const isDraggingRef = useRef(false);
    // 🚀 معكوس مصفوفة التحويل يُحسب مرة واحدة عند بدء السحب — التحويل لا يتغير
    // أثناء السحب (القص فقط يتغير) فيُعاد استخدامه لكل حدث بدل invert() مكلف.
    const dragXfRef = useRef<{
      inv: { point: (p: { x: number; y: number }) => { x: number; y: number } };
      absX: number;
      absY: number;
    } | null>(null);
    const enhancingElementId = useRenderQuality((s) => s.enhancingElementId);
    const isEnhancing = Boolean(id && enhancingElementId === id);

    // 🛡️ نمط latest-ref: المقارن المخصص أدناه يتجاهل هوية الدوال لتفادي إعادة
    // الرسم عند كل render للأب، وتعيين المراجع مباشرة أثناء الرندر يضمن استدعاء
    // آخر نسخة مُمرّرة متزامناً مع أي حدث للمستخدم دون انتظار اكتمال الـ paint.
    const onUpdateOffsetsRef = useRef<((x: number, y: number) => void) | undefined>(
      onUpdateOffsets,
    );
    onUpdateOffsetsRef.current = onUpdateOffsets;
    const onDragEndRef = useRef<(() => void) | undefined>(onDragEnd);
    onDragEndRef.current = onDragEnd;
    const onClickRef = useRef<((e: unknown) => void) | undefined>(onClick);
    onClickRef.current = onClick;
    const onDblClickRef = useRef<((e: unknown) => void) | undefined>(onDblClick);
    onDblClickRef.current = onDblClick;

    useEffect(() => {
      return () => {
        if (isDraggingRef.current) {
          isDraggingRef.current = false;
          useCanvasInteraction.getState().setIsDragging(false);
        }
      };
    }, []);

    useEffect(() => {
      // 🔄 Props بفضاء الأصل → حالة السحب بفضاء العرض. يُعاد التحويل عند تغيّر
      // الصورة مع حماية حالة السحب النشطة من المسح في منتصف الحركة.
      if (isDraggingRef.current) return;
      accumulatedDrag.current = { dragX: dragX * srcToShown, dragY: dragY * srcToShown };
    }, [dragX, dragY, srcToShown]);

    const filterResult = useMemo(
      () =>
        getKonvaFilters({
          filter,
          brightness,
          contrast,
          saturation,
        }),
      [filter, brightness, contrast, saturation],
    );

    // The cached scene depends on corner geometry, not the filter parameter values.
    const sceneKey = cornerRadius;
    const hasFilters = filterResult.filters.length > 0;
    const hasTransform = flipX || flipY || rotation !== 0;
    const hold = useCanvasInteraction((s) => {
      const preview = s.originalImagePreview;
      return id && preview?.kind === 'slot' && preview.id === id && preview.editedSrc === imageSrc
        ? preview
        : null;
    });

    useFilterCache({
      targetId: id,
      nodeRef: imageRef,
      image: (displayImage ?? image) as HTMLImageElement | null,
      hasFilters,
      canvasWidth,
      sceneKey,
      observeCropChanges: true,
    });

    if (!image) return null;

    // ⚖️ كل حسابات القصّة (object-fit: cover + zoom + الإزاحات) تتم في فضاء
    // الصورة المُمرَّرة للعقدة فعلياً (نسخة العرض المخفّضة بسقف 2048px)،
    // لأن Konva يطبّق cropX/cropY/cropWidth/cropHeight على نسخة العرض نفسها
    // (shapes/Image.js يستخدم `image = this.attrs.image` مباشرة). الحساب على
    // أبعاد الأصل كان يترك القصّة خارج نطاق النسخة المخفّضة فتظهر الصورة
    // مصغَّرة ومزاحة داخل الخلية — أوضح مع لقطة نقل الكولاج (2480px+).
    const shown = displayImage ?? image;
    const localSize = getSlotLocalSize(width, height, rotation);
    // `.width`/`.height` صحيحان لكلي النوعين: على العنصر غير المُركَّب في DOM
    // يعيدان الأبعاد الطبيعية، وعلى نسخة Canvas يعيدان أبعادها الفعلية.
    const shownW = shown.width;
    const shownH = shown.height;
    const shownAspect = shownW / shownH;
    const slotAspect = localSize.width / localSize.height;
    let sw = shownW;
    let sh = shownH;

    if (shownAspect > slotAspect) {
      sw = shownH * slotAspect;
    } else {
      sh = shownW / slotAspect;
    }

    // Apply zoom factor (clamped to supported [1..3] range)
    const effectiveZoom = clampSlotZoom(zoom);
    sw = sw / effectiveZoom;
    sh = sh / effectiveZoom;

    // وضع centered للخانات الجديدة، ووضع legacy للمشاريع القديمة بلا cropMode
    const effectiveCropMode = resolveSlotCropMode(cropMode);
    const defaultSx =
      effectiveCropMode === 'centered' || shownAspect > slotAspect ? (shownW - sw) / 2 : 0;
    const defaultSy =
      effectiveCropMode === 'centered' || shownAspect <= slotAspect ? (shownH - sh) / 2 : 0;

    // مدى الإزاحة الصحيح يعتمد على موضع البدء (مركز أو حافة): النافذة النهائية
    // يجب أن تبقى داخل حدود الصورة. التقييم المتماثل حول الصفر كان يسمح بمصدر
    // سالب بعد تدوير الخانة 90/270 مع إبقاء pan المستخدم (شريط فارغ في الرسم).
    const rangeX = Math.max(0, shownW - sw);
    const rangeY = Math.max(0, shownH - sh);
    const minOffsetX = -defaultSx;
    const maxOffsetX = rangeX - defaultSx;
    const minOffsetY = -defaultSy;
    const maxOffsetY = rangeY - defaultSy;

    // 🧭 props dragX/dragY بفضاء الصورة الأصلية (الستور + drawSlotImage يفسرها
    // على أبعاد الأصل) — نحوّلها لفضاء نسخة العرض بالتناسب عبر النسبة المحسوبة
    // أعلاه (متاحة هنا لأننا بعد `if (!image)`).
    const dragXShown = dragX * srcToShown;
    const dragYShown = dragY * srcToShown;

    // Clamp the drag offsets to ensure crop window stays within the image boundaries
    const dragXClamped = Math.max(minOffsetX, Math.min(maxOffsetX, dragXShown));
    const dragYClamped = Math.max(minOffsetY, Math.min(maxOffsetY, dragYShown));

    const sx = Math.max(0, Math.min(rangeX, Math.round(defaultSx + dragXClamped)));
    const sy = Math.max(0, Math.min(rangeY, Math.round(defaultSy + dragYClamped)));
    sw = Math.round(sw);
    sh = Math.round(sh);

    const imagePaint = {
      x: 0,
      y: 0,
      width: localSize.width,
      height: localSize.height,
      cornerRadius,
      perfectDrawEnabled: false,
      filters: filterResult.filters,
      brightness: filterResult.brightness,
      contrast: filterResult.contrast,
      saturation: filterResult.saturation,
      sepiaRatio: filterResult.sepiaRatio,
      pixelSize: filterResult.pixelSize,
      threshold: filterResult.threshold,
    };

    const content = (
      <Group
        x={hasTransform ? -localSize.width / 2 : 0}
        y={hasTransform ? -localSize.height / 2 : 0}
      >
        <KonvaImage
          draggable={draggable}
          onDragStart={() => {
            isDraggingRef.current = true;
            useCanvasInteraction.getState().setIsDragging(true);
            // 🖼️ تفريغ كاش Konva قبل السحب — العقدة المخبأة تتجاهل تحديثات
            // cropX/cropY أثناء onDragMove فتظل الصورة جامدة (Konva يرسم من الكاش)
            const node = imageRef.current;
            if (node && typeof node.isCached === 'function' && node.isCached()) {
              node.clearCache();
            }
            // 🚀 التقاط معكوس التحويل مرة واحدة — يُعاد استخدامه طوال السحب.
            if (node) {
              const abs0 = node.getAbsolutePosition();
              dragXfRef.current = {
                inv: node.getAbsoluteTransform().copy().invert(),
                absX: abs0.x,
                absY: abs0.y,
              };
            } else {
              dragXfRef.current = null;
            }
            // 🚀 رفع مجموعة الخانة (مع قصّها) إلى طبقة السحب الرسمية.
            try {
              liftToDragLayer([findLiftRoot(node)]);
            } catch {
              // تجاهل آمن — السحب يعمل بلا طبقة
            }
            dragStartRef.current = {
              dragX: accumulatedDrag.current.dragX,
              dragY: accumulatedDrag.current.dragY,
            };
          }}
          dragBoundFunc={(pos) => {
            const node = imageRef.current;
            if (!node || !image) return pos;

            // تحويل حركة المؤشر المطلقة إلى المحاور المحلية للخلية والصورة
            const cached = dragXfRef.current;
            const nodeAbsPos = cached
              ? { x: cached.absX, y: cached.absY }
              : node.getAbsolutePosition();
            const inv = cached ? cached.inv : node.getAbsoluteTransform().copy().invert();
            const p0 = inv.point({ x: nodeAbsPos.x, y: nodeAbsPos.y });
            const p1 = inv.point({ x: pos.x, y: pos.y });
            const dxLocal = p1.x - p0.x;
            const dyLocal = p1.y - p0.y;

            // الحساب الخطي المتناسب مع وضع السحب الابتدائي (منع الانزلاق والتسارع)
            const startX = dragStartRef.current.dragX;
            const startY = dragStartRef.current.dragY;

            const proposedX = startX - dxLocal * (sw / localSize.width);
            const proposedY = startY - dyLocal * (sh / localSize.height);

            // 🛡️ منطقة ميتة محدودة: الثابت 8 (بكسل وكيل) كان يبتلع الضبط
            // الدقيق قرب المركز عندما يكون النطاق ضيقاً (تغطية محكمة) —
            // يُسقف بنسبة من النطاق فلا يتجاوز التآكلُ الكسريَّ أبداً.
            let snapX = proposedX;
            if (Math.abs(snapX) < (rangeX / 2) * 0.05 + Math.min(8, (rangeX / 2) * 0.1)) snapX = 0;
            let snapY = proposedY;
            if (Math.abs(snapY) < (rangeY / 2) * 0.05 + Math.min(8, (rangeY / 2) * 0.1)) snapY = 0;

            // نطاق الإزاحة غير متماثل حول الصفر حين تكون نقطة البدء حافةً
            // (بعد ربع دوران) — التقييد على الموضع النهائي هو المرجع.
            const clampedX = Math.max(minOffsetX, Math.min(maxOffsetX, snapX));
            const clampedY = Math.max(minOffsetY, Math.min(maxOffsetY, snapY));

            accumulatedDrag.current = { dragX: clampedX, dragY: clampedY };

            // 🚀 بلا batchDraw هنا — الموضع لا يتغير (يُعاد nodeAbsPos ثابتاً)
            // والتحديث البصري يأتي من crop في onDragMove برسمة واحدة.
            return nodeAbsPos;
          }}
          onDragMove={() => {
            const node = imageRef.current;
            if (!node || !image) return;
            const currentX = accumulatedDrag.current.dragX;
            const currentY = accumulatedDrag.current.dragY;

            const dragXClamped = Math.max(minOffsetX, Math.min(maxOffsetX, currentX));
            const dragYClamped = Math.max(minOffsetY, Math.min(maxOffsetY, currentY));

            const newSx = Math.round(defaultSx + dragXClamped);
            const newSy = Math.round(defaultSy + dragYClamped);

            node.cropX(newSx);
            node.cropY(newSy);

            node.getLayer()?.batchDraw();
          }}
          onDragEnd={() => {
            isDraggingRef.current = false;
            useCanvasInteraction.getState().setIsDragging(false);
            // 🚀 الاستعادة أولاً — قبل كتابة الإزاحات للستور.
            try {
              dropFromDragLayer();
            } catch {
              // تجاهل آمن
            }
            dragXfRef.current = null;
            if (draggable && accumulatedDrag.current) {
              // الكاش يُعاد مرة واحدة بعد تثبيت القص عبر مستمع أحداث useFilterCache.
              // ✍️ الكتابة للستور بفضاء الأصل: الإزاحة المعروضة في فضاء نسخة
              // العرض تُعاد قياسها بالتناسب، فتُفسَّر في drawSlotImage على أبعاد
              // الأصل تماماً كما عُرضت — مطابقة تامة بين الشاشة والطباعة/التصدير.
              // الحارس الصفري يمنع تضخيم القيمة إلى ما لا نهاية قبل اكتمال التحميل.
              onUpdateOffsetsRef.current?.(
                accumulatedDrag.current.dragX / (srcToShown || 1),
                accumulatedDrag.current.dragY / (srcToShown || 1),
              );
              onDragEndRef.current?.();
            }
          }}
          {...imagePaint}
          image={shown}
          cropX={sx}
          cropY={sy}
          cropWidth={sw}
          cropHeight={sh}
          onClick={(e) => onClickRef.current?.(e)}
          onTap={(e) => onClickRef.current?.(e)}
          onDblClick={(e) => onDblClickRef.current?.(e)}
          onDblTap={(e) => onDblClickRef.current?.(e)}
          ref={imageRef}
        />
        {hold && (
          <OriginalImagePreview
            key={hold.originalSrc}
            hold={hold}
            canonicalRef={imageRef}
            canvasWidth={canvasWidth}
            sceneKey={sceneKey}
            imageProps={imagePaint}
            cropFor={(bitmap, scale) => {
              const crop = computeSlotCrop(bitmap, width, height, {
                rotation,
                zoom,
                cropMode,
                dragX: dragX * scale,
                dragY: dragY * scale,
              });
              return {
                cropX: Math.min(bitmap.width - crop.sw, Math.round(crop.sx)),
                cropY: Math.min(bitmap.height - crop.sh, Math.round(crop.sy)),
                cropWidth: Math.round(crop.sw),
                cropHeight: Math.round(crop.sh),
              };
            }}
          />
        )}
        {isEnhancing && (
          <MagicAiScanner
            x={0}
            y={0}
            width={localSize.width}
            height={localSize.height}
            cornerRadius={cornerRadius}
          />
        )}
      </Group>
    );

    if (!hasTransform) return content;

    return (
      <Group
        x={width / 2}
        y={height / 2}
        rotation={rotation}
        scaleX={flipX ? -1 : 1}
        scaleY={flipY ? -1 : 1}
      >
        {content}
      </Group>
    );
  },
  (prev, next) => {
    // 🛡️ الدوال متعمدة الغياب هنا — تُدار عبر latest-refs داخل المكوّن أعلاه
    return (
      prev.id === next.id &&
      prev.imageSrc === next.imageSrc &&
      prev.width === next.width &&
      prev.height === next.height &&
      prev.canvasWidth === next.canvasWidth &&
      prev.filter === next.filter &&
      prev.brightness === next.brightness &&
      prev.contrast === next.contrast &&
      prev.saturation === next.saturation &&
      prev.zoom === next.zoom &&
      prev.dragX === next.dragX &&
      prev.dragY === next.dragY &&
      prev.flipX === next.flipX &&
      prev.flipY === next.flipY &&
      prev.rotation === next.rotation &&
      prev.cropMode === next.cropMode &&
      prev.draggable === next.draggable &&
      prev.cornerRadius === next.cornerRadius
    );
  },
);
