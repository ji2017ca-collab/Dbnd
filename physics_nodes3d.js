/** Nodos físicos 3D básicos compatibles con escenas TSCN. */
import { Node3D } from '../core/node.js';
import { ClassDB } from '../core/class_db.js';
import { Vector3 } from '../core/variant.js';
export class StaticBody3D extends Node3D {}
export class AnimatableBody3D extends StaticBody3D {}
export class CharacterBody3D extends Node3D {
  constructor() { super(); this.velocity = new Vector3(); this.up_direction = new Vector3(0, 1, 0); this.floor_snap_length = 0; }
  move_and_slide() { this.position = this.position.add(this.velocity.mul(1 / 60)); if (this.position.y < 0) { this.position.y = 0; this.velocity.y = 0; } return true; }
  is_on_floor() { return this.position.y <= 0.001; }
}
export class RigidBody3D extends Node3D { constructor() { super(); this.linear_velocity = new Vector3(); this.gravity_scale = 1; this.freeze = false; } }
export class Area3D extends Node3D { constructor() { super(); this.monitoring = true; this.monitorable = true; } }
export class CollisionShape3D extends Node3D { constructor() { super(); this.shape = null; } }
for (const [cls, name, base] of [[StaticBody3D,'StaticBody3D','Node3D'],[AnimatableBody3D,'AnimatableBody3D','StaticBody3D'],[CharacterBody3D,'CharacterBody3D','Node3D'],[RigidBody3D,'RigidBody3D','Node3D'],[Area3D,'Area3D','Node3D'],[CollisionShape3D,'CollisionShape3D','Node3D']]) ClassDB.register_class(cls,{name,base,category:'Nodos 3D',icon:'node3d'});
