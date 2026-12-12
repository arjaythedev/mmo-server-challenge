// Base surface travel is unconditional. Keep legacy progression checks
// separate from ownership; the first-catch quest still opens advanced systems.
// The fallback supports old UI fixtures/servers predating this separation.
export const progressionReady=m=>m?.quest===undefined?!!m?.boat:m.quest==='complete';
