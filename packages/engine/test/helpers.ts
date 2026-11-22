import { GameDB, setRandomSource, type ActionContext, type CreateCharacterInput, type GameAction } from '../src';

export function setup(): { db: GameDB; campaignId: string; ctx: ActionContext } {
    const db = new GameDB(':memory:');
    const campaignId = db.createCampaign({ name: 'Test Campaign' }).id;
    return { db, campaignId, ctx: { db, campaignId } };
}

export function addCharacter(db: GameDB, campaignId: string, data: CreateCharacterInput) {
    const c = db.createCharacter(data);
    db.addCharacterToCampaign(campaignId, c.id);
    return c;
}

/** Every die rolls its maximum (d20 = 20: crits and passes). Returns a restore function. */
export function maxRolls(): () => void {
    return setRandomSource(() => 0.999999);
}

/** Every die rolls 1 (d20 = 1: fumbles and fails). Returns a restore function. */
export function minRolls(): () => void {
    return setRandomSource(() => 0);
}

export async function run<P>(action: GameAction<any>, ctx: ActionContext, params: P) {
    const result = await action.execute(ctx, params);
    return { text: result.content[0].text, result };
}

export const FIGHTER: CreateCharacterInput = {
    name: 'Aria', class: 'fighter', race: 'human',
    stats: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
};

export const WIZARD: CreateCharacterInput = {
    name: 'Bram', class: 'wizard', race: 'elf',
    stats: { str: 8, dex: 14, con: 12, int: 16, wis: 12, cha: 10 },
};
