/** ResourceSaver compatible con el VirtualFS del editor. */
import { write_tscn } from './tscn.js';
export class ResourceSaver {
  static save(resource, path, flags = 0) {
    const fs = globalThis.__fs;
    if (!fs) return 1;
    let text = resource?.source_text || '';
    if (path.endsWith('.tscn') && resource?.get_state) text = write_tscn(resource.get_state());
    fs.write_file(path, text);
    resource.resource_path = path;
    return 0;
  }
  static get_recognized_extensions(resource) { return resource?.constructor?.__class === 'PackedScene' ? ['tscn'] : ['tres', 'res']; }
}
globalThis.ResourceSaver = ResourceSaver;
