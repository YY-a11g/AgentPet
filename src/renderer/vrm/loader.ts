// Singleton GLTFLoader factory with VRM + MToon + VRMAnimation plugins.
// NOTICE: Ported from @proj-airi/stage-ui-three composables/vrm/loader.ts.
// Adapted to CJS require() style for Electron renderer process.
//
// The loader is created once and reused for all VRM loads.
// MToon material support is applied via MToonMaterialLoaderPlugin
// during the loader stage so three-vrm can generate the correct
// dual-material/groups structure for built-in outlines.

// ---- Lazy-loaded modules ----
let VRMLoaderPlugin: any = null;
let VRMAnimationLoaderPlugin: any = null;
let MToonMaterialLoaderPlugin: any = null;
let MToonMaterialOutlineWidthMode: any = null;

function ensurePlugins(): void {
  if (VRMLoaderPlugin) return;
  try {
    const vrmMod = require('@pixiv/three-vrm');
    VRMLoaderPlugin = vrmMod.VRMLoaderPlugin;
    MToonMaterialLoaderPlugin = vrmMod.MToonMaterialLoaderPlugin;
    MToonMaterialOutlineWidthMode = vrmMod.MToonMaterialOutlineWidthMode;
  } catch (e: any) {
    console.error('[VRM] Failed to load @pixiv/three-vrm:', e.message);
    throw e;
  }
  try {
    const animMod = require('@pixiv/three-vrm-animation');
    VRMAnimationLoaderPlugin = animMod.VRMAnimationLoaderPlugin;
  } catch (e: any) {
    console.warn('[VRM] @pixiv/three-vrm-animation not available — .vrma loading disabled');
  }
}

// ---- Singleton GLTFLoader ----
let loader: any = null;

// NOTICE: This is an experimental option to enable fallback outline for all
// materials regardless of the original outline settings.
const AIRI_ALL_OUTLINE = false;

/**
 * Create an MToon material plugin that optionally injects outline fallback
 * settings for materials without built-in outlines.
 *
 * Ported from airi-main loader.ts lines 19-105.
 */
function createMToonPlugin(parser: any): any {
  // NOTICE: We extend MToonMaterialLoaderPlugin via prototype chaining
  // rather than `class extends` + `override` because the base class is
  // loaded via CJS require() and TypeScript sees it as `any`.
  const plugin = new MToonMaterialLoaderPlugin(parser);

  if (!AIRI_ALL_OUTLINE) return plugin;

  const _originalBeforeRoot = plugin.beforeRoot.bind(plugin);
  const _originalExtendMaterialParams = plugin.extendMaterialParams.bind(plugin);
  let _outlineFallbackSettings: any;

  plugin.beforeRoot = async function () {
    await _originalBeforeRoot();

    const materials = (parser.json as { materials?: unknown[] }).materials;
    if (!materials?.length) return;

    const groupedWidthFactors = new Map<any, number[]>();

    for (let i = 0; i < materials.length; i++) {
      const ext = plugin._getMToonExtension(i);
      if (!ext) continue;
      if (typeof ext.outlineWidthMode !== 'string') continue;
      if (ext.outlineWidthMode === MToonMaterialOutlineWidthMode.None) continue;
      if (typeof ext.outlineWidthFactor !== 'number' || ext.outlineWidthFactor <= 0) continue;

      const mode = ext.outlineWidthMode;
      const factors = groupedWidthFactors.get(mode) ?? [];
      factors.push(ext.outlineWidthFactor);
      groupedWidthFactors.set(mode, factors);
    }

    if (groupedWidthFactors.size === 0) return;

    let dominantMode: any;
    let dominantFactors: number[] = [];

    for (const [mode, factors] of groupedWidthFactors) {
      if (factors.length <= dominantFactors.length) continue;
      dominantMode = mode;
      dominantFactors = factors;
    }

    if (!dominantMode || dominantFactors.length === 0) return;

    const avg = dominantFactors.reduce((s, v) => s + v, 0) / dominantFactors.length;
    _outlineFallbackSettings = { mode: dominantMode, widthFactor: avg };
  };

  plugin.extendMaterialParams = function (materialIndex: number, materialParams: Record<string, any>) {
    const pending = _originalExtendMaterialParams(materialIndex, materialParams);

    if (!AIRI_ALL_OUTLINE) return pending;

    const ext = plugin._getMToonExtension(materialIndex);
    if (!ext) return pending;

    const hasOutline = typeof ext.outlineWidthMode === 'string'
      && ext.outlineWidthMode !== MToonMaterialOutlineWidthMode.None
      && typeof ext.outlineWidthFactor === 'number'
      && ext.outlineWidthFactor > 0;
    if (hasOutline) return pending;

    if (!_outlineFallbackSettings) return pending;

    materialParams.outlineWidthMode = _outlineFallbackSettings.mode;
    materialParams.outlineWidthFactor = _outlineFallbackSettings.widthFactor;

    return pending;
  };

  return plugin;
}

/**
 * Return a shared GLTFLoader registered with VRM, MToon, and VRMAnimation plugins.
 * The loader is created once and reused for all VRM loads.
 */
export function useVRMLoader(): any {
  if (loader) return loader;

  ensurePlugins();

  // GLTFLoader CJS bundle — see scripts/bundle-gltf-cjs.js
  const gltfMod: any = require('../vendor/GLTFLoader.cjs.js');
  const GLTFLoader: any = gltfMod.GLTFLoader;

  loader = new GLTFLoader();
  loader.crossOrigin = 'anonymous';

  // Register VRM loader plugin with MToon material support.
  // NOTICE: Keep the ALL_OUTLINE policy inside the loader stage so three-vrm
  // itself can decide whether to generate the built-in outline layer. This
  // avoids rebuilding the same-mesh dual-material/groups structure later.
  loader.register((parser: any) => {
    const mtoonPlugin = createMToonPlugin(parser);
    return new VRMLoaderPlugin(parser, {
      autoUpdateHumanBones: true,
      mtoonMaterialPlugin: mtoonPlugin,
    });
  });

  // Register VRMAnimation loader plugin for .vrma files
  if (VRMAnimationLoaderPlugin) {
    try {
      loader.register((parser: any) => new VRMAnimationLoaderPlugin(parser));
    } catch (_) {
      // VRMAnimationLoaderPlugin may not be constructable in this version
    }
  }

  return loader;
}
