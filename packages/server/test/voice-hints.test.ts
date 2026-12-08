import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { GameDB, startCampaignFromTemplate } from '@agentic-dungeons/engine';
import { SessionStore } from '../src/store';
import type { TtsProvider, TtsVoice } from '../src/tts';
import { createOpenAiTts } from '../src/tts/openai';
import {
    inferGenderFromAppearance,
    inferGenderFromName,
    inferGenderFromNarration,
    inferVoiceArchetypes,
} from '../src/tts/voice-hints';
import { createVoiceCaster } from '../src/tts/voices';

function fakeTts(voices: TtsVoice[], defaultVoice = 'af_heart'): TtsProvider {
    return {
        name: 'fake',
        defaultVoice,
        listVoices: async () => voices,
        synthesize: async () => ({ data: Buffer.alloc(0), extension: 'wav' }),
    };
}

const KOKORO_VOICES: TtsVoice[] = [
    { id: 'af_heart', name: 'Heart', gender: 'Female', accent: 'American' },
    { id: 'bf_alice', name: 'Alice', gender: 'Female', accent: 'British' },
    { id: 'bf_emma', name: 'Emma', gender: 'Female', accent: 'British' },
    { id: 'bm_george', name: 'George', gender: 'Male', accent: 'British' },
    { id: 'bm_daniel', name: 'Daniel', gender: 'Male', accent: 'British' },
    { id: 'am_onyx', name: 'Onyx', gender: 'Male', accent: 'American' },
];

const VOICE_DESIGN_VOICES: TtsVoice[] = [
    { id: 'narrator_british', name: 'Narrator', gender: 'Male', accent: 'British', description: 'Warm British male storyteller.' },
    { id: 'female_british_elder', name: 'Maren', gender: 'Female', accent: 'British', description: 'Weathered elderly British female voice in her 60s.' },
    { id: 'female_american_bright', name: 'Lyra', gender: 'Female', accent: 'American', description: 'Bright, energetic young American female voice in her early 20s.' },
    { id: 'female_mystic', name: 'Seraphina', gender: 'Female', accent: 'British', description: 'Soft, melodic British female voice with an airy, serene, otherworldly quality.' },
    { id: 'male_british_gruff', name: 'Brin', gender: 'Male', accent: 'British', description: 'Deep, gravelly older British male voice in his 50s.' },
    { id: 'male_american_young', name: 'Pip', gender: 'Male', accent: 'American', description: 'Light, earnest young American male voice in his early 20s.' },
    { id: 'creature_raspy', name: 'Skitter', gender: 'Male', accent: 'American', description: 'High-pitched, scratchy, pinched creature voice.' },
];

describe('voice-hints inference', () => {
    it('infers gender from explicit titles/roles and unambiguous names while ignoring possessives', () => {
        expect(inferGenderFromName('Lady Vance')).toEqual({ gender: 'female', strength: 'explicit' });
        expect(inferGenderFromName('Sir Cedric')).toEqual({ gender: 'male', strength: 'explicit' });
        expect(inferGenderFromName('Old Man Henderson')).toEqual({ gender: 'male', strength: 'explicit' });
        expect(inferGenderFromName('Tavern Barmaid')).toEqual({ gender: 'female', strength: 'explicit' });
        expect(inferGenderFromName('Goblin King')).toEqual({ gender: 'male', strength: 'explicit' });
        expect(inferGenderFromName('Bandit Queen')).toEqual({ gender: 'female', strength: 'explicit' });
        expect(inferGenderFromName("Farmer's Wife")).toEqual({ gender: 'female', strength: 'explicit' });
        expect(inferGenderFromName("Miller's Daughter")).toEqual({ gender: 'female', strength: 'explicit' });

        // Possessives must not project gender onto a neutral title.
        expect(inferGenderFromName("King's Guard")).toBeNull();
        expect(inferGenderFromName("Lady's Knight")).toBeNull();

        // Unambiguous first names.
        expect(inferGenderFromName('Gretel')).toEqual({ gender: 'female', strength: 'name' });
        expect(inferGenderFromName('Marcus the Peddler')).toEqual({ gender: 'male', strength: 'name' });
        expect(inferGenderFromName('Old Garrett')).toEqual({ gender: 'male', strength: 'name' });

        // Gender-neutral / unisex labels.
        expect(inferGenderFromName('Outraged Farmer')).toBeNull();
        expect(inferGenderFromName('Shady Peddler')).toBeNull();
        expect(inferGenderFromName('Goblin Lookout')).toBeNull();
        expect(inferGenderFromName('Rowan')).toBeNull();
    });

    it('infers gender from single-subject portrait appearance descriptions', () => {
        expect(inferGenderFromAppearance(
            'A sun-weathered, red-faced medieval peasant farmer in his sixties with wild tufts of grey hair under a crooked straw hat.',
        )).toBe('male');
        expect(inferGenderFromAppearance(
            'A fierce, battle-scarred human woman in her thirties with copper braids and steel pauldrons.',
        )).toBe('female');
        // Explicit identity noun + pronoun outweigh secondary visual traits like a fantasy dwarf beard.
        expect(inferGenderFromAppearance(
            'A weathered dwarf woman in her fifties wearing a leather apron and a braided silver beard.',
        )).toBe('female');
        // Possessive references to another relative don't flip gender.
        expect(inferGenderFromAppearance(
            "A determined young woman wearing her father's oversized iron breastplate.",
        )).toBe('female');
        // Negated facial hair doesn't falsely score male.
        expect(inferGenderFromAppearance(
            'A pale elf courier without a beard, clad in a hooded green traveling cloak.',
        )).toBeNull();
        expect(inferGenderFromAppearance(
            'A mischievous green-skinned goblin with torn ears and a crooked grin.',
        )).toBeNull();
    });

    it('infers gender from DM narration and stage directions without stealing PC pronouns', () => {
        expect(inferGenderFromNarration(
            'Outraged Farmer',
            'Aria steps up to the well. An old farmer drops his bucket and stares in disbelief.\n\n**Outraged Farmer** *(sputtering)*: "That is our drinking water!"',
            { otherNames: ['Aria'] },
        )).toBe('male');

        expect(inferGenderFromNarration(
            'Village Baker',
            'A weathered woman behind the counter wipes flour from her hands.\n\n**Village Baker** *(annoyed)*: "Keep your muddy boots out!"',
            { otherNames: ['Aria'] },
        )).toBe('female');

        // Do NOT attribute Aria's pronouns to Outraged Farmer.
        expect(inferGenderFromNarration(
            'Outraged Farmer',
            'Aria kicks the wooden bucket across the square. She grins proudly.\n\n**Outraged Farmer** *(sputtering)*: "Hey!"',
            { otherNames: ['Aria'] },
        )).toBeNull();

        // Own stage direction.
        expect(inferGenderFromNarration(
            'Village Baker',
            '**Village Baker** *(smoothing her apron)*: "Fresh loaves!"',
            { direction: 'smoothing her apron' },
        )).toBe('female');

        // Following narration reveal.
        expect(inferGenderFromNarration(
            'Hooded Stranger',
            '**Hooded Stranger** *(raspy whisper)*: "Step into the alley."\n\nShe lowers her hood, revealing silver hair.',
            { otherNames: ['Bram'] },
        )).toBe('female');
    });

    it('detects vocal archetypes for descriptive voices', () => {
        expect(inferVoiceArchetypes('A gnarled green goblin with jagged teeth')).toContain('creature');
        expect(inferVoiceArchetypes('An elderly village matron in her seventies')).toContain('elder');
        expect(inferVoiceArchetypes('A grizzled, scarred militia guard')).toContain('gruff');
    });
});

describe('VoiceCaster portrait and narration matching', () => {
    function openMemoryDb() {
        const sqlite = new Database(':memory:');
        const db = new GameDB(sqlite);
        const store = new SessionStore(sqlite);
        return { sqlite, db, store };
    }

    it('matches improvised NPC voice gender to an existing custom portrait (including numbered and short names)', async () => {
        const { db, store } = openMemoryDb();
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            store.setCampaignPortraitSettings(campaign.id, 'custom:outraged-farmer', {
                name: 'Outraged Farmer',
                appearance: 'A red-faced medieval peasant man in his sixties with a thick grey beard and straw hat.',
                enabled: true,
            });
            store.setCampaignPortraitSettings(campaign.id, 'custom:millhaven-militia', {
                name: 'Millhaven Militia',
                appearance: 'A fierce human woman in dented boiled leather clutching a halberd.',
                enabled: true,
            });

            const caster = createVoiceCaster(db, campaign.id, fakeTts(KOKORO_VOICES), { store });

            const farmerVoice = await caster.resolve('Outraged Farmer');
            expect(farmerVoice.voiceInfo?.gender).toBe('Male');

            const shortFarmerVoice = await caster.resolve('Farmer');
            expect(shortFarmerVoice.voiceInfo?.gender).toBe('Male');

            const militiaVoice = await caster.resolve('Millhaven Militia 1');
            expect(militiaVoice.voiceInfo?.gender).toBe('Female');
        } finally {
            db.close();
        }
    });

    it('casts a matching voice from narration context when no portrait exists yet', async () => {
        const { db, store } = openMemoryDb();
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            const caster = createVoiceCaster(db, campaign.id, fakeTts(KOKORO_VOICES), { store });

            const maleNarration = 'A bearded fisherman slams down his lantern.\n\n**Dockhand**: "Storm is coming!"';
            const maleResolved = await caster.resolve('Dockhand', undefined, undefined, { contextText: maleNarration });
            expect(maleResolved.voiceInfo?.gender).toBe('Male');

            const femaleNarration = 'A sharp-eyed woman leans over the spice stall.\n\n**Spice Merchant**: "Care to sample saffron?"';
            const femaleResolved = await caster.resolve('Spice Merchant', undefined, undefined, { contextText: femaleNarration });
            expect(femaleResolved.voiceInfo?.gender).toBe('Female');
        } finally {
            db.close();
        }
    });

    it('self-heals an auto-cast voice when a custom portrait has the opposite gender, while respecting manual voice picks', async () => {
        const { db, store } = openMemoryDb();
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            // Simulate a legacy mismatched auto-cast voice (female voice for a male portrait).
            db.setNpcVoice(campaign.id, 'outraged farmer', 'bf_emma');
            store.setCampaignPortraitSettings(campaign.id, 'custom:outraged-farmer', {
                name: 'Outraged Farmer',
                appearance: 'A burly, bearded medieval peasant man in his fifties holding a wooden bucket.',
                enabled: true,
            });

            const caster = createVoiceCaster(db, campaign.id, fakeTts(KOKORO_VOICES), { store });
            const healed = await caster.resolve('Outraged Farmer');
            expect(healed.voiceInfo?.gender).toBe('Male');
            expect(db.loadGameState(campaign.id).npcVoices?.['outraged farmer']).toBe(healed.voice);

            // Speed-only edits must NOT lock the voice if the portrait is later changed.
            await caster.update('Outraged Farmer', { voice: healed.voice, speed: 1.15 });
            store.setCampaignPortraitSettings(campaign.id, 'custom:outraged-farmer', {
                name: 'Outraged Farmer',
                appearance: 'A fierce elderly farmwoman in her sixties wearing a patched apron.',
                enabled: true,
            });
            const updatedForEditedPortrait = await caster.resolve('Outraged Farmer');
            expect(updatedForEditedPortrait.voiceInfo?.gender).toBe('Female');

            // Explicitly choosing a different voice in Voice Settings locks it against auto-recasting.
            await caster.update('Outraged Farmer', { voice: 'bm_george' });
            const locked = await caster.resolve('Outraged Farmer');
            expect(locked.voice).toBe('bm_george');
        } finally {
            db.close();
        }
    });

    it('matches descriptive VoiceDesign archetypes alongside gender', async () => {
        const { db, store } = openMemoryDb();
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            store.setCampaignPortraitSettings(campaign.id, 'custom:old-herbalist', {
                name: 'Old Herbalist',
                appearance: 'A wrinkled elderly village woman in her seventies drying herbs.',
                enabled: true,
            });
            store.setCampaignPortraitSettings(campaign.id, 'custom:snotfang', {
                name: 'Snotfang',
                appearance: 'A scrawny green goblin clutching a crooked dagger.',
                enabled: true,
            });

            const caster = createVoiceCaster(db, campaign.id, fakeTts(VOICE_DESIGN_VOICES, 'narrator_british'), { store });
            expect((await caster.resolve('Old Herbalist')).voice).toBe('female_british_elder');
            expect((await caster.resolve('Snotfang')).voice).toBe('creature_raspy');
        } finally {
            db.close();
        }
    });

    it('annotates OpenAI and bare Kokoro voice IDs with gender metadata', async () => {
        const openAi = createOpenAiTts({ baseUrl: 'https://api.openai.com/v1' });
        const openAiVoices = await openAi.listVoices();
        expect(openAiVoices.find(v => v.id === 'onyx')?.gender).toBe('Male');
        expect(openAiVoices.find(v => v.id === 'nova')?.gender).toBe('Female');

        const fixedKokoro = createOpenAiTts({
            baseUrl: 'http://127.0.0.1:9/v1',
            voices: ['af_heart', 'bm_george'],
        });
        const kokoroList = await fixedKokoro.listVoices();
        expect(kokoroList).toEqual([
            { id: 'af_heart', name: 'Heart', gender: 'Female', accent: 'American' },
            { id: 'bm_george', name: 'George', gender: 'Male', accent: 'British' },
        ]);
    });
});
