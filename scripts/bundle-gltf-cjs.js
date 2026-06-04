#!/usr/bin/env node
// ============================================================
// Bundle GLTFLoader → CJS for Electron renderer
//
// Three.js's GLTFLoader is ESM-only. Electron's renderer
// require() can't load ESM files from packages with
// "type": "module". This script bundles GLTFLoader + its
// utility dependencies into a single CJS file that uses
// require('three') for the core THREE module.
// ============================================================

const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');

const THREE_DIR = path.resolve(__dirname, '..', 'node_modules', 'three');

const inputFile = path.join(THREE_DIR, 'examples', 'jsm', 'loaders', 'GLTFLoader.js');

const outputDir = path.resolve(__dirname, '..', 'src', 'renderer', 'vendor');
const outputFile = path.join(outputDir, 'GLTFLoader.cjs.js');

fs.mkdirSync(outputDir, { recursive: true });

async function build() {
  console.log('[bundle-gltf] Input:', inputFile);
  console.log('[bundle-gltf] Output:', outputFile);

  try {
    const result = await esbuild.build({
      entryPoints: [inputFile],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node20',
      outfile: outputFile,
      external: ['three'],
      write: true,
      allowOverwrite: true,
    });

    if (result.errors.length > 0) {
      console.error('[bundle-gltf] Errors:', result.errors);
      process.exit(1);
    }

    if (result.warnings.length > 0) {
      console.warn('[bundle-gltf] Warnings:', result.warnings);
    }

    // Post-process: replace internal require('./...) back to require('three')
    // esbuild may have inlined some relative imports but the 'three' external
    // should be preserved as require('three')
    let content = fs.readFileSync(outputFile, 'utf8');

    // Ensure the file correctly requires three from the parent module
    // esbuild with external:['three'] should already emit require('three')
    // but let's verify

    const size = content.length;
    console.log('[bundle-gltf] Success! Output size:', (size / 1024).toFixed(1), 'KB');

    // Verify it has require('three')
    if (!content.includes("require('three')") && !content.includes('require("three")')) {
      console.warn('[bundle-gltf] WARNING: Output does not contain require(three) — may not work at runtime');
    } else {
      console.log('[bundle-gltf] Verified: contains require(three)');
    }
  } catch (e) {
    console.error('[bundle-gltf] Build failed:', e);
    process.exit(1);
  }
}

build();
