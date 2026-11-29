// The ink of a pressed stamp (DESIGN.md, "Stamps"): two SVG filters that print a stamp's lines, fills and words as a
// rubber stamp leaves them on paper rather than with a vector's exact edges. The edges wobble and fray, the ink is
// weaker over one side, where the press was lighter, and where it is weakest it did not take at all, in clusters of
// small gaps. The words take the same edges and strength without the gaps, so they stay readable.
//
// Everything is in units of the stamp's 128 box, so the pattern scales with the stamp and is the same at every size.
// The noise is seeded from the stamp's id, as its tilt is, so a stamp looks the same each time it is drawn.

/** A number from a stamp's id, the same every time (FNV-1a): its tilt and its ink's pattern come from it. */
export function hashOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The noise's red moved into alpha, where a mask's strength lives. */
const TO_ALPHA = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0";
/** A mask's alpha mapped to a * alpha + b. */
const alpha = (a: number, b: number) => `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 ${a} ${b}`;

// The press: noise over the whole stamp (about 0.35 to 0.65), the ink's strength from 74% where it is lowest to full.
const DENSITY = alpha(0.867, 0.437);
// The gaps: where the press, a middle noise and a fine one together fall under 0.33, sharply, so the gaps have edges.
const GAPS = alpha(26, -8.58);

/** Defines two filters, `id` for the ring and the emblem and `id-words` for the words. Seed: from the stamp's id. */
export function StampInk({ id, seed }: { id: string; seed: number }) {
  return (
    <>
      <filter id={id} x={-4} y={-4} width={136} height={136} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
        <Edges seed={seed} />
        <Press seed={seed} />
        <feTurbulence type="fractalNoise" baseFrequency={0.045} numOctaves={2} seed={seed + 3} />
        <feColorMatrix type="matrix" values={TO_ALPHA} result="cluster" />
        <feTurbulence type="fractalNoise" baseFrequency={0.35} numOctaves={2} seed={seed + 4} />
        <feColorMatrix type="matrix" values={TO_ALPHA} result="grain" />
        <feComposite in="press" in2="cluster" operator="arithmetic" k2={0.5} k3={0.3} result="low" />
        <feComposite in="low" in2="grain" operator="arithmetic" k2={1} k3={0.2} />
        <feColorMatrix type="matrix" values={GAPS} result="gaps" />
        <feColorMatrix in="press" type="matrix" values={DENSITY} result="density" />
        <feComposite in="gaps" in2="density" operator="in" result="mask" />
        <feComposite in="rough" in2="mask" operator="in" />
      </filter>
      <filter id={`${id}-words`} x={-4} y={-4} width={136} height={136} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
        <Edges seed={seed} />
        <Press seed={seed} />
        <feColorMatrix in="press" type="matrix" values={DENSITY} result="density" />
        <feComposite in="rough" in2="density" operator="in" />
      </filter>
    </>
  );
}

/** The edges moved a little: a slow wobble, then a fine fraying where the paper drank the ink. Result: "rough". */
function Edges({ seed }: { seed: number }) {
  return (
    <>
      <feTurbulence type="fractalNoise" baseFrequency={0.09} numOctaves={1} seed={seed} result="wobble" />
      <feDisplacementMap in="SourceGraphic" in2="wobble" scale={1} xChannelSelector="R" yChannelSelector="G" result="wobbled" />
      <feTurbulence type="fractalNoise" baseFrequency={0.9} numOctaves={1} seed={seed + 1} result="fray" />
      <feDisplacementMap in="wobbled" in2="fray" scale={0.6} xChannelSelector="R" yChannelSelector="G" result="rough" />
    </>
  );
}

/** How hard each part was pressed: a slow change across the stamp, in alpha. Result: "press". */
function Press({ seed }: { seed: number }) {
  return (
    <>
      <feTurbulence type="fractalNoise" baseFrequency={0.011} numOctaves={1} seed={seed + 2} />
      <feColorMatrix type="matrix" values={TO_ALPHA} result="press" />
    </>
  );
}
