---
id: 9780
title: "Write the .wat file only on request"
status: done
created: 2026-12-26
completed: 2026-12-26
priority: medium
reasoning_effort: low
feasibility: easy
task_type: feature
area: cli
goal: npm-library-support
related: [693, 9263, 1950]
---

# Write the .wat file only on request

Every build of the command line wrote `<name>.wat` beside the module. Few users
read it, and for a large program it is slow to make and many times the size of
the module. `--no-wat` left out only the file: the compiler still made the text.
The project lead decided on 2026-12-26 that the file is written on request only,
for 0.73.0.

## Implementation Plan

All in `src/cli.ts`:

- `--emit-wat` writes the file. `--no-wat` stays, as its opposite; the last one
  on the command line counts. `--wat` still prints the text and writes no files.
- The command passes `emitWat` to the compiler, so no text is made that nobody
  asked for. The option exists since #693. The default of `compile()` stays.
- A build on the compiled console library (#9263) has no text. With `--emit-wat`
  the build does not use the library, as with `--wat`, so the branch for a
  missing text goes.
- `--wat` and `--explain` into a pipe were cut after 64 KB, because
  `process.exit` drops what the pipe has not taken yet. Both wait for it now,
  through one helper.

Acceptance: the module has the same bytes with and without `--emit-wat`; no
second place decides whether the text is made.

## Result

Acorn 8 with `compile()` and `optimize: false`, 2026-12-26, base 0233303a0, one
run per order on a 4-core container: 61.8 s and 56.2 s without the text, 80.8 s
and 61.2 s with it. The first pair ran beside a typecheck, so only the direction
counts. The text has 16.6 million characters, the module 1.9 MB.

`tests/issue-9780-emit-wat-flag.test.ts` holds the four forms of the command.
`tests/issue-1043.test.ts` reads the file and asks for it now.

## Left open

On this base a program on the compiled console library fails validation
(`__realm_builtin:proxy-regexp-flags`), so such builds fall back to the slow way
and eight tests of `tests/issue-9263-compiled-console.test.ts` fail without this
change too. A pull request that changes that file must make it pass, so it is
unchanged here. Whoever repairs the library removes three expectations from its
test "serves the command line's development builds": the earlier `program.wat`,
"no text form", and that the earlier file is gone.
