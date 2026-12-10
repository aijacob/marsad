// MediaPipe ships its WebAssembly loader without types; it is a factory function.
declare module '@mediapipe/tasks-vision/vision_wasm_module_internal.js' {
  const ModuleFactory: (...args: unknown[]) => Promise<unknown>;
  export default ModuleFactory;
}
