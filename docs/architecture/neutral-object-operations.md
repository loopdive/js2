# Neutral object operations

The runtime and the IR lowering write one form of a program, for WasmGC and for linear memory alike. It consists of Wasm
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

- A body under `src/runtime` is a list of `NeutralInstr`. The type checker rejects a GC instruction in it.
- GC code that takes such a body converts it with `neutralToGc`. GC code handed into one is marked with `gcFragment`; only
  the frozen direct compiler does that.
- No runtime body branches on the backend.

## A branch that changed the runtime before #8417

```bash
node scripts/neutralize-runtime.mjs <files>
```

On a conflict, take the branch's side of the file and run the script on it, then prettier. It names every GC instruction
that a person has to convert.
