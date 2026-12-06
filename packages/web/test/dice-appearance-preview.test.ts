// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { createDiceRenderer } from '../src/dice/renderer';

const mocks = vi.hoisted(() => ({ renderer: vi.fn() }));
vi.mock('../src/dice/renderer', () => ({ createDiceRenderer: mocks.renderer, renderReadyDieImage: () => 'data:image/png;base64,preview' }));
vi.mock('../src/audio/sfx', () => ({ playDiceImpact: vi.fn(), playSfx: vi.fn(), unlockSfx: vi.fn() }));

import { DiceAppearancePreview } from '../src/dice/DiceAppearancePreview';
import { useDiceTray } from '../src/dice/presentation';
import { useSettings } from '../src/store/settings';

type Options = Parameters<typeof createDiceRenderer>[1];
let root: Root;
let container: HTMLDivElement;
const appearance = { color: 'copper', background: 'marble' } as const;

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    mocks.renderer.mockReturnValue({ dispose: vi.fn() });
    useSettings.setState({ dice: 'full', sfx: false });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers(); vi.unstubAllGlobals();
});

async function mount() {
    await act(async () => {
        root.render(createElement(DiceAppearancePreview, { who: 'Aria', appearance }));
        await vi.dynamicImportSettled();
    });
}

async function roll() {
    await act(async () => {
        container.querySelector<HTMLButtonElement>('button')!.click();
        await vi.dynamicImportSettled();
    });
}

it('uses the shared table and reveals a local preview total only after landing', async () => {
    const gameplay = useDiceTray.getState();
    await mount();
    expect(container.querySelector('.roll-table')).not.toBeNull();
    expect(container.querySelector('.dice-ready')?.getAttribute('data-dice-color')).toBe('copper');
    expect(container.textContent).toContain('Ready to roll d20');
    expect(container.querySelector('[role="meter"]')).toBeNull();
    await roll();
    const options = mocks.renderer.mock.calls[0][1] as Options;
    expect(options).toMatchObject({ sharedTable: true, theme: 'copper', background: 'marble' });
    expect(container.querySelector('.roll-table-outcome')).toBeNull();
    expect(container.querySelector('[role="meter"]')).toBeNull();
    await act(async () => options.onLanded());
    expect(container.querySelector('.roll-table-verdict')?.textContent).toBe(`Total${options.values[0]}`);
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe(String(options.values[0]));
    expect(container.textContent).not.toMatch(/To pass|SUCCEED|FAILURE/);
    expect(useDiceTray.getState()).toBe(gameplay);
});

it.each(['instant', 'reduced motion', 'graphics failure'] as const)('keeps the shared result readable with %s', async mode => {
    if (mode === 'instant') useSettings.setState({ dice: 'off' });
    if (mode === 'reduced motion') vi.stubGlobal('matchMedia', () => ({ matches: true }));
    if (mode === 'graphics failure') mocks.renderer.mockImplementation(() => { throw new Error('WebGL unavailable'); });
    await mount();
    await roll();
    expect(container.querySelector('.roll-table-outcome')?.textContent).toMatch(/^Total\d+$/);
    expect(container.querySelector('[role="meter"]')).not.toBeNull();
    expect(container.querySelector('.dice-tray-fallback')).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false);
});
