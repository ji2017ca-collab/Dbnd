/**
 * three_bridge.js — Puente perezoso con Three.js.
 *
 * Los recursos no importan `three` de forma estática para que el motor pueda cargarse
 * en Node (pruebas) sin importmap. El renderizador llama a `set_three_module(THREE)`
 * al arrancar; hasta entonces `get_three_module()` devuelve `null` y los métodos
 * `__to_three()` generan descriptores planos que se pueden convertir más tarde.
 */

let _three = null;
let _import_promise = null;

/** Registra el módulo THREE ya importado por el renderizador. */
export function set_three_module(three) {
  _three = three || null;
  return _three;
}

/** Módulo THREE disponible (o `globalThis.__three` como respaldo). */
export function get_three_module() {
  return _three || globalThis.__three || null;
}

/** Importa `three` dinámicamente (falla silenciosamente fuera del navegador). */
export async function import_three() {
  if (_three) return _three;
  if (!_import_promise) {
    _import_promise = import('three')
      .then(m => { _three = m; return m; })
      .catch((e) => { _import_promise = null; console.warn('[recursos] Three.js no disponible:', e?.message || e); return null; });
  }
  return _import_promise;
}

/** ¿Está Three.js listo para construir objetos? */
export function has_three() { return !!get_three_module(); }

/** Crea una textura THREE a partir de un canvas (o null). */
export function three_texture_from_canvas(canvas, opts = {}) {
  const THREE = get_three_module();
  if (!THREE || !canvas) return null;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = opts.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
