// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { OP } from "../emit/opcodes.js";
import type { NativeModule } from "./decode-module.js";

// A dynamic indexed read has the receiver and a numeric index. This signature is only a cost
// heuristic. LLVM still has to insert the entire body, including all misses and exception checks.
const MAX_COPIES = 4;
const READER_BYTES = 384;
const LOAD_BYTES = 1024;
// A direct call may occur at four independent sites. Reserve the full load allowance
// for the inner call of a wrapper, which also charges for its own copy.
const DIRECT_LOAD_BYTES = LOAD_BYTES / 2;

class Reader {
  bytes = 0;
  loads = false;
  readonly sites: number[] = [];
  probe?: { readonly reader: Reader; readonly site: number };
  eligible = true;
  calledByReader = false;
  #canSkipCall = false;

  isLoad(limit: number): boolean {
    return this.eligible && !this.probe && this.loads && this.bytes <= limit;
  }

  // (#10632) Enlarging a load already used by a reader can displace the wrapper
  // or duplicate its fast path. Keep the old budget for either side of that call.
  canInline(): boolean {
    if (this.probe) return this.eligible && this.bytes <= READER_BYTES;
    return this.isLoad(this.calledByReader ? READER_BYTES : DIRECT_LOAD_BYTES);
  }

  observe(op: number): void {
    // A branch after the probe can bypass the fallback. Without one, forcing a wrapper
    // that calls out again (e.g. to box a hit) made ordinary array loops slower.
    if (this.probe && !this.#canSkipCall) {
      if (op === OP.call) this.eligible = false;
      if (op === OP.br_if || op === OP.br || op === OP.return) this.#canSkipCall = true;
    }
    if (op >= OP.i32_load && op < OP.i32_store) this.loads = true;
    if (
      op === OP.loop ||
      op === OP.try_table ||
      (op >= OP.call_indirect && op <= OP.return_call_ref) ||
      (op >= OP.i32_store && op < OP.memory_size)
    )
      this.eligible = false;
  }
}

/** (#10611) Record only calls between potential readers and calls inside loops. Positions are
 * offsets just after the immediate, as seen by both the analysis and the translator. */
export class LoopReaders {
  readonly #readers = new Map<number, Reader>();

  constructor(module: NativeModule) {
    module.functions.forEach(({ type }, i) => {
      const { params, results } = module.types[type]!;
      if (
        params.length === 2 &&
        params[0] === "i64" &&
        (params[1] === "i32" || params[1] === "f64") &&
        results.length === 1 &&
        results[0] === "f64"
      )
        this.#readers.set(i + module.imports.length, new Reader());
    });
  }

  reader(index: number) {
    return this.#readers.get(index);
  }

  call(caller: Reader | undefined, target: number, site: number, inLoop: boolean): void {
    const reader = this.#readers.get(target);
    if (!reader) return;
    if (inLoop && reader.sites.length < MAX_COPIES) reader.sites.push(site);
    if (!caller) return;
    reader.calledByReader = true;
    if (caller.probe) caller.eligible = false;
    else caller.probe = { reader, site };
  }

  /** A loop can copy one short wrapper and one indexed load. Other signatures stay with
   * LLVM. Charge the shared load for the wrapper itself as well as each inlined copy. */
  inlineSites(): ReadonlySet<number> {
    const sites = new Set<number>();
    const remaining = new Map<Reader, number>();
    const left = (reader: Reader) => remaining.get(reader) ?? MAX_COPIES;
    for (const reader of this.#readers.values()) {
      if (!reader.canInline()) continue;
      let copies = Math.min(reader.sites.length, left(reader));
      if (!copies) continue;
      const probe = reader.probe;
      if (probe) {
        const inner = probe.reader;
        if (!inner.isLoad(LOAD_BYTES)) continue;
        copies = Math.min(copies, left(inner) - 1);
        if (copies <= 0) continue;
        remaining.set(inner, left(inner) - copies - 1);
        sites.add(probe.site);
      }
      remaining.set(reader, left(reader) - copies);
      for (let i = 0; i < copies; i++) sites.add(reader.sites[i]!);
    }
    return sites;
  }
}
