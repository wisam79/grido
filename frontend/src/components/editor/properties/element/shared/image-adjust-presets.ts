export interface ImageAdjustValues {
  brightness?: number;
  contrast?: number;
  saturation?: number;
  blur?: number;
}

export const STUDIO_COLOR_PRESETS = [
  { id: 'warm-studio', label: 'استوديو دافئ', brightness: 104, contrast: 106, saturation: 108 },
  { id: 'vivid-passport', label: 'جواز سفر حيوي', brightness: 108, contrast: 115, saturation: 118 },
  { id: 'soft-glow', label: 'إشراق ناعم', brightness: 110, contrast: 95, saturation: 102 },
  { id: 'bw', label: 'أبيض وأسود', brightness: 105, contrast: 120, saturation: 0 },
] as const;

export function hasImageColorChanges(
  values: ImageAdjustValues & { filter?: string },
  includeBlur = false,
): boolean {
  return (
    (values.brightness ?? 100) !== 100 ||
    (values.contrast ?? 100) !== 100 ||
    (values.saturation ?? 100) !== 100 ||
    Boolean(values.filter && values.filter !== 'none') ||
    (includeBlur && (values.blur ?? 0) !== 0)
  );
}
