const ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="26" fill="#151b52"/><path d="M18 94h92" stroke="#35d7ff" stroke-width="8"/><path d="M30 86l18-32 16 20 14-38 20 50" fill="none" stroke="#ff3f81" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="84" cy="36" r="8" fill="#ffd34e"/></svg>`;

const PROJECT = `; Godot 4 Web — Neon Parkour 2.5D
config_version=5

[application]
config/name="Neon Parkour — 2.5D"
run/main_scene="res://scenes/parkour.tscn"
config/features=PackedStringArray("4.4", "GL Compatibility")
config/icon="res://icon.svg"

[display]
window/size/viewport_width=1280
window/size/viewport_height=720
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"

[rendering]
renderer/rendering_method="gl_compatibility"
environment/defaults/default_clear_color=Color(0.02, 0.03, 0.09, 1)

[physics]
common/physics_ticks_per_second=60
3d/default_gravity=22.0

[input]
move_left={"deadzone":0.2,"events":[Object(InputEventKey,"physical_keycode":65)]}
move_right={"deadzone":0.2,"events":[Object(InputEventKey,"physical_keycode":68)]}
jump={"deadzone":0.2,"events":[Object(InputEventKey,"physical_keycode":32)]}
`;

const PLAYER = `extends CharacterBody3D
## Parkour 2.5D: A/D o flechas para correr, Espacio para saltar.
@export var run_speed: float = 8.0
@export var jump_velocity: float = 10.5
@export var gravity: float = 24.0
func _physics_process(delta: float) -> void:
    if not is_on_floor(): velocity.y -= gravity * delta
    var axis := Input.get_axis("move_left", "move_right")
    if abs(axis) < 0.05: axis = 1.0
    velocity.x = move_toward(velocity.x, axis * run_speed, 28.0 * delta)
    velocity.z = 0.0
    if Input.is_action_just_pressed("jump") and is_on_floor(): velocity.y = jump_velocity
    move_and_slide()
    position.z = 0.0
    if position.y < -8.0:
        position = Vector3(-10.0, 2.0, 0.0)
        velocity = Vector3.ZERO
`;

const SPIN = `extends Node3D
@export var spin_speed: float = 2.5
func _process(delta: float) -> void:
    rotate_z(spin_speed * delta)
`;

const SCENE = `[gd_scene load_steps=13 format=3 uid="uid://parkour25d01"]

[ext_resource type="Script" path="res://scripts/parkour_player.gd" id="1_player"]
[ext_resource type="Script" path="res://scripts/parkour_spin.gd" id="2_spin"]

[sub_resource type="Environment" id="Environment_parkour"]
background_mode = 1
background_color = Color(0.02, 0.03, 0.09, 1)
ambient_light_source = 3
ambient_light_color = Color(0.32, 0.42, 0.85, 1)
ambient_light_energy = 1.2
fog_enabled = true
fog_light_color = Color(0.06, 0.1, 0.3, 1)
fog_density = 0.008

[sub_resource type="StandardMaterial3D" id="Mat_floor"]
albedo_color = Color(0.04, 0.12, 0.25, 1)
emission_enabled = true
emission = Color(0.01, 0.15, 0.35, 1)
emission_energy_multiplier = 1.5
[sub_resource type="BoxMesh" id="Mesh_floor"]
size = Vector3(44, 1, 5)
material = SubResource("Mat_floor")
[sub_resource type="BoxShape3D" id="Shape_floor"]
size = Vector3(44, 1, 5)

[sub_resource type="StandardMaterial3D" id="Mat_platform"]
albedo_color = Color(0.08, 0.52, 0.75, 1)
emission_enabled = true
emission = Color(0.01, 0.25, 0.5, 1)
emission_energy_multiplier = 1.8
[sub_resource type="BoxMesh" id="Mesh_platform"]
size = Vector3(4, 0.65, 3)
material = SubResource("Mat_platform")
[sub_resource type="BoxShape3D" id="Shape_platform"]
size = Vector3(4, 0.65, 3)

[sub_resource type="StandardMaterial3D" id="Mat_danger"]
albedo_color = Color(0.95, 0.04, 0.25, 1)
emission_enabled = true
emission = Color(0.7, 0.01, 0.05, 1)
emission_energy_multiplier = 2.2
[sub_resource type="BoxMesh" id="Mesh_danger"]
size = Vector3(0.3, 3.2, 0.3)
material = SubResource("Mat_danger")

[sub_resource type="StandardMaterial3D" id="Mat_player"]
albedo_color = Color(1, 0.78, 0.12, 1)
emission_enabled = true
emission = Color(0.55, 0.2, 0.01, 1)
emission_energy_multiplier = 1.5
[sub_resource type="CapsuleMesh" id="Mesh_player"]
radius = 0.42
height = 1.7
material = SubResource("Mat_player")
[sub_resource type="CapsuleShape3D" id="Shape_player"]
radius = 0.42
height = 1.7

[node name="NeonParkour25D" type="Node3D"]
[node name="WorldEnvironment" type="WorldEnvironment" parent="."]
environment = SubResource("Environment_parkour")
[node name="Moon" type="DirectionalLight3D" parent="."]
rotation = Vector3(-0.8, -0.55, 0)
light_color = Color(0.55, 0.72, 1, 1)
light_energy = 1.5
shadow_enabled = true
[node name="Fill" type="OmniLight3D" parent="."]
position = Vector3(0, 5, 3)
light_color = Color(0.8, 0.16, 0.9, 1)
light_energy = 5.0
omni_range = 24.0

[node name="Floor" type="StaticBody3D" parent="."]
position = Vector3(0, -0.5, 0)
[node name="Mesh" type="MeshInstance3D" parent="Floor"]
mesh = SubResource("Mesh_floor")
[node name="Collision" type="CollisionShape3D" parent="Floor"]
shape = SubResource("Shape_floor")

[node name="PlatformA" type="StaticBody3D" parent="."]
position = Vector3(-4.5, 2, 0)
[node name="Mesh" type="MeshInstance3D" parent="PlatformA"]
mesh = SubResource("Mesh_platform")
[node name="Collision" type="CollisionShape3D" parent="PlatformA"]
shape = SubResource("Shape_platform")
[node name="PlatformB" type="StaticBody3D" parent="."]
position = Vector3(1.5, 4, 0)
[node name="Mesh" type="MeshInstance3D" parent="PlatformB"]
mesh = SubResource("Mesh_platform")
[node name="Collision" type="CollisionShape3D" parent="PlatformB"]
shape = SubResource("Shape_platform")
[node name="PlatformC" type="StaticBody3D" parent="."]
position = Vector3(7, 2.6, 0)
[node name="Mesh" type="MeshInstance3D" parent="PlatformC"]
mesh = SubResource("Mesh_platform")
[node name="Collision" type="CollisionShape3D" parent="PlatformC"]
shape = SubResource("Shape_platform")

[node name="Laser" type="Node3D" parent="."]
position = Vector3(4.4, 2, 0)
script = ExtResource("2_spin")
[node name="BarA" type="MeshInstance3D" parent="Laser"]
mesh = SubResource("Mesh_danger")
[node name="BarB" type="MeshInstance3D" parent="Laser"]
rotation = Vector3(0, 0, 1.5708)
mesh = SubResource("Mesh_danger")

[node name="Player" type="CharacterBody3D" parent="."]
position = Vector3(-10, 1.3, 0)
script = ExtResource("1_player")
[node name="Mesh" type="MeshInstance3D" parent="Player"]
mesh = SubResource("Mesh_player")
[node name="Collision" type="CollisionShape3D" parent="Player"]
shape = SubResource("Shape_player")

[node name="Camera3D" type="Camera3D" parent="."]
position = Vector3(0, 7.5, 30)
rotation = Vector3(-0.16, 0, 0)
current = true
fov = 50.0
`;

export const PARKOUR_PROJECT = {
  id: 'demo_parkour',
  name: 'Neon Parkour — 2.5D',
  template: 'parkour',
  description: 'Juego de parkour lateral con profundidad 3D, saltos, plataformas y láser giratorio.',
  tags: ['2.5D', 'Parkour', 'Física'],
  icon: 'icon.svg',
  files: {
    'project.godot': PROJECT,
    'icon.svg': ICON,
    'scenes/parkour.tscn': SCENE,
    'scripts/parkour_player.gd': PLAYER,
    'scripts/parkour_spin.gd': SPIN,
    'README.md': '# Neon Parkour 2.5D\n\nA/D o flechas para correr. Espacio para saltar. Llega al final del circuito.\n',
  },
};
