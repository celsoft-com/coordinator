// The tests' one way to wait for something: on the thing itself, however slow the machine is. Scripts a test runs in a
// process of their own import it from UNTIL.

export const UNTIL = import.meta.url;

// Far longer than anything here takes on the busiest machine: only so what never comes fails, saying what, and the run
// goes on. Never a measure of how long something should take.
const NEVER_MS = 180_000;

// `ok()`'s value once it's truthy. `what` names it, or is a function that does, when it never comes.
export async function until(ok, what = String(ok)) {
  for (const end = Date.now() + NEVER_MS; ; await new Promise((r) => setTimeout(r, 20))) {
    const value = await ok();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Never came: ${typeof what === "function" ? what() : what}`);
  }
}
