# GODOT 4 WEB — Contratos de arquitectura

Reimplementación completa de Godot 4 en JavaScript (ES modules) + WebGL (Three.js) + Canvas2D.
No hay paso de compilación. El navegador carga `index.html` que importa `engine/main.js`.

## Convenciones obligatorias

- Módulos ES (`export class ...`), rutas relativas. Sin dependencias externas salvo `vendor/three.module.js`
  (import `three` resuelto por importmap) y `vendor/OrbitControls.js` (importa `three/addons/...`).
- Comentarios y textos de interfaz en español. Identificadores de API iguales a Godot (snake_case).
- Toda clase de nodo/recurso se registra con `ClassDB.register_class(Clase, {...})` al final del archivo.
- Propiedades serializables declaradas en `properties` con `{name, type, default: () => valor}`.
- Las clases se importan desde `engine/core/*.js`:
  - `variant.js`: Vector2, Vector3, Color, Rect2, Transform2D, Transform3D, Basis, Quaternion,
    AABB, Plane, Callable, Signal, NodePath, Variant, TAU, deg_to_rad...
  - `object.js`: Object, Resource, RefCounted, print, push_error, NOTIFICATION_*.
  - `class_db.js`: ClassDB, convert_value, parse_literal.
  - `node.js`: Node, CanvasItem, Node2D, Node3D, CanvasLayer, Viewport, Window.
  - `scene_tree.js`: SceneTree, SceneTreeTimer, Tween.
  - `input.js`: Input, InputEvent*, InputMap, KEY_*.
  - `engine.js`: Engine, Time, OS, ProjectSettings, Performance, DisplayServer.
- Ningún módulo toca el DOM al importarse (solo dentro de métodos). El motor debe poder cargarse en
  headless con Chromium sin errores.

## Contrato de Node (resumen)

```js
node.name                       // string
node.get_class()                // string
node.get_parent() / get_children() / add_child(n) / remove_child(n)
node.get_node("A/B")            // lanza si no existe; get_node_or_null devuelve null
node.get("position") / node.set("position", v)   // conversión por ClassDB
node.call("method", ...args) / node.callv("method", [args])
node.connect("signal", new Callable(node, "metodo"))
node.emit_signal("signal", ...args)
node.get_tree()                 // SceneTree o null
node.queue_free()
node.set_process(true) / set_physics_process(true)
node.__script_instance          // instancia GDScript adjunta (has_method/call_method/get_member)
```

`Node3D` expone `position: Vector3`, `rotation: Vector3` (radianes), `scale: Vector3`,
`get_global_transform()`, `set_global_transform()`, `get_global_position()`, `look_at()`.
`Node2D` expone `position: Vector2`, `rotation` (rad), `scale: Vector2`, `get_global_transform()`.

## Contrato de escena (editor ↔ motor)

- El editor mantiene un `SceneTree` propio (`globalThis.__tree`) y un `current_scene` (Node).
- El editor reconstruye el árbol desde `.tscn` con `PackedScene.instantiate()`.
- El editor 3D usa `engine/render/renderer3d.js` (Three.js) con su propio canvas y cámara de editor.
- El editor 2D usa `engine/render/renderer2d.js` (Canvas2D) con la cámara del juego/editor.
- Los Control se renderizan a un overlay DOM (`#ui-layer`) mediante `engine/control/control.js`.
- `globalThis.__gd_print(text)`, `__gd_error(text)`, `__gd_warning(text)` alimentan la consola del editor.

## Módulos y responsables

| Módulo | Archivos | Estado |
|---|---|---|
| Núcleo Variant/Object/ClassDB/Node | `engine/core/*.js` | base escrita |
| GDScript | `engine/script/*.js` | delegado |
| Física 2D/3D | `engine/physics/*.js` | delegado |
| Control/UI | `engine/control/*.js` | delegado |
| Recursos y .tscn | `engine/resources/*.js` | delegado |
| Nodos y render 3D | `engine/scene/nodes3d.js`, `engine/render/renderer3d.js` | delegado |
| Nodos y render 2D | `engine/scene/nodes2d.js`, `engine/render/renderer2d.js` | propio |
| Editor | `engine/editor/*.js`, `css/*.css` | propio |
| Animación/Audio/Navegación | `engine/animation/*.js`, `engine/audio/*.js` | propio |

## Formato .tscn (Godot 4, simplificado pero compatible)

```
[gd_scene load_steps=3 format=3 uid="uid://abc"]

[ext_resource type="Script" path="res://player.gd" id="1_xyz"]
[ext_resource type="Texture2D" path="res://icon.svg" id="2_abc"]

[sub_resource type="RectangleShape2D" id="RectangleShape2D_1"]
size = Vector2(64, 64)

[node name="Player" type="CharacterBody2D"]
script = ExtResource("1_xyz")

[node name="Collision" type="CollisionShape2D" parent="."]
shape = SubResource("RectangleShape2D_1")
```

## Reglas de calidad

- Sin `eval`/`new Function` salvo el intérprete GDScript (que compila a closures propios).
- Manejo de errores: `push_error()` y `console.error`, nunca dejar caer el bucle principal.
- Comentar en español las decisiones no obvias.
- Rendimiento: evitar asignaciones por frame en rutas calientes (física, render).
