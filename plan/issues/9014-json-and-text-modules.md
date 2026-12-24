---
id: 9014
title: "JSON and text modules on the Prepared path"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: json-modules
es_edition: ES2025
goal: correctness
related: [8894, 8844, 8990]
---

# JSON and text modules on the Prepared path

`import data from "./data.json" with { type: "json" }` (§16.2.1.7 synthetic modules) named nothing on main:
`identifier "data" is not in scope`. `import("./data.json", { with: { type: "json" } })` rejected, since every attribute
was a TypeError.

## Implementation Plan

- **A typed file is a JavaScript module of its own.** Whoever loads the files supplies it under a name that carries the
  type (`data.json?type=json.js`) with the source that makes its value. So linking, evaluation order, namespace objects
  and `import()` need no second kind of module, and the text of `a.js` is another module than `a.js`.
- **`src/shared/contracts/typed-module.ts`** (new): that name, and the source. It imports nothing, so the test262
  scripts load the same file as the compiler.
- **`src/shared/requested-module.ts`** (new): the type a specifier's attributes ask for. The one resolver
  (`resolveMultiFileModule`) takes the specifier's node instead of its text, so its three callers ask the same way.
- **`import()`:** `import-attributes.ts` answers the type the options ask for, and the load compares it beside the
  specifier. An attribute other than `type`, or a type no module has, is a TypeError when the call runs.
- **Census script:** it now hands the fixtures of `import()` to the compiler, as the CI worker does.
- **Refused by name:** an attribute no module has in an `import` statement; a file one source requests under two types,
  where one of the requests is a statement, since TypeScript binds names by one resolution of a specifier per source.
  `import()` calls bind no names and may ask for both.
- **Not in it:** `type: "bytes"` (needs immutable buffers), and a type check of `import()` for the `.json` files that
  `compileProject` reads: its loader supplies them under their own names, which `import … with` still finds.

### Acceptance

- The program answers as Node 25 does for JSON; the test262 files of `import-attributes` pass.
- No test262 file of the module directories is lost; programs without `import()` or attributes keep their bytes.
- Code quality: no second module record, one resolver, one spelling of a typed module's name.

## Result

- IR path, standalone, 2026-12-24, against main `eb211c5066`: 14 more positive files of `import-attributes` pass (all but
  `2nd-param-await-expr.js`, whose awaited options have a type the lane does not convert). The census skips negative
  files; `json-invalid.js` and `json-named-bindings.js` are refused, as every link error is on this path.
- **`globalThis.f = f` in a module:** TypeScript declares a symbol for the object of such a store, which read as a
  binding of the program's own, so every `globalThis` of the module was refused. It binds nothing now; 9 more files pass
  (`json-idempotency.js`, `export-expname-*`).
- Left open: a program of several modules that stores a new key in `globalThis` aborts by name at run time unless
  something else makes the realm hold the object's keys. It did so on main for `const g = globalThis; g.v = 1`.
- 805 proving programs keep their bytes.
- Tests: `tests/issue-9014-json-and-text-modules.test.ts`.

## Review

A reader with fresh context ran about 100 programs against Node 25 and main and said "fix first".

| Finding | Answer |
| --- | --- |
| `compileProject` no longer found a JSON file imported with its type | fixed: a request falls back to the file's own name; test on disk |
| `import()` of one file with and without a type in one source: both rejected | fixed: the type is picked per request; a statement beside it is refused by name where it would bind the wrong module |
| `1e999` became `null` | fixed |
| `import("././d.json", options)` rejected | fixed: the written specifier counts |
| Two negative test262 files met a second early error in the stand-in for a file that is no JSON | fixed: the stand-in parses and does not link |
| A byte order mark | fixed: dropped, as UTF-8 decoding does |
| 2,000 nested arrays overflow TypeScript's parser | left: it does so for the same literal in source |
| The fixture patterns disagree; one comparison helper twice; a positional boolean | fixed |
