import { useNarration } from '../store/play';
import { spokenRange, type SpokenHighlight } from './spoken-text';
import './speaking.css';

export function useSpeaking(itemKey: string) {
    const key = useNarration(s => s.key === itemKey || s.key?.startsWith(`${itemKey}:b`) ? s.key : null);
    const speech = useNarration(s => s.playing && (s.key === itemKey || s.key?.startsWith(`${itemKey}:b`)) ? s.speech : null);
    const block = key && key !== itemKey ? Number(key.slice(itemKey.length + 2)) : undefined;
    return { speech, block };
}

export function SpeakingIndicator() {
    return <span className="speaking-indicator">
        <span className="speaking-bars" aria-hidden="true"><i /><i /><i /></span>
        Speaking
    </span>;
}

export function SpokenPlainText({ text, highlight }: { text: string; highlight?: SpokenHighlight }) {
    const range = highlight ? spokenRange(text, highlight) : null;
    if (!range) return text;
    return <>{text.slice(0, range.start)}<mark className="spoken-text">{text.slice(range.start, range.end)}</mark>{text.slice(range.end)}</>;
}
