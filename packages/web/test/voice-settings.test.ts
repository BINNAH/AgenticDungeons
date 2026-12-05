import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('defaults to review, validates stored input preferences and persists mode/shortcut together', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value) });
    const { useSettings } = await import('../src/store/settings');
    expect(useSettings.getState()).toMatchObject({ voiceInputMode: 'review', pushToTalkKey: true });
    useSettings.getState().set({ voiceInputMode: 'auto', pushToTalkKey: false });
    vi.resetModules();
    const reloaded = await import('../src/store/settings');
    expect(reloaded.useSettings.getState()).toMatchObject({ voiceInputMode: 'auto', pushToTalkKey: false });
    values.set('agentic-dungeons.settings', JSON.stringify({ voiceInputMode: 'invalid', pushToTalkKey: 'yes' }));
    vi.resetModules();
    const invalid = await import('../src/store/settings');
    expect(invalid.useSettings.getState()).toMatchObject({ voiceInputMode: 'review', pushToTalkKey: true });
});
