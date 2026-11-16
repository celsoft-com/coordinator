// This repo's Before landing script, run in the landing slot's worktree once it's on top of origin's default branch:
// the mod's version raised past origin's, so a rebase never leaves two mods under one number.
import { raise } from "./mod-version.mjs";

const version = await raise(process.cwd());
console.log(version === null ? "the coordinator mod is origin's" : `the coordinator mod lands as version ${version}`);
