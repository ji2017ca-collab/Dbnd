/**
 * icons.js — Iconos SVG del editor, inspirados en la iconografía de Godot 4.
 * `icon(name, cls, size)` devuelve una cadena SVG.
 */

const P = {
  // ── Nodos generales ──
  node: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="3"/>',
  node2d: '<path d="M12 2v20M2 12h20"/><circle cx="12" cy="12" r="4"/>',
  node3d: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.3 7 12 12 20.7 7"/><line x1="12" y1="22" x2="12" y2="12"/>',
  control: '<rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="9" x2="22" y2="9"/><line x1="7" y1="9" x2="7" y2="20"/>',
  canvas: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 15l5-5 4 4 3-3 6 6"/>',
  viewport: '<rect x="2" y="4" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="18" x2="12" y2="21"/>',
  window: '<rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="8" x2="22" y2="8"/><circle cx="5" cy="6" r=".6" fill="currentColor"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  object: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>',
  resource: '<path d="M4 4h7l3 3h6v13H4z"/><path d="M8 12h8M8 16h5"/>',
  scene: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  script: '<path d="M6 2h9l4 4v16H6z"/><path d="M14 2v5h5"/><path d="M9 13l-2 2 2 2M15 13l2 2-2 2M13 11l-2 6"/>',
  texture: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>',
  mesh: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/>',
  material: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" opacity=".35"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M6 2h9l4 4v16H6z"/><path d="M14 2v5h5"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  font: '<path d="M5 20L12 4l7 16"/><line x1="7" y1="15" x2="17" y2="15"/>',
  shader: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M8 10l-2 2 2 2M16 10l2 2-2 2"/>',
  animation: '<circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6M12 2v3"/>',

  // ── 3D ──
  camera3d: '<path d="M2 7h13v10H2z"/><path d="M15 10l7-3v10l-7-3"/>',
  camera2d: '<rect x="2" y="6" width="14" height="12" rx="1"/><path d="M16 10l6-3v10l-6-3z"/>',
  mesh3d: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/>',
  spot: '<path d="M9 3h6l3 8H6z"/><path d="M12 11v10"/>',
  environment: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  label3d: '<path d="M3 5h18v14H3z"/><path d="M7 9h10M7 13h7"/>',
  sprite3d: '<rect x="4" y="4" width="16" height="16" rx="1"/><circle cx="9" cy="9" r="1.4"/><path d="M20 15l-4-4L6 20"/>',
  marker: '<path d="M12 2v20M2 12h20"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
  path: '<path d="M3 17c4-8 7 4 10-2s5-2 8-6"/><circle cx="3" cy="17" r="1.6"/><circle cx="21" cy="9" r="1.6"/>',

  // ── 2D ──
  sprite2d: '<rect x="3" y="3" width="18" height="18" rx="1"/><circle cx="8" cy="8" r="1.6"/><path d="M21 15l-5-5L4 21"/>',
  tilemap: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  polygon: '<path d="M12 2l9 7-3 11H6L3 9z"/>',
  line2d: '<path d="M3 19l5-8 5 5 8-11"/><circle cx="3" cy="19" r="1.4"/><circle cx="21" cy="5" r="1.4"/>',
  particles: '<circle cx="6" cy="7" r="1.5"/><circle cx="12" cy="4" r="1.5"/><circle cx="18" cy="8" r="1.5"/><circle cx="8" cy="14" r="1.5"/><circle cx="15" cy="15" r="1.5"/><circle cx="11" cy="20" r="1.5"/>',
  parallax: '<rect x="2" y="4" width="20" height="16" rx="1"/><path d="M2 12c4-3 6 3 10 0s6 2 10-1"/>',

  // ── Física ──
  body2d: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12h8M12 8v8"/>',
  body3d: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M8 12h8M12 8v8"/>',
  rigid: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>',
  character: '<circle cx="12" cy="5" r="2.5"/><path d="M12 8v7M12 15l-3 6M12 15l3 6M7 10l5 2 5-2"/>',
  staticbody: '<path d="M4 20V8l8-5 8 5v12z"/><path d="M4 20h16"/>',
  area: '<circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="3"/>',
  collision: '<path d="M12 2l9 5v10l-9 5-9-5V7z" stroke-dasharray="3 2"/>',
  raycast: '<path d="M3 3l18 18"/><circle cx="3" cy="3" r="2"/><path d="M15 15l3-3M18 12l3 3" stroke-dasharray="2 2"/>',
  shape: '<rect x="3" y="3" width="18" height="18" rx="9"/>',

  // ── UI ──
  button: '<rect x="3" y="6" width="18" height="12" rx="3"/><line x1="8" y1="12" x2="16" y2="12"/>',
  label: '<path d="M4 6h16M12 6v13M8 19h8"/>',
  panel: '<rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="8" x2="22" y2="8"/>',
  progress: '<rect x="2" y="9" width="20" height="6" rx="3"/><rect x="2" y="9" width="12" height="6" rx="3" fill="currentColor" opacity=".5"/>',
  slider: '<line x1="2" y1="12" x2="22" y2="12"/><circle cx="15" cy="12" r="4" fill="currentColor"/>',
  input: '<rect x="2" y="7" width="20" height="10" rx="2"/><path d="M6 10v4M9 10v4"/>',
  checkbox: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 12l3 3 7-7"/>',
  dropdown: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M15 11l2 2 2-2"/>',
  container: '<rect x="3" y="3" width="18" height="18" rx="2"/><rect x="6" y="6" width="12" height="5"/><rect x="6" y="13" width="12" height="5"/>',
  grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  tree: '<path d="M12 3v18M12 7h6M12 12h4M12 17h6"/><circle cx="12" cy="3" r="1.5"/><circle cx="12" cy="21" r="1.5"/>',
  window_ui: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="8" x2="21" y2="8"/><circle cx="6" cy="5.5" r=".7" fill="currentColor"/>',
  color: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" opacity=".4"/>',

  // ── Herramientas / editor ──
  play: '<polygon points="7 4 20 12 7 20 7 4" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor" stroke="none"/>',
  plus: '<line x1="12" y1="4" x2="12" y2="20"/><line x1="4" y1="12" x2="20" y2="12"/>',
  minus: '<line x1="4" y1="12" x2="20" y2="12"/>',
  close: '<line x1="5" y1="5" x2="19" y2="19"/><line x1="19" y1="5" x2="5" y2="19"/>',
  check: '<polyline points="4 12 9 18 20 6"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M17.9 17.9A10 10 0 0 1 12 20C5 20 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9"/><path d="M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2"/><line x1="1" y1="1" x2="23" y2="23"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="16" y1="16" x2="21" y2="21"/>',
  save: '<path d="M4 3h13l4 4v14H4z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>',
  folder_open: '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 11h18"/>',
  duplicate: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6"/><path d="M10 10v7M14 10v7"/>',
  undo: '<path d="M3 9h11a6 6 0 0 1 0 12H8"/><polyline points="7 5 3 9 7 13"/>',
  redo: '<path d="M21 9H10a6 6 0 0 0 0 12h6"/><polyline points="17 5 21 9 17 13"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  warning: '<path d="M12 2L1 21h22z"/><line x1="12" y1="9" x2="12" y2="14"/><circle cx="12" cy="18" r=".8" fill="currentColor"/>',
  error: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="7" x2="12" y2="13"/><circle cx="12" cy="17" r=".9" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="17"/><circle cx="12" cy="7" r=".9" fill="currentColor"/>',
  move: '<polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><polyline points="21 3 21 8 16 8"/>',
  scale: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  select: '<path d="M4 3l7 18 2-7 7-2z"/>',
  snap: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
  grid3d: '<path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
  sun3d: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
  fullscreen: '<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"/>',
  pin: '<path d="M12 17v5M9 3h6l-1 6 3 3v2H7v-2l3-3z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15 14"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
  audio_bus: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><circle cx="12" cy="17" r=".9" fill="currentColor"/>',
};

export function icon(name, cls = '', size = 0) {
  const d = P[name] || P.node;
  const style = size ? ` style="width:${size}px;height:${size}px"` : '';
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"${style} aria-hidden="true">${d}</svg>`;
}

export function hasIcon(name) { return !!P[name]; }

export const NODE_ICONS = {
  Node: 'node', Node2D: 'node2d', Node3D: 'node3d', Control: 'control', CanvasItem: 'canvas',
  CanvasLayer: 'layers', Viewport: 'viewport', Window: 'window',
  Sprite2D: 'sprite2d', AnimatedSprite2D: 'sprite2d', SpriteFrames: 'animation', Camera2D: 'camera2d',
  Polygon2D: 'polygon', Line2D: 'line2d', Path2D: 'path', Label: 'label', TileMap: 'tilemap', TileMapLayer: 'tilemap',
  GPUParticles2D: 'particles', CPUParticles2D: 'particles', ParallaxBackground: 'parallax', ParallaxLayer: 'parallax',
  Marker2D: 'marker', PointLight2D: 'bulb', DirectionalLight2D: 'sun', CanvasModulate: 'color',
  RemoteTransform2D: 'node2d', YSort: 'layers',
  MeshInstance3D: 'mesh3d', MultiMeshInstance3D: 'mesh3d', Camera3D: 'camera3d', WorldEnvironment: 'environment',
  DirectionalLight3D: 'sun', OmniLight3D: 'bulb', SpotLight3D: 'spot', Label3D: 'label3d', Sprite3D: 'sprite3d',
  Marker3D: 'marker', Path3D: 'path', PathFollow3D: 'path', GPUParticles3D: 'particles', CPUParticles3D: 'particles',
  StaticBody2D: 'staticbody', StaticBody3D: 'staticbody', RigidBody2D: 'rigid', RigidBody3D: 'rigid',
  CharacterBody2D: 'character', CharacterBody3D: 'character', Area2D: 'area', Area3D: 'area',
  CollisionShape2D: 'collision', CollisionShape3D: 'collision', CollisionPolygon2D: 'collision', CollisionPolygon3D: 'collision',
  RayCast2D: 'raycast', RayCast3D: 'raycast', ShapeCast2D: 'raycast', ShapeCast3D: 'raycast',
  AnimatableBody2D: 'body2d', AnimatableBody3D: 'body3d', PhysicsBody2D: 'body2d', PhysicsBody3D: 'body3d',
  AnimationPlayer: 'animation', AnimationTree: 'tree', AudioStreamPlayer: 'audio', AudioStreamPlayer2D: 'audio',
  AudioStreamPlayer3D: 'audio', AudioListener2D: 'audio', AudioListener3D: 'audio', Timer: 'timer',
  NavigationRegion2D: 'path', NavigationRegion3D: 'path', NavigationAgent2D: 'path', NavigationAgent3D: 'path',
  Button: 'button', CheckBox: 'checkbox', CheckButton: 'checkbox', OptionButton: 'dropdown', LineEdit: 'input',
  TextEdit: 'input', ProgressBar: 'progress', HSlider: 'slider', VSlider: 'slider', SpinBox: 'input',
  ColorRect: 'color', ColorPickerButton: 'color', TextureRect: 'texture', NinePatchRect: 'texture', Panel: 'panel',
  PanelContainer: 'panel', HBoxContainer: 'container', VBoxContainer: 'container', GridContainer: 'grid',
  CenterContainer: 'container', MarginContainer: 'container', ScrollContainer: 'container', TabContainer: 'window_ui',
  SplitContainer: 'container', AspectRatioContainer: 'container', FlowContainer: 'container',
  ItemList: 'tree', Tree: 'tree', PopupMenu: 'dropdown', PopupPanel: 'panel', MenuBar: 'window_ui', LinkButton: 'button',
  RichTextLabel: 'label', TextureButton: 'button', Control: 'control',
  Resource: 'resource', PackedScene: 'scene', Script: 'script', GDScript: 'script', Texture2D: 'texture',
  CompressedTexture2D: 'texture', ImageTexture: 'texture', Material: 'material', StandardMaterial3D: 'material',
  ShaderMaterial: 'shader', Mesh: 'mesh', ArrayMesh: 'mesh', BoxMesh: 'mesh3d', SphereMesh: 'mesh3d',
  CapsuleMesh: 'mesh3d', CylinderMesh: 'mesh3d', TorusMesh: 'mesh3d', PlaneMesh: 'mesh3d', AudioStream: 'audio',
  Font: 'font', FontFile: 'font', Curve: 'path', Gradient: 'color', Environment: 'environment', Sky: 'environment',
  Animation: 'animation', AnimationLibrary: 'animation', Theme: 'color', StyleBoxFlat: 'panel', Shape2D: 'shape',
  Shape3D: 'shape', BoxShape3D: 'shape', SphereShape3D: 'shape', CapsuleShape3D: 'shape', RectangleShape2D: 'shape',
  CircleShape2D: 'shape', CapsuleShape2D: 'shape', NavigationMesh: 'path', NavigationPolygon: 'path',
};

export function iconForClass(cls) {
  return NODE_ICONS[cls] || 'node';
}

export function iconForFile(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  switch (ext) {
    case 'tscn': return 'scene';
    case 'scn': return 'scene';
    case 'gd': return 'script';
    case 'tres': return 'resource';
    case 'res': return 'resource';
    case 'png': case 'jpg': case 'jpeg': case 'svg': case 'webp': return 'texture';
    case 'glb': case 'gltf': case 'obj': return 'mesh3d';
    case 'wav': case 'mp3': case 'ogg': return 'audio';
    case 'ttf': case 'otf': return 'font';
    case 'godot': return 'settings';
    case 'json': return 'file';
    default: return 'file';
  }
}
