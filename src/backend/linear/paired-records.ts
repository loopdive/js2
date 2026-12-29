// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10540) In a factory that creates many closures, a captured variable often
// goes both into a local and into the last field of the enclosing record.
import { type Instr, type ValType, SOURCE_POS, atPosition } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { PAGE_SIZE } from "./memory-image.js";
import type { ModuleSink } from "./module-sink.js";
import { call, get, set, tee, when, i32, I32, op } from "./emit.js";

/** Ordinary records take a fixed span. A sequence needs its length. */
export interface Construction {
  index: number;
  size: number | ((length: number) => number | undefined);
  params: ValType[];
  initialize: () => number;
}

type FixedRecord = Construction & { size: number };
const fixed = (construction?: Construction): construction is FixedRecord => typeof construction?.size === "number";

interface Pair {
  name: string;
  inner: FixedRecord;
  outer: FixedRecord;
  uses: number;
  helper?: number;
}

// Amortize the shared constructor. Keep large parameter lists out of its calling convention.
const MIN_PAIRS = 8;
const MAX_ARGUMENTS = 32;

/** Replace only `call inner; local.tee; call outer`. The two addresses come
 * back in reverse order, so setting the local leaves the outer on the stack. */
export function pairRepeatedRecords(
  body: Instr[],
  records: ReadonlyMap<number, Construction>,
  sink: ModuleSink,
  heap: BumpAllocator,
) {
  if (body.length < MIN_PAIRS * 3 || !records.size) return body;
  const groups = new Map<string, Pair>();
  const sites: { at: number; local: number; pair: Pair }[] = [];
  for (let i = 1; i < body.length - 1; i++) {
    const keep = body[i]!;
    if (keep.op !== "local.tee") continue;
    const a = body[i - 1]!;
    const b = body[i + 1]!;
    if (a.op !== "call" || b.op !== "call") continue;
    const inner = records.get(a.funcIdx);
    const outer = records.get(b.funcIdx);
    if (!fixed(inner) || !fixed(outer) || outer.params.at(-1)?.kind !== "i32") continue;
    if (inner.size + outer.size >= PAGE_SIZE || inner.params.length + outer.params.length - 1 > MAX_ARGUMENTS) continue;
    const name = `__pair_${inner.index}_${outer.index}`;
    const pair = groups.get(name) ?? { name, inner, outer, uses: 0 };
    pair.uses++;
    groups.set(name, pair);
    sites.push({ at: i - 1, local: keep.index, pair });
    // A following tee cannot take the outer constructor a second time.
    i += 2;
  }
  if (sites.length < MIN_PAIRS) return body;
  let next = 0;
  const out: Instr[] = [];
  for (const { at, local, pair } of sites) {
    if (pair.uses < MIN_PAIRS) continue;
    pair.helper ??= constructorOf(pair, sink, heap);
    while (next < at) out.push(body[next++]!);
    // One source position per instruction. Mark the beginning even without a
    // source map, then attribute the shared call to the enclosing construction.
    // A trap in the inner constructor shares that same caller location.
    const inner = body[at]![SOURCE_POS];
    out.push(
      atPosition(op("nop"), inner),
      atPosition(call(pair.helper), body[at + 2]![SOURCE_POS] ?? inner),
      atPosition(set(local), body[at + 1]![SOURCE_POS]),
    );
    next = at + 3;
  }
  if (!next) return body;
  while (next < body.length) out.push(body[next++]!);
  return out;
}

function constructorOf({ name, inner, outer }: Pair, sink: ModuleSink, heap: BumpAllocator) {
  const params = [...outer.params.slice(0, -1), ...inner.params];
  const address = params.length;
  const args = () => params.map((_, i) => get(i));
  const size = i32(inner.size + outer.size);
  return sink.helper(name, params, [I32, I32], [I32], () => [
    // Near the end of memory the first allocation can succeed and the second
    // can trap. Let the original calls grow memory and write headers in order.
    ...heap.fits([size]),
    op("i32.eqz"),
    when([...args(), call(inner.index), tee(address), call(outer.index), get(address), op("return")]),
    ...args(),
    ...heap.claim(size),
    i32(BLOCK_HEADER.size),
    op("i32.add"),
    call(inner.initialize()),
    tee(address),
    get(address),
    i32(inner.size),
    op("i32.add"),
    call(outer.initialize()),
    get(address),
  ]);
}
