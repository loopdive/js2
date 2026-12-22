---
id: 8360
title: "Prepared IR path: JSON.rawJSON, JSON.isRawJSON and the reviver's context.source"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7771, 8361, 8363, 8371]
---

# #8360 — JSON.rawJSON, JSON.isRawJSON, context.source

**State: notes and a draft handed over, no code in `src/`. The two code blocks below were never compiled or run.**

## Measured

2026-12-22 on main `cf1d8e8887`, official runner (`TEST262_COMPILER_PATH=ir`, standalone, honest oracle), a list of 94
JSON files, 93 rows: 73 pass, 16 fail, 4 compile errors. The rows of this issue:

| File under `built-ins/JSON` | What stops it |
|---|---|
| `isRawJSON/basic`, `rawJSON/illegal-empty-and-start-end-chars`, `rawJSON/invalid-JSON-text` | the call of `rawJSON` or `isRawJSON`, which has no algorithm |
| `rawJSON/returns-expected-object` | the same, and (read, not run) its call of `Object.getOwnPropertySymbols` |
| `rawJSON/basic` | JSON.stringify of a dynamic operand: needs PR 8436 and the step for a raw object there |
| `rawJSON/bigint-raw-json-can-be-stringified` | a BigInt literal (PR 8397), then JSON.stringify |
| `parse/reviver-context-source-{array,object,primitive}-literal`, `parse/reviver-call-args-after-forward-modification` | an unsupported built-in call |
| `parse/reviver-forward-modifies-object` | a call through a value with a spread argument (PR 8384) |

- `context.source` works on main already: own probe programs read it. In a probe `Object.getOwnPropertySymbols(…)` as a
  call was the abort that stops at least some of the four reviver files. It needs an algorithm of its own.
- So three files need only the two functions, and a fourth needs `getOwnPropertySymbols` too.

## Implementation Plan (draft)

1. **Rungs** (`dynamic-prototype-methods.ts`, `REALM_OBJECT_ALGORITHMS`, next to `JSON.parse`): `rawJSON` and `isRawJSON`.
   The catalog's JSON row lists both names already.
2. **isRawJSON** (`builtin-method-algorithms.ts`): `argumentBranded(REALM_BRAND.rawJson)`, a sibling of `isArray` and
   `isView`.
3. **Brand** (`native-realm-catalog.ts`): `rawJson: 0x40000000`. PR 8439 takes 0x10000000 and 0x20000000.
4. **rawJSON** (new `src/ir/program/dynamic-raw-json.ts`, first block): ToString, the check of the first and last code unit,
   `js.object.json-parse` for the validity, then the object. The empty string needs no check: it has no code unit, and the
   parser throws the SyntaxError.
5. **The object** (new contract `js.object.create-raw-json(text) -> object`, body in
   `src/runtime/wasmgc/values/raw-json-body.ts`, second block): made, branded and frozen in one body, as an arguments object
   is. Rows: `ordinary-object-callables.ts`, both lists of `runtime/contracts/manifest.ts`, `native-source-objects.ts`
   (`literals: ["rawJSON"]`), and `nonExtensibleObjects` in `backend/wasmgc/program/native-realm.ts`.
6. **One reader of a code unit**: `positions()` gets `unitAt(string, at)`. `dynamic-string-iterators.ts` and
   `regexp-global-match.ts` each have their own copy today, and the draft would be a third.
7. A row in `scripts/compiler-boundaries.json` for each new module.

**JSON.stringify of a raw object.** Main refuses it by name. PR 8436's serializer does not know the brand (not checked), so
once both have landed it could write `{"rawJSON":"1"}` where the answer is `1`. Whichever lands second must add the step.

**Open questions.** Whether `create-raw-json` needs an entry in `native-realm-requirements.ts`; whether `object.frozen` flags
are what `Object.isFrozen` reads there.

## Draft: src/ir/program/dynamic-raw-json.ts

```ts
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8360) JSON.rawJSON (§25.5.3) in the dynamic-value legalization: a frozen object that holds one JSON primitive's text. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, realmCall, syntaxErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER } from "./dynamic-value-chains.js";
import { booleanOf, carried } from "./dynamic-value-types.js";
import { positions } from "./string-positions.js";

/** The code units a raw text neither starts nor ends with: tab, line feed, carriage return and space. */
const JSON_WHITESPACE = [0x09, 0x0a, 0x0d, 0x20];
/** `[` and `{`: a text that starts so is an array's or an object's, or no JSON at all. */
const OPENING_BRACKETS = [0x5b, 0x7b];

export function rawJson(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const [text, string] = [b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [...value.instrs, ...b.stringOf(instr, value.value, text), carried(text, string)];
  const p = positions(b.fresh, instrs);
  const isOneOf = (at: IrValueId, units: readonly number[]): IrValueId[] => {
    const unit = p.unitAt(string, at);
    return units.map((each) => p.inRange(unit, each, 1));
  };
  // The empty string has no code unit to refuse, and is no JSON.
  const refused = [
    ...isOneOf(p.constant(0), [...JSON_WHITESPACE, ...OPENING_BRACKETS]),
    ...isOneOf(p.sub(p.length(text), p.constant(1)), JSON_WHITESPACE),
  ].reduce((some, each) => {
    const either = b.fresh();
    instrs.push(booleanOf("i32.or", some, each, either));
    return either;
  });
  const [parsed, reviver] = [b.fresh(), b.fresh()];
  return [
    ...instrs,
    b.branch(
      refused,
      (r) => syntaxErrorAnswer(b, instr, "Invalid value for JSON.rawJSON", r),
      (r) => [
        b.intrinsic(instr, "js.value.undefined", [], reviver),
        realmCall("js.object.json-parse", [string, reviver], parsed),
        realmCall("js.object.create-raw-json", [string], r),
      ],
      result,
      CARRIER,
    ),
  ];
}
```

## Draft: src/runtime/wasmgc/values/raw-json-body.ts

```ts
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { DESCRIPTOR_WORD, FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { FuncHandle, Instr, TypeHandle } from "../../../wasm/model/instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, markObjectFlag } from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

interface Operands {
  readonly objectTypeIdx: TypeHandle;
  readonly createNull: FuncHandle;
  readonly defineData: FuncHandle;
  readonly rawJsonKey: readonly Instr[];
}

const FROZEN_DATA = FULL_DATA_DESCRIPTOR & ~(DESCRIPTOR_WORD.writable | DESCRIPTOR_WORD.configurable);
const FROZEN_RAW_JSON = flags.nonExtensible | flags.sealed | flags.frozen | REALM_BRAND.rawJson;

/**
 * `js.object.create-raw-json(text) -> object`: (#8360) §25.5.3 steps 5 to 8, an object without a prototype whose one
 * property `rawJSON` is `text`, with [[IsRawJSON]], frozen.
 */
export function buildRawJsonDefinition(d: Operands): SourceObjectDefinition {
  const get = (index: number): Instr => ({ op: "local.get", index });
  const [text, object] = [0, 1];
  return {
    locals: [{ name: "raw-json", type: { kind: "externref" } }],
    body: [
      { op: "call", funcIdx: d.createNull },
      { op: "local.tee", index: object },
      ...d.rawJsonKey,
      get(text),
      { op: "f64.const", value: FROZEN_DATA },
      { op: "call", funcIdx: d.defineData },
      { op: "drop" },
      ...markObjectFlag(d.objectTypeIdx, [get(object)], FROZEN_RAW_JSON),
      get(object),
    ],
  };
}
```
