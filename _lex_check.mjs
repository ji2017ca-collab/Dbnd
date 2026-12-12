import { tokenize } from '../engine/script/gdscript_lexer.js';

const src = `extends Node
class_name Player
@export var speed: float = 200.0
@onready var sprite = $Sprite2D
signal died(reason)

func _ready() -> void:
	var arr = [1, 2, 3]
	for i in range(10):
		if i % 2 == 0:
			print("par ", i, arr[0])
		elif i > 5:
			pass
		else:
			print('impar')
	var d = {"a": 1, "b": &"nombre"}
	var s = """texto
multilinea"""
	await get_tree().create_timer(1.0).timeout
	var n = -2 ** 2
	var t = 1 if n > 0 else 0
	print(%Unique, ^"a/b", d.a, self.name)
`;
for (const t of tokenize(src, 'test.gd')) console.log(t.line, t.column, t.type, JSON.stringify(t.value));
