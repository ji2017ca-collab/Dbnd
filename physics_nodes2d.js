/** Nodos físicos 2D básicos compatibles con escenas TSCN. */
import { Node2D } from '../core/node.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2 } from '../core/variant.js';
export class StaticBody2D extends Node2D {}
export class AnimatableBody2D extends StaticBody2D {}
export class CharacterBody2D extends Node2D {
  constructor() { super(); this.velocity = new Vector2(); this.floor_snap_length = 0; this.up_direction = new Vector2(0, -1); }
  move_and_slide() { this.position = this.position.add(this.velocity.mul(1 / 60)); if (this.position.y > 0) { this.position.y = 0; this.velocity.y = 0; } return true; }
  is_on_floor() { return this.position.y >= -0.001; }
}
export class RigidBody2D extends Node2D { constructor() { super(); this.linear_velocity = new Vector2(); this.gravity_scale = 1; } }
export class Area2D extends Node2D { constructor() { super(); this.monitoring = true; this.monitorable = true; } }
export class CollisionShape2D extends Node2D { constructor() { super(); this.shape = null; } }
for (const [cls, name, base] of [[StaticBody2D,'StaticBody2D','Node2D'],[AnimatableBody2D,'AnimatableBody2D','StaticBody2D'],[CharacterBody2D,'CharacterBody2D','Node2D'],[RigidBody2D,'RigidBody2D','Node2D'],[Area2D,'Area2D','Node2D'],[CollisionShape2D,'CollisionShape2D','Node2D']]) ClassDB.register_class(cls,{name,base,category:'Nodos 2D',icon:'node2d'});
