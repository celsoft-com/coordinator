// A Feature's refusal: shown as it is, and code 2, as the hub's other refusals. Its own module, so the Runbook model
// (runbook.js) loads it without loading every Feature. Pure: loaded by Node and by the mod.

export const refusal = (why) => Object.assign(new Error(why), { refused: true, code: 2 });
