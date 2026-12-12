/** Widgets Control básicos de Godot 4 para el editor web. */
import { Control } from './control.js';
import { ClassDB } from '../core/class_db.js';
import { Color, Vector2 } from '../core/variant.js';

class Widget extends Control {
  constructor() { super(); this.text = ''; this.disabled = false; }
  __dom_tag() { return 'div'; }
  __dom_content() { return this.text || ''; }
}

export class Label extends Widget {
  constructor() { super(); this.text = ''; this.horizontal_alignment = 0; this.vertical_alignment = 0; }
  __dom_content() { return this.text; }
}
export class Button extends Widget {
  constructor() { super(); this.text = ''; this.toggle_mode = false; this.button_pressed = false; this.disabled = false; }
  __dom_content() { return this.text; }
}
export class Panel extends Widget { constructor() { super(); this.modulate = new Color(0.15, 0.17, 0.22, 1); } }
export class ColorRect extends Widget {
  constructor() { super(); this.color = new Color(1, 1, 1, 1); }
}
export class ProgressBar extends Widget {
  constructor() { super(); this.value = 0; this.min_value = 0; this.max_value = 100; this.show_percentage = true; }
}
export class Range extends Widget {
  constructor() { super(); this.value = 0; this.min_value = 0; this.max_value = 100; this.step = 1; }
}
export class HSlider extends Range {}
export class VSlider extends Range {}
export class CheckBox extends Button { constructor() { super(); this.button_pressed = false; } }
export class LineEdit extends Widget { constructor() { super(); this.text = ''; this.placeholder_text = ''; } }
export class TextEdit extends Widget { constructor() { super(); this.text = ''; } }

const register = (cls, name, base = 'Control', props = []) => ClassDB.register_class(cls, {
  name, base, category: 'Control', icon: name === 'Label' ? 'label' : 'control',
  properties: [{ name: 'text', type: 'String', default: '' }, ...props],
});
register(Label, 'Label');
register(Button, 'Button', 'Control', [{ name: 'disabled', type: 'bool', default: false }, { name: 'toggle_mode', type: 'bool', default: false }, { name: 'button_pressed', type: 'bool', default: false }]);
register(Panel, 'Panel');
register(ColorRect, 'ColorRect', 'Control', [{ name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) }]);
register(ProgressBar, 'ProgressBar', 'Range', [{ name: 'value', type: 'float', default: 0 }, { name: 'min_value', type: 'float', default: 0 }, { name: 'max_value', type: 'float', default: 100 }, { name: 'show_percentage', type: 'bool', default: true }]);
register(Range, 'Range', 'Control', [{ name: 'value', type: 'float', default: 0 }, { name: 'min_value', type: 'float', default: 0 }, { name: 'max_value', type: 'float', default: 100 }, { name: 'step', type: 'float', default: 1 }]);
register(HSlider, 'HSlider', 'Range');
register(VSlider, 'VSlider', 'Range');
register(CheckBox, 'CheckBox', 'Button');
register(LineEdit, 'LineEdit', 'Control', [{ name: 'placeholder_text', type: 'String', default: '' }]);
register(TextEdit, 'TextEdit', 'Control');

globalThis.Label = Label;
globalThis.Button = Button;
globalThis.Panel = Panel;
globalThis.ColorRect = ColorRect;
globalThis.ProgressBar = ProgressBar;
globalThis.HSlider = HSlider;
