import type Konva from 'konva';

const previews = new WeakSet<object>();
const visiblePreviews = new WeakMap<Konva.Image, Konva.Image>();
const previewsByStage = new WeakMap<Konva.Stage, Set<() => void>>();
const suspendedStages = new WeakSet<Konva.Stage>();

export function isOriginalPreviewImage(node: object): boolean {
  return previews.has(node);
}

export function getVisibleOriginalPreview(canonical: Konva.Image): Konva.Image | undefined {
  return visiblePreviews.get(canonical);
}

/** Bind screen presentation only; neither the edited node's bitmap nor its crop/cache changes. */
export function bindOriginalPreviewImage(
  canonical: Konva.Image,
  preview: Konva.Image,
  isCurrent: () => boolean,
): (() => void) | undefined {
  previews.add(preview);
  const stage = canonical.getStage();
  if (!stage || preview.getStage() !== stage) return;
  const opacity = canonical.opacity();
  let visible = false;
  const setVisible = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    preview.visible(next);
    // A transparent original must replace, not blend over, the edited bitmap.
    // Opacity keeps the canonical node's hit area and strict capture identity intact.
    canonical.opacity(next ? 0 : opacity);
    if (next) visiblePreviews.set(canonical, preview);
    else visiblePreviews.delete(canonical);
  };
  const sync = () => setVisible(!suspendedStages.has(stage) && isCurrent());
  let bindings = previewsByStage.get(stage);
  if (!bindings) previewsByStage.set(stage, (bindings = new Set()));
  bindings.add(sync);
  sync();
  return () => {
    bindings.delete(sync);
    setVisible(false);
  };
}

/** Suppress existing and late-mounted previews through readiness, render and rollback. */
export function suspendOriginalPreviewImages(stage: Konva.Stage): () => void {
  suspendedStages.add(stage);
  previewsByStage.get(stage)?.forEach((sync) => sync());
  return () => {
    suspendedStages.delete(stage);
    previewsByStage.get(stage)?.forEach((sync) => sync());
  };
}
