// A line diff of two texts, as a diff view draws it: each line `same`, `removed` (only in the old) or `added` (only in
// the new), with its line number in the old (`old`) and in the new (`new`), and the removed lines of a change before
// the added ones. A longest common subsequence of the lines, after the lines both start and end with are set aside.

const splitLines = (s) => {
  const lines = s.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

export function lineDiff(before, after) {
  const a = splitLines(before ?? "");
  const b = splitLines(after ?? "");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const n = a.length - start - end;
  const m = b.length - start - end;
  // lcs[i * (m + 1) + j]: the longest common subsequence of a's middle from i and b's from j.
  const lcs = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * (m + 1) + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(lcs[(i + 1) * (m + 1) + j], lcs[i * (m + 1) + j + 1]);
    }
  }
  const out = [];
  let o = 0;
  let w = 0;
  const same = (text) => out.push({ kind: "same", text, old: ++o, new: ++w });
  const removed = (text) => out.push({ kind: "removed", text, old: ++o, new: null });
  const added = (text) => out.push({ kind: "added", text, old: null, new: ++w });
  a.slice(0, start).forEach(same);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      same(a[start + i]);
      i++;
      j++;
    } else if (j >= m || (i < n && lcs[(i + 1) * (m + 1) + j] >= lcs[i * (m + 1) + j + 1])) {
      removed(a[start + i]);
      i++;
    } else {
      added(b[start + j]);
      j++;
    }
  }
  a.slice(a.length - end).forEach(same);
  return out;
}
