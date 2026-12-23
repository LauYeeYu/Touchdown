// SPDX-License-Identifier: ISC AND Apache-2.0
// The small drawings inside a stamp (DESIGN.md, "Stamps"), in a 24-unit box at Lucide's stroke: Lucide
// icons (ISC licence) where one says it, globes, routes and a moon drawn in the same stroke, and Seattle's skyline,
// filled. The other scenes and side views are in stampScenes.ts. Paths are static.

import type { StampGlyph } from "@touchdown/core/view";
import { STAMP_SCENES } from "./stampScenes.ts";

const globe = '<circle cx="12" cy="12" r="9"/>';
const faint = (inner: string) => `<g opacity=".45">${inner}</g>`;

export const STAMP_GLYPHS: Record<StampGlyph, string> = {
  ...STAMP_SCENES,
  equator: `${globe}${faint('<ellipse cx="12" cy="12" rx="4.5" ry="9"/>')}<path d="M3 12h18" stroke-width="2.4"/>`,
  dateLine: `${globe}${faint('<ellipse cx="12" cy="12" rx="9" ry="3.2"/>')}<path d="M12 3v18" stroke-dasharray="1.6 1.8"/><path d="M4.6 15.6C8 10.2 14.6 8.6 19.6 10.6" stroke-width="2.2"/>`,
  arctic: `${globe}${faint('<ellipse cx="12" cy="12" rx="9" ry="3.2"/><ellipse cx="12" cy="12" rx="4.5" ry="9"/>')}<path d="M6.3 5.2C8 6.1 16 6.1 17.7 5.2" stroke-width="2.2"/>`,
  yesterday: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  longHaul: '<circle cx="3.5" cy="17.5" r="1.5"/><circle cx="20.5" cy="17.5" r="1.5"/><path d="M4.5 16.2C7 6.5 17 6.5 19.5 16.2"/>',
  hop: '<circle cx="8" cy="16.5" r="1.5"/><circle cx="16" cy="16.5" r="1.5"/><path d="M8.9 15.2c1.2-3.6 5-3.6 6.2 0"/>',
  mountain: '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/><path d="M4.14 15.08c2.62-1.57 5.24-1.43 7.86.42 2.74 1.94 5.49 2 8.23.19"/>',
  continents:
    '<path d="M21.54 15H17a2 2 0 0 0-2 2v4.54"/><path d="M7 3.34V5a3 3 0 0 0 3 3 2 2 0 0 1 2 2c0 1.1.9 2 2 2a2 2 0 0 0 2-2c0-1.1.9-2 2-2h3.17"/><path d="M11 21.95V18a2 2 0 0 0-2-2 2 2 0 0 1-2-2v-1a2 2 0 0 0-2-2H2.05"/><circle cx="12" cy="12" r="10"/>',
  snow: '<path d="M2 12h20"/><path d="M12 2v20"/><path d="m20 16-4-4 4-4"/><path d="m4 8 4 4-4 4"/><path d="m16 4-4 4-4-4"/><path d="m8 20 4-4 4 4"/>',
  world: `<circle cx="12" cy="12" r="6.5"/>${faint('<ellipse cx="12" cy="12" rx="6.5" ry="2.3"/>')}<ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(-22 12 12)" stroke-width="2"/>`,
  moon: '<circle cx="12" cy="12" r="9"/><circle cx="9" cy="9" r="1.7"/><circle cx="14.6" cy="14.4" r="2.3"/><circle cx="14.6" cy="7.6" r=".9"/><circle cx="8" cy="15" r=".9"/>',
  moonBack: '<circle cx="15" cy="9" r="6.5"/><circle cx="13" cy="7.5" r="1.3"/><circle cx="17" cy="11" r="1.6"/><path d="M3 20h9"/><path d="m6 17-3 3 3 3"/>',
  redEye: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/><path d="M19 3v4"/><path d="M21 5h-4"/>',
  newYear:
    '<path d="M5.8 11.3 2 22l10.7-3.79"/><path d="M4 3h.01"/><path d="M22 8h.01"/><path d="M15 2h.01"/><path d="M22 20h.01"/><path d="m22 2-2.24.75a2.9 2.9 0 0 0-1.96 3.12c.1.86-.57 1.63-1.45 1.63h-.38c-.86 0-1.6.6-1.76 1.44L14 10"/><path d="m22 13-.82-.33c-.86-.34-1.82.2-1.98 1.11-.11.7-.72 1.22-1.43 1.22H17"/><path d="m11 2 .33.82c.34.86-.2 1.82-1.11 1.98C9.52 4.9 9 5.52 9 6.23V7"/><path d="M11 13c1.93 1.93 2.83 4.17 2 5-.83.83-3.07-.07-5-2-1.93-1.93-2.83-4.17-2-5 .83-.83 3.07.07 5 2Z"/>',
  diverted: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
  // An aircraft at the end of its track, out and round in a lighter tone, heading back down to where it left: Lucide's plane, filled.
  squareOne: '<path d="M20 21.5V8.8a5.6 5.6 0 0 0-11.2 0v.4" opacity=".6"/><path transform="translate(8.8 14.6) rotate(135) scale(.74) translate(-12 -12)" fill="currentColor" stroke-width="1.35" d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  hourglass: '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>',
  seat: '<path d="M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3"/><path d="M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M5 18v2"/><path d="M19 18v2"/>',
  fresh:
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
  factory: '<path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M17 18h1"/><path d="M12 18h1"/><path d="M7 18h1"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
  palette:
    '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  bug: '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  languages: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  // Seattle from Kerry Park, filled and a little wider than the box. The Space Needle is drawn 15% wider than true so
  // its lines hold at a stamp's size: the flagpole, the lantern on its rounded dome, the roof's cone, the glass band,
  // the halo, the restaurant and its underside, the elevator core straight down the middle, the legs flaring out under
  // the house, in to the core a third of the way down and out to the ground, and the ring a hundred feet up. Then the
  // towers downtown with two more behind them in a lighter tone, and Mount Rainier beyond, its outline measured from a
  // photograph from the park and kept at the photo's proportions: the broad summit a third of the way along, the left
  // side rising at about 30°, the right falling at about 29° to a small shoulder and running out at 15° and less. It is
  // all snow, in a light tone, with a thin line along the ridge.
  seattle:
    '<g fill="currentColor" stroke="none"><path opacity=".22" d="M10.6 20.5V17.4C10.9 17.28 12.01 16.88 12.4 16.69C12.78 16.51 12.73 16.39 12.91 16.29C13.09 16.19 13.29 16.17 13.48 16.09C13.67 16.01 13.86 15.92 14.05 15.81C14.24 15.7 14.43 15.53 14.62 15.41C14.81 15.29 15.02 15.21 15.19 15.1C15.35 14.99 15.47 14.84 15.61 14.76C15.75 14.68 15.93 14.67 16.04 14.64C16.15 14.61 16.18 14.59 16.27 14.59C16.36 14.59 16.46 14.62 16.61 14.64C16.76 14.66 16.99 14.7 17.18 14.73C17.37 14.76 17.6 14.78 17.75 14.84C17.9 14.9 17.98 15.02 18.09 15.1C18.2 15.18 18.32 15.27 18.43 15.35C18.54 15.43 18.65 15.53 18.77 15.61C18.89 15.69 19.05 15.75 19.17 15.81C19.29 15.87 19.4 15.88 19.51 15.95C19.61 16.02 19.7 16.18 19.8 16.24C19.91 16.3 20.01 16.26 20.14 16.32C20.27 16.38 20.42 16.5 20.59 16.58C20.76 16.66 20.97 16.71 21.16 16.78C21.35 16.85 21.54 16.93 21.73 16.98C21.92 17.03 22.11 17.06 22.3 17.09C22.49 17.12 22.68 17.13 22.87 17.17C23.06 17.21 23.25 17.28 23.44 17.34C23.63 17.4 23.82 17.48 24.01 17.52C24.2 17.56 24.31 17.55 24.58 17.6C24.84 17.65 25.43 17.77 25.6 17.8V20.5Z"/><path fill="none" stroke="currentColor" stroke-width=".22" opacity=".45" d="M10.6 17.4C10.9 17.28 12.01 16.88 12.4 16.69C12.78 16.51 12.73 16.39 12.91 16.29C13.09 16.19 13.29 16.17 13.48 16.09C13.67 16.01 13.86 15.92 14.05 15.81C14.24 15.7 14.43 15.53 14.62 15.41C14.81 15.29 15.02 15.21 15.19 15.1C15.35 14.99 15.47 14.84 15.61 14.76C15.75 14.68 15.93 14.67 16.04 14.64C16.15 14.61 16.18 14.59 16.27 14.59C16.36 14.59 16.46 14.62 16.61 14.64C16.76 14.66 16.99 14.7 17.18 14.73C17.37 14.76 17.6 14.78 17.75 14.84C17.9 14.9 17.98 15.02 18.09 15.1C18.2 15.18 18.32 15.27 18.43 15.35C18.54 15.43 18.65 15.53 18.77 15.61C18.89 15.69 19.05 15.75 19.17 15.81C19.29 15.87 19.4 15.88 19.51 15.95C19.61 16.02 19.7 16.18 19.8 16.24C19.91 16.3 20.01 16.26 20.14 16.32C20.27 16.38 20.42 16.5 20.59 16.58C20.76 16.66 20.97 16.71 21.16 16.78C21.35 16.85 21.54 16.93 21.73 16.98C21.92 17.03 22.11 17.06 22.3 17.09C22.49 17.12 22.68 17.13 22.87 17.17C23.06 17.21 23.25 17.28 23.44 17.34C23.63 17.4 23.82 17.48 24.01 17.52C24.2 17.56 24.31 17.55 24.58 17.6C24.84 17.65 25.43 17.77 25.6 17.8"/><path opacity=".42" d="M3.8 20.5V10.4H5V20.5ZM9.4 20.5V7.2H10.8V20.5Z"/><path d="M1 -1.8L1.4 -1.8L1.4 0.95L1.8 0.95L1.8 1.25C2.05 1.25 2.28 1.36 2.28 1.62L2.32 1.66C2.8 1.78 3.35 2.05 3.7 2.32L3.82 2.66L4.4 2.76L4.4 2.9L3.6 3.02L3.56 3.36L3.7 3.42C3.3 3.62 2.9 3.78 2.62 3.88L-0.22 3.88C-0.5 3.78 -0.9 3.62 -1.3 3.42L-1.16 3.36L-1.2 3.02L-2 2.9L-2 2.76L-1.42 2.66L-1.3 2.32C-0.95 2.05 -0.4 1.78 0.08 1.66L0.12 1.62C0.12 1.36 0.35 1.25 0.6 1.25L0.6 0.95L1 0.95L1 -1.8ZM0.95 3.8L1.45 3.8L1.45 20.5L0.95 20.5ZM-0.14 3.8H0.38C0.7 5.2 0.9 7.2 0.95 8.4V11.2C0.8 13.5 0.2 17.5 -0.22 20.5H-0.82C-0.3 16.6 0.6 11 0.66 9.6C0.66 7.6 0.42 5.4 -0.14 3.8ZM2.02 3.8H2.54C1.98 5.4 1.74 7.6 1.74 9.6C1.8 11 2.7 16.6 3.22 20.5H2.62C2.2 17.5 1.6 13.5 1.45 11.2V8.4C1.5 7.2 1.7 5.2 2.02 3.8ZM-1 16.5L3.4 16.5L3.4 16.75L3.05 17.1L-0.65 17.1L-1 16.75ZM5 20.5V6H5.6V4.6H6.4V3.6H7.3V7.4H7.7L8.3 5.8 8.9 7.4V9.6H10V20.5ZM10.6 20.5V11.6H11.2V10.4H11.7V11.6H12V18.2H13.8V18.6H15.4V19.2H17.6V18.4H19.8V19.4H22.8V18.4H24.4V16.6H25.6V20.5Z"/></g>',
};
