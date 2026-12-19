export type ActiveInputKind = 'keyboard' | 'xbox' | 'playstation';

export type GlyphId =
  | 'confirm'
  | 'cancel'
  | 'action-x'
  | 'action-y'
  | 'dpad-ud'
  | 'dpad-lr'
  | 'lb'
  | 'rb'
  | 'lb-rb'
  | 'lt-rt'
  | 'menu';

const S = 'rgba(242,248,255,0.94)';
const D = 'rgba(190,225,255,0.26)';
const F = 'rgba(4,14,28,0.55)';
const FA = 'rgba(190,225,255,0.16)';

function svgBox(viewBox: string, body: string): string {
  return `<svg class="sw-glyph-svg" viewBox="${viewBox}" fill="none" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
}

// -----------------------------------------------------------------------------
// Xbox Vector Glyphs (pure geometric paths, zero font inconsistency)
// -----------------------------------------------------------------------------

const XBOX_A = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M6.8 14L10 6L13.2 14M7.95 11.4H12.05" stroke="${S}" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"/>`
);

const XBOX_B = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M7.5 6.1H10.6C11.9 6.1 12.6 6.8 12.6 7.95C12.6 8.95 11.95 9.65 10.95 9.8C12.2 9.95 12.95 10.75 12.95 11.95C12.95 13.25 12.1 13.9 10.7 13.9H7.5V6.1ZM7.5 9.85H10.5" stroke="${S}" stroke-width="1.45" stroke-linecap="square" stroke-linejoin="round"/>`
);

const XBOX_X = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M7.1 6.2L12.9 13.8M12.9 6.2L7.1 13.8" stroke="${S}" stroke-width="1.55" stroke-linecap="square"/>`
);

const XBOX_Y = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M6.9 6.2L10 10.35L13.1 6.2M10 10.35V14.0" stroke="${S}" stroke-width="1.55" stroke-linecap="square" stroke-linejoin="miter"/>`
);

const XBOX_DPAD_UD = svgBox(
  '0 0 20 20',
  // Up & down highlighted
  `<path d="M7.9 2.2H12.1V7.1H7.9Z" fill="${FA}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    `<path d="M7.9 12.9H12.1V17.8H7.9Z" fill="${FA}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    // Left & right dimmed
    `<path d="M2.2 7.9H7.1V12.1H2.2Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>` +
    `<path d="M12.9 7.9H17.8V12.1H12.9Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>`
);

const XBOX_DPAD_LR = svgBox(
  '0 0 20 20',
  // Up & down dimmed
  `<path d="M7.9 2.2H12.1V7.1H7.9Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>` +
    `<path d="M7.9 12.9H12.1V17.8H7.9Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>` +
    // Left & right highlighted
    `<path d="M2.2 7.9H7.1V12.1H2.2Z" fill="${FA}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    `<path d="M12.9 7.9H17.8V12.1H12.9Z" fill="${FA}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>`
);

const XBOX_LB = svgBox(
  '0 0 28 18',
  `<path d="M2.5 14.5V6.5C2.5 4.1 4.4 2.2 6.8 2.2H22.2C24.1 2.2 25.5 3.6 25.5 5.5V14.5H2.5Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="round"/>` +
    // L
    `<path d="M8.6 5.6V11.8H12.3" stroke="${S}" stroke-width="1.45" stroke-linecap="square" stroke-linejoin="miter"/>` +
    // B
    `<path d="M15.1 5.6H17.8C18.9 5.6 19.5 6.2 19.5 7.15C19.5 7.95 18.95 8.5 18.1 8.65C19.15 8.8 19.8 9.45 19.8 10.45C19.8 11.4 19.05 11.8 17.9 11.8H15.1V5.6ZM15.1 8.65H17.8" stroke="${S}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="round"/>`
);

const XBOX_RB = svgBox(
  '0 0 28 18',
  `<path d="M25.5 14.5V6.5C25.5 4.1 23.6 2.2 21.2 2.2H5.8C3.9 2.2 2.5 3.6 2.5 5.5V14.5H25.5Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="round"/>` +
    // R
    `<path d="M8.3 11.8V5.6H11.2C12.3 5.6 12.95 6.25 12.95 7.25C12.95 8.25 12.3 8.85 11.2 8.85H8.3M10.9 8.85L13.1 11.8" stroke="${S}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="round"/>` +
    // B
    `<path d="M15.4 5.6H18.1C19.2 5.6 19.8 6.2 19.8 7.15C19.8 7.95 19.25 8.5 18.4 8.65C19.45 8.8 20.1 9.45 20.1 10.45C20.1 11.4 19.35 11.8 18.2 11.8H15.4V5.6ZM15.4 8.65H18.1" stroke="${S}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="round"/>`
);

const XBOX_LT = svgBox(
  '0 0 24 18',
  `<path d="M5.2 2.2H18.8L21.5 15.6H2.5L5.2 2.2Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    `<path d="M7.2 6.0V12.2H10.6M12.6 6.0H17.2M14.9 6.0V12.2" stroke="${S}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="miter"/>`
);

const XBOX_RT = svgBox(
  '0 0 24 18',
  `<path d="M5.2 2.2H18.8L21.5 15.6H2.5L5.2 2.2Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    `<path d="M6.8 12.2V6.0H9.5C10.55 6.0 11.1 6.6 11.1 7.55C11.1 8.5 10.55 9.1 9.5 9.1H6.8M9.2 9.1L11.2 12.2M13.0 6.0H17.5M15.25 6.0V12.2" stroke="${S}" stroke-width="1.3" stroke-linecap="square" stroke-linejoin="round"/>`
);

const XBOX_MENU = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M6.2 7.1H13.8M6.2 10H13.8M6.2 12.9H13.8" stroke="${S}" stroke-width="1.45" stroke-linecap="square"/>`
);

// -----------------------------------------------------------------------------
// PlayStation Vector Glyphs (DualSense / DualShock minimalist cold-white linework)
// -----------------------------------------------------------------------------

const PS_CROSS = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M6.8 6.8L13.2 13.2M13.2 6.8L6.8 13.2" stroke="${S}" stroke-width="1.6" stroke-linecap="square"/>`
);

const PS_CIRCLE = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<circle cx="10" cy="10" r="4.15" stroke="${S}" stroke-width="1.55"/>`
);

const PS_SQUARE = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<rect x="6.5" y="6.5" width="7" height="7" stroke="${S}" stroke-width="1.5"/>`
);

const PS_TRIANGLE = svgBox(
  '0 0 20 20',
  `<circle cx="10" cy="10" r="8.25" fill="${F}" stroke="${S}" stroke-width="1.5"/>` +
    `<path d="M10 5.85L14.2 13.1H5.8L10 5.85Z" stroke="${S}" stroke-width="1.5" stroke-linejoin="miter"/>`
);

const PS_DPAD_UD = svgBox(
  '0 0 20 20',
  // Up & down pointed caps highlighted
  `<path d="M7.6 2.1H12.4V6.2L10 8.5L7.6 6.2Z" fill="${FA}" stroke="${S}" stroke-width="1.4" stroke-linejoin="miter"/>` +
    `<path d="M7.6 17.9H12.4V13.8L10 11.5L7.6 13.8Z" fill="${FA}" stroke="${S}" stroke-width="1.4" stroke-linejoin="miter"/>` +
    // Left & right dimmed
    `<path d="M2.1 7.6H6.2L8.5 10L6.2 12.4H2.1Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>` +
    `<path d="M17.9 7.6H13.8L11.5 10L13.8 12.4H17.9Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>`
);

const PS_DPAD_LR = svgBox(
  '0 0 20 20',
  // Up & down dimmed
  `<path d="M7.6 2.1H12.4V6.2L10 8.5L7.6 6.2Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>` +
    `<path d="M7.6 17.9H12.4V13.8L10 11.5L7.6 13.8Z" fill="${F}" stroke="${D}" stroke-width="1.2" stroke-linejoin="miter"/>` +
    // Left & right highlighted
    `<path d="M2.1 7.6H6.2L8.5 10L6.2 12.4H2.1Z" fill="${FA}" stroke="${S}" stroke-width="1.4" stroke-linejoin="miter"/>` +
    `<path d="M17.9 7.6H13.8L11.5 10L13.8 12.4H17.9Z" fill="${FA}" stroke="${S}" stroke-width="1.4" stroke-linejoin="miter"/>`
);

const PS_L1 = svgBox(
  '0 0 28 18',
  `<path d="M2.5 14.5V6.5C2.5 4.1 4.4 2.2 6.8 2.2H22.2C24.1 2.2 25.5 3.6 25.5 5.5V14.5H2.5Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="round"/>` +
    `<path d="M9.6 5.6V11.8H13.2M16.1 6.8L17.9 5.6V11.8M16.1 11.8H19.4" stroke="${S}" stroke-width="1.4" stroke-linecap="square" stroke-linejoin="miter"/>`
);

const PS_R1 = svgBox(
  '0 0 28 18',
  `<path d="M25.5 14.5V6.5C25.5 4.1 23.6 2.2 21.2 2.2H5.8C3.9 2.2 2.5 3.6 2.5 5.5V14.5H25.5Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="round"/>` +
    `<path d="M8.7 11.8V5.6H11.6C12.7 5.6 13.3 6.2 13.3 7.2C13.3 8.15 12.7 8.8 11.6 8.8H8.7M11.3 8.8L13.4 11.8M16.3 6.8L18.1 5.6V11.8M16.3 11.8H19.6" stroke="${S}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="round"/>`
);

const PS_L2 = svgBox(
  '0 0 24 18',
  `<path d="M5.2 2.2H18.8L21.5 15.6H2.5L5.2 2.2Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    `<path d="M7.2 6.0V12.2H10.6M12.8 7.3C12.8 6.4 13.5 5.9 14.6 5.9C15.8 5.9 16.6 6.45 16.6 7.45C16.6 8.45 15.7 9.15 14.3 10.1L12.8 12.2H16.8" stroke="${S}" stroke-width="1.3" stroke-linecap="square" stroke-linejoin="round"/>`
);

const PS_R2 = svgBox(
  '0 0 24 18',
  `<path d="M5.2 2.2H18.8L21.5 15.6H2.5L5.2 2.2Z" fill="${F}" stroke="${S}" stroke-width="1.45" stroke-linejoin="miter"/>` +
    `<path d="M6.6 12.2V6.0H9.3C10.35 6.0 10.95 6.6 10.95 7.55C10.95 8.5 10.35 9.1 9.3 9.1H6.6M9.0 9.1L11.0 12.2M13.0 7.3C13.0 6.4 13.7 5.9 14.8 5.9C16.0 5.9 16.8 6.45 16.8 7.45C16.8 8.45 15.9 9.15 14.5 10.1L13.0 12.2H17.0" stroke="${S}" stroke-width="1.28" stroke-linecap="square" stroke-linejoin="round"/>`
);

const PS_OPTIONS = svgBox(
  '0 0 20 20',
  `<rect x="6.5" y="4.5" width="7" height="12.5" rx="3.5" fill="${F}" stroke="${S}" stroke-width="1.45"/>` +
    `<path d="M7.5 1.8L8.4 3.2M10 1.2V2.9M12.5 1.8L11.6 3.2" stroke="${S}" stroke-width="1.25" stroke-linecap="square"/>`
);

function getGlyphSvg(kind: 'xbox' | 'playstation', glyph: GlyphId): string {
  if (kind === 'playstation') {
    switch (glyph) {
      case 'confirm':
        return PS_CROSS;
      case 'cancel':
        return PS_CIRCLE;
      case 'action-x':
        return PS_SQUARE;
      case 'action-y':
        return PS_TRIANGLE;
      case 'dpad-ud':
        return PS_DPAD_UD;
      case 'dpad-lr':
        return PS_DPAD_LR;
      case 'lb':
        return PS_L1;
      case 'rb':
        return PS_R1;
      case 'lb-rb':
        return `${PS_L1}${PS_R1}`;
      case 'lt-rt':
        return `${PS_L2}${PS_R2}`;
      case 'menu':
        return PS_OPTIONS;
    }
  }
  switch (glyph) {
    case 'confirm':
      return XBOX_A;
    case 'cancel':
      return XBOX_B;
    case 'action-x':
      return XBOX_X;
    case 'action-y':
      return XBOX_Y;
    case 'dpad-ud':
      return XBOX_DPAD_UD;
    case 'dpad-lr':
      return XBOX_DPAD_LR;
    case 'lb':
      return XBOX_LB;
    case 'rb':
      return XBOX_RB;
    case 'lb-rb':
      return `${XBOX_LB}${XBOX_RB}`;
    case 'lt-rt':
      return `${XBOX_LT}${XBOX_RT}`;
    case 'menu':
      return XBOX_MENU;
  }
}

export function renderInputPromptHtml(
  kind: ActiveInputKind,
  glyph: GlyphId,
  keyboardText: string,
  keyClass = 'sw-hint-key'
): string {
  if (kind === 'keyboard') {
    return `<span class="${keyClass}">${keyboardText}</span>`;
  }
  return `<span class="sw-glyph-wrap" aria-hidden="true">${getGlyphSvg(kind, glyph)}</span>`;
}
