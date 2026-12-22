---
id: 8437
title: "Prepared IR path: JSON and text modules (import attributes)"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
task_type: architecture
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [7354]
---

# #8437 — `import value from "./x.json" with { type: "json" }`

## Problem

16 files of ES2025 import a JSON or text module, or give an import an empty `with {}`. Each is a compile error of the form
`identifier "value" is not in scope`: the import has no resolved target. Two parts are missing.

1. **The test runner's fixture lookup.** `scripts/test262-fixture-graph.mjs` collects only modules whose name ends in
   `_FIXTURE.js`. The JSON and text fixtures, and a file that imports itself as text, are not handed to the compiler.
   Every lane uses that lookup.
2. **The compiler.** A JSON module is a synthetic module with one export, `default`, whose value is the parsed text
   (§16.2.1.7.1 ParseJSONModule); a text module's `default` is the source text. Neither exists on the Prepared path.

`import-attribute-empty.js` imports an ordinary `.js` fixture with `with {}`; why its name does not resolve has not been
examined.

## Files

- `language/import/import-attributes/json-extensibility-array.js`
- `language/import/import-attributes/json-extensibility-object.js`
- `language/import/import-attributes/json-idempotency.js`
- `language/import/import-attributes/json-value-array.js`
- `language/import/import-attributes/json-value-boolean.js`
- `language/import/import-attributes/json-value-null.js`
- `language/import/import-attributes/json-value-number.js`
- `language/import/import-attributes/json-value-object.js`
- `language/import/import-attributes/json-value-string.js`
- `language/import/import-attributes/json-via-namespace.js`
- `language/import/import-attributes/text-empty.js`
- `language/import/import-attributes/text-javascript.js`
- `language/import/import-attributes/text-self.js`
- `language/import/import-attributes/text-string.js`
- `language/import/import-attributes/text-via-namespace.js`
- `language/module-code/import-attributes/import-attribute-empty.js`

## Implementation Plan

Design first; no code before it is agreed, because the lookup is shared by all lanes. The design answers:

- how the lookup finds a non-JavaScript target and passes its text and type on, without changing which files run or what
  any other file is given;
- where the attribute is read and checked, so that an unknown attribute or type is a SyntaxError;
- which module a JSON or text source becomes in the prepared program. Parsing at compile time gives an ordinary literal
  module; the value must be a new, extensible object with the realm's prototypes, one per module;
- that two imports of one file with the same type are the same module (`json-idempotency.js`).

**Code quality.** One synthetic module kind for both types, beside the existing module sources; no second lookup.

## Acceptance criteria

- The 16 files pass on the official runner.
- The runner gives every other file the same module graph as before.
