import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchStartup } from '../src/lib/startup';
import type { ServerStatus, StartupStatus } from '../src/lib/types';

vi.mock('../src/store/app', () => ({ useApp: { setState: vi.fn() } }));
vi.mock('../src/components/SettingsModal', () => ({ openSettings: vi.fn() }));
import { StartupGate, StartupScreen } from '../src/components/StartupScreen';

const status = (ready: boolean): ServerStatus => ({
    dm: { ready: false, hint: 'Configure a DM.' },
    tts: { enabled: false },
    images: { enabled: false, hint: 'Configure images.' },
    startup: { ready, models: [{ id: 'images', label: 'Illustrations', model: 'image-model', state: ready ? 'ready' : 'loading', detail: ready ? 'Ready' : 'Loading weights…' }] },
});
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const stops: (() => void)[] = [];
afterEach(() => {
    stops.splice(0).forEach(stop => stop());
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('startup polling', () => {
    it('keeps waiting until the last model is ready, then stops polling', async () => {
        vi.useFakeTimers();
        const fetch = vi.fn().mockResolvedValueOnce(json(status(false))).mockResolvedValue(json(status(true)));
        vi.stubGlobal('fetch', fetch);
        const onStatus = vi.fn();
        stops.push(watchStartup(onStatus, vi.fn()));
        await vi.advanceTimersByTimeAsync(0);
        expect(onStatus).toHaveBeenLastCalledWith(status(false));
        await vi.advanceTimersByTimeAsync(1000);
        expect(onStatus).toHaveBeenLastCalledWith(status(true));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('retries after a connection failure and does not mistake a failed model for ready', async () => {
        vi.useFakeTimers();
        const failed = status(false);
        failed.startup!.models[0].state = 'error';
        const fetch = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
            .mockResolvedValueOnce(json(failed)).mockResolvedValue(json(status(true)));
        vi.stubGlobal('fetch', fetch);
        const onStatus = vi.fn();
        const onError = vi.fn();
        stops.push(watchStartup(onStatus, onError));
        await vi.advanceTimersByTimeAsync(0);
        expect(onError).toHaveBeenCalledWith(expect.stringContaining('Reconnecting automatically'));
        expect(onStatus).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1000);
        expect(onStatus).toHaveBeenLastCalledWith(failed);
        await vi.advanceTimersByTimeAsync(1000);
        expect(onStatus).toHaveBeenLastCalledWith(status(true));
    });

    it('allows hosts with no startup work without continuing to poll', async () => {
        vi.useFakeTimers();
        const { startup: _, ...legacy } = status(true);
        const fetch = vi.fn().mockResolvedValue(json(legacy));
        vi.stubGlobal('fetch', fetch);
        const onStatus = vi.fn();
        stops.push(watchStartup(onStatus, vi.fn()));
        await vi.advanceTimersByTimeAsync(5000);
        expect(onStatus).toHaveBeenCalledWith(legacy);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('does not overlap slow requests and ignores a response after unmount', async () => {
        vi.useFakeTimers();
        let resolveResponse!: (response: Response) => void;
        const response = new Promise<Response>(resolve => { resolveResponse = resolve; });
        const fetch = vi.fn().mockReturnValue(response);
        vi.stubGlobal('fetch', fetch);
        const onStatus = vi.fn();
        const stop = watchStartup(onStatus, vi.fn());
        stops.push(stop);
        await vi.advanceTimersByTimeAsync(5000);
        expect(fetch).toHaveBeenCalledTimes(1);
        const signal = fetch.mock.calls[0][1].signal as AbortSignal;
        stop();
        expect(signal.aborted).toBe(true);
        resolveResponse(json(status(true)));
        await vi.advanceTimersByTimeAsync(5000);
        expect(onStatus).not.toHaveBeenCalled();
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

const screen = (startup: StartupStatus | null, error: string | null = null) => renderToStaticMarkup(createElement(StartupScreen, {
    status: startup, error, onContinue: () => {}, onSettings: () => {},
}));

describe('startup screen', () => {
    it('shows the loading screen before mounting the app', () => {
        const html = renderToStaticMarkup(createElement(StartupGate, { children: createElement('div', null, 'Campaign lobby') }));
        expect(html).toContain('Preparing your adventure');
        expect(html).not.toContain('Campaign lobby');
    });

    it('shows real completion counts, model names and backend progress', () => {
        const startup = status(false).startup!;
        startup.models.push({ id: 'voice', label: 'Narration', model: 'Kokoro', state: 'ready', detail: 'Ready' });
        const html = screen(startup);
        expect(html).toContain('1 of 2 models ready');
        expect(html).toContain('aria-valuenow="1"');
        expect(html).toContain('aria-valuemax="2"');
        expect(html).toContain('width:50%');
        expect(html).toContain('image-model');
        expect(html).toContain('Loading weights…');
        expect(html).not.toContain('Continue anyway');
    });

    it('offers recovery for failed models, with no false completion', () => {
        const startup = status(false).startup!;
        startup.models[0].state = 'error';
        startup.models[0].detail = 'Check image settings.';
        const html = screen(startup);
        expect(html).toContain('Needs attention');
        expect(html).toContain('Check image settings.');
        expect(html).toContain('0 of 1 models ready');
        expect(html).toContain('Open settings');
        expect(html).toContain('Continue anyway');
    });
});
