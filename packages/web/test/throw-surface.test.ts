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

async function pointer(type: string, x = 100, pointerType = 'mouse', y = 80, timeStamp?: number) {
    const event = new PointerEvent(type, {
        bubbles: true, pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y, pointerType,
    });
    if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    await act(async () => { surface.dispatchEvent(event); });
}

it.each(['mouse', 'touch'])('grabs the dice while held and drops back to rest when released without flicking (%s)', async type => {
    await pointer('pointerdown', 100, type, 80, 1000);
    expect(surface.classList.contains('is-touching')).toBe(true);
    expect(host.querySelector('.dice-ready.is-grabbed')).not.toBeNull();
    await pointer('pointerup', 100, type, 80, 1040);
    expect(surface.classList.contains('is-touching')).toBe(false);
    expect(onThrow).not.toHaveBeenCalled();
});

it('drops back to rest when dragged and paused before release', async () => {
    await pointer('pointerdown', 80, 'mouse', 80, 1000);
    await pointer('pointermove', 200, 'mouse', 80, 1050);
    await pointer('pointerup', 200, 'mouse', 80, 1300);
    expect(onThrow).not.toHaveBeenCalled();
});

it('preserves swipe direction, power, and release-point origin', async () => {
    await pointer('pointerdown', 60, 'mouse', 80, 1000);
    await pointer('pointermove', 160, 'mouse', 80, 1030);
    await pointer('pointerup', 240, 'mouse', 80, 1060);
    expect(onThrow).toHaveBeenCalledOnce();
    expect(onThrow.mock.lastCall![0]).toMatchObject({ direction: { x: 1, y: 0 }, origin: { x: .8, y: .5 } });
    expect(onThrow.mock.lastCall![0].power).toBeGreaterThan(0);
});

it('lifts touch grabs slightly above the finger so the thumb does not hide the dice', async () => {
    await pointer('pointerdown', 120, 'touch', 100, 1000);
    await pointer('pointermove', 220, 'touch', 100, 1030);
    await pointer('pointerup', 260, 'touch', 100, 1050);
    expect(onThrow).toHaveBeenCalledOnce();
    expect(onThrow.mock.lastCall![0].origin.y).toBeLessThan(100 / 160);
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
