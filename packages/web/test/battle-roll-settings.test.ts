import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('restores automatic continuation for older saved settings', async () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ battleRollAdvance: 'confirm', voice: false }) });
    const { useSettings } = await import('../src/store/settings');
    expect(useSettings.getState().battleRollAdvance).toBe('auto');
    expect(useSettings.getState().voice).toBe(false);
});

it('remembers a new explicit choice to wait for confirmation', async () => {
    let saved = '{}';
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } });
    const { useSettings } = await import('../src/store/settings');
    useSettings.getState().set({ battleRollAdvance: 'confirm' });
    vi.resetModules();
    const restored = await import('../src/store/settings');
    expect(restored.useSettings.getState().battleRollAdvance).toBe('confirm');
});
