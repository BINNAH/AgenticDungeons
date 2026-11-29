/**
 * Starter appearance descriptions generated from a character's race and class.
 * Players get an editable, concrete visual prompt out of the box (and can
 * shuffle through variations) instead of staring at a blank text box.
 */

const RACE_LOOKS: Record<string, string[]> = {
    human: [
        'Weathered human in their late twenties with tousled dark hair, sharp hazel eyes, and a faint scar along the jaw',
        'Sun-tanned human with wavy chestnut hair tied back loosely, warm brown eyes, and a determined, confident expression',
        'Sharp-featured human in their thirties with short silver-streaked hair, pale gray eyes, and a neatly kept traveler look',
    ],
    elf: [
        'Slender elf with long silver-blonde hair swept back from pointed ears, luminous pale blue eyes, and fine angular features',
        'Graceful wood elf with warm bronze skin, braided dark copper hair, keen amber eyes, and delicate leafy markings near the temples',
        'Aloof high elf with sleek jet-black hair, high cheekbones, piercing emerald eyes, and an ageless poised expression',
    ],
    dwarf: [
        'Broad-shouldered dwarf with a thick braided auburn beard clasped with iron rings, ruddy weathered cheeks, and bright steady eyes',
        'Stout, sturdy dwarf with heavy dark brows, wild charcoal hair woven with copper beads, a broad nose, and a nicked eyebrow scar',
        'Compact, iron-jawed dwarf with a neatly trimmed silver-gray beard, sun-creased laugh lines, and fierce deep-set eyes',
    ],
    halfling: [
        'Nimble halfling with curly chestnut hair, bright mischievous hazel eyes, sun-freckled cheeks, and an easy crooked grin',
        'Warm-faced halfling with sandy tousled locks, rosy cheeks, keen dark eyes, and dirt-smudged knuckles from life on the road',
        'Quick-eyed halfling with wavy auburn hair tucked behind slightly tapered ears, expressive brows, and a brave, upbeat demeanor',
    ],
    gnome: [
        'Bright-eyed gnome with unruly copper-red hair, oversized expressive blue eyes, a pointed nose, and soot-smudged cheeks',
        'Clever-looking forest gnome with wild silver-white hair, warm olive skin, twinkling green eyes, and an inquisitive grin',
        'Compact, energetic gnome with messy dark curls, brass-rimmed spectacles perched on the nose, and sharp curious eyes',
    ],
    'half-elf': [
        'Lean half-elf with wavy copper hair in a loose half-braid, slightly pointed ears, striking green eyes, and a faint brow scar',
        'Charming half-elf with warm tan skin, shoulder-length dark waves, expressive amber eyes, and features blending human grit with elven grace',
        'Poised half-elf with windswept ash-blonde hair, subtle pointed ears, thoughtful gray-blue eyes, and a weathered travel-worn face',
    ],
    'half-orc': [
        'Towering, muscular half-orc with olive-green skin, prominent lower tusks, dark hair in a rough topknot, and pale scars across the jaw',
        'Broad-shouldered half-orc with slate-gray skin, braided black hair with bone clasps, fierce amber eyes, and a resolute expression',
        'Weathered half-orc with deep-green skin, a cropped mohawk, a notched ear, and steady protective eyes beneath heavy brows',
    ],
    tiefling: [
        'Lithe tiefling with swept-back obsidian horns, dusky crimson skin, solid golden eyes, and dark hair falling past sharp cheekbones',
        'Striking tiefling with curved ram-like horns adorned with silver rings, lavender-gray skin, glowing pale eyes, and a sly half-smile',
        'Intense tiefling with tall ridged horns, deep burgundy skin, long raven hair, ember-orange eyes, and intricate cheek markings',
    ],
    dragonborn: [
        'Proud dragonborn with burnished bronze scales, swept-back cranial crests, glowing amber reptilian eyes, and a strong snouted jaw',
        'Imposing dragonborn with deep crimson scales, battle-nicked horn ridges, fierce golden eyes, and faint ash marks along the snout',
        'Regal dragonborn with iridescent sapphire-blue scales, sleek frilled crests, piercing silver eyes, and a disciplined bearing',
    ],
};

const CLASS_ACCENTS: Record<string, string[]> = {
    barbarian: [
        'marked with bold ochre war paint and rugged fur-trimmed straps across broad shoulders',
        'with untamed energy, braided leather cords, and a fierce battle-ready gaze',
        'bearing faded claw scars and heavy bone talismans tucked into thick furs',
    ],
    bard: [
        'dressed in a vibrant embroidered collar with a silver brooch and a charismatic twinkle in the eye',
        'sporting a jaunty scarf, polished rings, and the relaxed poise of a seasoned storyteller',
        'with colorful layered traveling clothes and a charming, quick-witted expression',
    ],
    cleric: [
        'wearing a polished silver holy emblem at the throat and a calm, resolute bearing',
        'in clean mail beneath a mantle stitched with sacred motifs, radiating quiet conviction',
        'with a weathered prayer-worn medallion and compassionate, watchful eyes',
    ],
    druid: [
        'adorned with woven twigs, moss-green wraps, and a weathered charm of carved antler',
        'with wild windblown edges, layered furs and leaves, and deep serene eyes',
        'bearing faint earthy smudges and natural wooden beads braided near the collar',
    ],
    fighter: [
        'in well-worn steel pauldrons with a disciplined stance and the steady gaze of a veteran',
        'wearing practical scratched mail over a dark gambeson, alert and ready for trouble',
        'with scarred knuckles, a sturdy leather sword-belt, and an unflinching expression',
    ],
    monk: [
        'wearing simple draped wraps, cloth-bound forearms, and an expression of calm focus',
        'with a lean athletic frame, wooden prayer beads at the neck, and serene sharp eyes',
        'in austere travel-worn tunic folds with poised, disciplined posture',
    ],
    paladin: [
        'in gleaming etched plate with a radiant crest and an unwavering, noble gaze',
        'wearing a crisp tabard over polished steel, bearing the dignified air of a sworn knight',
        'with an ornate gilded clasp on a heavy cloak and steadfast, righteous eyes',
    ],
    ranger: [
        'wearing a weathered forest-green hooded cloak, leather straps, and keen watchful eyes',
        'with a wind-chapped face, dark scout leathers, and the quiet focus of a wilderness tracker',
        'draped in a mottled traveling mantle with a fletched quiver strap across the chest',
    ],
    rogue: [
        'in a dark hooded collar with quiet watchful eyes and a knowing half-smirk',
        'wearing supple weathered dark leathers, subtle buckles, and a sharp calculating look',
        'half-shadowed beneath a high-collared cloak with quick, alert eyes',
    ],
    sorcerer: [
        'in ornate dark robes traced with faint shimmering arcane threads and a subtle glow in the eyes',
        'crackling with understated eldritch poise, wearing silver-trimmed collars and dramatic layered fabric',
        'with wild sparks of latent magic hinted around expressive eyes and finely embroidered attire',
    ],
    warlock: [
        'in shadowy high-collared robes with strange geometric clasps and an enigmatic intense gaze',
        'wearing dark weathered vestments, a mysterious runic pendant, and haunting eyes',
        'wrapped in austere midnight-toned fabric with subtle otherworldly markings',
    ],
    wizard: [
        'in scholarly rune-stitched robes with ink-stained fingers and sharp thoughtful eyes',
        'wearing layered indigo vestments, a brass clasp, and the focused look of an arcane researcher',
        'with spectacles tucked on a cord, parchment-dusted sleeves, and a curious perceptive gaze',
    ],
};

const DWARF_BRAIDED_LOOKS: string[] = [
    'Broad-shouldered dwarf with thick braided auburn hair clasped with iron rings, ruddy weathered cheeks, and bright steady eyes',
    'Stout, sturdy dwarf with heavy dark brows, wild charcoal hair woven with copper beads, a broad nose, and a nicked eyebrow scar',
    'Compact, iron-jawed dwarf with braided silver-gray hair, sun-creased laugh lines, and fierce deep-set eyes',
];

const RACE_NOUN_RE = /\b(wood elf|high elf|forest gnome|human|elf|dwarf|halfling|gnome|half-elf|half-orc|tiefling|dragonborn)\b/i;

function applyGender(look: string, gender: string): string {
    const clean = gender.trim();
    if (!clean) return look;
    const gLower = clean.toLowerCase();
    const possessive = gLower === 'male' ? 'his' : gLower === 'female' ? 'her' : 'their';
    return look
        .replace(RACE_NOUN_RE, `${gLower} $1`)
        .replace(/\btheir\b/g, possessive);
}

/**
 * Build a vivid, editable starter appearance prompt from a race, class, and optional gender.
 * Incrementing `variant` cycles smoothly through distinct race/class pairings.
 */
export function suggestAppearance(race: string, className: string, variant = 0, gender = ''): string {
    const rKey = race.trim().toLowerCase();
    const cKey = className.trim().toLowerCase();
    const gClean = gender.trim();
    const gKey = gClean.toLowerCase();
    const rList = rKey === 'dwarf' && (gKey === 'female' || gKey === 'non-binary')
        ? DWARF_BRAIDED_LOOKS
        : RACE_LOOKS[rKey];
    const cList = CLASS_ACCENTS[cKey];
    const n = Math.abs(Math.trunc(variant));

    const gPrefix = gClean ? `${gKey} ` : '';
    const racePart = rList
        ? applyGender(rList[n % rList.length], gClean)
        : race.trim()
            ? `Distinctive ${gPrefix}${race.trim().toLowerCase()} adventurer with expressive eyes and travel-worn features`
            : `Weathered ${gPrefix}fantasy adventurer with sharp eyes and distinctive features`;

    if (!cList) {
        if (!className.trim()) return `${racePart}.`;
        return `${racePart}, dressed in practical ${className.trim().toLowerCase()} gear.`;
    }

    // Offset the class index on each full race cycle so consecutive shuffles change both halves.
    const cIdx = (n + Math.floor(n / (rList?.length ?? 1))) % cList.length;
    return `${racePart}, ${cList[cIdx]}.`;
}
