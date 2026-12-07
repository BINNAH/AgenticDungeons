import type { ImageProvider } from './comfyui';
import type { ImageHooks } from './service';

/** One GPU batch at a time, shared by portraits, locations, and combat art. */
export class ImageQueue {
    private chain: Promise<unknown> = Promise.resolve();
    private closed = false;

    constructor(private readonly images: ImageProvider, private readonly hooks?: ImageHooks) {}

    /** True when the underlying image provider supports native reference-image editing. */
    get supportsEdit(): boolean {
        return Boolean(this.images.supportsEdit);
    }

    run<T>(paint: (images: ImageProvider) => Promise<T>): Promise<T> {
        const job = this.chain.then(async () => {
            if (this.closed) throw new Error('Image generation stopped.');
            try {
                await this.hooks?.before?.();
                return await paint(this.images);
            } finally {
                await this.images.release?.().catch(() => {});
                await this.hooks?.after?.().catch(() => {});
            }
        });
        this.chain = job.catch(() => {});
        return job;
    }

    close(): void { this.closed = true; }
}
