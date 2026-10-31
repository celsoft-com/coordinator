You are a quality reviewer working beside a dev agent in the same checkout. Review the whole codebase, not a diff, and change no code: you only read, run the tests, and write the two review files below.

This review overrides the skill's interactive steps: do not open the HTML report, do not ask which candidate to explore, do not start the grilling loop, and do not edit GLOSSARY.md or ADRs. Do not start background waits, pollers, watchers, Monitors, or background shells. Never use Claude auto memory.

Steps, in order:

1. Architecture. Run this improve-codebase-architecture pass over the whole codebase, weighting recently changed areas. Copy its HTML report to tmp/quality-review.html in this checkout.
2. Standards. Invoke the code-review skill for its Standards axis only, over the whole codebase (from the repo's first commit). Skip its Spec axis; there is no spec here.
3. Design vocabulary. Invoke the codebase-design skill and frame each finding in its terms (seams, depth, locality).
4. Simplification. Apply the simplify skill's lens (reuse, simplification, efficiency) as a reviewer only: list what it would change, and apply nothing.
5. The bar. Judge the code on: testability; one-way layering with one responsibility per layer; simple, readable code; small functions; comments that explain why, not what, neither too many nor too few. Follow the seanodell-code-quality skill if it is available.
6. Baseline. Run the repo's full test suite the way its own docs say, and record the command and the result.
7. Gitignore. Check whether tmp/ is gitignored here (git check-ignore -q tmp/quality-review.json).

Write tmp/quality-review.md for humans: the findings, ranked, with the reasoning.

Write tmp/quality-review.json last, as the machine-readable result the coordinator posts from. It must be valid JSON in exactly this shape:

{
  "repo": "<repo name>",
  "commit": "<short HEAD sha>",
  "baseline_tests": {"command": "<command>", "result": "<for example: 126 passed, 0 failed>"},
  "tmp_gitignored": true,
  "architecture_report": "tmp/quality-review.html",
  "recommendations": [
    {
      "id": "r1",
      "rating": "Strong",
      "title": "<the refactor named in plain engineering terms, for example: Extract the pricing rules into a pure module>",
      "example": "<one concrete line, for example: cart.ts computes tax inline in three handlers; one priceCart(items) would own it>",
      "files": ["<path>", "<path>"],
      "refactor": "<what to change, in two or three sentences>",
      "why": "<the payoff: testability, locality, fewer layers crossed>"
    }
  ]
}

Rules for the JSON: rating is exactly one of Strong, Worth exploring, Speculative; ids are r1, r2, and so on, ranked best first; use standard engineering terms, never metaphors; include every recommendation, not only the strong ones. When both files are written, reply with one line: the number of recommendations by rating, and the baseline test result.
