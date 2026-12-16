// TEQUILA ships two launchers built from this source. VITE_TEQUILA_EDITION=lite
// at `pnpm run build` makes TEQUILA Lite: for laptops with integrated
// graphics, it starts on the TEQUILA Lite preset and says Lite.
export const LITE = import.meta.env?.VITE_TEQUILA_EDITION === 'lite'
export const EDITION_NAME = LITE ? 'TEQUILA Lite' : 'TEQUILA'
