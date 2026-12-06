export interface PlayerSpeech {
    id: string;
    characterId: string;
}

export interface SavedPlayerSpeech extends PlayerSpeech {
    sessionId: string;
    messageIndex: number;
    text: string;
    /** The portrait chosen when this message was sent, retained across reloads and later HP changes. */
    portraitUrl?: string | null;
}
