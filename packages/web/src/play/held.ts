/**
 * Updates that wait for combat cards to finish rolling, so the side panel
 * doesn't show an outcome before the dice do.
 *
 * Each update waits behind whatever was busy when it arrived: the cards
 * still rolling, and the tool still running (an HP change arrives while its
 * tool runs, before we know whether that tool's card will roll). Updates
 * are applied in arrival order, so a later one never jumps an earlier one.
 *
 * Pure (no React, no store), so it's easy to test.
 */
export class HeldUpdates<T> {
    private held: { value: T; behind: string[] }[] = [];

    /** `apply(value, waited)`: `waited` is true when the value was held back. */
    constructor(private readonly apply: (value: T, waited: boolean) => void) {}

    /** A new update; `busy` lists the cards rolling and the tool running right now. */
    add(value: T, busy: readonly string[]): void {
        if (busy.length === 0 && this.held.length === 0) return this.apply(value, false);
        this.held.push({ value, behind: [...busy] });
        this.release(key => busy.includes(key));
    }

    /** Apply what no longer waits on anything `busy` reports, in order, up to the first that still does. */
    release(busy: (key: string) => boolean): void {
        while (this.held.length && !this.held[0].behind.some(busy)) this.apply(this.held.shift()!.value, true);
    }

    clear(): void {
        this.held = [];
    }
}
