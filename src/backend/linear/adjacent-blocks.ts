// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import { type Instr, type ValType, SOURCE_POS, atPosition } from "../../wasm/model/instructions.js";
import type { BumpAllocator } from "./bump-allocator.js";
import { PAGE_SIZE } from "./memory-image.js";
import type { ModuleSink } from "./module-sink.js";
import { call, i32, I32, op } from "./emit.js";
import { type Construction, pairRepeatedRecords } from "./paired-records.js";
import { align } from "./record-layout.js";

interface Site {
  index: number;
  size: number;
  construction: Construction;
}

// Below a page, the first shortfall grows memory by the same number of
// spare pages as a single request for the entire run.
const LIMIT = PAGE_SIZE - 1;
function blockSize(payload: number | undefined) {
  if (payload === undefined || payload > LIMIT - BLOCK_HEADER.size) return;
  return BLOCK_HEADER.size + align(payload, 8);
}
const transparent = new Set([
  "local.get",
  "local.set",
  "local.tee",
  "i32.const",
  "i64.const",
  "f32.const",
  "f64.const",
  "i64.extend_i32_u",
  "i64.or",
]);

/** The block headers stay separate. Only the space check and the bump are shared. */
export class AdjacentBlocks {
  readonly #constructors = new Map<number, Construction>();
  readonly #stores = new WeakSet<Instr>();

  readonly #sink: ModuleSink;
  readonly #allocator: BumpAllocator;

  constructor(sink: ModuleSink, allocator: BumpAllocator) {
    this.#sink = sink;
    this.#allocator = allocator;
  }

  /** An ordinary constructor also knows how to initialize a reserved block.
   * In that version the address local becomes the final parameter. */
  register(index: number, bytes: Construction["size"], params: ValType[], body: () => Instr[]) {
    if (this.#constructors.has(index)) return;
    const size = typeof bytes === "number" ? blockSize(bytes) : (length: number) => blockSize(bytes(length));
    if (size === undefined) return;
    this.#constructors.set(index, {
      index,
      params,
      size,
      initialize: () => this.#sink.helper(`__init_${index}`, [...params, I32], [I32], [], body),
    });
  }

  /** Only the writes to a fresh fixed sequence are known to be in bounds. */
  element(stores: Instr[]) {
    for (const store of stores) this.#stores.add(store);
    return stores;
  }

  #site(body: Instr[], index: number): Site | undefined {
    const instr = body[index]!;
    if (instr.op !== "call") return;
    const construction = this.#constructors.get(instr.funcIdx);
    if (!construction) return;
    const length = body[index - 1];
    const span = construction.size;
    const size = typeof span === "number" ? span : length?.op === "i32.const" ? span(length.value) : undefined;
    if (size !== undefined) return { index, size, construction };
  }

  /** No code in the run can observe the bump pointer or change it.
   * For later blocks subtract their remaining span from the new top. */
  combine(body: Instr[], inLoop: boolean) {
    if (!inLoop) return pairRepeatedRecords(body, this.#constructors, this.#sink, this.#allocator);
    if (body.length < 2 || !this.#constructors.size) return body;
    const sites: Site[] = [];
    let total = 0;
    let out: Instr[] | undefined;
    let next = 0;
    const finish = () => {
      if (sites.length > 1) {
        out ??= [];
        for (const site of sites) {
          while (next < site.index) out.push(body[next++]!);
          const offset = total - BLOCK_HEADER.size;
          const address =
            site === sites[0]
              ? [i32(offset), call(this.#allocator.allocate)]
              : [this.#allocator.top, i32(offset), op("i32.sub")];
          const position = body[next++]![SOURCE_POS];
          for (const i of [...address, call(site.construction.initialize())]) out.push(atPosition(i, position));
          total -= site.size;
        }
      }
      sites.length = 0;
      total = 0;
    };
    for (let i = 0; i < body.length; i++) {
      const instr = body[i]!;
      if (instr.op !== "call" && (!total || transparent.has(instr.op) || this.#stores.has(instr))) continue;
      const site = this.#site(body, i);
      if (total && (!site || total + site.size > LIMIT)) finish();
      if (site) {
        sites.push(site);
        total += site.size;
      }
    }
    finish();
    if (!out) return body;
    while (next < body.length) out.push(body[next++]!);
    return out;
  }
}
