import { parse } from '../engine/script/gdscript_parser.js';
import { dump } from '../engine/script/gdscript_ast.js';

const src = `@tool
extends Node
class_name Player

@export_range(0, 100) var health: int = 100
@onready var sprite = $Sprite2D
const MAX = 10
static var contador = 0
signal died(reason: String)

enum Estado { IDLE, RUN = 2 }
enum { A, B }

class Inventario extends RefCounted:
	var items: Array = []
	func add(item):
		items.append(item)
		return items.size()

func _ready() -> void:
	var arr := [1, 2, 3]
	var d = {"a": 1, "b": &"x"}
	var s = """hola
mundo"""
	for i in range(3):
		if i == 0:
			print("cero")
		elif i == 1:
			continue
		else:
			break
	while health > 0:
		health -= 1
	match health:
		0, 1:
			print("bajo")
		var x when x > 10:
			print(x)
		[1, var y, ..]:
			print(y)
		{"a": var v, ..}:
			print(v)
		_:
			pass
	var f = func(a, b = 2): return a * b
	var g = func(n):
		return n + 1
	var r = await get_tree().create_timer(0.1).timeout
	var t = 1 if health > 0 else -1
	print($Sprite2D, %Unique, ^"a/b", super._ready(), self.name, f.call(2))
	assert(health >= 0, "negativo")
`;
const prog = parse(src, 'res://player.gd');
console.log(dump(prog));
