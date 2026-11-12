// A refusal: what a caller asked for can't be done as asked, with a code coord exits with. Shared by everything
// that runs on hubs. Run by Node, never loaded by the mod.

export class Refusal extends Error {
  constructor(message, code = 5) {
    super(message);
    this.code = code;
  }
}
