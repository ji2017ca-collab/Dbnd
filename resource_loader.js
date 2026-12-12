/** ResourceLoader compatible con el VirtualFS del editor. */
import { Resource } from '../core/object.js';
import { PackedScene } from './packed_scene.js';
import { parse_tscn } from './tscn.js';

export class ResourceLoader {
  static load(path, typeHint = '', cacheMode = 1) {
    const fs = globalThis.__fs;
    if (!fs?.exists(path)) return null;
    const text = fs.read_text(path);
    if (path.endsWith('.tscn') || typeHint === 'PackedScene') {
      const scene = new PackedScene();
      try { scene.set_state(parse_tscn(text, path)); } catch (e) { scene.__load_error = e; }
      scene.resource_path = path;
      return scene;
    }
    const r = new Resource();
    r.resource_path = path;
    r.source_text = text;
    return r;
  }
  static exists(path, typeHint = '') { return !!globalThis.__fs?.exists(path); }
  static get_recognized_extensions_for_type(type) { return type === 'PackedScene' ? ['tscn', 'scn'] : []; }
}
export const ResourceLoaderSingleton = ResourceLoader;
globalThis.ResourceLoader = ResourceLoader;
