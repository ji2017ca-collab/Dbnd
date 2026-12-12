/**
 * engine.js — Singletons globales: Engine, Time, OS, ProjectSettings, Performance, DisplayServer.
 */
import { Object } from './object.js';
import { ClassDB } from './class_db.js';
import { Variant } from './variant.js';

class EngineSingleton extends Object {
  constructor() {
    super();
    this.time_scale = 1;
    this.max_fps = 0;
    this.physics_ticks_per_second = 60;
    this.max_physics_steps_per_frame = 8;
    this.physics_jitter_fix = 0.5;
    this.max_physics_interpolation_steps = 1;
    this.physics_interpolation = false;
    this.print_error_messages = true;
    this.__frame = 0;
  }
  get_physics_ticks_per_second() { return this.physics_ticks_per_second; }
  set_physics_ticks_per_second(v) { this.physics_ticks_per_second = Math.max(1, v | 0); }
  get_max_physics_steps_per_frame() { return this.max_physics_steps_per_frame; }
  set_max_physics_steps_per_frame(v) { this.max_physics_steps_per_frame = v | 0; }
  get_physics_interpolation_fraction() { return 0; }
  set_physics_interpolation_fraction(v) {}
  get_process_frames() { return globalThis.__tree?.get_frame() ?? 0; }
  get_physics_frames() { return globalThis.__tree?.get_physics_frames() ?? 0; }
  get_frames_drawn() { return this.__frame; }
  get_fps() { return Math.round(globalThis.__tree?.get_fps() ?? 60); }
  get_time_scale() { return this.time_scale; }
  set_time_scale(s) { this.time_scale = s; if (globalThis.__tree) globalThis.__tree.__time_scale = s; }
  get_version_info() {
    return { major: 4, minor: 4, patch: 0, hex: 0x040400, status: 'stable', build: 'web', hash: 'gd4web', timestamp: 0, string: '4.4.stable.web' };
  }
  is_editor_hint() { return !!globalThis.__editor_mode; }
  is_embedded_in_editor() { return !!globalThis.__editor_mode; }
  get_write_movie_path() { return ''; }
  get_script_language(lang = 0) { return null; }
  get_singleton(name) { return globalThis[name] ?? null; }
  has_singleton(name) { return !!globalThis[name]; }
  get_singleton_list() { return ['Engine', 'Time', 'OS', 'ProjectSettings', 'Performance', 'Input']; }
  register_singleton(name, instance) { globalThis[name] = instance; }
  unregister_singleton(name) { delete globalThis[name]; }
  set_max_fps(v) { this.max_fps = v; }
  get_max_fps() { return this.max_fps; }
  set_print_error_messages(v) { this.print_error_messages = v; }
  are_error_messages_enabled() { return this.print_error_messages; }
  set_physics_jitter_fix(v) { this.physics_jitter_fix = v; }
  get_physics_jitter_fix() { return this.physics_jitter_fix; }
}

class TimeSingleton extends Object {
  get_ticks_msec() { return Math.floor(performance.now()); }
  get_ticks_usec() { return Math.floor(performance.now() * 1000); }
  get_unix_time_from_system() { return Date.now() / 1000; }
  get_datetime_dict_from_system(utc = false) { return this.__dict(utc); }
  get_date_dict_from_system(utc = false) { return this.__dict(utc); }
  get_time_dict_from_system(utc = false) { return this.__dict(utc); }
  get_datetime_dict_from_unix_time(unix) { return this.__dict(false, new Date(unix * 1000)); }
  get_datetime_string_from_system(utc = false, use_space = false) {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${use_space ? ' ' : 'T'}${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  get_date_string_from_system(utc = false) {
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  get_time_string_from_system(utc = false) {
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  get_time_zone_from_system() { return { bias: -new Date().getTimezoneOffset(), name: Intl.DateTimeFormat().resolvedOptions().timeZone }; }
  get_offset_string_from_offset_minutes(minutes) {
    const s = minutes < 0 ? '-' : '+';
    const m = Math.abs(minutes);
    return `${s}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }
  get_unix_time_from_datetime_dict(d) { return new Date(Date.UTC(d.year, d.month - 1, d.day, d.hour, d.minute, d.second)).getTime() / 1000; }
  __dict(utc = false, date = new Date()) {
    return utc
      ? { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds(), weekday: date.getUTCDay(), dst: false }
      : { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds(), weekday: date.getDay(), dst: false };
  }
}

class OSingleton extends Object {
  get_name() { return 'Web'; }
  get_version() { return '1.0.0'; }
  get_version_alias() { return 'gd4web'; }
  get_ticks_msec() { return Math.floor(performance.now()); }
  get_unix_time() { return Date.now() / 1000; }
  get_process_id() { return 1; }
  get_environment(env) { return env === 'WEB' ? '1' : ''; }
  get_cmdline_args() { return []; }
  get_cmdline_user_args() { return []; }
  get_user_data_dir() { return '/user'; }
  get_executable_path() { return '/app'; }
  is_debug_build() { return true; }
  get_locale() { return (navigator.language || 'es').replace('-', '_'); }
  get_processor_count() { return navigator.hardwareConcurrency || 4; }
  get_static_memory_usage() { return performance.memory?.usedJSHeapSize ?? 0; }
  get_memory_info() { return { physical: 8 * 1024 * 1024 * 1024, free: 4 * 1024 * 1024 * 1024, available: 4 * 1024 * 1024 * 1024, stack: 0 }; }
  get_window_size() { return globalThis.__game_canvas ? { x: globalThis.__game_canvas.width, y: globalThis.__game_canvas.height } : { x: innerWidth, y: innerHeight }; }
  set_window_size(size) {}
  get_screen_size() { return { x: screen.width, y: screen.height }; }
  set_window_title(t) { if (globalThis.__editor_mode) document.title = t; }
  alert(text, title = 'Alerta') { window.alert(title + '\n\n' + text); }
  shell_open(uri) { window.open(uri, '_blank'); return 0; }
  has_feature(tag) { return ['web', 'threads', 'wasm'].includes(tag); }
  is_stdout_verbose() { return false; }
  low_processor_usage_mode() {}
  set_low_processor_usage_mode(v) {}
  get_screen_count() { return 1; }
  get_current_screen() { return 0; }
  get_screen_dpi() { return 96; }
  get_screen_scale() { return devicePixelRatio || 1; }
  get_window_position() { return { x: 0, y: 0 }; }
  set_window_position(p) {}
  get_window_safe_area() { return { position: { x: 0, y: 0 }, size: this.get_window_size() }; }
  request_permissions() { return true; }
  get_granted_permissions() { return []; }
  delay_usec(usec) { return new Promise(r => setTimeout(r, usec / 1000)); }
  get_low_processor_usage_mode() { return false; }
  get_low_processor_usage_mode_sleep_usec() { return 0; }
  set_low_processor_usage_mode_sleep_usec(v) {}
}

class ProjectSettingsSingleton extends Object {
  constructor() {
    super();
    this.settings = new Map();
    this.__defaults = new Map();
    this.__overrides = new Map();
    this.__set_defaults();
  }
  __set_defaults() {
    const defs = {
      'application/config/name': 'Proyecto',
      'application/config/description': '',
      'application/config/version': '1.0',
      'application/config/features': ['4.4'],
      'application/run/main_scene': 'res://main.tscn',
      'application/run/max_fps': 0,
      'application/run/disable_stdout': false,
      'application/boot_splash/show_image': true,
      'application/boot_splash/bg_color': { r: 0.14, g: 0.14, b: 0.14, a: 1 },
      'display/window/size/viewport_width': 1152,
      'display/window/size/viewport_height': 648,
      'display/window/size/window_width_override': 0,
      'display/window/size/window_height_override': 0,
      'display/window/size/resizable': true,
      'display/window/size/fullscreen': false,
      'display/window/stretch/mode': 'disabled',
      'display/window/stretch/aspect': 'keep',
      'display/window/stretch/scale': 1,
      'display/window/handheld/orientation': 1,
      'rendering/renderer/rendering_method': 'gl_compatibility',
      'rendering/textures/default_filters/use_nearest_mipmap_filter': false,
      'rendering/environment/defaults/default_clear_color': { r: 0.14, g: 0.14, b: 0.14, a: 1 },
      'physics/2d/default_gravity': 980,
      'physics/2d/default_gravity_vector': { x: 0, y: 1, z: 0 },
      'physics/2d/physics_engine': 'GodotPhysics2D',
      'physics/3d/default_gravity': 9.8,
      'physics/3d/default_gravity_vector': { x: 0, y: -1, z: 0 },
      'physics/3d/physics_engine': 'GodotPhysics3D',
      'physics/common/physics_ticks_per_second': 60,
      'physics/common/physics_interpolation': false,
      'input/ui_accept': [],
      'input/ui_cancel': [],
      'input/ui_left': [],
      'input/ui_right': [],
      'input/ui_up': [],
      'input/ui_down': [],
      'input/ui_focus_next': [],
      'input/ui_focus_prev': [],
      'editor/version_control/plugin_name': '',
      'gui/theme/custom': '',
      'gui/theme/custom_font': '',
      'gui/theme/default_font_multichannel_signed_distance_field': false,
      'debug/settings/stdout/verbose_stdout': false,
    };
    for (const k in defs) { this.settings.set(k, defs[k]); this.__defaults.set(k, defs[k]); }
  }
  get_setting(name, default_value = null) { return this.settings.has(name) ? this.settings.get(name) : default_value; }
  get_setting_with_override(name) { return this.get_setting(name); }
  set_setting(name, value) { this.settings.set(name, value); }
  set_initial_value(name, value) { this.__defaults.set(name, value); if (!this.settings.has(name)) this.settings.set(name, value); }
  has_setting(name) { return this.settings.has(name); }
  add_property_info(info) {}
  set_order(name, position) {}
  get_order(name) { return 0; }
  get_property_list() {
    const out = [];
    for (const [name, value] of this.settings) out.push({ name, type: Variant.type_of(value), usage: 2 });
    return out;
  }
  globalize_path(path) {
    if (path.startsWith('res://')) return '/project/' + path.slice(6);
    if (path.startsWith('user://')) return '/user/' + path.slice(7);
    return path;
  }
  localize_path(path) { return path.startsWith('/project/') ? 'res://' + path.slice(9) : path; }
  save() { return 0; }
  save_custom(path) { return 0; }
  load_settings(path) { return 0; }
  get_orphan_node_ids() { return []; }
  set_as_basic(name, basic) {}
  get_global_class_list() { return []; }
  get_global_class_name(path) { return null; }
  get_editor_plugin_list() { return []; }
}

class PerformanceSingleton extends Object {
  constructor() {
    super();
    this.MONITOR_TIME_FPS = 0;
    this.MONITOR_TIME_PROCESS = 1;
    this.MONITOR_TIME_PHYSICS_PROCESS = 2;
    this.MONITOR_TIME_NAVIGATION_PROCESS = 3;
    this.MONITOR_MEMORY_STATIC = 4;
    this.MONITOR_MEMORY_STATIC_MAX = 5;
    this.MONITOR_MEMORY_MESSAGE_BUFFER_MAX = 6;
    this.MONITOR_OBJECT_COUNT = 7;
    this.MONITOR_OBJECT_RESOURCE_COUNT = 8;
    this.MONITOR_OBJECT_NODE_COUNT = 9;
    this.MONITOR_OBJECT_ORPHAN_NODE_COUNT = 10;
    this.MONITOR_RENDER_TOTAL_OBJECTS_IN_FRAME = 11;
    this.MONITOR_RENDER_TOTAL_PRIMITIVES_IN_FRAME = 12;
    this.MONITOR_RENDER_TOTAL_DRAW_CALLS_IN_FRAME = 13;
    this.MONITOR_RENDER_VIDEO_MEM_USED = 14;
    this.MONITOR_RENDER_TEXTURE_MEM_USED = 15;
    this.MONITOR_RENDER_BUFFER_MEM_USED = 16;
    this.__metrics = new Map();
  }
  get_monitor(monitor) {
    switch (monitor) {
      case 0: return globalThis.__tree?.get_fps() ?? 60;
      case 1: return this.__metrics.get('process_ms') ?? 0;
      case 2: return this.__metrics.get('physics_ms') ?? 0;
      case 7: return globalThis.__tree?.get_node_count() ?? 0;
      case 9: return globalThis.__tree?.get_node_count() ?? 0;
      case 11: return globalThis.__metrics.get('objects') ?? 0;
      case 12: return this.__metrics.get('triangles') ?? 0;
      case 13: return this.__metrics.get('draw_calls') ?? 0;
      case 4: return performance.memory?.usedJSHeapSize ?? 0;
      default: return 0;
    }
  }
  set_metric(name, value) { this.__metrics.set(name, value); }
  add_custom_monitor(id, callable, args = []) {}
  remove_custom_monitor(id) {}
  has_custom_monitor(id) { return false; }
  get_custom_monitor(id) { return null; }
  get_monitor_modification_time() { return 0; }
}

class DisplayServerSingleton extends Object {
  window_get_size() { return OS.get_window_size(); }
  window_set_size(size) {}
  window_set_title(title) { if (globalThis.__editor_mode) document.title = title; }
  window_set_mode(mode) { this.window_mode = mode; }
  window_get_mode() { return this.window_mode ?? 0; }
  window_set_flag(flag, enabled) {}
  window_get_flag(flag) { return false; }
  window_get_position() { return { x: 0, y: 0 }; }
  window_set_position(p) {}
  window_get_screen() { return 0; }
  screen_get_size(idx = 0) { return { x: screen.width, y: screen.height }; }
  screen_get_position(idx = 0) { return { x: 0, y: 0 }; }
  screen_get_usable_rect(idx = 0) { return { position: { x: 0, y: 0 }, size: this.screen_get_size() }; }
  screen_get_dpi(idx = 0) { return 96; }
  mouse_set_mode(mode) { globalThis.Input?.set_mouse_mode(mode); }
  mouse_get_mode() { return globalThis.Input?.get_mouse_mode() ?? 0; }
  mouse_set_visible(visible) { document.body.style.cursor = visible ? '' : 'none'; }
  mouse_get_position() { return globalThis.Input?.get_mouse_position() ?? { x: 0, y: 0 }; }
  warp_mouse(position) {}
  clipboard_set(text) { navigator.clipboard?.writeText(text); }
  clipboard_get() { return ''; }
  get_name() { return 'web'; }
  has_feature(feature) { return feature === 'clipboard' || feature === 'web'; }
  window_get_current_screen() { return 0; }
  screen_get_scale(idx = 0) { return devicePixelRatio || 1; }
  window_set_vsync_mode(mode) {}
  window_get_vsync_mode() { return 1; }
}

export const Engine = new EngineSingleton();
export const Time = new TimeSingleton();
export const OS = new OSingleton();
export const ProjectSettings = new ProjectSettingsSingleton();
export const Performance = new PerformanceSingleton();
export const DisplayServer = new DisplayServerSingleton();

ClassDB.register_global('Engine', Engine);
ClassDB.register_global('Time', Time);
ClassDB.register_global('OS', OS);
ClassDB.register_global('ProjectSettings', ProjectSettings);
ClassDB.register_global('Performance', Performance);
ClassDB.register_global('DisplayServer', DisplayServer);
globalThis.Engine = Engine;
globalThis.Time = Time;
globalThis.OS = OS;
globalThis.ProjectSettings = ProjectSettings;
globalThis.Performance = Performance;
globalThis.DisplayServer = DisplayServer;
