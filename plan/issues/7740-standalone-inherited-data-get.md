---
id: 7740
title: "Read a live inherited data property after proving its receiver has no own entry"
status: done
sprint: current
created: 2026-12-03
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
related: [7725]
---

# Read a live inherited data property after proving its receiver has no own entry

Extend the verified own-data read from #7725. The value-only source Get emits the same descriptor algorithm as the kernel. A read may return an immediate parent's current data value after an empty home slot proves there is no own entry. An occupied home slot can also prove absence when its cached content hash differs and the following slot is empty. Collisions, accessors, virtual String properties, and identity-only prototype gaps use the ordinary lookup with the original receiver.

## Controlled Acorn measurements

The full comparison used the corrected #7821 compiler `8efbae7f9b28` plus the published #7822 patch `25e6838a44b4` on both sides. The pinned Acorn 8.16.0 input has SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f` and the generated driver `2d627d62409ca2a8d5dd6ea3d10b4826c42503e601870458d0ac4a5bf86d0d11`. The signed control commit was `49b26766749b` and the signed candidate was `3ac40297f47a`. Each passed all 23 pinned Acorn AST comparisons before and after O4. Both raw builds had zero abort bodies and all four modules had zero imports. On #7822 in isolation, the earlier `TokenType` module-storage refusal precedes code emission.

| Warm self-parse | Control, ms | Candidate, ms | Paired change (95% block bootstrap) |
| --- | ---: | ---: | ---: |
| Forward | 249.84 | 237.03 | −5.23% [−5.99%, −4.58%] |
| Reverse | 260.68 | 254.00 | −3.68% [−5.12%, −0.47%] |

Node 25.9.0 ran both orders under one benchmark lock. Each order used fresh processes, 16 warmups and 24 interleaved two-parse blocks per compiler. Median process CPU changed from 258.06 to 247.54 ms forward and from 272.12 to 261.54 ms reverse. The reverse process-CPU interval includes zero.

Three instrumented self-parses per raw module recorded identical counts. The candidate eliminated all 6,632,181 calls from source Get to the status-returning kernel Get. General lookups fell from 2,093,216 to 1,222,665 and ordinary own searches from 5,910,278 to 4,169,176. The initializer body was unchanged in this comparison.

The raw module grew from 7,082,747 to 7,083,462 bytes. O4 grew from 6,535,255 to 6,535,887 bytes. The control O4 SHA-256 was `ac5992a26041c0f0339b9d18698ab092d2c125c4ae4abbd2ec537696bcb58650`. The candidate O4 SHA-256 was `96850025d9ac37894309e2b668313614b1d28664c12a394ed3a3722588712ff7`.

## Regression tests

`tests/issue-7725-hinted-own-data-get.test.ts` and `tests/issue-7354-o-objects.test.ts`.
