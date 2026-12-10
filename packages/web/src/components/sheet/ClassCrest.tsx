/**
 * Ornate multi-layered dark-fantasy SVG crests for each playable class.
 * Uses per-instance SVG gradient IDs (via React useId) so multiple crests can
 * render on the same screen without gradient ID collisions.
 */
import { useId } from 'react';
import { cx } from '../ui';

export function ClassCrest({
    className: charClass,
    size = 48,
    classNameProp,
}: {
    className: string | null | undefined;
    size?: number;
    classNameProp?: string;
}) {
    const uid = useId().replace(/:/g, '');
    const key = (charClass ?? '').trim().toLowerCase();
    const shared = {
        width: size,
        height: size,
        viewBox: '0 0 64 64',
        fill: 'none',
        'aria-hidden': true as const,
        className: cx('shrink-0', classNameProp),
    };

    if (key === 'fighter') {
        return (
            <svg {...shared}>
                <defs>
                    <linearGradient id={`${uid}-gold`} x1="12" y1="8" x2="52" y2="56" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#fde68a" />
                        <stop offset="45%" stopColor="#d97706" />
                        <stop offset="100%" stopColor="#92400e" />
                    </linearGradient>
                    <linearGradient id={`${uid}-steel`} x1="16" y1="10" x2="48" y2="54" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#f8fafc" />
                        <stop offset="50%" stopColor="#94a3b8" />
                        <stop offset="100%" stopColor="#475569" />
                    </linearGradient>
                    <linearGradient id={`${uid}-fill`} x1="32" y1="12" x2="32" y2="54" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#451a03" stopOpacity="0.92" />
                        <stop offset="100%" stopColor="#1c1917" stopOpacity="0.96" />
                    </linearGradient>
                </defs>
                <path d="M13 13L51 51M13 13L18 11L21 15L15 21L11 18L13 13Z" stroke={`url(#${uid}-steel)`} strokeWidth="3" strokeLinecap="round" />
                <path d="M51 13L13 51M51 13L46 11L43 15L49 21L53 18L51 13Z" stroke={`url(#${uid}-steel)`} strokeWidth="3" strokeLinecap="round" />
                <path d="M10 47L17 54M47 54L54 47" stroke={`url(#${uid}-gold)`} strokeWidth="3" strokeLinecap="round" />
                <path d="M32 10L48 16V30C48 41.5 41.2 49.8 32 54C22.8 49.8 16 41.5 16 30V16L32 10Z" fill={`url(#${uid}-fill)`} stroke={`url(#${uid}-gold)`} strokeWidth="2.5" strokeLinejoin="round" />
                <path d="M32 14.5L44 19V30C44 38.8 38.8 45.4 32 49C25.2 45.4 20 38.8 20 30V19L32 14.5Z" stroke="#fde68a" strokeOpacity="0.35" strokeWidth="1" />
                <path d="M32 18L35 28L32 43L29 28L32 18Z" fill={`url(#${uid}-steel)`} />
                <path d="M26 28H38" stroke={`url(#${uid}-gold)`} strokeWidth="2.5" strokeLinecap="round" />
                <circle cx="32" cy="28" r="2.4" fill="#fef3c7" />
            </svg>
        );
    }

    if (key === 'rogue') {
        return (
            <svg {...shared}>
                <defs>
                    <linearGradient id={`${uid}-blade`} x1="12" y1="10" x2="52" y2="52" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#f3e8ff" />
                        <stop offset="45%" stopColor="#a78bfa" />
                        <stop offset="100%" stopColor="#4c1d95" />
                    </linearGradient>
                    <linearGradient id={`${uid}-moon`} x1="14" y1="12" x2="48" y2="50" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#e9d5ff" />
                        <stop offset="100%" stopColor="#7c3aed" />
                    </linearGradient>
                </defs>
                <path d="M38 11C25 11 15 21 15 33C15 45 25 54 38 54C29.5 51.5 24 43.2 24 33C24 22.8 29.5 14.5 38 11Z" fill={`url(#${uid}-moon)`} opacity="0.88" />
                <path d="M48 12C39 14 29 22 22 35L17 45L27 40C40 33 48 23 50 14L48 12Z" fill={`url(#${uid}-blade)`} stroke="#f5f3ff" strokeWidth="1.2" strokeLinejoin="round" />
                <path d="M24 32L32 40" stroke="#d9ad7c" strokeWidth="3" strokeLinecap="round" />
                <path d="M18 46L14 50" stroke="#d9ad7c" strokeWidth="3.2" strokeLinecap="round" />
                <path d="M51 35C44 37 36 42 30 49L42 46C47 44 50 40 51 35Z" fill="#c4b5fd" opacity="0.85" />
                <path d="M47 22L48.5 25.5L52 27L48.5 28.5L47 32L45.5 28.5L42 27L45.5 25.5L47 22Z" fill="#fde68a" />
                <circle cx="21" cy="18" r="1.8" fill="#ddd6fe" />
            </svg>
        );
    }

    if (key === 'wizard') {
        return (
            <svg {...shared}>
                <defs>
                    <radialGradient id={`${uid}-orb`} cx="50%" cy="45%" r="50%">
                        <stop offset="0%" stopColor="#e0f2fe" />
                        <stop offset="45%" stopColor="#38bdf8" />
                        <stop offset="100%" stopColor="#1d4ed8" />
                    </radialGradient>
                    <linearGradient id={`${uid}-gold`} x1="12" y1="8" x2="52" y2="56" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#fef08a" />
                        <stop offset="100%" stopColor="#ca8a04" />
                    </linearGradient>
                </defs>
                <circle cx="32" cy="32" r="22" stroke="#60a5fa" strokeOpacity="0.35" strokeWidth="1.5" strokeDasharray="3 3" />
                <ellipse cx="32" cy="32" rx="23" ry="10" transform="rotate(-28 32 32)" stroke={`url(#${uid}-gold)`} strokeWidth="1.8" opacity="0.85" />
                <ellipse cx="32" cy="32" rx="23" ry="10" transform="rotate(28 32 32)" stroke="#93c5fd" strokeWidth="1.5" opacity="0.7" />
                <path d="M32 7L36 25L54 32L36 39L32 57L28 39L10 32L28 25L32 7Z" fill={`url(#${uid}-orb)`} stroke="#e0f2fe" strokeWidth="1.2" strokeLinejoin="round" />
                <circle cx="32" cy="32" r="6.5" fill="#ffffff" opacity="0.9" />
                <circle cx="32" cy="32" r="4" fill="#38bdf8" />
                <circle cx="16" cy="17" r="2.2" fill="#fde68a" />
                <circle cx="49" cy="46" r="2.2" fill="#93c5fd" />
                <circle cx="48" cy="16" r="1.6" fill="#e0f2fe" />
            </svg>
        );
    }

    if (key === 'cleric') {
        return (
            <svg {...shared}>
                <defs>
                    <linearGradient id={`${uid}-sun`} x1="14" y1="10" x2="50" y2="54" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#fef9c3" />
                        <stop offset="50%" stopColor="#34d399" />
                        <stop offset="100%" stopColor="#047857" />
                    </linearGradient>
                    <linearGradient id={`${uid}-gold`} x1="16" y1="8" x2="48" y2="56" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#fef08a" />
                        <stop offset="60%" stopColor="#eab308" />
                        <stop offset="100%" stopColor="#a16207" />
                    </linearGradient>
                </defs>
                <path d="M32 6L35 17L32 15L29 17L32 6Z M32 58L35 47L32 49L29 47L32 58Z M6 32L17 29L15 32L17 35L6 32Z M58 32L47 29L49 32L47 35L58 32Z" fill={`url(#${uid}-gold)`} />
                <path d="M13.5 13.5L22 19L19 22L13.5 13.5Z M50.5 13.5L45 22L42 19L50.5 13.5Z M13.5 50.5L19 42L22 45L13.5 50.5Z M50.5 50.5L42 45L45 42L50.5 50.5Z" fill="#6ee7b7" opacity="0.82" />
                <circle cx="32" cy="32" r="14" fill="#064e3b" fillOpacity="0.72" stroke={`url(#${uid}-gold)`} strokeWidth="2.4" />
                <circle cx="32" cy="32" r="9.5" stroke="#a7f3d0" strokeOpacity="0.55" strokeWidth="1" />
                <path d="M32 21V43M21 32H43" stroke="#fef9c3" strokeWidth="3" strokeLinecap="round" />
                <circle cx="32" cy="32" r="4" fill={`url(#${uid}-sun)`} stroke="#fef9c3" strokeWidth="1.3" />
            </svg>
        );
    }

    if (key === 'barbarian') {
        return (
            <svg {...shared}>
                <defs>
                    <linearGradient id={`${uid}-axe`} x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#fee2e2" />
                        <stop offset="45%" stopColor="#9ca3af" />
                        <stop offset="100%" stopColor="#374151" />
                    </linearGradient>
                    <linearGradient id={`${uid}-fire`} x1="32" y1="8" x2="32" y2="54" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#fde047" />
                        <stop offset="45%" stopColor="#f97316" />
                        <stop offset="100%" stopColor="#dc2626" />
                    </linearGradient>
                </defs>
                <path d="M32 8C37 15 44 19 44 30C44 39 38.5 46 32 48C25.5 46 20 39 20 30C20 19 27 15 32 8Z" fill={`url(#${uid}-fire)`} opacity="0.28" />
                <path d="M32 10V55" stroke="#b45309" strokeWidth="4.5" strokeLinecap="round" />
                <path d="M32 10V55" stroke="#fde68a" strokeOpacity="0.45" strokeWidth="1.5" strokeLinecap="round" />
                <path d="M30 16C23 16 16 13 11 10C9 19 9 29 12 38C17 35 23 32 30 32V16Z" fill={`url(#${uid}-axe)`} stroke="#f87171" strokeWidth="1.6" strokeLinejoin="round" />
                <path d="M34 16C41 16 48 13 53 10C55 19 55 29 52 38C47 35 41 32 34 32V16Z" fill={`url(#${uid}-axe)`} stroke="#f87171" strokeWidth="1.6" strokeLinejoin="round" />
                <path d="M32 7L35.5 15H28.5L32 7Z" fill={`url(#${uid}-fire)`} />
                <path d="M28 21L36 27M36 21L28 27" stroke="#ef4444" strokeWidth="2.5" strokeLinecap="round" />
                <circle cx="32" cy="53" r="3" fill="#d97706" />
            </svg>
        );
    }

    // Tasteful fallback emblem for any non-starter class
    return (
        <svg {...shared}>
            <circle cx="32" cy="32" r="20" fill="#212125" stroke="#d9ad7c" strokeWidth="2" />
            <path d="M32 16L36 28L48 32L36 36L32 48L28 36L16 32L28 28L32 16Z" fill="#a78bfa" opacity="0.85" />
        </svg>
    );
}
