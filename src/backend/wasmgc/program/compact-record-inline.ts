// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localSet as set, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { atPosition, type LocalDef, SOURCE_POS, type ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { callersOf } from "../../../wasm/physical/body-contents.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { compactSlotRead } from "./compact-record-reads.js";
import { type RecordLayout } from "./compact-record-storage.js";
import { literalPropertyKey } from "./literal-property-key.js";

const maxReads = 384;
const maxCreates = 24;
const maxReadsPerFunction = 48;
const empty = { kind: "empty" } as const;
const value = { kind: "val", type: { kind: "anyref" } } as const;

/** Localize the exact helper calls emitted by the compact-record plan. Keep the
 * helpers for remaining sites. Every read fallback receives the original three
 * operands, while a constructor's potentially effectful prototype stays on the
 * original evaluation path and is saved once before testing the layout. */
export function inlineCompactRecordSites<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  fused: number,
  reads: ReadonlyMap<number, number>,
  factory: number,
  allocate: (prototype: number) => NeutralInstr[],
  children: (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
): M {
  const types = indexPhysicalTypes(mod.types).entries;
  let readBudget = maxReads;
  let createBudget = maxCreates;
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const calls = callersOf(mod, new Set([factory, ...reads.keys()]));
  const functions = mod.functions.map((fn, index) => {
    if (index === fused || index === factory || reads.has(index) || !calls(fn.body)) return fn;
    const type = types[fn.typeIdx]?.definition;
    if (type?.kind !== "func") return fn;

    const locals: LocalDef[] = [];
    const originalLocalCount = type.params.length + fn.locals.length;
    const local = (name: string, type: ValType) => originalLocalCount + locals.push({ name, type }) - 1;
    const shared = new WeakSet<NeutralInstr[]>();
    const seen = new WeakSet<NeutralInstr[]>([fn.body]);
    walkInstructionDag(fn.body, (op) =>
      walkChildren(op, (body) => {
        if (seen.has(body)) shared.add(body);
        else seen.add(body);
      }),
    );
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    let owner: number | undefined, prototype: number | undefined;
    let localReads = maxReadsPerFunction;
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      // The binary encoder expands a shared body at each use. Keep the helper
      // there so the size budget counts actual emitted occurrences.
      if (shared.has(ops)) return ops;
      const existing = memo.get(ops);
      if (existing) return existing;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (readBudget && localReads && op.op === "local.get") {
          const key = ops[i + 1],
            diag = ops[i + 2],
            call = target(ops[i + 3]);
          const position = call === undefined ? undefined : reads.get(call);
          if (
            position !== undefined &&
            key?.op === "global.get" &&
            diag?.op === "i32.const" &&
            literalPropertyKey(mod.globals[key.index], d.hashedString) &&
            !forcesMiss()
          ) {
            owner ??= local("inlineRecordOwner", nullableRef(d.record));
            out.push({
              op: "block",
              blockType: value,
              body: [
                {
                  op: "block",
                  blockType: empty,
                  body: [...compactSlotRead(d, op.index, owner, key, position), { op: "br", depth: 1 }],
                },
                op,
                key,
                diag,
                atPosition<NeutralInstr>({ op: "call", funcIdx: fused }, ops[i + 3]![SOURCE_POS]),
              ],
            });
            readBudget--;
            localReads--;
            i += 3;
            continue;
          }
        }
        if (createBudget && target(op) === factory) {
          prototype ??= local("inlineRecordPrototype", { kind: "anyref" });
          out.push(atPosition(set(prototype), op[SOURCE_POS]), ...allocate(prototype));
          createBudget--;
        } else out.push(children(op, rewrite));
      }
      return out;
    }
    const body = rewrite(fn.body);
    return locals.length ? { ...fn, locals: [...fn.locals, ...locals], body } : fn;
  });
  return readBudget !== maxReads || createBudget !== maxCreates ? { ...mod, functions } : mod;
}
