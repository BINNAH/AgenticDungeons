import { useEffect, useMemo, useRef, useState } from 'react';
import { Dictation, dictationSupport, type DictationState } from '../audio/dictation';
import { RecordedRecognizer } from '../audio/recorded-dictation';
import { useApp } from '../store/app';
import { setDictationActive } from '../store/play';
import { useSettings } from '../store/settings';

export function useDictation(sessionId: string, onText: (text: string) => void, onSend: (text: string) => void) {
    const serverEnabled = useApp(s => !!s.status?.stt?.enabled);
    const mode = useSettings(s => s.voiceInputMode);
    const callbacks = useRef({ onText, onSend, mode });
    callbacks.current = { onText, onSend, mode };
    const support = useMemo(() => {
        if (serverEnabled && window.isSecureContext && typeof MediaRecorder !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function') {
            return { create: () => new RecordedRecognizer(sessionId), hint: null, server: true };
        }
        return { ...dictationSupport(window), server: false };
    }, [sessionId, serverEnabled]);
    const [state, setState] = useState<DictationState>({ phase: 'idle', text: '', notice: null });
    const controller = useRef<Dictation | null>(null);
    const autoSend = useRef(false);

    useEffect(() => {
        if (!support.create) return;
        const dictation = new Dictation({
            create: support.create,
            lang: navigator.language || document.documentElement.lang || 'en-US',
            onChange: next => { setState(next); callbacks.current.onText(next.text); },
            onActiveChange: setDictationActive,
            stopTimeoutMs: support.server ? 125_000 : 5000,
            onComplete: text => {
                if (!autoSend.current || callbacks.current.mode !== 'auto') return;
                callbacks.current.onSend(text);
                setState(previous => ({ ...previous, notice: null }));
            },
        });
        controller.current = dictation;
        const hidden = () => { if (document.hidden) dictation.interrupt(); };
        const leaving = () => dictation.interrupt();
        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);
        setState(previous => ({ ...previous, phase: 'idle', notice: null }));
        return () => {
            controller.current = null;
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
            dictation.dispose();
        };
    }, [support]);

    return {
        ...state,
        available: !!support.create,
        hint: support.hint,
        server: support.server,
        active: state.phase !== 'idle',
        start: (text: string, held = false) => {
            autoSend.current = callbacks.current.mode === 'auto';
            controller.current?.start(text, autoSend.current && !held);
        },
        stop: () => controller.current?.stop(),
        cancel: () => controller.current?.cancel(),
        clearNotice: () => setState(previous => ({ ...previous, notice: null })),
        isActive: () => controller.current?.active ?? false,
    };
}
