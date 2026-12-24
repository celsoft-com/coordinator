// The plan format: what a plan.json holds, each part by what it says, so the page (skills/default/skills/plan's
// index.html) draws it and knows its parts. A document put before the user for approval is in it, checked by the hub as
// it's published (hub/docs.js); every other document is any page. Pure.

const isText = (v) => typeof v === "string" && v.trim() !== "";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nothing = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

// Each kind of value: what's wrong with `v` at `at`, as a list. `files`: the paths in the plan's folder.
const word = (v, at) => (isText(v) ? [] : [`${at} must be a text`]);
const texts = (v, at) => (Array.isArray(v) && v.every(isText) ? [] : [`${at} must be a list of texts`]);
const prose = (v, at) => (isText(v) || (Array.isArray(v) && v.every(isText)) ? [] : [`${at} must be a text, or a list of texts, a paragraph each`]);
const oneOf = (...all) => (v, at) => (all.includes(v) ? [] : [`${at} must be ${all.join(" or ")}`]);
const file = (v, at, files) => (!isText(v) ? [`${at} must be a file's path`] : files.includes(v.replace(/^\.\//, "")) ? [] : [`${at} names ${v}, which isn't in the folder`]);
const listOf = (what, fields) => (v, at, files) => (Array.isArray(v) ? v.flatMap((x, i) => record(x, `${at}[${i}]`, files, what, fields)) : [`${at} must be a list, each ${what}`]);

// A record: its fields all known, those required there, each of its kind.
function record(v, at, files, what, { need, may = {}, also }) {
  if (!isObject(v)) return [`${at} must be an object, ${what}`];
  const fields = { ...need, ...may };
  const path = (k) => (at ? `${at}.${k}` : k);
  return [
    ...Object.keys(v).filter((k) => !(k in fields)).map((k) => `${path(k)} isn't part of ${what}: ${Object.keys(fields).join(", ")}`),
    ...Object.keys(need).filter((k) => nothing(v[k])).map((k) => `${path(k)} is missing`),
    ...Object.entries(fields).filter(([k]) => !nothing(v[k])).flatMap(([k, check]) => check(v[k], path(k), files)),
    ...(also?.(v, at) ?? []),
  ];
}

const labelOf = (o) => (isObject(o) ? o.label : o);
const options = (v, at, files) => (!Array.isArray(v) || v.length < 2 ? [`${at} must be two or more, each a text or { label, src }`] : v.flatMap((o, i) => (isText(o) ? [] : record(o, `${at}[${i}]`, files, "a drawn option", { need: { label: word, src: file } }))));
const CHOICES = listOf("a choice", {
  need: { question: word, options, pick: word },
  may: { why: word },
  also: (c, at) => (isText(c.pick) && Array.isArray(c.options) && !c.options.some((o) => labelOf(o) === c.pick) ? [`${at}.pick must be one of its options`] : []),
});
const MOCKUPS = listOf("a mockup", { need: { label: word, src: file }, may: { width: oneOf("phone", "desktop"), text: word } });
const TABLE = listOf("a table's row", { need: { name: word, text: word }, may: { label: word } });
const HOLDS = { text: prose, list: texts, table: TABLE, mockups: MOCKUPS };
const MORE = listOf("a further section", {
  need: { title: word },
  may: HOLDS,
  also: (m, at) => (Object.keys(HOLDS).every((k) => nothing(m[k])) ? [`${at} holds nothing: give it ${Object.keys(HOLDS).join(", ")}`] : []),
});
// The four parts, needed whole unless the plan is only its choices; pros and cons are one part. How it works today is one
// short text, so it takes one comment.
const PARTS = { problem: prose, today: word, solution: prose, pros: texts, cons: texts };

// What's wrong with a plan (its plan.json parsed), each thing in a few words naming its field; empty when it's in the
// format.
export function planProblems(plan, files = []) {
  if (!isObject(plan)) return ["plan.json must be an object"];
  const onlyChoices = !nothing(plan.choices) && [...Object.keys(PARTS), "mockups"].every((k) => nothing(plan[k]));
  return record(plan, "", files, "a plan", onlyChoices ? { need: { title: word, choices: CHOICES }, may: { ...PARTS, mockups: MOCKUPS, more: MORE } } : { need: { title: word, ...PARTS }, may: { choices: CHOICES, mockups: MOCKUPS, more: MORE } });
}

// Why a document can't be put before the user for approval, and what to do.
export const notAPlan = (name, problems) =>
  `${name} is for the user's approval, so it must be in the plan format: a folder with a plan.json, which Coordinator draws on its own page (the plan skill says how). What's wrong: ${problems.join("; ")}.
If the format has no place for what your plan needs, ask for one, never make a page of your own: \`draft\` and \`open\` an issue saying what it lacks, tell the user, and publish what fits meanwhile.
A document that isn't a plan can be any page: publish it from a task of its own (\`step\` with change { add }), and to have the user decide on it, name it in a Wait for them (kind wait, with { for: "user", document }).`;
