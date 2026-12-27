---
id: 10075
title: "Python code in TypeScript: no code for JavaScript objects because of an exception"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: python
goal: ir-full-coverage
depends_on: [10063]
import-cycles-allow:
  - frontend->ir: 62 # 2026-12-27 (#10075): +1 on main's 59, for `imported/unreached.ts`, which walks the IR that `join.ts` makes; 2 more for other changes in the same queue group. Nothing in src/ir imports a frontend.
---

# Small modules from imported Python

The module that the page `/demos/python-import/` measures (`readings.py` with its `measure`) had 39,334 bytes
(21,008 with gzip) on standalone at main f044b0e13, 2026-12-27. The Python code itself is about 2,000 of them. The rest
came from one function of the facade: `$raise` made a JavaScript `Error`, and that brought the prototypes, property
tables and the conversion of any value to a text.

## Implementation Plan

- `js.object.create-raised-error(name, message)` is a new realm contract beside `create-type-error` and
  `create-range-error`, and works as these do. Where the realm holds the Error family, because program code catches a
  value or uses an error, it answers an ordinary `Error` with its own `name`. Elsewhere it answers the runtime's record
  of a name and a message (`native-raised-error-row.ts`). The names of the three contracts are in `src/shared/contracts/realm-error-contracts.ts`,
  below the frontend and the backend.
- `imported/join.ts` gives `$raise` and `$fail` bodies that use the two contracts, and takes out what only the replaced
  bodies needed (`imported/unreached.ts`): the realm's requirements count every function of the program, also those
  that nothing calls.
- `native-exception-kind.ts`: the reader of thrown values looks into objects only where the program can throw one.
- `x % 1` is `x - trunc(x)` with the sign of `x` (`remainder-fast-path.ts`), where the general remainder loops. The
  facade tests with it whether a number is an integer.

Acceptance criteria:

- [x] JavaScript gets the same errors as before: name, message, class.
- [x] TypeScript that catches one sees the same object as before.
- [x] The measured module is smaller than Waspy's (9,384 bytes, 3,419 with gzip) and as fast as before.
- [x] Quality: no second kind of error, and no change for a program without Python, unless it only throws the runtime's
      own errors.

## Result

Bytes of the measured module, 2026-12-27, `optimize: 3`:

| | before | after |
| --- | ---: | ---: |
| standalone | 39,334 (gzip 21,008) | 2,763 (gzip 1,416) |
| linear | 53,741 (gzip 26,042) | 16,147 (gzip 6,560) |

Medians of 25 processes each, Node 22, one machine, 2026-12-27: from the bytes to the first result 0.89 ms (Waspy 0.90,
before 1.42), one round when warm 7.8 µs (Waspy 10.1, before 8.2).
