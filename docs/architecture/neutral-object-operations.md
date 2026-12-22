# Neutral object operations

The runtime and the IR lowering write one form of a program, for WasmGC and for linear memory alike, and the passes over
the whole program (`src/backend/wasmgc/program/`) read and write it. It consists of Wasm
instructions for arithmetic, variables, calls and branches, and of operations on objects that name no GC type and no
address: create a record, read a field, test a type, box a small integer, call through a function value.

| What | Where |
|---|---|
| The operations | `src/wasm/model/neutral-instructions.ts` |
| Their WasmGC form, one instruction each | `src/wasm/physical/neutral-to-gc.ts` |
| Who decides which form a program is stored in | `src/wasm/physical/module-reservations.ts` |
| Their form in linear memory | `src/backend/linear/` |

Example: `{ op: "record.get", type: 7, field: 1 }` becomes `struct.get 7 1`, or a load from the record's address.

## Rules

- A body under `src/runtime` or in a program pass is a list of `NeutralInstr`. The type checker rejects a GC instruction
  in it.
- `lowerPreparedProgram` in `src/compiler/prepared-lowering.ts` is the one place that turns a Prepared program into its WasmGC or linear
  form, behind the passes.
- GC code that takes such a body converts it with `neutralToGc`. GC code handed into one is marked with `gcFragment`; only
  the frozen direct compiler does that.
- No runtime body branches on the backend.

## A branch that changed the runtime before #8417 or a pass before #8446

```bash
git merge origin/main
node scripts/neutralize-runtime.mjs --merge
node scripts/neutralize-runtime.mjs $(git diff --name-only --diff-filter=d MERGE_HEAD...HEAD -- src/backend/wasmgc src/runtime/wasmgc)
```

The first call takes every conflict in `src` that one side has already converted, converts both sides and the base, and
merges again. So only what both sides changed in substance stays a conflict, and it names every conflict it left alone.
Resolve those before the second call, which converts what merged without a conflict. The script names every GC instruction it left, and the type checker finds the rest. Most often that is an
instruction a Prepared program never contains (`try`, `return_call_ref`). A cast needs a look: `ref.cast` and
`ref.cast_null` are both `object.as`, told apart by `nullable`.

## Checking a change on both backends

```bash
npx tsx scripts/prepared-backend-parity.mts --from 0 --to 200
node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs --backend linear
```

The first compiles the programs of `tests/fixtures/prepared-proving-programs.json` for both backends and compares what a
host can observe. The second compiles Acorn for linear memory and compares its syntax trees with Acorn on V8.
