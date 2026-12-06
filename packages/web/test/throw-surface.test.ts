// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThrowSurface } from '../src/dice/ThrowSurface';

vi.mock('../src/audio/sfx', () => ({ unlockSfx: vi.fn() }));
let root: Root, host: HTMLDivElement, surface: HTMLElement;
const onThrow = vi.fn();

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    onThrow.mockClear();
    host = document.createElement('div'); document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(createElement(ThrowSurface, { onThrow })); });
    surface = host.querySelector('[role="button"]')!;
    surface.setPointerCapture = vi.fn(); surface.releasePointerCapture = vi.fn();
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 160 } as DOMRect);
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove(); vi.unstubAllGlobals();
});

async function pointer(type: string, x = 100, pointerType = 'mouse') {
    await act(async () => { surface.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: 80, pointerType,
    })); });
}

it.each(['mouse', 'touch'])('rolls exactly once when the die is clicked or tapped with %s', async type => {
    await pointer('pointerdown', 100, type);
    await pointer('pointerup', 100, type);
    await act(async () => { surface.click(); });
    expect(onThrow).toHaveBeenCalledExactlyOnceWith(undefined);
});

it('preserves swipe direction and power', async () => {
    await pointer('pointerdown');
    await pointer('pointermove', 200);
    await pointer('pointerup', 250);
    expect(onThrow).toHaveBeenCalledOnce();
    expect(onThrow.mock.lastCall![0]).toMatchObject({ direction: { x: 1, y: 0 } });
    expect(onThrow.mock.lastCall![0].power).toBeGreaterThan(0);
});

it.each(['pointercancel', 'lostpointercapture'])('does not roll a cancelled interaction (%s)', async cancellation => {
    await pointer('pointerdown');
    await pointer(cancellation);
    await pointer('pointerup');
    expect(onThrow).not.toHaveBeenCalled();
});

it('supports keyboard rolls and Escape cancellation without repeating held keys', async () => {
    await pointer('pointerdown');
    await act(async () => { surface.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await pointer('pointerup');
    expect(onThrow).not.toHaveBeenCalled();
    for (const key of ['Enter', ' ']) {
        await act(async () => {
            surface.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
            surface.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, repeat: true }));
        });
    }
    expect(onThrow).toHaveBeenCalledTimes(2);
});
