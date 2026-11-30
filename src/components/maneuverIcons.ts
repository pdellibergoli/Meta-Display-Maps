import type { ManeuverType, TravelMode } from '../types';

/** High-contrast geometric maneuver SVGs tuned for Meta Ray-Ban Display additive optics. */
export function getManeuverSvg(maneuver: ManeuverType, size = 68): string {
  const common = `width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;

  switch (maneuver) {
    case 'TURN_RIGHT':
      return `<svg ${common}>
        <path d="M22 52V28C22 23.6 25.6 20 30 20H48" />
        <polyline points="38 10 49 20 38 30" />
      </svg>`;

    case 'TURN_LEFT':
      return `<svg ${common}>
        <path d="M42 52V28C42 23.6 38.4 20 34 20H16" />
        <polyline points="26 10 15 20 26 30" />
      </svg>`;

    case 'SLIGHT_RIGHT':
      return `<svg ${common}>
        <path d="M24 52V36C24 33 25.2 30.2 27.3 28.1L44 13" />
        <polyline points="31 12 45 12 44 26" />
      </svg>`;

    case 'SLIGHT_LEFT':
      return `<svg ${common}>
        <path d="M40 52V36C40 33 38.8 30.2 36.7 28.1L20 13" />
        <polyline points="33 12 19 12 20 26" />
      </svg>`;

    case 'SHARP_RIGHT':
      return `<svg ${common}>
        <path d="M20 52V20C20 15 26 13 30 17L47 36" />
        <polyline points="47 22 48 37 33 36" />
      </svg>`;

    case 'SHARP_LEFT':
      return `<svg ${common}>
        <path d="M44 52V20C44 15 38 13 34 17L17 36" />
        <polyline points="17 22 16 37 31 36" />
      </svg>`;

    case 'UTURN_LEFT':
      return `<svg ${common}>
        <path d="M44 52V24C44 16.8 38.2 11 31 11C23.8 11 18 16.8 18 24V42" />
        <polyline points="10 34 18 43 26 34" />
      </svg>`;

    case 'UTURN_RIGHT':
      return `<svg ${common}>
        <path d="M20 52V24C20 16.8 25.8 11 33 11C40.2 11 46 16.8 46 24V42" />
        <polyline points="38 34 46 43 54 34" />
      </svg>`;

    case 'ROUNDABOUT_RIGHT':
    case 'ROUNDABOUT_LEFT':
      return `<svg ${common}>
        <circle cx="32" cy="33" r="11" stroke-opacity="0.45" />
        <path d="M32 54V44" />
        <path d="M32 22V11" />
        <polyline points="23 19 32 10 41 19" />
      </svg>`;

    case 'MERGE':
      return `<svg ${common}>
        <path d="M20 52L32 32V12" />
        <path d="M44 52L32 32" stroke-opacity="0.5" />
        <polyline points="22 21 32 11 42 21" />
      </svg>`;

    case 'ARRIVE':
      return `<svg ${common}>
        <path d="M32 54C32 54 48 40 48 26C48 17.2 40.8 10 32 10C23.2 10 16 17.2 16 26C16 40 32 54 32 54Z" />
        <circle cx="32" cy="26" r="5.5" fill="currentColor" stroke="none" />
      </svg>`;

    case 'DEPART':
    case 'STRAIGHT':
    default:
      return `<svg ${common}>
        <line x1="32" y1="53" x2="32" y2="12" />
        <polyline points="20 23 32 11 44 23" />
      </svg>`;
  }
}

export function getTravelModeLabel(mode: TravelMode): string {
  switch (mode) {
    case 'WALKING':
      return 'A piedi';
    case 'DRIVING':
      return 'Auto';
    case 'BICYCLING':
      return 'Bici';
    case 'TRANSIT':
      return 'Mezzi';
  }
}

export function getTravelModeIcon(mode: TravelMode): string {
  const attrs = `width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
  switch (mode) {
    case 'WALKING':
      return `<svg ${attrs}><circle cx="13" cy="4.5" r="2"/><path d="M13 8.5l-2.5 5 3 3.5v4.5M10.5 13.5l-3 5M8.5 11l2-2.5 3.5 1 2.5 2.5"/></svg>`;
    case 'DRIVING':
      return `<svg ${attrs}><path d="M5 13l1.5-5A2 2 0 0 1 8.4 6.5h7.2a2 2 0 0 1 1.9 1.5L19 13"/><rect x="3" y="13" width="18" height="5" rx="1.5"/><circle cx="7" cy="18.5" r="1.5"/><circle cx="17" cy="18.5" r="1.5"/></svg>`;
    case 'BICYCLING':
      return `<svg ${attrs}><circle cx="6" cy="17" r="3.5"/><circle cx="18" cy="17" r="3.5"/><path d="M6 17l4.5-7.5h4.5L18 17M10.5 9.5L13 17M14 6.5h2.5"/></svg>`;
    case 'TRANSIT':
      return `<svg ${attrs}><rect x="5" y="4" width="14" height="14" rx="2.5"/><path d="M5 11h14M8.5 18l-1.5 2.5M15.5 18l1.5 2.5"/><circle cx="8.5" cy="14.5" r="1"/><circle cx="15.5" cy="14.5" r="1"/></svg>`;
  }
}
