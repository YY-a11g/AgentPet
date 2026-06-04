// IBL (Image-Based Lighting) shader injection for NPR materials.
// NOTICE: Ported from @proj-airi/stage-ui-three composables/shader/ibl.ts.
// Provides:
//   1. injectDiffuseIBL() — patch custom ShaderMaterial with SH-based diffuse IBL
//   2. createIblProbeController() — LightProbe-based IBL for MToon materials
//   3. updateNprShaderSetting() — runtime IBL uniform updates

const THREE = require('three');

// ===== Shader injection snippets =====

const VS_DECL = `
#ifndef AIRI_DIFFUSE_VS_DECL
#define AIRI_DIFFUSE_VS_DECL
varying vec3 vWorldNormal;
#endif
`;

const VS_APPLY = `
#ifndef AIRI_DIFFUSE_VS_APPLY
#define AIRI_DIFFUSE_VS_APPLY
vWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
#endif
`;

const FS_COMMON = `
#ifndef AIRI_DIFFUSE_COMMON
#define AIRI_DIFFUSE_COMMON
uniform int   uNprEnvMode;    // 0=off, 2=skybox
uniform float uEnvIntensity;
uniform vec3  uSHCoeffs[9];
varying vec3  vWorldNormal;

// 3rd-order SH constants
const float C0=0.2820947918;
const float C1=0.4886025119;
const float C2=1.0925484306;
const float C3=0.3153915653;
const float C4=0.5462742153;

vec3 AIRI_evalIrradianceSH(vec3 n){
  n = normalize(n);
  vec3 r = uSHCoeffs[0]*C0;
  r += uSHCoeffs[1]*(-C1*n.y);
  r += uSHCoeffs[2]*( C1*n.z);
  r += uSHCoeffs[3]*(-C1*n.x);
  r += uSHCoeffs[4]*( C2*n.x*n.y);
  r += uSHCoeffs[5]*(-C2*n.y*n.z);
  r += uSHCoeffs[6]*( C3*(3.0*n.z*n.z-1.0));
  r += uSHCoeffs[7]*(-C2*n.x*n.z);
  r += uSHCoeffs[8]*( C4*(n.x*n.x-n.y*n.y));
  return r;
}
#endif
`;

const FS_APPLY = `
#ifndef AIRI_DIFFUSE_APPLY
#define AIRI_DIFFUSE_APPLY
if (uNprEnvMode == 2) {
  vec3 I = AIRI_evalIrradianceSH(normalize(vWorldNormal));
  gl_FragColor.rgb += (gl_FragColor.rgb / PI) * I * uEnvIntensity;
}
#endif
`;

// ===== ShaderMaterial: IBL injection =====

export function injectDiffuseIBL(mat: any): void {
  const baseKey = mat.customProgramCacheKey?.() ?? '';
  mat.customProgramCacheKey = () => `${baseKey}|airi-diffuse-ibl`;

  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader: any, _renderer: any) => {
    prev?.(shader, _renderer);

    // vertex shader — declare + apply world normal
    if (!shader.vertexShader.includes('AIRI_DIFFUSE_VS_DECL')) {
      shader.vertexShader = `${VS_DECL}\n${shader.vertexShader}`;
    }
    if (
      shader.vertexShader.includes('#include <defaultnormal_vertex>') &&
      !shader.vertexShader.includes('AIRI_DIFFUSE_VS_APPLY')
    ) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <defaultnormal_vertex>',
        `#include <defaultnormal_vertex>\n${VS_APPLY}`,
      );
    }

    // fragment shader — SH evaluation function
    if (!shader.fragmentShader.includes('AIRI_DIFFUSE_COMMON')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>\n${FS_COMMON}`,
      );
    }

    // fragment shader — apply IBL before dithering
    if (!shader.fragmentShader.includes('AIRI_DIFFUSE_APPLY')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        `${FS_APPLY}\n#include <dithering_fragment>`,
      );
    }

    // uniforms
    const emptySH: any[] = Array.from({ length: 9 }).fill(new THREE.Vector3());
    shader.uniforms.uNprEnvMode ||= { value: 0 };
    shader.uniforms.uEnvIntensity ||= { value: 0.0 };
    shader.uniforms.uSHCoeffs ||= { value: emptySH };
    (mat.userData ||= {}).__airiIbl = shader.uniforms;
  };

  if ('toneMapped' in mat) (mat as any).toneMapped = false;
  mat.needsUpdate = true;
}

// ===== Runtime IBL uniform update =====

export type EnvMode = 'off' | 'skyBox' | 'hemisphere';

export function updateNprShaderSetting(
  root: any,
  opts: { mode: EnvMode; intensity: number; sh?: any },
): void {
  const shaderMode = opts.mode === 'skyBox' ? 2 : 0;
  root.traverse((o: any) => {
    const mesh = o as any;
    const raw = mesh.material;
    const mats: any[] = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
    mats.forEach((m: any) => {
      const u = m?.userData?.__airiIbl;
      if (!u) return;
      u.uNprEnvMode.value = shaderMode;
      u.uEnvIntensity.value = opts.intensity;
      assignSHUniform(u, opts.sh ?? null);
    });
  });
}

function assignSHUniform(u: any, sh: any): void {
  if (!u?.uSHCoeffs?.value || !Array.isArray(u.uSHCoeffs.value)) return;
  if (!sh) return;
  for (let i = 0; i < 9; i++) {
    u.uSHCoeffs.value[i] ||= new THREE.Vector3();
    u.uSHCoeffs.value[i].copy(sh.coefficients[i]);
  }
}

// ===== MToon LightProbe IBL =====

export function createIblProbeController(scene: any): { update: (mode: EnvMode, intensity: number, sh?: any) => void; dispose: () => void } {
  const probe = new THREE.LightProbe();
  probe.name = 'AIRI_IBL_Probe';
  scene.add(probe);

  function update(mode: EnvMode, intensity: number, sh?: any): void {
    probe.intensity = mode === 'skyBox' ? intensity : 0;
    if (sh) probe.sh.copy(sh);
  }

  function dispose(): void {
    probe.parent?.remove(probe);
  }

  return { update, dispose };
}
