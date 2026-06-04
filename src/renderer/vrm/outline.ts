// View-space outline patch for MToon materials.
// NOTICE: Ported from @proj-airi/stage-ui-three composables/vrm/outline.ts.
//
// The built-in MToon outline extrudes in object space, which looks incorrect
// for non-uniformly-scaled models. This patch:
//   1. Preprocesses geometry to compute smoothed "outline normals" (welded face normals)
//   2. Patches the MToon outline vertex shader to extrude in view space
//   3. Idempotent — uses WeakMap + userData to avoid double-patching across cache hits

const THREE = require('three');

// ---- Constants ----

export const AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME = 'outlineNormal';
const AIRI_OUTLINE_PREPROCESS_VERSION = 1;
const AIRI_OUTLINE_SHADER_PATCH_VERSION = 1;

const AIRI_OUTLINE_PREPROCESS_USER_DATA_KEY = '__airiOutlinePreprocess';
const AIRI_OUTLINE_SHADER_PATCH_USER_DATA_KEY = '__airiOutlineShaderPatch';
const AIRI_OUTLINE_SHADER_PATCH_CACHE_KEY = `airiOutline:viewspace-v${AIRI_OUTLINE_SHADER_PATCH_VERSION}`;

// Tuning constants for view-space extrusion
const AIRI_OUTLINE_VIEW_FLATTENED_Z = -0.1;
const AIRI_OUTLINE_VIEW_Z_OFFSET = -0.001;
const POSITION_WELD_EPSILON = 1e-4;
const ZERO_VECTOR_EPSILON = 1e-10;

// Shader anchors — these must match @pixiv/three-vrm's hardcoded MToon shader strings
const SHADER_COMMON_ANCHOR = '#include <common>';
const SHADER_BEGINNORMAL_ANCHOR = '#include <beginnormal_vertex>';
const SHADER_OUTLINE_BLOCK_ANCHOR = `  #ifdef OUTLINE
    float worldNormalLength = length( transformedNormal );
    vec3 outlineOffset = outlineWidthFactor * worldNormalLength * objectNormal;

    #ifdef USE_OUTLINEWIDTHMULTIPLYTEXTURE
      vec2 outlineWidthMultiplyTextureUv = ( outlineWidthMultiplyTextureUvTransform * vec3( vUv, 1 ) ).xy;
      float outlineTex = texture2D( outlineWidthMultiplyTexture, outlineWidthMultiplyTextureUv ).g;
      outlineOffset *= outlineTex;
    #endif

    #ifdef OUTLINE_WIDTH_SCREEN
      outlineOffset *= vViewPosition.z / projectionMatrix[ 1 ].y;
    #endif

    gl_Position = projectionMatrix * modelViewMatrix * vec4( outlineOffset + transformed, 1.0 );

    gl_Position.z += 1E-6 * gl_Position.w; // anti-artifact magic
  #endif`;

// ---- State registries (WeakMap prevents cross-instance leaks) ----

interface VersionedState { version: number }
interface VrmOutlineMeshTarget {
  builtInOutlineMaterial: any;
  builtInOutlineMaterialIndex: number;
  geometry: any;
  mesh: any;
  surfaceMaterial: any;
  surfaceMaterialIndex: number;
}
interface VrmOutlineRuntimeState { meshes: VrmOutlineMeshTarget[] }

const geometryStateRegistry = new WeakMap<any, VersionedState>();
const materialStateRegistry = new WeakMap<any, VersionedState>();
const vrmOutlineRuntimeRegistry = new WeakMap<any, VrmOutlineRuntimeState>();

// ---- State helpers ----

function hasPatchedState<T extends { userData?: Record<string, any> }>(
  object: T,
  key: string,
  version: number,
  registry: WeakMap<T, VersionedState>,
  extraCheck?: () => boolean,
): boolean {
  const registryState = registry.get(object);
  const userDataState = object.userData?.[key];

  if (registryState?.version === version) return true;
  if (userDataState?.version !== version) return false;
  return extraCheck ? extraCheck() : true;
}

function markPatchedState<T extends { userData?: Record<string, any> }>(
  object: T,
  key: string,
  version: number,
  registry: WeakMap<T, VersionedState>,
  extraUserData: Record<string, unknown> = {},
): void {
  registry.set(object, { version });
  (object.userData ||= {})[key] = {
    ...extraUserData,
    version,
  };
}

// ---- Geometry preprocessing ----

function isOutlineGeometryPreprocessed(geometry: any): boolean {
  return hasPatchedState(
    geometry,
    AIRI_OUTLINE_PREPROCESS_USER_DATA_KEY,
    AIRI_OUTLINE_PREPROCESS_VERSION,
    geometryStateRegistry,
    () => geometry.getAttribute(AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME) != null,
  );
}

function markOutlineGeometryPreprocessed(geometry: any): void {
  markPatchedState(
    geometry,
    AIRI_OUTLINE_PREPROCESS_USER_DATA_KEY,
    AIRI_OUTLINE_PREPROCESS_VERSION,
    geometryStateRegistry,
    { attribute: AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME },
  );
}

function quantizePositionComponent(value: number): number {
  return Math.round(value / POSITION_WELD_EPSILON);
}

function writeNormalizedVector(
  target: Float32Array,
  vertexIndex: number,
  x: number, y: number, z: number,
): void {
  const lengthSq = x * x + y * y + z * z;
  const base = vertexIndex * 3;

  if (lengthSq <= ZERO_VECTOR_EPSILON) {
    target[base] = 0;
    target[base + 1] = 1;
    target[base + 2] = 0;
    return;
  }

  const invLen = 1 / Math.sqrt(lengthSq);
  target[base] = x * invLen;
  target[base + 1] = y * invLen;
  target[base + 2] = z * invLen;
}

function buildWeldedVertexGroups(geometry: any): Map<string, number[]> {
  const weldedVertexGroups = new Map<string, number[]>();
  const positionAttribute = geometry.getAttribute('position');

  for (let i = 0; i < positionAttribute.count; i++) {
    const key = [
      quantizePositionComponent(positionAttribute.getX(i)),
      quantizePositionComponent(positionAttribute.getY(i)),
      quantizePositionComponent(positionAttribute.getZ(i)),
    ].join(':');
    const group = weldedVertexGroups.get(key) ?? [];
    group.push(i);
    weldedVertexGroups.set(key, group);
  }

  return weldedVertexGroups;
}

function accumulateFaceNormals(geometry: any): Float32Array {
  const positionAttribute = geometry.getAttribute('position');
  const indexAttribute = geometry.getIndex();
  const accumulatedNormals = new Float32Array(positionAttribute.count * 3);
  const triangleVertexCount = indexAttribute?.count ?? positionAttribute.count;
  const triangleCount = Math.floor(triangleVertexCount / 3);

  for (let i = 0; i < triangleCount; i++) {
    const base = i * 3;
    const a = indexAttribute ? indexAttribute.getX(base) : base;
    const b = indexAttribute ? indexAttribute.getX(base + 1) : base + 1;
    const c = indexAttribute ? indexAttribute.getX(base + 2) : base + 2;

    const ax = positionAttribute.getX(a), ay = positionAttribute.getY(a), az = positionAttribute.getZ(a);
    const bx = positionAttribute.getX(b), by = positionAttribute.getY(b), bz = positionAttribute.getZ(b);
    const cx = positionAttribute.getX(c), cy = positionAttribute.getY(c), cz = positionAttribute.getZ(c);

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;

    const fnX = aby * acz - abz * acy;
    const fnY = abz * acx - abx * acz;
    const fnZ = abx * acy - aby * acx;

    if (!Number.isFinite(fnX) || !Number.isFinite(fnY) || !Number.isFinite(fnZ)) continue;

    const addNorm = (idx: number) => {
      const b = idx * 3;
      accumulatedNormals[b] += fnX;
      accumulatedNormals[b + 1] += fnY;
      accumulatedNormals[b + 2] += fnZ;
    };
    addNorm(a);
    addNorm(b);
    addNorm(c);
  }

  return accumulatedNormals;
}

function accumulateOriginalNormalFallback(
  targetNormals: Float32Array,
  vertexIndices: number[],
  originalNormalAttribute?: any,
): void {
  let fx = 0, fy = 0, fz = 0;

  if (originalNormalAttribute?.itemSize && originalNormalAttribute.itemSize >= 3) {
    for (const vi of vertexIndices) {
      fx += originalNormalAttribute.getX(vi);
      fy += originalNormalAttribute.getY(vi);
      fz += originalNormalAttribute.getZ(vi);
    }
  }

  for (const vi of vertexIndices) writeNormalizedVector(targetNormals, vi, fx, fy, fz);
}

function ensureOutlineNormalAttribute(geometry: any): boolean {
  if (isOutlineGeometryPreprocessed(geometry)) return false;

  const positionAttribute = geometry.getAttribute('position');
  if (!positionAttribute || positionAttribute.itemSize < 3) return false;

  const weldedVertexGroups = buildWeldedVertexGroups(geometry);
  const accumulatedFaceNormals = accumulateFaceNormals(geometry);
  const originalNormalAttribute = geometry.getAttribute('normal');
  const outlineNormals = new Float32Array(positionAttribute.count * 3);

  for (const vertexIndices of weldedVertexGroups.values()) {
    let sx = 0, sy = 0, sz = 0;

    for (const vi of vertexIndices) {
      const b = vi * 3;
      sx += accumulatedFaceNormals[b];
      sy += accumulatedFaceNormals[b + 1];
      sz += accumulatedFaceNormals[b + 2];
    }

    if (sx * sx + sy * sy + sz * sz <= ZERO_VECTOR_EPSILON) {
      accumulateOriginalNormalFallback(outlineNormals, vertexIndices, originalNormalAttribute);
      continue;
    }

    for (const vi of vertexIndices) writeNormalizedVector(outlineNormals, vi, sx, sy, sz);
  }

  geometry.setAttribute(
    AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME,
    new THREE.Float32BufferAttribute(outlineNormals, 3),
  );
  markOutlineGeometryPreprocessed(geometry);
  return true;
}

// ---- Built-in outline shader patch ----

function isOutlineMaterialPatched(material: any): boolean {
  return hasPatchedState(
    material,
    AIRI_OUTLINE_SHADER_PATCH_USER_DATA_KEY,
    AIRI_OUTLINE_SHADER_PATCH_VERSION,
    materialStateRegistry,
  );
}

function markOutlineMaterialPatched(material: any): void {
  markPatchedState(
    material,
    AIRI_OUTLINE_SHADER_PATCH_USER_DATA_KEY,
    AIRI_OUTLINE_SHADER_PATCH_VERSION,
    materialStateRegistry,
    { attribute: AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME },
  );
}

function patchOutlineVertexShader(vertexShader: string): string | undefined {
  const hasCommon = vertexShader.includes(SHADER_COMMON_ANCHOR);
  const hasBeginNormal = vertexShader.includes(SHADER_BEGINNORMAL_ANCHOR);
  const hasOutlineBlock = vertexShader.includes(SHADER_OUTLINE_BLOCK_ANCHOR);

  if (!hasCommon || !hasBeginNormal || !hasOutlineBlock) return undefined;

  // Step 1: Inject outlineNormal attribute declaration
  let patched = vertexShader.replace(
    SHADER_COMMON_ANCHOR,
    `${SHADER_COMMON_ANCHOR}\nattribute vec3 ${AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME};`,
  );

  // Step 2: Replace objectNormal with outlineNormal for the outline pass
  patched = patched.replace(
    SHADER_BEGINNORMAL_ANCHOR,
    `${SHADER_BEGINNORMAL_ANCHOR}\n  objectNormal = ${AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME};`,
  );

  // Step 3: Replace the entire outline block with view-space extrusion
  patched = patched.replace(
    SHADER_OUTLINE_BLOCK_ANCHOR,
    `  #ifdef OUTLINE
    float worldNormalLength = length( transformedNormal );
    float outlineWidth = outlineWidthFactor * worldNormalLength;

    #ifdef USE_OUTLINEWIDTHMULTIPLYTEXTURE
      vec2 outlineWidthMultiplyTextureUv = ( outlineWidthMultiplyTextureUvTransform * vec3( vUv, 1 ) ).xy;
      float outlineTex = texture2D( outlineWidthMultiplyTexture, outlineWidthMultiplyTextureUv ).g;
      outlineWidth *= outlineTex;
    #endif

    #ifdef OUTLINE_WIDTH_SCREEN
      outlineWidth *= vViewPosition.z / projectionMatrix[ 1 ].y;
    #endif

    vec3 outlineDirectionVS = normalize( normalMatrix * objectNormal );
    outlineDirectionVS.z = ${AIRI_OUTLINE_VIEW_FLATTENED_Z.toFixed(1)};
    outlineDirectionVS = normalize( outlineDirectionVS );

    vec4 outlinePositionVS = mvPosition;
    outlinePositionVS.xyz += outlineDirectionVS * outlineWidth;
    outlinePositionVS.z += ${AIRI_OUTLINE_VIEW_Z_OFFSET.toFixed(3)};

    gl_Position = projectionMatrix * outlinePositionVS;

    gl_Position.z += 1E-6 * gl_Position.w; // anti-artifact magic
  #endif`,
  );

  return patched;
}

function patchBuiltInOutlineMaterial(material: any): boolean {
  if (material.isOutline !== true || isOutlineMaterialPatched(material)) return false;

  const originalCacheKey = material.customProgramCacheKey.bind(material);
  const patchedVertexShader = patchOutlineVertexShader(material.vertexShader);

  if (!patchedVertexShader) {
    console.warn(
      '[VRM] Failed to patch built-in MToon outline shader: expected shader anchors not found.',
      material.name,
    );
    return false;
  }

  // NOTICE: Three's WebGL program cache includes material.customProgramCacheKey().
  // The patched outline pass needs a distinct cache key.
  material.customProgramCacheKey = () => {
    const baseKey = originalCacheKey();
    return baseKey
      ? `${baseKey},${AIRI_OUTLINE_SHADER_PATCH_CACHE_KEY}`
      : AIRI_OUTLINE_SHADER_PATCH_CACHE_KEY;
  };

  material.vertexShader = patchedVertexShader;
  material.needsUpdate = true;
  markOutlineMaterialPatched(material);
  return true;
}

function isMToonMaterial(material: any): boolean {
  return material?.isMToonMaterial === true;
}

// ---- Mesh target resolution ----

function resolveBuiltInOutlineMeshTarget(mesh: any): VrmOutlineMeshTarget | undefined {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  let surfaceIdx = -1;
  let outlineIdx = -1;

  materials.forEach((material: any, idx: number) => {
    if (!isMToonMaterial(material)) return;

    if (material.isOutline === true) {
      if (outlineIdx === -1) outlineIdx = idx;
      return;
    }

    if (surfaceIdx === -1) surfaceIdx = idx;
  });

  if (surfaceIdx === -1 || outlineIdx === -1) return undefined;

  return {
    builtInOutlineMaterial: materials[outlineIdx],
    builtInOutlineMaterialIndex: outlineIdx,
    geometry: mesh.geometry,
    mesh,
    surfaceMaterial: materials[surfaceIdx],
    surfaceMaterialIndex: surfaceIdx,
  };
}

// ---- Public API ----

export function prepareVrmOutlineRuntime(vrm: any): void {
  const meshTargets: VrmOutlineMeshTarget[] = [];

  vrm.scene.traverse((object: any) => {
    if (!(object instanceof THREE.Mesh)) return;

    const meshTarget = resolveBuiltInOutlineMeshTarget(object);
    if (!meshTarget) return;

    ensureOutlineNormalAttribute(meshTarget.geometry);
    meshTargets.push(meshTarget);
  });

  vrmOutlineRuntimeRegistry.set(vrm, { meshes: meshTargets });
}

export function disposeVrmOutlineRuntime(vrm?: any): void {
  if (!vrm) return;
  vrmOutlineRuntimeRegistry.delete(vrm);
}

/**
 * Patch MToon surface materials' corresponding outline materials for view-space extrusion.
 * Call this once per material during the material traversal pass after VRM load.
 */
export function patchOutlineForMaterial(
  vrm: any,
  material: any,
  materialIndex: number,
  mesh: any,
): void {
  if (!isMToonMaterial(material) || material.isOutline === true) return;

  const runtimeState = vrmOutlineRuntimeRegistry.get(vrm);
  if (!runtimeState) return;

  const meshTarget = runtimeState.meshes.find(
    (t) =>
      t.mesh === mesh &&
      t.surfaceMaterial === material &&
      t.surfaceMaterialIndex === materialIndex,
  );
  if (!meshTarget) return;

  if (!meshTarget.geometry.getAttribute(AIRI_OUTLINE_NORMAL_ATTRIBUTE_NAME)) {
    console.warn(
      '[VRM] outlineNormal attribute missing on geometry — skipping outline patch.',
      meshTarget.mesh.name,
    );
    return;
  }

  patchBuiltInOutlineMaterial(meshTarget.builtInOutlineMaterial);
}
