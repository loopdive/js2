// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) Loop-invariant expected reads. Speculate only private payload loads. No getter, trap
// or other observable operation may run on the way into a loop, which could have zero iterations.
import { block, i32Const as n, localGet as get, localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { CodeEntry, PackedCode } from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween, writtenLocal } from "../../../wasm/physical/packed-lists.js";

export interface InvariantRead {
  start: number;
  row: number;
  owner: number;
  payloads: number[];
  guard: (first: number) => NeutralInstr[];
}

const cached: NeutralInstr = { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then: [], else: [] };
// Exclude all calls, memory writes and unknown instructions. No assumption about an alias
// crossing a call, even if the source spelling of the receiver has not changed.
const transparent =
  /^(?:(?:value|object|ref)\.null|local\.(?:get|set|tee)|global\.get|(?:i32|i64|f32|f64)\.(?:const|eqz?|ne|lt|gt|le|ge|add|sub|mul|div|and|or|xor|shl|shr|neg|abs|trunc|convert_i32)(?:_[us])?|drop|if|br|br_if|return|nop|unreachable)$/;

export function beforeLoop(
  code: PackedCode,
  loop: number,
  read: InvariantRead,
  params: number,
  locals: LocalDef[],
): CodeEntry[] | undefined {
  const body = code.nestedIn(loop)[0]!;
  if (code.some(body, (row) => writtenLocal(code, row) === read.owner)) return;
  const mayChange = (row: number) => !transparent.test(code.name(row));
  // An unconditional unknown effect would invalidate the snapshot on every iteration.
  for (let i = code.start(body); i < code.end(body); i++) {
    if (i === read.start) i = read.row;
    if (i < code.end(body) && mayChange(i)) return;
  }

  const valid = params + locals.length,
    first = valid + 1;
  locals.push({ name: "fieldsValid", type: { kind: "i32" } });
  const use: NeutralInstr[] = [];
  for (const [i, payload] of read.payloads.entries()) {
    locals.push({ name: "field" + i, type: { kind: "f64" } });
    use.push(get(first + i), set(payload));
  }
  const invalidate = [n(0), set(valid)];
  // Clear the snapshot at the actual effect, never at the entrance to a branch
  // with a nested cold call. The numerical arm of a JS operation usually has one.
  const barriers = listRewriter(code, mayChange, (list, child) => {
    const changed: CodeEntry[] = [];
    for (let i = code.start(list); i < code.end(list); i++) {
      if (mayChange(i)) changed.push(...invalidate);
      changed.push(code.withNested(i, child));
    }
    return changed;
  });
  const next: CodeEntry[] = [];
  for (let i = code.start(body); i < code.end(body); ) {
    if (i === read.start) {
      const fallback = code.add(rowsBetween(i, read.row));
      next.push(get(valid), { of: cached, nested: [code.add([...use, n(1)]), fallback] });
      i = read.row;
      continue;
    }
    next.push(code.withNested(i++, barriers));
  }
  return [...invalidate, block([...read.guard(first), n(1), set(valid)]), { of: loop, nested: [code.add(next)] }];
}
