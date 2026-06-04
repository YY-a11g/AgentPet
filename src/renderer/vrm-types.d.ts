// Type declarations for VRM/Three.js modules

declare module './vendor/GLTFLoader.cjs.js' {
  import * as THREE from 'three';
  export class GLTFLoader extends THREE.Loader {
    register(plugin: (parser: any) => any): void;
    loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<{ scene: THREE.Group; userData: any }>;
    parseAsync(data: ArrayBuffer | string, path: string): Promise<{ scene: THREE.Group; userData: any }>;
    setDRACOLoader(dracoLoader: any): void;
    setKTX2Loader(ktx2Loader: any): void;
    setMeshoptDecoder(meshoptDecoder: any): void;
  }
}

declare module 'three/examples/jsm/loaders/GLTFLoader.js' {
  import * as THREE from 'three';
  export class GLTFLoader extends THREE.Loader {
    register(plugin: (parser: any) => any): void;
    loadAsync(url: string, onProgress?: (event: ProgressEvent) => void): Promise<{ scene: THREE.Group; userData: any }>;
    parseAsync(data: ArrayBuffer | string, path: string): Promise<{ scene: THREE.Group; userData: any }>;
    setDRACOLoader(dracoLoader: any): void;
    setKTX2Loader(ktx2Loader: any): void;
    setMeshoptDecoder(meshoptDecoder: any): void;
  }
}
