---
id: 7771
title: "Run JSON.parse on Prepared Standalone realm values"
status: done
completed: 2026-12-07
pr: 7951
sprint: Backlog
created: 2026-12-03
updated: 2026-12-04
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: codegen
goal: core-semantics
related: [2166, 7275]
---

## Measurement

On 2026-12-03 the original-harness Prepared WasmGC Standalone runner at main
`d1a2714297e8` executed the 43 ES5 files in `built-ins/JSON/parse`. All 43
reported an unbound JSON identifier, with 16 compile errors and 27 runtime
failures. The independent frozen Session B integration including the namespace
identity emitted all 43 files. All 43 trapped in the realm built-in caller.
Replaying the tab/space grammar case located its executed abort at the
unimplemented built-in identity dispatch.

## Implementation Plan

1. Share the existing pure Wasm grammar from `src/codegen/json-codec-native.ts`
   through runtime body builders. Bind object/array creation and own data
   properties to the active realm and bind syntax failures to its error and tag.
2. Run the parser on the resolved JSON.parse function identity after
   ECMAScript ToString. A replacement callable must execute normally. Check
   callable revivers separately and preserve any unsupported result honestly.
3. Replay the original files, exercise nested values, malformed strings,
   descriptor and prototype semantics, and use deliberately wrong expectations.
   Verify the direct lane and JavaScript environment keep their previous bytes.

## Result

The direct compiler and Prepared share the recursive JSON grammar and UTF-16
string reader. The Prepared binding creates objects, arrays, primitive values
and SyntaxError instances in the executing realm. Its bounded decimal
conversion rounds binary64 exactly, including halfway and subnormal values.
The built-in caller dispatches the resolved function identity. Replacing the
method and detaching the original method both follow ordinary call semantics.

Callable revivers run after successful parsing. The parser retains private
records of the original values and tokens for these calls. Each callback
receives its holder as the receiver and its key, current value and fresh
context as arguments. The walker snapshots array lengths or enumerable own
names, visits children before the parent, and honors modifications to future
properties. Primitive source text is available when the current value still
matches the recorded value.

The initial signed parser at `4d624b7e2740` produced these original-harness
results before independent review found the array-family, decimal-rounding and
callable-reviver defects. These numbers describe that development build.

| Prepared Standalone, original harness | Stock passes | Candidate passes |
| --- | ---: | ---: |
| 43 ES5 JSON.parse files | 0 | 42 |
| All 300 recorded files in the cross-edition JSON selection | 2 | 108 |

The ES5 cohort is included in the second row. The wider manifest selected
364 files from the JSON directory, references to JSON and controls. Both runs
recorded the same 300 files. All 106 newly passing rows had a verified
WasmGC Standalone IR execution receipt. No previously passing file lost its
pass. Each of the 42 ES5 gains needed one compiler attempt. The remaining ES5
file, `S15.12.2_A1.js`, reaches an unsupported Object.getPrototypeOf call on
this main. An independent regression test reads the own `__proto__` data
descriptor, including its value and all three attributes.

The stock comparison used main `d1a2714297e8` on 2026-12-03. Both the JS-host
GC and direct Standalone lanes emitted identical binary and WAT hashes for
three programs including parsing with and without a reviver. Six end-to-end
Node-agreement tests include wrong-expectation twins for the reviewed fixes. In six nearby test
suites, 180 cases passed and one was skipped. The remaining JSON.stringify
replacer assertion also failed on stock.

## Merge with main (2026-12-07)

Main `200435183abe` had replaced the hand-written Math family with catalog
rows for the realm's plain objects (#7709, `PlainObject` and
`REALM_OBJECT_ROWS`) and the per-adapter helper parameters of
`native-source-objects.ts` with `OwnHelper` rows. The merge puts JSON on those
mechanisms instead of keeping a second, JSON-only copy of each:

- JSON is a third `PlainObject` row. Its identifier read, `typeof`, object tag
  and held family come from the shared rows. Two fields carry what only JSON
  has: its own `@@toStringTag` property, and method rows that stay
  `unavailable` in the catalog as before.
- `JSON.parse` is one entry of `REALM_OBJECT_ALGORITHMS`, so a direct call is
  answered at its site and a detached one in the built-in caller, as `Math.pow`
  is. The separate identity test in `dynamic-builtin-call.ts` is gone.
- A program that may parse still holds `parse` as a value. That installs the
  built-in caller, whose three-argument dispatcher the reviver walk calls.
- The parser stays one pack with its own types. Its entry function is the
  `js.object.json-parse` adapter's helper in the `own` list.

Checked on the merged tree on 2026-12-07: the scoped Prepared Standalone run
of `built-ins/JSON/parse` passed 57 of 77 files. Of the 42 files named after
ES5 section 15.12, all passed except `S15.12.2_A1.js`, as in the result above.
Thirty-two ad-hoc programs gave the
same verdict on the merge as on the PR head `bdc2fda8cf0b`.
`tests/issue-7354-ty-typeof-comparisons.test.ts` expected `typeof JSON` to
refuse, which this change makes stale. Its row now checks node's answer,
"object". The same edit moves the `Symbol` row, already red on main since
#7773 and #7713, to node's "function".
