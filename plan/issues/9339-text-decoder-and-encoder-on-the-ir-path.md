---
id: 9339
title: "TextDecoder and TextEncoder on the IR path"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: feature
area: runtime
goal: ir-full-coverage
related: [8915, 9157, 9287]
---

# #9339: TextDecoder and TextEncoder on the IR path

## Problem

The IR path has no `TextDecoder` and no `TextEncoder` (2026-12-25, head of PR 9162), so a command that reads bytes cannot
make a text of them. `examples/cloudflare-worker` needs `--no-ir` for that reason alone.

## Implementation Plan

Two libraries in JavaScript, joined like the timers: a program gets one only when it names the global.

- `src/stdlib/encoding/utf8.ts`: UTF-8 in both directions, moved out of `src/stdlib/system/text-coding.ts` (#9287), which
  imports it now. `Utf8Decoder` gets `isFatal`.
- `src/stdlib/encoding/decoder.ts` and `encoder.ts`: the two classes.
- `src/compiler/timer-library.ts` becomes `global-libraries.ts`, the one list of globals that every host has.
- `examples/cloudflare-worker` compiles on the IR path. Its `worker.js` answers the four further WASI calls that the
  `node:fs` library may make.

Acceptance: the same programs print the same under node and under WASI (`tests/issue-9339-text-encoding.test.ts`), and
`tests/issue-8915-worker-example.test.ts` passes with `ir: true`. Quality: one UTF-8 coder for both users.

## Result

A WASI command that decodes takes 388 KB, one that only encodes 166 KB.

## Limits

- `TextDecoder` knows UTF-8, UTF-16LE and windows-1252. Any other label throws a `RangeError`.
- `TextDecoderStream` and `TextEncoderStream` are missing.
