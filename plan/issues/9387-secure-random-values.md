---
id: 9387
title: "crypto.getRandomValues and crypto.randomUUID on the IR path, from the host's secure generator"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: runtime, security
goal: npm-library-support
sprint: current
depends_on: [9351, 9287]
related: [4569, 8918, 9346]
---

# #9387 — random values of `crypto`

## Problem

25 of the 75 tests that uuid ships fail on the IR path with `crypto is not defined`. #9351 gives programs a global
`crypto` with `subtle`, but no random values, because no service of the host answered them.

## Implementation Plan

One question to the host, `HOST_RANDOM` (`src/shared/contracts/host-random.ts`): `() -> f64`, 32 random bits. It takes the
way of the clocks (#9195, #8920), so there is no new mechanism:

- `src/ir/realm/compiler-calls.ts` lowers the library's call; `native-random.ts` has the body of a program that no host
  answers: NaN, which the library reports as an error, like any other answer that is no 32 bits. There is no fallback to
  `Math.random` (#4569).
- `runtime/platform/embedder/host-services.ts`: the import `env.__random_bits`; `src/runtime/random-host.ts` answers it
  from `crypto.getRandomValues` of the JavaScript host, and fails while the imports are built where there is none.
- `runtime/platform/wasi/host-random.ts`: `random_get`; an error of the host traps.
- `src/stdlib/web/crypto.ts`: `getRandomValues` and `randomUUID` in JavaScript.

Quality: `src/index.ts` names the import intents without fields in one row; the capability registry builds the providers of
one number function by one helper. The runner of the web classes' tests is shared.

Acceptance criteria: UUIDs of version 4, errors as in Node, the array is filled in place, both hosts
(`tests/issue-9387-secure-random.test.ts`); a program without `crypto` imports nothing.

## Limits

- `crypto` is one part of the library, so a program that only wants a UUID also gets the digests, and imports the random
  bits also when it only uses `subtle`.
- `node:crypto` is not covered here.
