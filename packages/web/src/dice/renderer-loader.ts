type RendererModule = typeof import('./renderer');

let rendererModule: RendererModule | null = null;

/** Return the Three.js dice renderer module synchronously once loaded so roll handoffs can draw before paint. */
export function loadedRenderer(): RendererModule | null {
    return rendererModule;
}

/** Lazily load and cache the Three.js dice renderer module across ready dice, story tray, and battle overlay. */
export function loadRenderer(): Promise<RendererModule> {
    return rendererModule
        ? Promise.resolve(rendererModule)
        : import('./renderer').then(module => (rendererModule = module));
}
