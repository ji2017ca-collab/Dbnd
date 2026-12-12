import { PARKOUR_PROJECT } from './parkour_project.js';

/**
 * default_projects.js — Proyectos y plantillas de ejemplo que se instalan
 * en el navegador la primera vez que se abre el editor.
 */

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="26" fill="#478cbf"/>
  <path d="M34 30h22v68H34zM72 30h22v30H72zM72 68h22v30H72z" fill="#ffffff"/>
</svg>`;

const ICON_PLAYER = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="30" fill="#5aa0d8"/>
  <circle cx="32" cy="24" r="10" fill="#ffffff"/>
  <path d="M14 56c2-12 9-18 18-18s16 6 18 18z" fill="#ffffff"/>
</svg>`;

const ICON_BOX = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="10" fill="#8a6d3b"/>
  <path d="M12 22l20-10 20 10v22L32 54 12 44z" fill="#d8b26a"/>
  <path d="M12 22l20 10 20-10M32 32v22" stroke="#6b5327" stroke-width="3" fill="none"/>
</svg>`;

const PROJECT_GODOT_3D = `; Engine configuration file.
; Godot 4 Web — formato compatible con project.godot

config_version=5

[application]

config/name="Demo 3D — Isla de plataformas"
run/main_scene="res://scenes/main.tscn"
config/features=PackedStringArray("4.4", "GL Compatibility")
config/icon="res://icon.svg"

[display]

window/size/viewport_width=1280
window/size/viewport_height=720
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"

[rendering]

renderer/rendering_method="gl_compatibility"
environment/defaults/default_clear_color=Color(0.12, 0.16, 0.22, 1)
textures/default_filters/use_nearest_mipmap_filter=false

[physics]

common/physics_ticks_per_second=60
3d/default_gravity=18.0

[input]

move_forward={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":87,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
move_back={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":83,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
move_left={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":65,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
move_right={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":68,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
jump={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":32,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
`;

const SCRIPT_3D_PLAYER = `extends CharacterBody3D
## Jugador en tercera persona: WASD para moverse, Espacio para saltar.
## La cámara orbita con el ratón mantenido.

@export var speed: float = 6.0
@export var jump_velocity: float = 7.2
@export var gravity: float = 18.0
@export var mouse_sensitivity: float = 0.0025

@onready var camera_rig: Node3D = $CameraRig
@onready var camera: Camera3D = $CameraRig/Camera3D

var pitch: float = -0.35

func _ready() -> void:
	Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)
	print("Jugador listo. WASD para moverse, Espacio para saltar.")

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseMotion and Input.is_mouse_button_pressed(MOUSE_BUTTON_RIGHT):
		rotate_y(-event.relative.x * mouse_sensitivity)
		pitch = clamp(pitch - event.relative.y * mouse_sensitivity, -1.2, 0.6)
		camera_rig.rotation.x = pitch
	if event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_RIGHT:
		Input.set_mouse_mode(Input.MOUSE_MODE_CAPTURED)
	elif event is InputEventMouseButton and not event.pressed and event.button_index == MOUSE_BUTTON_RIGHT:
		Input.set_mouse_mode(Input.MOUSE_MODE_VISIBLE)

func _physics_process(delta: float) -> void:
	if not is_on_floor():
		velocity.y -= gravity * delta
	if Input.is_action_just_pressed("jump") and is_on_floor():
		velocity.y = jump_velocity
	var input_dir := Vector2.ZERO
	input_dir.x = Input.get_axis("move_left", "move_right")
	input_dir.y = Input.get_axis("move_forward", "move_back")
	var direction := (transform.basis * Vector3(input_dir.x, 0, input_dir.y)).normalized()
	velocity.x = move_toward(velocity.x, direction.x * speed, speed * 8.0 * delta)
	velocity.z = move_toward(velocity.z, direction.z * speed, speed * 8.0 * delta)
	move_and_slide()
	if position.y < -20.0:
		position = Vector3(0, 2, 0)
		velocity = Vector3.ZERO

func _process(delta: float) -> void:
	if camera:
		camera.global_position = camera_rig.global_position
		camera.rotation = camera_rig.global_rotation
`;

const SCRIPT_3D_SPIN = `extends Node3D
## Gira el nodo y lo hace flotar suavemente.

@export var speed: float = 0.8
@export var amplitude: float = 0.35
@export var frequency: float = 1.4

var _base_y: float = 0.0
var _t: float = 0.0

func _ready() -> void:
	_base_y = position.y

func _process(delta: float) -> void:
	_t += delta
	rotate_y(speed * delta)
	position.y = _base_y + sin(_t * frequency) * amplitude
`;

const SCENE_3D_MAIN = `[gd_scene load_steps=14 format=3 uid="uid://b3dmain01"]

[ext_resource type="Script" path="res://scripts/player.gd" id="1_player"]
[ext_resource type="Script" path="res://scripts/spin.gd" id="2_spin"]

[sub_resource type="Environment" id="Environment_main"]
background_mode = 1
background_color = Color(0.16, 0.22, 0.32, 1)
ambient_light_source = 3
ambient_light_color = Color(0.62, 0.72, 0.88, 1)
ambient_light_energy = 0.85
tonemap_mode = 2
fog_enabled = true
fog_light_color = Color(0.5, 0.62, 0.78, 1)
fog_density = 0.006

[sub_resource type="StandardMaterial3D" id="Mat_ground"]
albedo_color = Color(0.32, 0.55, 0.3, 1)
roughness = 0.9

[sub_resource type="BoxMesh" id="Mesh_ground"]
size = Vector3(40, 1, 40)
material = SubResource("Mat_ground")

[sub_resource type="BoxShape3D" id="Shape_ground"]
size = Vector3(40, 1, 40)

[sub_resource type="StandardMaterial3D" id="Mat_box"]
albedo_color = Color(0.72, 0.5, 0.26, 1)
roughness = 0.7

[sub_resource type="BoxMesh" id="Mesh_box"]
size = Vector3(2, 2, 2)
material = SubResource("Mat_box")

[sub_resource type="StandardMaterial3D" id="Mat_player"]
albedo_color = Color(0.35, 0.62, 0.9, 1)
roughness = 0.35
metallic = 0.15

[sub_resource type="CapsuleMesh" id="Mesh_player"]
radius = 0.45
height = 1.8
material = SubResource("Mat_player")

[sub_resource type="CapsuleShape3D" id="Shape_player"]
radius = 0.45
height = 1.8

[sub_resource type="StandardMaterial3D" id="Mat_ramp"]
albedo_color = Color(0.55, 0.42, 0.72, 1)

[sub_resource type="BoxMesh" id="Mesh_ramp"]
size = Vector3(6, 0.4, 3)
material = SubResource("Mat_ramp")

[node name="Main" type="Node3D"]

[node name="WorldEnvironment" type="WorldEnvironment" parent="."]
environment = SubResource("Environment_main")

[node name="Sun" type="DirectionalLight3D" parent="."]
rotation = Vector3(-0.9, 0.7, 0)
light_color = Color(1, 0.96, 0.88, 1)
light_energy = 1.6
shadow_enabled = true

[node name="Ground" type="StaticBody3D" parent="."]
position = Vector3(0, -0.5, 0)

[node name="Mesh" type="MeshInstance3D" parent="Ground"]
mesh = SubResource("Mesh_ground")

[node name="Collision" type="CollisionShape3D" parent="Ground"]
shape = SubResource("Shape_ground")

[node name="Ramp" type="StaticBody3D" parent="."]
position = Vector3(-8, 0.6, -4)
rotation = Vector3(0, 0.4, -0.28)

[node name="Mesh" type="MeshInstance3D" parent="Ramp"]
mesh = SubResource("Mesh_ramp")

[node name="BoxA" type="StaticBody3D" parent="."]
position = Vector3(5, 1, -3)

[node name="Mesh" type="MeshInstance3D" parent="BoxA"]
mesh = SubResource("Mesh_box")

[node name="Spin" type="Node3D" parent="BoxA"]
script = ExtResource("2_spin")

[node name="BoxB" type="StaticBody3D" parent="."]
position = Vector3(8, 1, 3)
rotation = Vector3(0, 0.5, 0)

[node name="Mesh" type="MeshInstance3D" parent="BoxB"]
mesh = SubResource("Mesh_box")

[node name="BoxC" type="StaticBody3D" parent="."]
position = Vector3(-4, 1, 6)

[node name="Mesh" type="MeshInstance3D" parent="BoxC"]
mesh = SubResource("Mesh_box")

[node name="Player" type="CharacterBody3D" parent="."]
position = Vector3(0, 2, 0)
script = ExtResource("1_player")

[node name="Mesh" type="MeshInstance3D" parent="Player"]
mesh = SubResource("Mesh_player")

[node name="Collision" type="CollisionShape3D" parent="Player"]
shape = SubResource("Shape_player")

[node name="CameraRig" type="Node3D" parent="Player"]
position = Vector3(0, 1.6, 0)
rotation = Vector3(-0.35, 0, 0)

[node name="Camera3D" type="Camera3D" parent="Player/CameraRig"]
position = Vector3(0, 0.4, 5.5)
current = true
fov = 70.0
`;

const PROJECT_GODOT_2D = `; Engine configuration file.
config_version=5

[application]

config/name="Demo 2D — Aventura de plataformas"
run/main_scene="res://scenes/main.tscn"
config/features=PackedStringArray("4.4", "GL Compatibility")
config/icon="res://icon.svg"

[display]

window/size/viewport_width=1152
window/size/viewport_height=648
window/stretch/mode="canvas_items"
window/stretch/aspect="keep"

[rendering]

renderer/rendering_method="gl_compatibility"
environment/defaults/default_clear_color=Color(0.09, 0.11, 0.16, 1)

[physics]

common/physics_ticks_per_second=60
2d/default_gravity=980.0

[input]

move_left={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":65,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
move_right={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":68,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
jump={
"deadzone": 0.2,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":32,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}
`;

const SCRIPT_2D_PLAYER = `extends CharacterBody2D
## Controlador de plataformas: A/D o flechas, Espacio para saltar.

@export var speed: float = 320.0
@export var jump_velocity: float = -520.0
@export var gravity: float = 1400.0
@export var coyote_time: float = 0.12
@export var jump_buffer: float = 0.12

var _coyote: float = 0.0
var _buffer: float = 0.0
var _start: Vector2

func _ready() -> void:
	_start = position
	print("¡A por todas! A/D para moverte, Espacio para saltar.")

func _physics_process(delta: float) -> void:
	if is_on_floor():
		_coyote = coyote_time
	else:
		_coyote = max(0.0, _coyote - delta)
		velocity.y += gravity * delta
	if Input.is_action_just_pressed("jump"):
		_buffer = jump_buffer
	else:
		_buffer = max(0.0, _buffer - delta)
	if _buffer > 0.0 and _coyote > 0.0:
		velocity.y = jump_velocity
		_buffer = 0.0
		_coyote = 0.0
	var dir := Input.get_axis("move_left", "move_right")
	velocity.x = move_toward(velocity.x, dir * speed, 2200.0 * delta)
	move_and_slide()
	if position.y > 700.0:
		position = _start
		velocity = Vector2.ZERO

func _process(delta: float) -> void:
	if abs(velocity.x) > 5.0:
		$Sprite2D.flip_h = velocity.x < 0.0
`;

const SCRIPT_2D_HUD = `extends CanvasLayer
## HUD del jugador: muestra la distancia recorrida.

var _player: Node2D
var _label: Label

func _ready() -> void:
	_label = $Panel/Label
	_player = get_tree().get_first_node_in_group("player")

func _process(delta: float) -> void:
	if _player and _label:
		var distance: int = int(abs(_player.position.x) / 10.0)
		_label.text = "Distancia: " + str(distance) + " m"
`;

const SCENE_2D_MAIN = `[gd_scene load_steps=12 format=3 uid="uid://b2dmain01"]

[ext_resource type="Script" path="res://scripts/player.gd" id="1_player"]
[ext_resource type="Script" path="res://scripts/hud.gd" id="2_hud"]
[ext_resource type="Texture2D" path="res://icon.svg" id="3_icon"]
[ext_resource type="Texture2D" path="res://sprites/player.svg" id="4_player"]

[sub_resource type="RectangleShape2D" id="Shape_ground"]
size = Vector2(2400, 64)

[sub_resource type="RectangleShape2D" id="Shape_platform"]
size = Vector2(240, 32)

[sub_resource type="RectangleShape2D" id="Shape_player"]
size = Vector2(44, 64)

[sub_resource type="RectangleShape2D" id="Shape_coin"]
size = Vector2(28, 28)

[node name="Main" type="Node2D"]

[node name="Background" type="ColorRect" parent="."]
offset_left = 0.0
offset_top = 0.0
offset_right = 1152.0
offset_bottom = 648.0
color = Color(0.07, 0.09, 0.14, 1)
mouse_filter = 2

[node name="Stars" type="Node2D" parent="."]
position = Vector2(0, 0)

[node name="Ground" type="StaticBody2D" parent="."]
position = Vector2(600, 620)

[node name="Visual" type="ColorRect" parent="Ground"]
offset_left = -1200.0
offset_top = -32.0
offset_right = 1200.0
offset_bottom = 32.0
color = Color(0.2, 0.32, 0.24, 1)

[node name="Collision" type="CollisionShape2D" parent="Ground"]
shape = SubResource("Shape_ground")

[node name="Platform1" type="StaticBody2D" parent="."]
position = Vector2(380, 470)

[node name="Visual" type="ColorRect" parent="Platform1"]
offset_left = -120.0
offset_top = -16.0
offset_right = 120.0
offset_bottom = 16.0
color = Color(0.3, 0.45, 0.3, 1)

[node name="Collision" type="CollisionShape2D" parent="Platform1"]
shape = SubResource("Shape_platform")

[node name="Platform2" type="StaticBody2D" parent="."]
position = Vector2(680, 350)

[node name="Visual" type="ColorRect" parent="Platform2"]
offset_left = -120.0
offset_top = -16.0
offset_right = 120.0
offset_bottom = 16.0
color = Color(0.3, 0.45, 0.3, 1)

[node name="Collision" type="CollisionShape2D" parent="Platform2"]
shape = SubResource("Shape_platform")

[node name="Platform3" type="StaticBody2D" parent="."]
position = Vector2(960, 470)

[node name="Visual" type="ColorRect" parent="Platform3"]
offset_left = -120.0
offset_top = -16.0
offset_right = 120.0
offset_bottom = 16.0
color = Color(0.3, 0.45, 0.3, 1)

[node name="Collision" type="CollisionShape2D" parent="Platform3"]
shape = SubResource("Shape_platform")

[node name="Coin" type="Area2D" parent="."]
position = Vector2(680, 300)

[node name="Sprite" type="Sprite2D" parent="Coin"]
texture = ExtResource("3_icon")
scale = Vector2(0.3, 0.3)

[node name="Collision" type="CollisionShape2D" parent="Coin"]
shape = SubResource("Shape_coin")

[node name="Player" type="CharacterBody2D" parent="."]
position = Vector2(120, 500)
script = ExtResource("1_player")
groups = ["player"]

[node name="Sprite2D" type="Sprite2D" parent="Player"]
texture = ExtResource("4_player")
scale = Vector2(0.55, 0.55)

[node name="Collision" type="CollisionShape2D" parent="Player"]
shape = SubResource("Shape_player")

[node name="Camera2D" type="Camera2D" parent="Player"]
position = Vector2(0, -40)
position_smoothing_enabled = true
position_smoothing_speed = 6.0
zoom = Vector2(1.1, 1.1)

[node name="HUD" type="CanvasLayer" parent="."]
script = ExtResource("2_hud")

[node name="Panel" type="Panel" parent="HUD"]
offset_left = 18.0
offset_top = 18.0
offset_right = 300.0
offset_bottom = 66.0

[node name="Label" type="Label" parent="HUD/Panel"]
offset_left = 14.0
offset_top = 10.0
offset_right = 280.0
offset_bottom = 40.0
text = "Distancia: 0 m"
`;

const PROJECT_GODOT_UI = `; Engine configuration file.
config_version=5

[application]

config/name="Demo UI — Menú interactivo"
run/main_scene="res://scenes/menu.tscn"
config/features=PackedStringArray("4.4", "GL Compatibility")
config/icon="res://icon.svg"

[display]

window/size/viewport_width=1152
window/size/viewport_height=648
window/stretch/mode="canvas_items"

[rendering]

renderer/rendering_method="gl_compatibility"
environment/defaults/default_clear_color=Color(0.06, 0.07, 0.1, 1)
`;

const SCRIPT_UI_MENU = `extends Control
## Menú principal interactivo con ajustes en vivo.

@onready var title: Label = $Center/VBox/Title
@onready var start_button: Button = $Center/VBox/StartButton
@onready var volume: HSlider = $Center/VBox/VolumeRow/Volume
@onready var volume_label: Label = $Center/VBox/VolumeRow/Value
@onready var progress: ProgressBar = $Center/VBox/Progress
@onready var status: Label = $Center/VBox/Status

var _time: float = 0.0
var _running: bool = false

func _ready() -> void:
	start_button.pressed.connect(_on_start_pressed)
	volume.value_changed.connect(_on_volume_changed)
	volume.value = 65.0
	_on_volume_changed(65.0)
	status.text = "Pulsa Comenzar para iniciar la simulación"

func _on_start_pressed() -> void:
	_running = not _running
	start_button.text = "Pausar" if _running else "Comenzar"
	status.text = "Simulación en marcha" if _running else "En pausa"
	print("Botón pulsado. running=", _running)

func _on_volume_changed(value: float) -> void:
	volume_label.text = str(int(value)) + " %"
	AudioServer.set_bus_volume_db(0, linear_to_db(value / 100.0))

func _process(delta: float) -> void:
	if _running:
		_time += delta
		progress.value = fmod(_time * 12.0, 100.0)
		title.modulate = Color.from_hsv(fmod(_time * 0.08, 1.0), 0.35, 1.0)
`;

const SCENE_UI_MENU = `[gd_scene load_steps=3 format=3 uid="uid://buimenu01"]

[ext_resource type="Script" path="res://scripts/menu.gd" id="1_menu"]

[sub_resource type="StyleBoxFlat" id="Style_panel"]
bg_color = Color(0.12, 0.13, 0.16, 0.94)
border_width_left = 1
border_width_top = 1
border_width_right = 1
border_width_bottom = 1
border_color = Color(0.28, 0.3, 0.36, 1)
corner_radius_top_left = 10
corner_radius_top_right = 10
corner_radius_bottom_right = 10
corner_radius_bottom_left = 10

[node name="Menu" type="Control"]
layout_mode = 3
anchors_preset = 15
anchor_right = 1.0
anchor_bottom = 1.0
script = ExtResource("1_menu")

[node name="Background" type="ColorRect" parent="."]
layout_mode = 1
anchors_preset = 15
anchor_right = 1.0
anchor_bottom = 1.0
color = Color(0.05, 0.06, 0.09, 1)

[node name="Center" type="CenterContainer" parent="."]
layout_mode = 1
anchors_preset = 15
anchor_right = 1.0
anchor_bottom = 1.0

[node name="VBox" type="VBoxContainer" parent="Center"]
custom_minimum_size = Vector2(520, 0)
theme_override_constants/separation = 14

[node name="Title" type="Label" parent="Center/VBox"]
text = "GODOT 4 WEB"
horizontal_alignment = 1
theme_override_font_sizes/font_size = 42

[node name="Subtitle" type="Label" parent="Center/VBox"]
text = "Demo del sistema de UI (Control)"
horizontal_alignment = 1
modulate = Color(0.65, 0.7, 0.78, 1)

[node name="StartButton" type="Button" parent="Center/VBox"]
custom_minimum_size = Vector2(0, 44)
text = "Comenzar"

[node name="VolumeRow" type="HBoxContainer" parent="Center/VBox"]
theme_override_constants/separation = 12

[node name="VolumeLabel" type="Label" parent="Center/VBox/VolumeRow"]
text = "Volumen"
custom_minimum_size = Vector2(90, 0)

[node name="Volume" type="HSlider" parent="Center/VBox/VolumeRow"]
size_flags_horizontal = 3
value = 65.0

[node name="Value" type="Label" parent="Center/VBox/VolumeRow"]
text = "65 %"
custom_minimum_size = Vector2(56, 0)
horizontal_alignment = 2

[node name="Progress" type="ProgressBar" parent="Center/VBox"]
custom_minimum_size = Vector2(0, 26)
value = 0.0

[node name="Status" type="Label" parent="Center/VBox"]
text = "Pulsa Comenzar para iniciar la simulación"
horizontal_alignment = 1
modulate = Color(0.6, 0.8, 0.65, 1)
`;

const PLAYER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="96" viewBox="0 0 64 96">
  <rect x="14" y="2" width="36" height="92" rx="14" fill="#5aa0d8"/>
  <circle cx="32" cy="28" r="13" fill="#ffffff"/>
  <rect x="22" y="46" width="20" height="26" rx="8" fill="#ffffff"/>
</svg>`;

const README = `# Godot 4 Web — Clon del motor

Este proyecto se ejecuta en el navegador con el motor Godot 4 Web, una reimplementación
completa de la API y el editor de Godot 4 en JavaScript.

- Escenas: \`.tscn\` (formato texto de Godot 4)
- Scripts: \`.gd\` (GDScript interpretado)
- Recursos: \`.tres\`, texturas, audio y mallas
- Física 2D y 3D propias, animación, audio y navegación

Pulsa **F5** para ejecutar el proyecto o **F6** para ejecutar solo la escena actual.
`;

const FILES_3D = {
  'project.godot': PROJECT_GODOT_3D,
  'icon.svg': ICON,
  'sprites/player.svg': ICON_PLAYER,
  'scenes/main.tscn': SCENE_3D_MAIN,
  'scripts/player.gd': SCRIPT_3D_PLAYER,
  'scripts/spin.gd': SCRIPT_3D_SPIN,
  'README.md': README,
};

const FILES_2D = {
  'project.godot': PROJECT_GODOT_2D,
  'icon.svg': ICON,
  'sprites/player.svg': PLAYER_SVG,
  'scenes/main.tscn': SCENE_2D_MAIN,
  'scripts/player.gd': SCRIPT_2D_PLAYER,
  'scripts/hud.gd': SCRIPT_2D_HUD,
  'README.md': README,
};

const FILES_UI = {
  'project.godot': PROJECT_GODOT_UI,
  'icon.svg': ICON,
  'scenes/menu.tscn': SCENE_UI_MENU,
  'scripts/menu.gd': SCRIPT_UI_MENU,
  'README.md': README,
};

const FILES_EMPTY = {
  'project.godot': PROJECT_GODOT_UI.replace(/config\/name="[^"]*"/, 'config/name="Proyecto vacío"').replace('run/main_scene="res://scenes/menu.tscn"', 'run/main_scene="res://main.tscn"'),
  'icon.svg': ICON,
  'main.tscn': `[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n`,
  'README.md': README,
};

export const TEMPLATES = {
  empty: { name: 'Proyecto vacío', icon: 'icon.svg', files: FILES_EMPTY, description: 'Una escena 3D vacía con la configuración mínima.' },
  '2d': { name: 'Juego 2D', icon: 'icon.svg', files: FILES_2D, description: 'Personaje, plataformas, cámara y HUD.' },
  '3d': { name: 'Juego 3D', icon: 'icon.svg', files: FILES_3D, description: 'Escena 3D con física, luces y cámara.' },
  ui: { name: 'Aplicación UI', icon: 'icon.svg', files: FILES_UI, description: 'Menú con controles, contenedores y estilos.' },
  parkour: { name: 'Neon Parkour — 2.5D', icon: 'icon.svg', files: PARKOUR_PROJECT.files, description: 'Parkour lateral con profundidad 3D, saltos y láseres.' },
};

export const DEFAULT_PROJECTS = [
  {
    id: 'demo_3d',
    name: 'Demo 3D — Isla de plataformas',
    template: '3d',
    description: 'Personaje 3D con física, cámara en tercera persona y cajas giratorias.',
    files: FILES_3D,
    icon: 'icon.svg',
    tags: ['3D', 'Física'],
  },
  {
    id: 'demo_2d',
    name: 'Demo 2D — Aventura de plataformas',
    template: '2d',
    description: 'Plataformas con CharacterBody2D, cámara con suavizado y HUD.',
    files: FILES_2D,
    icon: 'icon.svg',
    tags: ['2D', 'Plataformas'],
  },
  {
    id: 'demo_ui',
    name: 'Demo UI — Menú interactivo',
    template: 'ui',
    description: 'Sistema de Control con contenedores, botones, sliders y barras.',
    files: FILES_UI,
    icon: 'icon.svg',
    tags: ['UI', 'Control'],
  },
  PARKOUR_PROJECT,
];

export { ICON, ICON_PLAYER, PLAYER_SVG };
