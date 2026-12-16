---
id: 7738
title: "Prepared path: bind a native string.char_at provider instead of the one-unit substring"
status: backlog
created: 2026-12-03
updated: 2026-12-03
priority: low
feasibility: medium
reasoning_effort: medium
horizon: m
goal: ir-full-coverage
parent: 7684
related: [7693]
---

# A Prepared `string.char_at` provider

## Problem

#7693 reads a string's own index key and `charAt` as a one-unit substring (`unitEnd` with
`js.object.string-substring`), because the Prepared native string value plan refuses every `string.*` instruction
but `string.const`, `string.eq`, `string.len` and `string.concat` at preparation ("has no native string output
resource join", `selectUse` in `native-string-output-requirements.ts`). The IR's own `string.char_at` instruction is
therefore unusable on the Prepared path.

## Scope

Join `string.char_at` in the Prepared native string output plan (a provider body shared with legacy codegen, as the
substring and lastIndexOf bodies are), then let `string-own-properties.ts` and the `charAt` row of
`string-method-algorithms.ts` use it. Not in #7693's lane: it changes the native-string output plan.

## Implementation Plan

To be written before code: measure the yield (Prepared bytes and run time of acorn's `input[pos]` / `charAt` reads)
on current main first.
