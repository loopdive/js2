---
id: 8584
title: "Keys of physical resources come from their content; the closure root has a type of its own"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [8374, 8373, 3518]
assignee: "ttraenkler/session-i"
---

# Keys of physical resources come from their content

Step 1 of the production plan in #8374. A program is to be linked to a library that was compiled before. Both compiles have
to give one name (key) to the same type, function or global. Today they do not.

Measured on main 1fe6d49b9, 2026-12-22, Prepared standalone path. Four small programs, each under two file names, eight
compiles: of 684 keys only 2 are the same in all.

| Cause | Example |
|---|---|
| The key contains the name of the source file | `native-realm:"ir-source:v1:…:entry:one.js":lookup` |
| The key contains a counter | `…:wrapper:signature:1`, `…:capture:shape:0`, `…:metadata:realm:metadata:2` |

With the file name removed by a script, 192 of 351 keys are the same in ten compiles of five programs. The others are string
literals, units of the program itself, resources only one program needs, and the counters. The counters are the harmful part:
`wrapper:signature:0` is in every program and means another signature in each.

The root of all closure types has the same fault. It is the wrapper of the first signature a program happens to use, so its
meaning depends on the order of the source.

## Implementation Plan

One rule: **a key says what the resource is, not where it came from.** A ledger belongs to one program, so the file name
distinguishes nothing in it.

1. **No source in a key.** The issuers of the prefixes drop it: `native-source-closure-requirements.ts`,
   `native-object-access-requirements.ts`, `native-realm-requirements.ts`, `program-native-async-resources.ts`,
   `native-string-values.ts`, `native-number-format.ts`, `native-promises.ts`, `native-values.ts`, `native-vectors.ts`,
   `native-string-number.ts`. Fields and parameters that only served the key (`anchor`) go with it. Keys of the program's own
   units and bindings keep their identity: they are the program's.
2. **Closure wrappers by signature** (`resources/native-closures.ts`). The key is the lowered parameter and result types, the
   text the walk already uses to find an equal signature. It includes the brand (`boolean`, `symbol`, `bigint`), because a
   result is boxed by it and Wasm has one type for all of them.
3. **Built-in metadata by the built-in** (same file): the request's `key`, which already is the identity in the cache there.
4. **Capture structs by wrapper and lowered captures** (`resources/native-source-closures.ts`). Two logical shapes that lower
   to the same fields are one type and are reserved once.
5. **The root is a type of its own**, reserved before the first wrapper: the same three fields, no parent, key `closure-root`.
   Every wrapper is its child, the first one too.

Names of types keep their counter: they are for reading a dump and are not compared.

Not in this issue: a check that equal keys have equal content (digest). It has a user only when there is an image, step 5 of
#8374.

**Acceptance**

- A test compiles programs under different file names and with their functions in different order. Every key that two of them
  share describes the same resource, wrappers with their lifted signature and brand included; the same signature, built-in
  or capture struct has one key in all of them.
- The bodies of functions change only by type indices. Size and speed: no measurable change.
- The ordinary pipeline is byte-identical.
- Quality: no new module, no second cache; the walk's cache text is the key. Fields without a reader are removed.
