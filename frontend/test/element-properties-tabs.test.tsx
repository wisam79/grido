import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  fireEvent,
  within,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { REEDIT_STICKER_EVENT } from '../src/components/editor/dialogs/sticker-reedit-bus';
import { ShadowGlowSection } from '../src/components/editor/properties/element/shared/shadow-glow-section';
import { ElementArrangeTab } from '../src/components/editor/properties/element/tabs/arrange-tab';
import { ElementProperties } from '../src/components/editor/properties/element-properties';
import { GradientPicker } from '../src/components/editor/properties/gradient-picker';
import { ImageStyleProperties } from '../src/components/editor/properties/panels/image-properties';
import { ShapeStyleProperties } from '../src/components/editor/properties/panels/shape-properties';
import { FontSizeField } from '../src/components/editor/properties/panels/text/font-size-field';
import { TextEffectsTab } from '../src/components/editor/properties/panels/text/text-effects-tab';
import { SlotProperties } from '../src/components/editor/properties/slot-properties';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { FreeformRightInspectorPanel } from '../src/features/freeform-collage/components/freeform-right-inspector-panel';
import { ALL_STICKER_TEMPLATES } from '../src/features/stickers/templates';
import { useKeyboardShortcuts } from '../src/hooks/use-keyboard-shortcuts';
import { buildMaskPath, maskPathToSvg } from '../src/lib/canvas/mask-geometry';
import { useEditorStore } from '../src/lib/editor-store';

import type { FreeformSlot } from '../src/features/freeform-collage/types';
import type {
  CanvasElement,
  ShapeElement,
  TextElement,
  ImageElement,
} from '../src/lib/editor-store';

describe('ElementProperties Tab Structure and Deduplication Tests', () => {
  const mockOnUpdate = vi.fn();

  const shapeElement: ShapeElement = {
    id: 'shape-1',
    type: 'shape',
    shape: 'rect',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.2,
    fill: '#3b82f6',
    stroke: '#000000',
    strokeWidth: 2,
    radius: 12,
    opacity: 0.8,
    rotation: 0,
    zIndex: 1,
  };

  const textElement: TextElement = {
    id: 'text-1',
    type: 'text',
    text: 'نص تجريبي',
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.1,
    color: '#000000',
    fontSize: 24,
    fontFamily: 'Cairo',
    stroke: '#ff0000',
    strokeWidth: 2,
    opacity: 0.9,
    rotation: 0,
    zIndex: 2,
  };

  const imageElement: ImageElement = {
    id: 'img-1',
    type: 'image',
    imageSrc: 'test.png',
    x: 0.1,
    y: 0.1,
    width: 0.4,
    height: 0.4,
    cornerRadius: 16,
    opacity: 0.75,
    rotation: 0,
    zIndex: 3,
  };

  it('renders Shape element properties with corner radius in Style tab, not Effects', () => {
    render(
      <TooltipProvider>
        <ElementProperties element={shapeElement} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    // 1. Style tab (default): should contain "الزوايا" for rect shape
    expect(screen.getByText('الزوايا')).toBeInTheDocument();

    // 2. Switch to Colors (adjust) tab: should contain "شفافية الشكل"
    fireEvent.click(screen.getByRole('tab', { name: /الألوان/i }));
    expect(screen.getByText('شفافية الشكل')).toBeInTheDocument();

    // 3. Switch to Effects tab: should contain "الظل والوهج" but NOT "استدارة الحواف"
    fireEvent.click(screen.getByRole('tab', { name: /التأثيرات/i }));
    expect(screen.getByText('الظل والوهج')).toBeInTheDocument();
    expect(screen.queryByText('استدارة الحواف')).not.toBeInTheDocument();

    // 4. Switch to Arrange tab: should contain "التدوير والقلب" and NOT "الشفافية"
    fireEvent.click(screen.getByRole('tab', { name: /الترتيب/i }));
    expect(screen.getByText('التدوير والقلب')).toBeInTheDocument();
    expect(screen.queryByText('الشفافية')).not.toBeInTheDocument();
  });

  it('does not render corner radius for ellipse shape elements in Style tab', () => {
    const ellipseElement: ShapeElement = {
      ...shapeElement,
      id: 'ellipse-1',
      shape: 'ellipse',
    };

    render(
      <TooltipProvider>
        <ElementProperties element={ellipseElement} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    expect(screen.queryByText('الزوايا')).not.toBeInTheDocument();
  });

  it('renders Text element properties with stroke in Colors tab and no duplicate in Effects', () => {
    render(
      <TooltipProvider>
        <ElementProperties element={textElement} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    // 1. Switch to Colors tab: should have "إطار وحدود النص" and "شفافية النص" without duplicate stroke color or HEX text
    fireEvent.click(screen.getByRole('tab', { name: /الألوان/i }));
    expect(screen.getByText('إطار وحدود النص')).toBeInTheDocument();
    expect(screen.getByText('شفافية النص')).toBeInTheDocument();
    expect(screen.queryByText('#ff0000')).not.toBeInTheDocument();
    expect(screen.queryByText('ألوان الخلفية والشارة')).not.toBeInTheDocument();

    // 2. Switch to Effects tab: should have "الخلفية والشارة", "الظل والتوهج", but NOT "الإطار والحدود"
    fireEvent.click(screen.getByRole('tab', { name: /التأثيرات/i }));
    expect(screen.getByText('الخلفية والشارة')).toBeInTheDocument();
    expect(screen.getByText('الظل والتوهج')).toBeInTheDocument();
    expect(screen.queryByText('الإطار والحدود')).not.toBeInTheDocument();

    // 3. Switch to Arrange tab: should contain "التدوير والقلب" and NOT "الشفافية", and H should be disabled for text
    fireEvent.click(screen.getByRole('tab', { name: /الترتيب/i }));
    expect(screen.getByText('التدوير والقلب')).toBeInTheDocument();
    expect(screen.queryByText('الشفافية')).not.toBeInTheDocument();
    expect(screen.getByLabelText('H')).toBeDisabled();

    mockOnUpdate.mockClear();
    useEditorStore.setState({ elements: [textElement] });
    act(() => screen.getByLabelText('W').focus());
    fireEvent.change(screen.getByLabelText('W'), { target: { value: '45' } });
    expect(mockOnUpdate).toHaveBeenCalledWith(textElement.id, {
      width: 0.45,
      textSizing: 'fixed',
      textResizeAnchor: undefined,
    });
  });

  it('clears textResizeAnchor when typography metrics change in Style tab', () => {
    mockOnUpdate.mockClear();
    const anchoredText: TextElement = {
      ...textElement,
      textResizeAnchor: 'bottom-right',
    };

    render(
      <TooltipProvider>
        <ElementProperties element={anchoredText} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'خط عريض' }));
    expect(mockOnUpdate).toHaveBeenCalledWith(textElement.id, {
      fontWeight: 700,
      textResizeAnchor: undefined,
    });
  });

  it('shows only bundled weights and resolves a legacy unsupported value in the selector', async () => {
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    try {
      render(
        <TooltipProvider>
          <ElementProperties
            element={{ ...textElement, fontWeight: 800 }}
            onUpdate={mockOnUpdate}
          />
        </TooltipProvider>,
      );
      const weight = screen.getByRole('combobox', { name: 'وزن الخط' });
      expect(weight).toHaveTextContent('عريض 700');
      fireEvent.keyDown(weight, { key: 'ArrowDown' });
      expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
        'عادي 400',
        'عريض 700',
      ]);
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
    }
  });

  it('disables the bold toggle for a single-weight font without recording a change', () => {
    mockOnUpdate.mockClear();
    render(
      <TooltipProvider>
        <ElementProperties
          element={{ ...textElement, fontFamily: 'Lalezar', fontWeight: 400 }}
          onUpdate={mockOnUpdate}
        />
      </TooltipProvider>,
    );
    const bold = screen.getByRole('button', { name: 'خط عريض' });
    expect(bold).toBeDisabled();
    fireEvent.click(bold);
    expect(mockOnUpdate).not.toHaveBeenCalled();
  });

  it('renders Image element properties with opacity in Colors tab and corner radius in Style tab', () => {
    render(
      <TooltipProvider>
        <ElementProperties element={imageElement} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    // 1. Style tab: should contain "الزوايا"
    expect(screen.getByText('الزوايا')).toBeInTheDocument();

    // 2. Switch to Colors tab: should contain "تعديل الألوان" and "شفافية الصورة"
    fireEvent.click(screen.getByRole('tab', { name: /الألوان/i }));
    expect(screen.getByText('تعديل الألوان')).toBeInTheDocument();
    expect(screen.getByText('شفافية الصورة')).toBeInTheDocument();

    // 3. Switch to Effects tab: should have "الظل والوهج" and NOT "استدارة الحواف"
    fireEvent.click(screen.getByRole('tab', { name: /التأثيرات/i }));
    expect(screen.getByText('الظل والوهج')).toBeInTheDocument();
    expect(screen.queryByText('استدارة الحواف')).not.toBeInTheDocument();

    // 4. Switch to Arrange tab: should have "التدوير والقلب" and NOT "الشفافية"
    fireEvent.click(screen.getByRole('tab', { name: /الترتيب/i }));
    expect(screen.getByText('التدوير والقلب')).toBeInTheDocument();
    expect(screen.queryByText('الشفافية')).not.toBeInTheDocument();
  });

  describe('image filter presets', () => {
    afterEach(() => {
      cleanup();
      useEditorStore.getState().reset();
    });

    it.each(['freeform', 'collage slot'])('selects and removes a preset in %s', (inspector) => {
      const isSlot = inspector === 'collage slot';
      const slot = { id: 'slot-1', cellIndex: 0, x: 0, y: 0, w: 1, h: 1, imageSrc: 'test.png' };
      useEditorStore.setState({
        mode: isSlot ? 'collage' : 'single',
        elements: [imageElement],
        slots: [slot],
        history: [],
        historyIndex: -1,
      });
      const store = useEditorStore.getState();
      store.pushHistory();
      const onUpdate = vi.fn(isSlot ? store.updateSlot : store.updateElement);

      function Inspector() {
        const liveSlot = useEditorStore((state) => state.slots[0]);
        const element = useEditorStore((state) => state.elements[0]);
        return isSlot ? (
          <SlotProperties slot={liveSlot} onUpdate={onUpdate} />
        ) : (
          <ElementProperties element={element} onUpdate={onUpdate} />
        );
      }

      render(<Inspector />, { wrapper: TooltipProvider });
      fireEvent.click(screen.getByRole('tab', { name: /التأثيرات/i }));
      const original = screen.getByRole('button', { name: 'الأصلي' });
      const preset = screen.getByRole('button', { name: 'ألوان سينمائية — غير رسمي' });
      expect(original).toHaveAttribute('aria-pressed', 'true');
      expect(preset).toHaveAttribute('aria-pressed', 'false');

      const id = isSlot ? slot.id : imageElement.id;
      fireEvent.click(preset);
      expect(onUpdate.mock.calls).toStrictEqual([[id, { filter: 'cinematic' }]]);
      expect(useEditorStore.getState().history).toHaveLength(2);
      expect(original).toHaveAttribute('aria-pressed', 'false');
      expect(preset).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByRole('button', { name: isSlot ? 'إزالة' : 'إزالة المرشح' }));
      expect(onUpdate.mock.calls).toStrictEqual([
        [id, { filter: 'cinematic' }],
        [id, { filter: isSlot ? 'none' : undefined }],
      ]);
      expect(useEditorStore.getState().history).toHaveLength(3);
      expect(original).toHaveAttribute('aria-pressed', 'true');
      expect(preset).toHaveAttribute('aria-pressed', 'false');

      if (isSlot) {
        act(() => store.updateSlot(slot.id, { imageSrc: undefined }));
        expect(screen.getByText('اختر صورة للخلية لتطبيق المرشحات')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'الأصلي' })).not.toBeInTheDocument();
      }
    });

    it.each(['freeform', 'collage slot'])(
      'applies studio color presets, shows active state and filter badge, and resets in %s',
      (inspector) => {
        const isSlot = inspector === 'collage slot';
        const slot = { id: 'slot-1', cellIndex: 0, x: 0, y: 0, w: 1, h: 1, imageSrc: 'test.png' };
        useEditorStore.setState({
          mode: isSlot ? 'collage' : 'single',
          elements: [imageElement],
          slots: [slot],
          history: [],
          historyIndex: -1,
        });
        const store = useEditorStore.getState();
        store.pushHistory();
        const onUpdate = vi.fn(isSlot ? store.updateSlot : store.updateElement);

        function Inspector() {
          const liveSlot = useEditorStore((state) => state.slots[0]);
          const element = useEditorStore((state) => state.elements[0]);
          return isSlot ? (
            <SlotProperties slot={liveSlot} onUpdate={onUpdate} />
          ) : (
            <ElementProperties element={element} onUpdate={onUpdate} />
          );
        }

        render(<Inspector />, { wrapper: TooltipProvider });
        fireEvent.click(screen.getByRole('tab', { name: isSlot ? /ضبط/i : /الألوان/i }));

        expect(
          screen.queryByRole('button', { name: 'إعادة تعيين الألوان' }),
        ).not.toBeInTheDocument();
        const warmPreset = screen.getByRole('button', { name: 'استوديو دافئ' });
        expect(screen.getByRole('button', { name: 'جواز سفر حيوي' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'إشراق ناعم' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'أبيض وأسود' })).toBeInTheDocument();
        expect(warmPreset).toHaveAttribute('aria-pressed', 'false');

        const id = isSlot ? slot.id : imageElement.id;
        fireEvent.click(warmPreset);
        expect(onUpdate).toHaveBeenCalledWith(id, {
          brightness: 104,
          contrast: 106,
          saturation: 108,
        });
        expect(useEditorStore.getState().history).toHaveLength(2);
        expect(warmPreset).toHaveAttribute('aria-pressed', 'true');

        const resetBtn = screen.getByRole('button', { name: 'إعادة تعيين الألوان' });
        fireEvent.click(resetBtn);
        expect(warmPreset).toHaveAttribute('aria-pressed', 'false');
        expect(
          screen.queryByRole('button', { name: 'إعادة تعيين الألوان' }),
        ).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('tab', { name: /التأثيرات/i }));
        fireEvent.click(screen.getByRole('button', { name: 'ألوان سينمائية — غير رسمي' }));
        expect(screen.getByText(/· ألوان سينمائية/)).toBeInTheDocument();
      },
    );
  });

  it('handles edge cases: zero opacity and toggle text stroke in Colors tab', () => {
    mockOnUpdate.mockClear();

    const zeroOpacityImage: ImageElement = {
      ...imageElement,
      id: 'img-zero',
      opacity: 0,
    };

    const { unmount } = render(
      <TooltipProvider>
        <ElementProperties element={zeroOpacityImage} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: /الألوان/i }));
    // قيمة الشفافية صارت حقلاً رقمياً قابلاً للتحرير (وحدة القياس منفصلة)
    expect(screen.getByRole('textbox', { name: 'قيمة شفافية الصورة' })).toHaveValue('0');

    unmount();

    // Test text stroke button toggle in Colors tab
    render(
      <TooltipProvider>
        <ElementProperties element={textElement} onUpdate={mockOnUpdate} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: /الألوان/i }));
    const toggleBtn = screen.getByRole('button', { name: /مفعّل/i });
    fireEvent.click(toggleBtn);

    expect(mockOnUpdate).toHaveBeenCalledWith(textElement.id, { strokeWidth: 0 });
  });
});

describe('FF-03 image mask picker — accessible geometry and live store commits', () => {
  const actions = {
    updateElement: useEditorStore.getState().updateElement,
    pushHistory: useEditorStore.getState().pushHistory,
    undo: useEditorStore.getState().undo,
    redo: useEditorStore.getState().redo,
  };
  const masks = [
    { id: 'none', name: 'طبيعي' },
    { id: 'circle', name: 'دائري' },
    { id: 'arch', name: 'قوس' },
    { id: 'hexagon', name: 'سداسي' },
    { id: 'diamond', name: 'ماسة' },
    { id: 'heart', name: 'قلب' },
    { id: 'star', name: 'نجمة' },
    { id: 'seal', name: 'ختم مزخرف' },
  ] as const;
  const image: ImageElement = {
    id: 'mask-image',
    type: 'image',
    imageSrc: 'cropped.png',
    originalImageSrc: 'original.png',
    x: 0.1,
    y: 0.2,
    width: 0.4,
    height: 0.3,
    cornerRadius: 16,
    cropZoom: 1.5,
    cropPanX: 0.2,
    cropPanY: -0.3,
    opacity: 0.75,
    rotation: 15,
    zIndex: 1,
  };

  function seedImage(element: ImageElement = image) {
    useEditorStore.setState({ elements: [element], history: [], historyIndex: -1 });
    useEditorStore.getState().pushHistory();
  }

  function Harness() {
    const element = useEditorStore((state) => state.elements[0]);
    const onUpdate = useEditorStore((state) => state.updateElement);
    return (
      <div dir="rtl">
        <TooltipProvider>
          <ElementProperties element={element} onUpdate={onUpdate} />
        </TooltipProvider>
      </div>
    );
  }

  beforeEach(() => {
    useEditorStore.getState().reset();
    useEditorStore.setState(actions);
    seedImage();
  });

  afterEach(() => vi.restoreAllMocks());

  it('renders eight icon-only buttons with Arabic names and shared SVG mask geometry', () => {
    render(<Harness />);
    const group = screen.getByRole('group', { name: 'قناع الشكل' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(8);
    expect(group.closest('[dir="rtl"]')).not.toBeNull();
    expect(group.querySelectorAll('svg')).toHaveLength(8);
    expect(group.querySelectorAll('svg path')).toHaveLength(8);

    masks.forEach(({ id, name }, index) => {
      const button = within(group).getByRole('button', { name });
      expect(buttons[index]).toBe(button);
      expect(button).toHaveAttribute('aria-label', name);
      expect(button).toHaveAttribute('aria-pressed', String(id === 'none'));
      expect(button).toBeEnabled();
      expect(button.textContent).toBe('');
      const svg = button.querySelector('svg');
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg).toHaveAttribute('focusable', 'false');
      expect(svg?.querySelector('path')).toHaveAttribute(
        'd',
        maskPathToSvg(buildMaskPath(id, 32, 32)),
      );
    });
    expect(within(group).getAllByRole('button', { pressed: true })).toHaveLength(1);
    expect(screen.getByRole('slider', { name: 'الزوايا' })).toHaveAttribute('aria-valuenow', '16');
  });

  it.each(masks)(
    'selects $id once, preserves radius and supports Ctrl+Z/redo',
    async ({ id, name }) => {
      const initial: ImageElement = id === 'none' ? { ...image, maskShape: 'circle' } : image;
      seedImage(initial);
      const onUpdate = vi.spyOn(useEditorStore.getState(), 'updateElement');
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      const user = userEvent.setup();
      render(<Harness />);
      renderHook(() => useKeyboardShortcuts());

      const group = screen.getByRole('group', { name: 'قناع الشكل' });
      fireEvent.click(within(group).getByRole('button', { name }));

      const expected = { ...initial, maskShape: id };
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenCalledWith(image.id, { maskShape: id });
      expect(history).toHaveBeenCalledTimes(1);
      expect(onUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        history.mock.invocationCallOrder[0],
      );
      expect(useEditorStore.getState().elements[0]).toEqual(expected);
      expect(useEditorStore.getState().history).toHaveLength(2);
      expect(useEditorStore.getState().history[1].elements[0]).toEqual(expected);
      expect(useEditorStore.getState().historyIndex).toBe(1);
      expect(within(group).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
      expect(within(group).getAllByRole('button', { pressed: true })).toHaveLength(1);
      if (id === 'none') {
        expect(screen.getByRole('slider', { name: 'الزوايا' })).toHaveAttribute(
          'aria-valuenow',
          '16',
        );
      } else {
        expect(screen.queryByRole('slider', { name: 'الزوايا' })).not.toBeInTheDocument();
      }

      // An active choice is a no-op even after the store and inspector have rerendered.
      const committed = useEditorStore.getState();
      fireEvent.click(within(group).getByRole('button', { name }));
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(history).toHaveBeenCalledTimes(1);
      expect(useEditorStore.getState().elements).toBe(committed.elements);
      expect(useEditorStore.getState().history).toBe(committed.history);

      await user.keyboard('{Control>}z{/Control}');
      expect(useEditorStore.getState().elements[0]).toEqual(initial);
      expect(useEditorStore.getState().historyIndex).toBe(0);
      const previousName = id === 'none' ? 'دائري' : 'طبيعي';
      expect(within(group).getByRole('button', { name: previousName })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      if (id !== 'none') {
        expect(screen.getByRole('slider', { name: 'الزوايا' })).toHaveAttribute(
          'aria-valuenow',
          '16',
        );
      }

      await user.keyboard('{Control>}y{/Control}');
      expect(useEditorStore.getState().elements[0]).toEqual(expected);
      expect(useEditorStore.getState().historyIndex).toBe(1);
      expect(useEditorStore.getState().history).toHaveLength(2);
      expect(within(group).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(history).toHaveBeenCalledTimes(1);
    },
  );

  it('treats a missing mask as active none without updating or recording history', () => {
    const onUpdate = vi.spyOn(useEditorStore.getState(), 'updateElement');
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    render(<Harness />);
    const initial = useEditorStore.getState();
    const natural = within(screen.getByRole('group', { name: 'قناع الشكل' })).getByRole('button', {
      name: 'طبيعي',
    });
    expect(natural).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(natural);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(useEditorStore.getState().elements).toBe(initial.elements);
    expect(useEditorStore.getState().elements[0]).not.toHaveProperty('maskShape');
    expect(useEditorStore.getState().history).toBe(initial.history);
  });

  it('disables every mask for a locked image without updates or history', () => {
    seedImage({ ...image, locked: true });
    const onUpdate = vi.spyOn(useEditorStore.getState(), 'updateElement');
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    render(<Harness />);
    const initial = useEditorStore.getState();
    const group = screen.getByRole('group', { name: 'قناع الشكل' });
    for (const button of within(group).getAllByRole('button')) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onUpdate).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(useEditorStore.getState().elements).toBe(initial.elements);
    expect(useEditorStore.getState().history).toBe(initial.history);
  });

  it.each([
    { name: 'newly locked image', elements: [{ ...image, locked: true }] },
    { name: 'removed image', elements: [] },
    { name: 'different image id', elements: [{ ...image, id: 'replacement-image' }] },
    { name: 'shape with reused id', elements: [{ ...image, type: 'shape', shape: 'rect' }] },
    {
      name: 'text with reused id',
      elements: [{ ...image, type: 'text', text: 'نص', fontSize: 24 }],
    },
    { name: 'already active live mask', elements: [{ ...image, maskShape: 'star' }] },
  ] satisfies { name: string; elements: CanvasElement[] }[])(
    'rejects a stale inspector click for $name using live store state',
    ({ elements }) => {
      const onUpdate = vi.spyOn(useEditorStore.getState(), 'updateElement');
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      render(
        <div dir="rtl">
          <TooltipProvider>
            <ImageStyleProperties element={image} onUpdate={onUpdate} />
          </TooltipProvider>
        </div>,
      );
      const star = within(screen.getByRole('group', { name: 'قناع الشكل' })).getByRole('button', {
        name: 'نجمة',
      });
      expect(star).toBeEnabled();
      expect(star).toHaveAttribute('aria-pressed', 'false');
      act(() => useEditorStore.setState({ elements }));
      const live = useEditorStore.getState();
      expect(star).toBeEnabled();
      fireEvent.click(star);
      expect(onUpdate).not.toHaveBeenCalled();
      expect(history).not.toHaveBeenCalled();
      expect(useEditorStore.getState().elements).toBe(live.elements);
      expect(useEditorStore.getState().history).toBe(live.history);
      expect(useEditorStore.getState().historyIndex).toBe(live.historyIndex);
    },
  );

  it('can restore a visually active stale choice when the live image has another mask', () => {
    const stale: ImageElement = { ...image, maskShape: 'circle' };
    seedImage({ ...image, maskShape: 'heart' });
    const onUpdate = vi.spyOn(useEditorStore.getState(), 'updateElement');
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    render(
      <div dir="rtl">
        <TooltipProvider>
          <ImageStyleProperties element={stale} onUpdate={onUpdate} />
        </TooltipProvider>
      </div>,
    );
    const circle = within(screen.getByRole('group', { name: 'قناع الشكل' })).getByRole('button', {
      name: 'دائري',
    });
    expect(circle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(circle);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(image.id, { maskShape: 'circle' });
    expect(history).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().elements[0]).toEqual(stale);
    expect(useEditorStore.getState().history).toHaveLength(2);
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().elements[0]).toEqual({ ...image, maskShape: 'heart' });
  });
});

describe('ElementArrangeTab — focused size drafts and history', () => {
  const actions = {
    updateElement: useEditorStore.getState().updateElement,
    pushHistory: useEditorStore.getState().pushHistory,
  };
  const shape: ShapeElement = {
    id: 'arrange-shape',
    type: 'shape',
    shape: 'rect',
    x: 0.1,
    y: 0.2,
    width: 0.3,
    height: 0.25,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    fill: '#123456',
    stroke: '#000000',
    strokeWidth: 2,
  };

  function Harness() {
    const element = useEditorStore((state) => state.elements[0]);
    const onUpdate = useEditorStore((state) => state.updateElement);
    return (
      <TooltipProvider>
        <ElementArrangeTab element={element} onUpdate={onUpdate} />
      </TooltipProvider>
    );
  }

  beforeEach(() => {
    useEditorStore.getState().reset();
    useEditorStore.setState({ ...actions, elements: [shape], history: [], historyIndex: -1 });
    useEditorStore.getState().pushHistory();
  });

  afterEach(() => vi.restoreAllMocks());

  it.each(['X', 'Y'] as const)(
    'Escape restores only the owned live %s preview without history',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      const axis = label === 'X' ? 'x' : 'y';
      const other = label === 'X' ? 'y' : 'x';
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      fireEvent.change(input, { target: { value: '60' } });
      expect(useEditorStore.getState().elements[0][axis]).toBe(0.6);
      act(() => useEditorStore.getState().updateElement(shape.id, { [other]: 0.75, opacity: 0.4 }));
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(useEditorStore.getState().elements[0]).toMatchObject({
        [axis]: shape[axis],
        [other]: 0.75,
        opacity: 0.4,
      });
      expect(history).not.toHaveBeenCalled();
      expect(input).not.toHaveFocus();
    },
  );

  it.each(['X', 'Y'] as const)(
    'commits a live %s edit once and skips returning-to-start history',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      const axis = label === 'X' ? 'x' : 'y';
      act(() => input.focus());
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      fireEvent.change(input, { target: { value: '60' } });
      fireEvent.change(input, { target: { value: String(shape[axis] * 100) } });
      act(() => input.blur());
      expect(history).not.toHaveBeenCalled();
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '60' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      act(() => input.blur());
      expect(history).toHaveBeenCalledTimes(1);
      act(() => useEditorStore.getState().undo());
      expect(useEditorStore.getState().elements[0][axis]).toBe(shape[axis]);
    },
  );

  it.each(['X', 'Y'] as const)(
    'preserves external %s updates and rejects stale reset-document drafts',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      const axis = label === 'X' ? 'x' : 'y';
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '60' } });
      act(() => useEditorStore.getState().updateElement(shape.id, { [axis]: 0.8 }));
      fireEvent.change(input, { target: { value: '70' } });
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(useEditorStore.getState().elements[0][axis]).toBe(0.8);
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '60' } });
      act(() => {
        useEditorStore.getState().reset();
        useEditorStore.setState({
          elements: [{ ...shape, [axis]: 0.6 }],
          history: [],
          historyIndex: -1,
        });
        useEditorStore.getState().pushHistory();
      });
      const before = useEditorStore.getState();
      fireEvent.change(input, { target: { value: '90' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(useEditorStore.getState().elements).toBe(before.elements);
      expect(useEditorStore.getState().history).toBe(before.history);
    },
  );

  it('commits the owned coordinate preview on unmount, not into a replacement document', () => {
    const view = render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'X' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    view.unmount();
    expect(useEditorStore.getState().history).toHaveLength(2);
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().elements[0].x).toBe(shape.x);
  });

  it.each(['W', 'H'] as const)(
    'Escape discards a below-minimum %s draft before native blur',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      expect(input).toHaveFocus();
      const onUpdate = vi.spyOn(useEditorStore.getState(), 'updateElement');
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');

      fireEvent.change(input, { target: { value: '1' } });
      expect(input).toHaveValue(1);
      expect(onUpdate).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Escape' });

      expect(input).not.toHaveFocus();
      expect(input).toHaveValue(label === 'W' ? 30 : 25);
      expect(useEditorStore.getState().elements[0]).toEqual(shape);
      expect(onUpdate).not.toHaveBeenCalled();
      expect(history).not.toHaveBeenCalled();
      expect(useEditorStore.getState().history).toHaveLength(1);
    },
  );

  it.each(['W', 'H'] as const)(
    'Escape restores the starting %s field and its decorations without history',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      const axis = label === 'W' ? 'width' : 'height';

      fireEvent.change(input, { target: { value: '45' } });
      expect(input).toHaveFocus();
      expect(useEditorStore.getState().elements[0][axis]).toBe(0.45);
      expect(history).not.toHaveBeenCalled();
      fireEvent.change(input, { target: { value: '1' } });
      fireEvent.keyDown(input, { key: 'Escape' });

      expect(input).not.toHaveFocus();
      expect(input).toHaveValue(label === 'W' ? 30 : 25);
      expect(useEditorStore.getState().elements[0]).toEqual(shape);
      expect(history).not.toHaveBeenCalled();
      expect(useEditorStore.getState().history).toHaveLength(1);

      // The cancellation guard must be consumed by blur, not leak into the next edit.
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '2' } });
      act(() => input.blur());
      expect(input).toHaveValue(5);
      expect(useEditorStore.getState().elements[0][axis]).toBe(0.05);
      expect(history).toHaveBeenCalledTimes(1);
      expect(useEditorStore.getState().history).toHaveLength(2);
    },
  );

  it.each(['W', 'H'] as const)(
    'Enter then native blur commits a below-minimum %s draft only once',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      fireEvent.change(input, { target: { value: '2' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      act(() => input.blur());

      expect(input).toHaveValue(5);
      expect(useEditorStore.getState().elements[0][label === 'W' ? 'width' : 'height']).toBe(0.05);
      expect(history).toHaveBeenCalledTimes(1);
      expect(useEditorStore.getState().history).toHaveLength(2);
    },
  );

  it.each(['W', 'H'] as const)(
    'an empty %s draft restores the live value on blur without history',
    (label) => {
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
      fireEvent.change(input, { target: { value: '' } });
      expect(input).toHaveValue(null);
      act(() => input.blur());

      expect(input).toHaveValue(label === 'W' ? 30 : 25);
      expect(useEditorStore.getState().elements[0]).toEqual(shape);
      expect(history).not.toHaveBeenCalled();
    },
  );

  it.each(['W', 'H'] as const)(
    'Escape preserves unrelated drawing and its history for %s',
    (label) => {
      useEditorStore.setState({
        elements: [
          { ...shape, radius: 12, shadowBlur: 8 },
          { ...shape, id: 'other' },
        ],
      });
      render(<Harness />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '60' } });
      const axis = label === 'W' ? 'width' : 'height';
      const otherAxis = label === 'W' ? 'height' : 'width';
      act(() => {
        useEditorStore
          .getState()
          .updateElement(shape.id, { x: 0.7, [otherAxis]: 0.4, opacity: 0.5 });
        useEditorStore.getState().updateElement('other', { rotation: 80 });
        useEditorStore.getState().pushHistory();
      });
      const history = useEditorStore.getState().history;
      const index = useEditorStore.getState().historyIndex;
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(useEditorStore.getState().elements[0]).toMatchObject({
        [axis]: shape[axis],
        [otherAxis]: 0.4,
        x: 0.7,
        opacity: 0.5,
        strokeWidth: 2,
        radius: 12,
        shadowBlur: 8,
      });
      expect(useEditorStore.getState().elements[1].rotation).toBe(80);
      expect(useEditorStore.getState().history).toBe(history);
      expect(useEditorStore.getState().historyIndex).toBe(index);
    },
  );

  it.each(['W', 'H'] as const)('does not overwrite externally owned %s or decorations', (label) => {
    useEditorStore.setState({ elements: [{ ...shape, radius: 12 }] });
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: label });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    const axis = label === 'W' ? 'width' : 'height';
    act(() => useEditorStore.getState().updateElement(shape.id, { [axis]: 0.8, radius: 99 }));
    fireEvent.change(input, { target: { value: '50' } });
    expect(useEditorStore.getState().elements[0][axis]).toBe(0.8);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useEditorStore.getState().elements[0]).toMatchObject({
      [axis]: 0.8,
      radius: 99,
      strokeWidth: 2,
    });
    expect(useEditorStore.getState().history).toHaveLength(1);
  });

  it.each(['Escape', 'Enter', 'blur'])('protects a new document with reused id on %s', (action) => {
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    act(() => {
      useEditorStore.getState().reset();
      useEditorStore.setState({
        elements: [{ ...shape, width: 0.6, radius: 44 }],
        history: [],
        historyIndex: -1,
      });
      useEditorStore.getState().pushHistory();
    });
    const elements = useEditorStore.getState().elements;
    const history = useEditorStore.getState().history;
    fireEvent.change(input, { target: { value: '80' } });
    if (action === 'blur') act(() => input.blur());
    else fireEvent.keyDown(input, { key: action });
    expect(useEditorStore.getState().elements).toBe(elements);
    expect(useEditorStore.getState().history).toBe(history);
  });

  it.each(['W', 'H'] as const)('captures latest %s at focus and commits once', (label) => {
    render(<Harness />);
    const axis = label === 'W' ? 'width' : 'height';
    act(() => useEditorStore.getState().updateElement(shape.id, { [axis]: 0.4, radius: 18 }));
    const input = screen.getByRole('spinbutton', { name: label });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useEditorStore.getState().elements[0]).toMatchObject({ [axis]: 0.4, radius: 18 });
    act(() => input.focus());
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.change(input, { target: { value: '80' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => input.blur());
    expect(history).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().history).toHaveLength(2);
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().elements[0][axis]).toBe(shape[axis]);
  });

  it.each(['W', 'H'] as const)('no history when %s returns to start', (label) => {
    useEditorStore.setState({ elements: [{ ...shape, radius: 12, shadowBlur: 8 }] });
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: label });
    act(() => input.focus());
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.change(input, { target: { value: label === 'W' ? '30' : '25' } });
    act(() => input.blur());
    expect(useEditorStore.getState().elements[0]).toEqual({ ...shape, radius: 12, shadowBlur: 8 });
    expect(history).not.toHaveBeenCalled();
  });

  it('preserves image source, mask and coordinates on Escape', () => {
    const image: ImageElement = {
      ...shape,
      type: 'image',
      imageSrc: 'cropped.png',
      originalImageSrc: 'original.png',
      maskShape: 'heart',
      cornerRadius: 10,
    };
    useEditorStore.setState({ elements: [image] });
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useEditorStore.getState().elements[0]).toEqual(image);
  });

  it('restores text sizing without overwriting external anchor or derived height', () => {
    const text: TextElement = {
      ...shape,
      type: 'text',
      text: 'نص',
      fontSize: 24,
      textSizing: 'auto',
      textResizeAnchor: 'bottom-right',
    };
    useEditorStore.setState({ elements: [text] });
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    act(() =>
      useEditorStore
        .getState()
        .updateElement(shape.id, { height: 0.6, textResizeAnchor: 'top-left' }),
    );
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useEditorStore.getState().elements[0]).toMatchObject({
      width: shape.width,
      height: 0.6,
      textSizing: 'auto',
      textResizeAnchor: 'top-left',
      fontSize: 24,
    });
  });
  it('Escape restores the original text anchor and sizing without history', () => {
    const text: TextElement = {
      ...shape,
      type: 'text',
      text: 'نص',
      fontSize: 24,
      textSizing: 'auto',
      textResizeAnchor: 'bottom-right',
    };
    useEditorStore.setState({ elements: [text] });
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useEditorStore.getState().elements[0]).toEqual(text);
    expect(useEditorStore.getState().history).toHaveLength(1);
  });

  it('text width returning to start restores sizing and anchor without history', () => {
    const text: TextElement = {
      ...shape,
      type: 'text',
      text: 'نص',
      fontSize: 24,
      textSizing: 'auto',
      textResizeAnchor: 'bottom-right',
    };
    useEditorStore.setState({ elements: [text] });
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.change(input, { target: { value: '30' } });
    act(() => input.blur());
    expect(useEditorStore.getState().elements[0]).toEqual(text);
    expect(history).not.toHaveBeenCalled();
  });

  it('commits a single history entry when unmounting mid-edit after a live width preview', () => {
    const { unmount } = render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    expect(useEditorStore.getState().elements[0].width).toBe(0.6);
    expect(useEditorStore.getState().history).toHaveLength(1);
    unmount();
    expect(useEditorStore.getState().history).toHaveLength(2);
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().elements[0].width).toBe(shape.width);
  });

  it('does not push history onto a new reset document when unmounting mid-edit', () => {
    const { unmount } = render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'W' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '60' } });
    act(() => {
      useEditorStore.getState().reset();
      useEditorStore.setState({
        elements: [{ ...shape, width: 0.7 }],
        history: [],
        historyIndex: -1,
      });
      useEditorStore.getState().pushHistory();
    });
    const historyAfterReset = useEditorStore.getState().history;
    unmount();
    expect(useEditorStore.getState().history).toBe(historyAfterReset);
  });
});

describe('Freeform inspector — physical locked numeric bounds', () => {
  function Harness({ paperW, paperH }: { paperW: number; paperH: number }) {
    const element = useEditorStore((state) => state.elements[0]);
    const slot: FreeformSlot = {
      id: element.id,
      x: element.x,
      y: element.y,
      w: element.width,
      h: element.height,
      lockAspect: true,
    };
    return (
      <TooltipProvider>
        <FreeformRightInspectorPanel
          slot={slot}
          multiSelectedCount={1}
          paperWidthMM={paperW}
          paperHeightMM={paperH}
          onUpdateSlot={(patch) => {
            const next: Partial<CanvasElement> = {};
            if (patch.w !== undefined) next.width = patch.w;
            if (patch.h !== undefined) next.height = patch.h;
            useEditorStore.getState().updateElement(element.id, next);
          }}
        />
      </TooltipProvider>
    );
  }
  const shape: ShapeElement = {
    id: 'numeric',
    type: 'shape',
    shape: 'rect',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.3,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
  };
  beforeEach(() => {
    useEditorStore.getState().reset();
    useEditorStore.setState({ elements: [shape] });
  });
  it.each([
    { label: 'العرض', x: 0.8, y: 0.1, w: 0.15, h: 0.3, paperW: 100, paperH: 150 },
    { label: 'الارتفاع', x: 0.1, y: 0.8, w: 0.3, h: 0.15, paperW: 150, paperH: 100 },
    { label: 'العرض', x: 0.1, y: 0.85, w: 0.3, h: 0.1, paperW: 100, paperH: 150 },
    { label: 'الارتفاع', x: 0.85, y: 0.1, w: 0.1, h: 0.3, paperW: 150, paperH: 100 },
  ])(
    'fits $label in mm without distortion at ($x, $y)',
    ({ label, x, y, w, h, paperW, paperH }) => {
      useEditorStore.setState({ elements: [{ ...shape, x, y, width: w, height: h }] });
      render(<Harness paperW={paperW} paperH={paperH} />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '999' } });
      const result = useEditorStore.getState().elements[0];
      expect((result.width * paperW) / (result.height * paperH)).toBeCloseTo(
        (w * paperW) / (h * paperH),
        12,
      );
      expect(result.width * paperW).toBeGreaterThanOrEqual(5 - 1e-12);
      expect(result.height * paperH).toBeGreaterThanOrEqual(5 - 1e-12);
      expect(result.x + result.width).toBeLessThanOrEqual(1 + 1e-12);
      expect(result.y + result.height).toBeLessThanOrEqual(1 + 1e-12);
      expect(result).toMatchObject({ x, y, rotation: 0 });
    },
  );
  it.each(['العرض', 'الارتفاع'])(
    'raises both physical minima with a shared scale for %s',
    (label) => {
      render(<Harness paperW={100} paperH={150} />);
      const input = screen.getByRole('spinbutton', { name: label });
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '1' } });
      const result = useEditorStore.getState().elements[0];
      expect(result.width * 100).toBeCloseTo(5, 12);
      expect(result.height * 150).toBeCloseTo(11.25, 12);
      expect(result.width / result.height).toBeCloseTo(shape.width / shape.height, 12);
    },
  );
  it.each(['العرض', 'الارتفاع'])('leaves impossible mm minima unchanged for %s', (label) => {
    useEditorStore.setState({ elements: [{ ...shape, x: 0.98, width: 0.02, height: 0.2 }] });
    render(<Harness paperW={100} paperH={150} />);
    const elements = useEditorStore.getState().elements;
    const history = useEditorStore.getState().history;
    const input = screen.getByRole('spinbutton', { name: label });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '999' } });
    expect(useEditorStore.getState().elements).toBe(elements);
    expect(useEditorStore.getState().history).toBe(history);
  });
});

describe('Curve and gradient slider commit contracts', () => {
  afterEach(() => vi.restoreAllMocks());

  it('untouched font-size focus/blur preserves an external update and Enter commits once', () => {
    const onCommit = vi.fn();
    const view = render(<FontSizeField value={24} onCommit={onCommit} />);
    const input = screen.getByRole('textbox', { name: 'حجم الخط' });
    act(() => input.focus());
    view.rerender(<FontSizeField value={48} onCommit={onCommit} />);
    act(() => input.blur());
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue('48');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '64' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(64);
  });

  it('records curve history only once on pointer release, including crossing straight', () => {
    const text: TextElement = {
      id: 'curve',
      type: 'text',
      text: 'Curve',
      fontSize: 24,
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.1,
      rotation: 0,
      opacity: 1,
      zIndex: 1,
      curve: 20,
    };
    useEditorStore.getState().reset();
    useEditorStore.setState({ elements: [text] });
    const onUpdate = vi.fn();
    const view = render(
      <TooltipProvider>
        <TextEffectsTab element={text} onUpdate={onUpdate} />
      </TooltipProvider>,
    );
    const history = vi.spyOn(useEditorStore.getState(), 'pushHistory');
    const thumb = screen.getByRole('slider', { name: 'الزاوية' });
    thumb.setPointerCapture = vi.fn();
    thumb.releasePointerCapture = vi.fn();
    thumb.hasPointerCapture = vi.fn().mockReturnValue(false);
    fireEvent.pointerDown(thumb, { button: 0, pointerId: 11 });
    view.rerender(
      <TooltipProvider>
        <TextEffectsTab element={{ ...text, curve: 0 }} onUpdate={onUpdate} />
      </TooltipProvider>,
    );
    expect(screen.getByRole('slider', { name: 'الزاوية' })).toBeInTheDocument();
    fireEvent.pointerUp(window, { pointerId: 11 });
    expect(history).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('slider', { name: 'الزاوية' })).not.toBeInTheDocument();
  });

  it('forwards the actual gradient numeric commit value rather than the old angle prop', () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <TooltipProvider>
        <GradientPicker
          fillType="linear"
          color="#000000"
          colorStops={[0, '#000000', 1, '#ffffff']}
          onChangeType={vi.fn()}
          onChangeSolidColor={vi.fn()}
          onChangeColorStops={vi.fn()}
          angle={-90}
          onChangeAngle={onChange}
          onCommitAngle={onCommit}
          showPresets={false}
        />
      </TooltipProvider>,
    );
    const input = screen.getByRole('textbox', { name: 'قيمة زاوية التدرج' });
    expect(input).toHaveValue('270');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: '45' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(45);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(45);
  });

  it('keeps arrow thickness and solid color controls consistent with the renderer', () => {
    const arrow: ShapeElement = {
      id: 'arrow',
      type: 'shape',
      shape: 'arrow',
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.1,
      rotation: 0,
      opacity: 1,
      zIndex: 1,
      fill: '#123456',
      stroke: '#000000',
      strokeWidth: 0,
    };
    const onUpdate = vi.fn();
    render(
      <TooltipProvider>
        <ShapeStyleProperties element={arrow} onUpdate={onUpdate} />
      </TooltipProvider>,
    );
    const thickness = screen.getByRole('slider', { name: 'سماكة الحد' });
    expect(thickness).toHaveAttribute('aria-valuemin', '1');
    expect(thickness).toHaveAttribute('aria-valuenow', '4');
    fireEvent.click(screen.getByRole('button', { name: 'لون أحمر' }));
    expect(onUpdate).toHaveBeenCalledWith('arrow', { fill: '#EF4444', stroke: '#EF4444' });
  });
});

describe('ShadowGlowSection default shadow activation', () => {
  it('initializes shadowColor and default shadowOpacity when adjusting blur on an element without shadow', () => {
    const onUpdate = vi.fn();
    const img: ImageElement = {
      id: 'img-shadow-1',
      type: 'image',
      imageSrc: 'photo.png',
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.3,
      opacity: 1,
      rotation: 0,
      zIndex: 1,
    };

    render(
      <TooltipProvider>
        <ShadowGlowSection element={img} onUpdate={onUpdate} />
      </TooltipProvider>,
    );

    const blurInput = screen.getByRole('textbox', { name: 'قيمة التمويه' });
    fireEvent.keyDown(blurInput, { key: 'ArrowUp' });
    expect(onUpdate).toHaveBeenCalledWith(
      'img-shadow-1',
      expect.objectContaining({
        shadowColor: '#000000',
        shadowOpacity: 0.5,
        shadowBlur: 1,
      }),
    );

    onUpdate.mockClear();
    const opacityInput = screen.getByRole('textbox', { name: 'قيمة شدة الظل' });
    fireEvent.keyDown(opacityInput, { key: 'ArrowUp' });
    expect(onUpdate).toHaveBeenCalledWith(
      'img-shadow-1',
      expect.objectContaining({
        shadowColor: '#000000',
        shadowOpacity: 0.01,
        shadowBlur: 10,
      }),
    );
  });

  it('respects explicit shadowOpacity=0 when adjusting blur', () => {
    const onUpdate = vi.fn();
    const img: ImageElement = {
      id: 'img-shadow-2',
      type: 'image',
      imageSrc: 'photo.png',
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.3,
      opacity: 1,
      rotation: 0,
      zIndex: 1,
      shadowColor: '#112233',
      shadowOpacity: 0,
    };

    render(
      <TooltipProvider>
        <ShadowGlowSection element={img} onUpdate={onUpdate} />
      </TooltipProvider>,
    );

    const blurInput = screen.getByRole('textbox', { name: 'قيمة التمويه' });
    fireEvent.keyDown(blurInput, { key: 'ArrowUp' });
    expect(onUpdate).toHaveBeenCalledWith('img-shadow-2', {
      shadowColor: '#112233',
      shadowBlur: 1,
    });
  });
});

describe('ImageStyleProperties — contextual sticker priority and AI auto-collapse (FF-05)', () => {
  const sampleTemplate = ALL_STICKER_TEMPLATES[0];
  const makePhoto = (patch: Partial<ImageElement> = {}): ImageElement => ({
    id: 'ff05-img',
    type: 'image',
    imageSrc: 'photo.png',
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.3,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    ...patch,
  });

  const makeSticker = (withExplicitSvg: boolean): ImageElement =>
    makePhoto({
      id: 'ff05-sticker',
      imageSrc: 'sticker.png',
      stickerSource: {
        templateId: sampleTemplate.id,
        params: {
          fields: Object.fromEntries(sampleTemplate.fields.map((f) => [f.id, f.defaultValue])),
          primaryColor: sampleTemplate.defaultColors.primary,
          secondaryColor: sampleTemplate.defaultColors.secondary,
          backgroundColor: sampleTemplate.defaultColors.background,
          isTransparent: false,
        },
        ...(withExplicitSvg
          ? { svg: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>' }
          : {}),
      },
    });

  beforeEach(() => {
    useEditorStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders استوديو الملصقات above collapsed AI tools for stickers and keeps AI expanded for regular photos', () => {
    const sticker = makeSticker(true);
    const photo = makePhoto();
    useEditorStore.setState({ elements: [sticker, photo] });

    const { rerender } = render(
      <div dir="rtl">
        <TooltipProvider>
          <ImageStyleProperties element={sticker} onUpdate={vi.fn()} />
        </TooltipProvider>
      </div>,
    );

    const stickerHeading = screen.getByText('استوديو الملصقات');
    const aiToggle = screen.getByRole('button', { name: 'أدوات الذكاء الاصطناعي' });
    expect(
      stickerHeading.compareDocumentPosition(aiToggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(aiToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /ترميم الوجه/ })).not.toBeInTheDocument();

    // يمكن للمستخدم توسيع قسم الـ AI يدوياً إذا أراد
    fireEvent.click(aiToggle);
    expect(aiToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /ترميم الوجه/ })).toBeInTheDocument();

    // عند الانتقال إلى صورة عادية: تختفي بطاقة الملصق ويكون قسم الـ AI مفتوحاً افتراضياً
    rerender(
      <div dir="rtl">
        <TooltipProvider>
          <ImageStyleProperties element={photo} onUpdate={vi.fn()} />
        </TooltipProvider>
      </div>,
    );
    expect(screen.queryByText('استوديو الملصقات')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'أدوات الذكاء الاصطناعي' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('button', { name: /ترميم الوجه/ })).toBeInTheDocument();

    // وعند العودة من صورة عادية إلى ملصق يُعاد طيّ أدوات الـ AI تلقائياً
    rerender(
      <div dir="rtl">
        <TooltipProvider>
          <ImageStyleProperties element={sticker} onUpdate={vi.fn()} />
        </TooltipProvider>
      </div>,
    );
    expect(screen.getByRole('button', { name: 'أدوات الذكاء الاصطناعي' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('dispatches sticker re-edit and copies SVG for both explicit SVG and template-rebuilt VDP stickers', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const explicitSticker = makeSticker(true);
    const vdpSticker = makeSticker(false);
    useEditorStore.setState({ elements: [explicitSticker] });

    const listener = vi.fn();
    window.addEventListener(REEDIT_STICKER_EVENT, listener);
    try {
      const { rerender } = render(
        <div dir="rtl">
          <TooltipProvider>
            <ImageStyleProperties element={explicitSticker} onUpdate={vi.fn()} />
          </TooltipProvider>
        </div>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'تعديل الملصق' }));
      expect(listener).toHaveBeenCalledTimes(1);
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
        elementId: explicitSticker.id,
      });

      fireEvent.click(screen.getByRole('button', { name: 'نسخ SVG' }));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(explicitSticker.stickerSource!.svg),
      );

      // ملصق VDP بدون حقل svg مخزَّن يعيد توليد الـ SVG من القالب
      writeText.mockClear();
      useEditorStore.setState({ elements: [vdpSticker] });
      rerender(
        <div dir="rtl">
          <TooltipProvider>
            <ImageStyleProperties element={vdpSticker} onUpdate={vi.fn()} />
          </TooltipProvider>
        </div>,
      );

      const copyBtn = screen.getByRole('button', { name: 'نسخ SVG' });
      expect(copyBtn).toBeEnabled();
      fireEvent.click(copyBtn);
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain('<svg');
    } finally {
      window.removeEventListener(REEDIT_STICKER_EVENT, listener);
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true,
      });
    }
  });
});
