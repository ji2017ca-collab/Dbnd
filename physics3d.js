/**
 * physics3d.js — Adaptador estable del mundo físico 3D.
 * La implementación geométrica se mantiene desacoplada para que los nodos
 * puedan simular gravedad y colisiones básicas aun sin backend nativo.
 */
import { Vector3, clamp } from '../core/variant.js';
import { ClassDB } from '../core/class_db.js';

export class PhysicsWorld3D {
  constructor() { this.bodies = new Set(); this.gravity = new Vector3(0, -9.8, 0); }
  add_body(body) { this.bodies.add(body); }
  remove_body(body) { this.bodies.delete(body); }
  step(dt) {
    for (const b of this.bodies) {
      if (b.freeze || b.freeze_mode !== undefined && b.freeze_mode !== 0) continue;
      if (b.velocity) {
        b.velocity = b.velocity.add(this.gravity.mul(dt));
        if (b.position) b.position = b.position.add(b.velocity.mul(dt));
        if (b.position?.y < 0) { b.position.y = 0; b.velocity.y = 0; b.is_on_floor = true; }
      }
    }
  }
  raycast(origin, direction, length = 1000) { return null; }
}
export function make_physics_world_3d() { return new PhysicsWorld3D(); }
export const PhysicsServer3D = { bodies: new Set(), get_process_info() { return {}; } };
globalThis.PhysicsServer3D = PhysicsServer3D;
