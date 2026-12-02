export interface PlayerSpeech {
    id: string;
    characterId: string;
}

export interface SavedPlayerSpeech extends PlayerSpeech {
    sessionId: string;
    messageIndex: number;
    text: string;
}
