/**
 * input.js — InputEvent, InputMap e Input (teclado, ratón, táctil, acciones).
 * Traduce eventos DOM a la API de Godot 4.
 */
import { Object } from './object.js';
import { ClassDB } from './class_db.js';
import { Vector2, Vector3, Variant } from './variant.js';

export const MOUSE_BUTTON_LEFT = 1;
export const MOUSE_BUTTON_RIGHT = 2;
export const MOUSE_BUTTON_MIDDLE = 3;
export const MOUSE_BUTTON_WHEEL_UP = 4;
export const MOUSE_BUTTON_WHEEL_DOWN = 5;
export const MOUSE_BUTTON_WHEEL_LEFT = 6;
export const MOUSE_BUTTON_WHEEL_RIGHT = 7;
export const MOUSE_BUTTON_XBUTTON1 = 8;
export const MOUSE_BUTTON_XBUTTON2 = 9;

export const KEY_ESCAPE = 4194305;
export const KEY_TAB = 4194306;
export const KEY_BACKSPACE = 4194308;
export const KEY_ENTER = 4194309;
export const KEY_INSERT = 4194311;
export const KEY_DELETE = 4194312;
export const KEY_PAUSE = 4194313;
export const KEY_PRINT = 4194314;
export const KEY_SYSREQ = 4194315;
export const KEY_CLEAR = 4194316;
export const KEY_HOME = 4194317;
export const KEY_END = 4194318;
export const KEY_LEFT = 4194319;
export const KEY_UP = 4194320;
export const KEY_RIGHT = 4194321;
export const KEY_DOWN = 4194322;
export const KEY_PAGEUP = 4194323;
export const KEY_PAGEDOWN = 4194324;
export const KEY_SHIFT = 4194325;
export const KEY_CTRL = 4194326;
export const KEY_META = 4194327;
export const KEY_ALT = 4194328;
export const KEY_CAPSLOCK = 4194329;
export const KEY_NUMLOCK = 4194330;
export const KEY_SCROLLLOCK = 4194331;
export const KEY_F1 = 4194332;
export const KEY_F2 = 4194333;
export const KEY_F3 = 4194334;
export const KEY_F4 = 4194335;
export const KEY_F5 = 4194336;
export const KEY_F6 = 4194337;
export const KEY_F7 = 4194338;
export const KEY_F8 = 4194339;
export const KEY_F9 = 4194340;
export const KEY_F10 = 4194341;
export const KEY_F11 = 4194342;
export const KEY_F12 = 4194343;

export const KEY_SPACE = 32;
export const KEY_EXCLAM = 33;
export const KEY_QUOTEDBL = 34;
export const KEY_NUMBERSIGN = 35;
export const KEY_DOLLAR = 36;
export const KEY_PERCENT = 37;
export const KEY_AMPERSAND = 38;
export const KEY_APOSTROPHE = 39;
export const KEY_PARENLEFT = 40;
export const KEY_PARENRIGHT = 41;
export const KEY_ASTERISK = 42;
export const KEY_PLUS = 43;
export const KEY_COMMA = 44;
export const KEY_MINUS = 45;
export const KEY_PERIOD = 46;
export const KEY_SLASH = 47;
export const KEY_0 = 48;
export const KEY_1 = 49;
export const KEY_2 = 50;
export const KEY_3 = 51;
export const KEY_4 = 52;
export const KEY_5 = 53;
export const KEY_6 = 54;
export const KEY_7 = 55;
export const KEY_8 = 56;
export const KEY_9 = 57;
export const KEY_COLON = 58;
export const KEY_SEMICOLON = 59;
export const KEY_LESS = 60;
export const KEY_EQUAL = 61;
export const KEY_GREATER = 62;
export const KEY_QUESTION = 63;
export const KEY_AT = 64;
export const KEY_A = 65, KEY_B = 66, KEY_C = 67, KEY_D = 68, KEY_E = 69, KEY_F = 70, KEY_G = 71, KEY_H = 72;
export const KEY_I = 73, KEY_J = 74, KEY_K = 75, KEY_L = 76, KEY_M = 77, KEY_N = 78, KEY_O = 79, KEY_P = 80;
export const KEY_Q = 81, KEY_R = 82, KEY_S = 83, KEY_T = 84, KEY_U = 85, KEY_V = 86, KEY_W = 87, KEY_X = 88;
export const KEY_Y = 89, KEY_Z = 90;
export const KEY_BRACKETLEFT = 91;
export const KEY_BACKSLASH = 92;
export const KEY_BRACKETRIGHT = 93;
export const KEY_ASCIICIRCUM = 94;
export const KEY_UNDERSCORE = 95;
export const KEY_QUOTELEFT = 96;
export const KEY_BRACELEFT = 123;
export const KEY_BAR = 124;
export const KEY_BRACERIGHT = 125;
export const KEY_ASCIITILDE = 126;

const CODE_MAP = {
  Escape: KEY_ESCAPE, Tab: KEY_TAB, Backspace: KEY_BACKSPACE, Enter: KEY_ENTER, NumpadEnter: KEY_ENTER,
  Insert: KEY_INSERT, Delete: KEY_DELETE, Pause: KEY_PAUSE, PrintScreen: KEY_PRINT, Clear: KEY_CLEAR,
  Home: KEY_HOME, End: KEY_END, ArrowLeft: KEY_LEFT, ArrowUp: KEY_UP, ArrowRight: KEY_RIGHT, ArrowDown: KEY_DOWN,
  PageUp: KEY_PAGEUP, PageDown: KEY_PAGEDOWN, ShiftLeft: KEY_SHIFT, ShiftRight: KEY_SHIFT,
  ControlLeft: KEY_CTRL, ControlRight: KEY_CTRL, MetaLeft: KEY_META, MetaRight: KEY_META,
  AltLeft: KEY_ALT, AltRight: KEY_ALT, CapsLock: KEY_CAPSLOCK, NumLock: KEY_NUMLOCK, ScrollLock: KEY_SCROLLLOCK,
  Space: KEY_SPACE, Semicolon: KEY_SEMICOLON, Equal: KEY_EQUAL, Comma: KEY_COMMA, Minus: KEY_MINUS,
  Period: KEY_PERIOD, Slash: KEY_SLASH, Backquote: KEY_QUOTELEFT, BracketLeft: KEY_BRACKETLEFT,
  Backslash: KEY_BACKSLASH, BracketRight: KEY_BRACKETRIGHT, Quote: KEY_APOSTROPHE,
  F1: KEY_F1, F2: KEY_F2, F3: KEY_F3, F4: KEY_F4, F5: KEY_F5, F6: KEY_F6, F7: KEY_F7, F8: KEY_F8,
  F9: KEY_F9, F10: KEY_F10, F11: KEY_F11, F12: KEY_F12,
};
for (let i = 0; i < 26; i++) CODE_MAP['Key' + String.fromCharCode(65 + i)] = 65 + i;
for (let i = 0; i <= 9; i++) CODE_MAP['Digit' + i] = 48 + i;

export function keycode_from_dom(ev) {
  if (CODE_MAP[ev.code]) return CODE_MAP[ev.code];
  const c = ev.key?.length === 1 ? ev.key.toUpperCase().charCodeAt(0) : 0;
  return c || 0;
}

// ═══════════════════════════════════════════════════════════
// EVENTOS
// ═══════════════════════════════════════════════════════════
export class InputEvent extends Object {
  constructor() {
    super();
    this.device = -1;
    this.__pressed = false;
    this.__action_match = false;
    this.__processed = false;
  }
  as_text() { return ''; }
  is_action(action) { return this.__action === String(action); }
  is_pressed() { return this.__pressed; }
  is_released() { return !this.__pressed; }
  is_echo() { return false; }
  is_match(event) { return false; }
  is_action_pressed(action, allow_echo = false, exact_match = false) { return this.is_action(action) && this.__pressed; }
  is_action_released(action) { return this.is_action(action) && !this.__pressed; }
  is_action_type() { return false; }
  is_canceled() { return false; }
  is_accumulated() { return false; }
  is_factor_relative() { return false; }
  is_command_or_control_pressed() { return false; }
  get_action_strength(action) { return this.is_action(action) ? (this.__pressed ? 1 : 0) : 0; }
  accumulate(with_event) { return false; }
  xformed_by(xform, local_ofs = new Vector2()) { return this; }
}
ClassDB.register_class(InputEvent, { name: 'InputEvent', base: 'Object', category: 'Entrada', icon: 'event', properties: [], brief: 'Evento de entrada base.' });

export class InputEventFromWindow extends InputEvent {
  constructor() { super(); this.window_id = 0; }
}
ClassDB.register_class(InputEventFromWindow, { name: 'InputEventFromWindow', base: 'InputEvent', category: 'Entrada', icon: 'event', abstract: true, properties: [{ name: 'window_id', type: 'int', default: 0 }] });

export class InputEventWithModifiers extends InputEventFromWindow {
  constructor() {
    super();
    this.alt_pressed = false;
    this.shift_pressed = false;
    this.ctrl_pressed = false;
    this.meta_pressed = false;
    this.command_or_control_autoremap = false;
  }
  get_modifiers_mask() {
    let m = 0;
    if (this.shift_pressed) m |= 1;
    if (this.alt_pressed) m |= 2;
    if (this.meta_pressed) m |= 4;
    if (this.ctrl_pressed) m |= 8;
    return m;
  }
  is_command_or_control_pressed() { return this.ctrl_pressed || this.meta_pressed; }
}
ClassDB.register_class(InputEventWithModifiers, {
  name: 'InputEventWithModifiers', base: 'InputEventFromWindow', category: 'Entrada', icon: 'event', abstract: true,
  properties: [
    { name: 'alt_pressed', type: 'bool', default: false },
    { name: 'shift_pressed', type: 'bool', default: false },
    { name: 'ctrl_pressed', type: 'bool', default: false },
    { name: 'meta_pressed', type: 'bool', default: false },
    { name: 'command_or_control_autoremap', type: 'bool', default: false },
  ],
});

export class InputEventKey extends InputEventWithModifiers {
  constructor() {
    super();
    this.pressed = false;
    this.keycode = 0;
    this.physical_keycode = 0;
    this.key_label = 0;
    this.unicode = 0;
    this.location = 0;
    this.echo = false;
  }
  get __pressed() { return this.pressed; } set __pressed(v) { this.pressed = v; }
  as_text() { return String.fromCharCode(this.unicode || this.keycode); }
  get_keycode_with_modifiers() { return this.keycode; }
  get_physical_keycode_with_modifiers() { return this.physical_keycode; }
  get_key_label_with_modifiers() { return this.key_label; }
  is_match(event) { return event instanceof InputEventKey && (event.keycode === this.keycode || event.physical_keycode === this.physical_keycode); }
}
ClassDB.register_class(InputEventKey, {
  name: 'InputEventKey', base: 'InputEventWithModifiers', category: 'Entrada', icon: 'key',
  properties: [
    { name: 'pressed', type: 'bool', default: false },
    { name: 'keycode', type: 'int', default: 0 },
    { name: 'physical_keycode', type: 'int', default: 0 },
    { name: 'key_label', type: 'int', default: 0 },
    { name: 'unicode', type: 'int', default: 0 },
    { name: 'location', type: 'int', default: 0 },
    { name: 'echo', type: 'bool', default: false },
  ],
});

export class InputEventMouse extends InputEventWithModifiers {
  constructor() {
    super();
    this.position = new Vector2();
    this.global_position = new Vector2();
    this.button_mask = 0;
  }
}
ClassDB.register_class(InputEventMouse, {
  name: 'InputEventMouse', base: 'InputEventWithModifiers', category: 'Entrada', icon: 'mouse', abstract: true,
  properties: [
    { name: 'position', type: 'Vector2', default: () => new Vector2() },
    { name: 'global_position', type: 'Vector2', default: () => new Vector2() },
    { name: 'button_mask', type: 'int', default: 0 },
  ],
});

export class InputEventMouseButton extends InputEventMouse {
  constructor() {
    super();
    this.factor = 1;
    this.button_index = 0;
    this.pressed = false;
    this.canceled = false;
    this.double_click = false;
  }
  get __pressed() { return this.pressed; } set __pressed(v) { this.pressed = v; }
  as_text() { return `Botón ${this.button_index}${this.pressed ? ' presionado' : ' liberado'}`; }
  is_match(event) { return event instanceof InputEventMouseButton && event.button_index === this.button_index; }
}
ClassDB.register_class(InputEventMouseButton, {
  name: 'InputEventMouseButton', base: 'InputEventMouse', category: 'Entrada', icon: 'mouse',
  properties: [
    { name: 'factor', type: 'float', default: 1 },
    { name: 'button_index', type: 'int', default: 0 },
    { name: 'pressed', type: 'bool', default: false },
    { name: 'canceled', type: 'bool', default: false },
    { name: 'double_click', type: 'bool', default: false },
  ],
});

export class InputEventMouseMotion extends InputEventMouse {
  constructor() {
    super();
    this.relative = new Vector2();
    this.screen_relative = new Vector2();
    this.velocity = new Vector2();
    this.screen_velocity = new Vector2();
    this.pressure = 0;
    this.tilt = new Vector2();
    this.pen_inverted = false;
  }
  as_text() { return `Movimiento ${this.relative.to_string()}`; }
}
ClassDB.register_class(InputEventMouseMotion, {
  name: 'InputEventMouseMotion', base: 'InputEventMouse', category: 'Entrada', icon: 'mouse',
  properties: [
    { name: 'relative', type: 'Vector2', default: () => new Vector2() },
    { name: 'screen_relative', type: 'Vector2', default: () => new Vector2() },
    { name: 'velocity', type: 'Vector2', default: () => new Vector2() },
    { name: 'screen_velocity', type: 'Vector2', default: () => new Vector2() },
    { name: 'pressure', type: 'float', default: 0 },
    { name: 'tilt', type: 'Vector2', default: () => new Vector2() },
    { name: 'pen_inverted', type: 'bool', default: false },
  ],
});

export class InputEventAction extends InputEvent {
  constructor() {
    super();
    this.action = '';
    this.pressed = false;
    this.strength = 1;
    this.event_index = -1;
  }
  is_action_type() { return true; }
}
ClassDB.register_class(InputEventAction, {
  name: 'InputEventAction', base: 'InputEvent', category: 'Entrada', icon: 'event',
  properties: [
    { name: 'action', type: 'StringName', default: '' },
    { name: 'pressed', type: 'bool', default: false },
    { name: 'strength', type: 'float', default: 1 },
  ],
});

export class InputEventJoypadButton extends InputEvent {
  constructor() {
    super();
    this.button_index = 0;
    this.pressed = false;
    this.strength = 0;
  }
}
ClassDB.register_class(InputEventJoypadButton, {
  name: 'InputEventJoypadButton', base: 'InputEvent', category: 'Entrada', icon: 'gamepad',
  properties: [{ name: 'button_index', type: 'int', default: 0 }, { name: 'pressed', type: 'bool', default: false }, { name: 'strength', type: 'float', default: 0 }],
});

export class InputEventJoypadMotion extends InputEvent {
  constructor() {
    super();
    this.axis = 0;
    this.axis_value = 0;
  }
}
ClassDB.register_class(InputEventJoypadMotion, {
  name: 'InputEventJoypadMotion', base: 'InputEvent', category: 'Entrada', icon: 'gamepad',
  properties: [{ name: 'axis', type: 'int', default: 0 }, { name: 'axis_value', type: 'float', default: 0 }],
});

export class InputEventScreenTouch extends InputEvent {
  constructor() {
    super();
    this.index = 0;
    this.position = new Vector2();
    this.pressed = false;
    this.canceled = false;
    this.double_tap = false;
  }
}
ClassDB.register_class(InputEventScreenTouch, {
  name: 'InputEventScreenTouch', base: 'InputEvent', category: 'Entrada', icon: 'touch',
  properties: [{ name: 'index', type: 'int', default: 0 }, { name: 'position', type: 'Vector2', default: () => new Vector2() }, { name: 'pressed', type: 'bool', default: false }],
});

export class InputEventScreenDrag extends InputEvent {
  constructor() {
    super();
    this.index = 0;
    this.position = new Vector2();
    this.relative = new Vector2();
    this.velocity = new Vector2();
  }
}
ClassDB.register_class(InputEventScreenDrag, {
  name: 'InputEventScreenDrag', base: 'InputEvent', category: 'Entrada', icon: 'touch',
  properties: [{ name: 'index', type: 'int', default: 0 }, { name: 'position', type: 'Vector2', default: () => new Vector2() }, { name: 'relative', type: 'Vector2', default: () => new Vector2() }, { name: 'velocity', type: 'Vector2', default: () => new Vector2() }],
});

// ═══════════════════════════════════════════════════════════
// INPUTMAP
// ═══════════════════════════════════════════════════════════
export class InputMap extends Object {
  constructor() {
    super();
    this.__actions = new Map();
    this.__deadzones = new Map();
  }
  has_action(action) { return this.__actions.has(String(action)); }
  get_actions() { return Array.from(this.__actions.keys()); }
  add_action(action, deadzone = 0.2) {
    action = String(action);
    if (this.__actions.has(action)) return;
    this.__actions.set(action, []);
    this.__deadzones.set(action, deadzone);
    this.emit_signal('action_added', action);
  }
  erase_action(action) {
    action = String(action);
    this.__actions.delete(action);
    this.emit_signal('action_erased', action);
  }
  action_add_event(action, event) {
    action = String(action);
    if (!this.__actions.has(action)) this.add_action(action);
    if (!this.action_has_event(action, event)) {
      this.__actions.get(action).push(event);
      this.emit_signal('action_changed', action);
    }
  }
  action_has_event(action, event) {
    const list = this.__actions.get(String(action)) || [];
    return list.some(e => e.is_match(event));
  }
  action_erase_event(action, event) {
    const list = this.__actions.get(String(action));
    if (!list) return;
    const i = list.findIndex(e => e.is_match(event));
    if (i >= 0) { list.splice(i, 1); this.emit_signal('action_changed', String(action)); }
  }
  action_erase_events(action) { this.__actions.set(String(action), []); this.emit_signal('action_changed', String(action)); }
  action_get_events(action) { return (this.__actions.get(String(action)) || []).slice(); }
  action_set_deadzone(action, deadzone) { this.__deadzones.set(String(action), deadzone); }
  action_get_deadzone(action) { return this.__deadzones.get(String(action)) ?? 0.2; }
  event_is_action(event, action) { return this.action_get_events(action).some(e => e.is_match(event)); }
  load_from_project_settings() {}
  get_actions_with_events() { return this.get_actions().filter(a => this.action_get_events(a).length > 0); }
  is_action_valid(action) { return this.has_action(action); }
}
ClassDB.register_class(InputMap, {
  name: 'InputMap', base: 'Object', category: 'Entrada', icon: 'inputmap', properties: [],
  signals: ['action_added', 'action_erased', 'action_changed'],
});

// ═══════════════════════════════════════════════════════════
// INPUT (singleton)
// ═══════════════════════════════════════════════════════════
class InputSingleton extends Object {
  constructor() {
    super();
    this.__keys = new Set();
    this.__just_pressed = new Set();
    this.__just_released = new Set();
    this.__mouse_buttons = new Set();
    this.__mouse_just_pressed = new Set();
    this.__mouse_just_released = new Set();
    this.__mouse_position = new Vector2();
    this.__mouse_global_position = new Vector2();
    this.__last_mouse_velocity = new Vector2();
    this.__action_strengths = new Map();
    this.__mouse_mode = 0;
    this.__use_accumulated_input = true;
    this.__buffered = [];
    this.__event_queue = [];
    this.input_map = new InputMap();
    this.__wheel = 0;
    this.__gamepads = [];
  }

  // Consultas
  is_action_pressed(action, exact_match = false) { return (this.__action_strengths.get(String(action)) || 0) > 0; }
  is_action_just_pressed(action, exact_match = false) {
    return (this.__just_pressed_actions?.get(String(action)) || false);
  }
  is_action_just_released(action, exact_match = false) {
    return (this.__just_released_actions?.get(String(action)) || false);
  }
  is_action_just_pressed_by_event(action, event) { return this.is_action_just_pressed(action); }
  is_action_just_released_by_event(action, event) { return this.is_action_just_released(action); }
  get_action_strength(action, exact_match = false) { return this.__action_strengths.get(String(action)) || 0; }
  get_action_raw_strength(action, exact_match = false) { return this.__action_strengths.get(String(action)) || 0; }
  is_key_pressed(keycode) { return this.__keys.has(keycode); }
  is_physical_key_pressed(keycode) { return this.__keys.has(keycode); }
  is_mouse_button_pressed(button) { return this.__mouse_buttons.has(button); }
  get_axis(negative_action, positive_action) { return this.get_action_strength(positive_action) - this.get_action_strength(negative_action); }
  get_vector(negative_x, positive_x, negative_y, positive_y, deadzone = -1) {
    const v = new Vector2(
      this.get_action_strength(positive_x) - this.get_action_strength(negative_x),
      this.get_action_strength(positive_y) - this.get_action_strength(negative_y));
    return deadzone >= 0 && v.length() < deadzone ? new Vector2() : v;
  }
  get_connected_joypads() { return []; }
  get_joy_name(device) { return 'Web Gamepad'; }
  get_joy_axis(device, axis) { return 0; }
  get_joy_button(device, button) { return false; }
  start_joy_vibration(device, weak, strong, duration = 0) {}
  stop_joy_vibration(device) {}
  vibrate_handheld(duration_ms = 500, amplitude = -1) { navigator.vibrate?.(duration_ms); }
  get_last_mouse_velocity() { return this.__last_mouse_velocity.clone(); }
  get_mouse_position() { return this.__mouse_position.clone(); }
  warp_mouse(position) { this.__mouse_position = position.clone(); }
  get_mouse_mode() { return this.__mouse_mode; }
  set_mouse_mode(mode) {
    this.__mouse_mode = mode;
    const canvas = globalThis.__game_canvas;
    if (mode === 2) canvas?.requestPointerLock?.();
    else if (document.pointerLockElement) document.exitPointerLock?.();
  }
  is_action_type(event) { return event instanceof InputEventAction; }
  parse_input_event(event) {
    this.__event_queue.push(event);
    if (globalThis.__tree) globalThis.__tree.__dispatch_input(event);
  }
  action_press(action, strength = 1) {
    this.__action_strengths.set(String(action), strength);
    if (!this.__just_pressed_actions) this.__just_pressed_actions = new Map();
    this.__just_pressed_actions.set(String(action), true);
    this.parse_input_event(Object.assign(new InputEventAction(), { action: String(action), pressed: true, strength }));
  }
  action_release(action) {
    this.__action_strengths.set(String(action), 0);
    if (!this.__just_released_actions) this.__just_released_actions = new Map();
    this.__just_released_actions.set(String(action), true);
    this.parse_input_event(Object.assign(new InputEventAction(), { action: String(action), pressed: false }));
  }
  flush_buffered_events() {}
  set_use_accumulated_input(v) { this.__use_accumulated_input = v; }
  is_using_accumulated_input() { return this.__use_accumulated_input; }
  get_action_list() { return this.input_map.get_actions(); }

  // ── Integración con el navegador ────────────────────────
  __handle_key(ev, down) {
    const code = keycode_from_dom(ev);
    const event = new InputEventKey();
    event.pressed = down;
    event.keycode = code;
    event.physical_keycode = code;
    event.key_label = code;
    event.unicode = ev.key?.length === 1 ? ev.key.charCodeAt(0) : 0;
    event.echo = !!ev.repeat;
    event.shift_pressed = ev.shiftKey;
    event.ctrl_pressed = ev.ctrlKey;
    event.alt_pressed = ev.altKey;
    event.meta_pressed = ev.metaKey;
    if (down) {
      this.__keys.add(code);
      this.__just_pressed.add(code);
    } else {
      this.__keys.delete(code);
      this.__just_released.add(code);
    }
    this.__apply_actions(event);
    return event;
  }
  __handle_mouse_button(ev, down, position) {
    const map = { 0: MOUSE_BUTTON_LEFT, 1: MOUSE_BUTTON_MIDDLE, 2: MOUSE_BUTTON_RIGHT, 3: MOUSE_BUTTON_XBUTTON1, 4: MOUSE_BUTTON_XBUTTON2 };
    const event = new InputEventMouseButton();
    event.button_index = map[ev.button] || ev.button + 1;
    event.pressed = down;
    event.position = position.clone();
    event.global_position = position.clone();
    event.shift_pressed = ev.shiftKey;
    event.ctrl_pressed = ev.ctrlKey;
    event.alt_pressed = ev.altKey;
    event.meta_pressed = ev.metaKey;
    event.double_click = !!ev.__double;
    event.factor = 1;
    if (down) { this.__mouse_buttons.add(event.button_index); this.__mouse_just_pressed.add(event.button_index); }
    else { this.__mouse_buttons.delete(event.button_index); this.__mouse_just_released.add(event.button_index); }
    this.__apply_actions(event);
    return event;
  }
  __handle_mouse_motion(ev, position, delta) {
    const event = new InputEventMouseMotion();
    event.position = position.clone();
    event.global_position = position.clone();
    event.relative = delta.clone();
    event.screen_relative = delta.clone();
    event.velocity = delta.mul(60);
    event.screen_velocity = event.velocity.clone();
    event.button_mask = this.__button_mask();
    event.shift_pressed = ev.shiftKey;
    event.ctrl_pressed = ev.ctrlKey;
    event.alt_pressed = ev.altKey;
    event.meta_pressed = ev.metaKey;
    this.__mouse_position = position.clone();
    this.__mouse_global_position = position.clone();
    this.__last_mouse_velocity = delta.mul(60);
    return event;
  }
  __button_mask() {
    let m = 0;
    if (this.__mouse_buttons.has(1)) m |= 1;
    if (this.__mouse_buttons.has(2)) m |= 2;
    if (this.__mouse_buttons.has(3)) m |= 4;
    return m;
  }
  __apply_actions(event) {
    const pressed = event.is_pressed?.() ?? false;
    if (!this.__just_pressed_actions) this.__just_pressed_actions = new Map();
    if (!this.__just_released_actions) this.__just_released_actions = new Map();
    for (const action of this.input_map.get_actions()) {
      if (this.input_map.event_is_action(event, action)) {
        this.__action_strengths.set(action, pressed ? 1 : 0);
        if (pressed) this.__just_pressed_actions.set(action, true);
        else this.__just_released_actions.set(action, true);
      }
    }
  }
  __end_frame() {
    this.__just_pressed.clear();
    this.__just_released.clear();
    this.__mouse_just_pressed.clear();
    this.__mouse_just_released.clear();
    this.__just_pressed_actions?.clear();
    this.__just_released_actions?.clear();
  }
}

export const Input = new InputSingleton();
ClassDB.register_global('Input', Input);
