import { useEffect, useRef, useState } from 'react';
import { Dictation, dictationSupport, type DictationState } from '../audio/dictation';
import { setDictationActive } from '../store/play';

export function useDictation(onText: (text: string) => void) {
    const [support] = useState(() => dictationSupport(window));
    const [state, setState] = useState<DictationState>({ phase: 'idle', text: '', notice: null });
    const controller = useRef<Dictation | null>(null);

    useEffect(() => {
        if (!support.create) return;
        const dictation = new Dictation({
            create: support.create,
            lang: navigator.language || document.documentElement.lang || 'en-US',
            onChange: next => { setState(next); onText(next.text); },
            onActiveChange: setDictationActive,
        });
        controller.current = dictation;
        const hidden = () => { if (document.hidden) dictation.interrupt(); };
        const leaving = () => dictation.interrupt();
        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);
        return () => {
            controller.current = null;
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
            dictation.dispose();
        };
    }, [support, onText]);

    return {
        ...state,
        available: !!support.create,
        hint: support.hint,
        active: state.phase !== 'idle',
        start: (text: string) => controller.current?.start(text),
        stop: () => controller.current?.stop(),
        cancel: () => controller.current?.cancel(),
        clearNotice: () => setState(previous => ({ ...previous, notice: null })),
        isActive: () => controller.current?.active ?? false,
    };
}
