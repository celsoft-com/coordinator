// How long the mod's work at load takes, in Herdr's log: each step named once per load of the mod's code, with how
// long it took and when it ended after the module loaded, so a slow start shows where it went.

const LOADED = Date.now();
const told = new Set();

export async function timed(name, work) {
  const start = Date.now();
  try {
    return await work();
  } finally {
    if (!told.has(name)) {
      told.add(name);
      console.log(`coordinator load: ${name} took ${Date.now() - start}ms, done ${Date.now() - LOADED}ms after load`);
    }
  }
}
