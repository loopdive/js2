---
id: 9081
title: "Prepared path: Unicode properties beyond the General_Category in a RegExp made at run time"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: regexp
goal: npm-library-support
sprint: current
parent: 7369
related: [6677, 7699, 8847]
---

# `new RegExp(literal.source + …)` may name `\p{Alpha}` or `\p{Script=Greek}`

## Problem

The run-time pattern compiler answers `\p{…}` from one table, the General_Category partition. Every other property
(`Alphabetic`, scripts, `Emoji`, `ID_Start`) stops the program with "RegExp pattern outside the run-time compiler"
(main 2d6da74dda, 2026-12-24). The npm package camelcase does that in its initializer:
`new RegExp(SEPARATORS.source + IDENTIFIER.source, "gu")` with `IDENTIFIER = /([\p{Alpha}\p{N}_]|$)/u`.

Linking every property is out of the question: `Alphabetic` alone has 1,522 bounds. But a pattern put together at run
time gets a property's name from a text the program holds, nearly always whole.

## Implementation Plan

- `src/shared/contracts/regexp-unicode-ranges.ts`: `spelledUnicodeProperties(texts, known)` finds the `\p{…}` in the
  program's strings and RegExp sources and enumerates the members with the host, as a literal's class already does.
- `src/runtime/wasmgc/values/regexp-pattern-compiler/named-properties.ts` (new): where the partition does not know the
  name, compare it with the linked ones and append that one's members; otherwise the refusal of today.
- `unicode.ts`: the comparison of pattern units with a word and the constant array move to `env.ts`, where both files
  read them.
- The native string table already holds every string and RegExp source of the program, so nothing new is collected.

Acceptance: Node's answers for each kind of property, its complement and its use in a class; a program that spells no
such property keeps its bytes. Quality: the names the partition knows stand in one place, one function compares names.

## Result

- camelcase: 3 of 3 sample calls are Node's (none before).
- `tests/issue-9081-regexp-named-properties.test.ts`: camelcase's patterns, and seven properties at every tenth bound of
  their tables, plain, negated and inside a negated class.
- `scripts/prepared-byte-identity.mts`: all 805 outcomes are those of main (3aa693d774, 2026-12-24).

- Cost: a spelled property adds its table wherever the program links the run-time compiler, also when only a literal
  uses it: 5.7 kB for `Alpha` (111,077 to 116,794 bytes in the review's program). Aliases share one table. The compiler
  enumerates each new name once per process, about 0.1 s.

## Left out

- A name the program itself puts together (`"\\p{" + name + "}"`) and a property of strings (`\p{RGI_Emoji}`, flag `v`)
  are still refused by name.
- Under `iu` every property is refused, as before: the members would need their case closure.
