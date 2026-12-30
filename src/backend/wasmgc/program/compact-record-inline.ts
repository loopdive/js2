// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  eqz,
  ifEmpty,
  localGet as get,
  localSet as set,
  nullableRef,
  objectIs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { atPosition, type LocalDef, SOURCE_POS, type ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { callersOf, sharedIn } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { compactSlotRead } from "./compact-record-reads.js";
import { type RecordLayout } from "./compact-record-storage.js";
import { primitiveBaseMiss } from "./record-shadowing.js";
import { literalPropertyKey, nativeWtf16LiteralData } from "./literal-property-key.js";

const maxReads = 384;
// Limit the extra live prototype checks independently of the slot probes.
const maxPredicateReads = 8;
const maxCreates = 24;
const maxReadsPerFunction = 48;
const empty = { kind: "empty" } as const;
const value = { kind: "val", type: { kind: "anyref" } } as const;

export interface PredicateAccess {
  readonly normalize: number;
  readonly get: number;
}

/** Localize the exact helper calls emitted by the compact-record plan. Keep the
 * helpers for remaining sites. Object misses retain all three operands. A
 * constructor's potentially effectful prototype stays on the
 * original evaluation path and is saved once before testing the layout. */
export function inlineCompactRecordSites<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  access: PredicateAccess & { readonly fused: number },
  reads: ReadonlyMap<number, number>,
  factory: number,
  allocate: (prototype: number) => NeutralInstr[],
  children: (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
): M {
  const { fused } = access;
  const types = indexPhysicalTypes(mod.types).entries;
  let readBudget = maxReads;
  let predicateBudget = maxPredicateReads;
  let createBudget = maxCreates;
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const calls = callersOf(mod, [factory, ...reads.keys()]);
  const functions = mod.functions.map((fn, index) => {
    if (index === fused || index === factory || reads.has(index) || !calls(fn.body)) return fn;
    const type = types[fn.typeIdx]?.definition;
    if (type?.kind !== "func") return fn;

    const locals: LocalDef[] = [];
    const originalLocalCount = type.params.length + fn.locals.length;
    const local = (name: string, type: ValType) => originalLocalCount + locals.push({ name, type }) - 1;
    const shared = sharedIn(fn.body);
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    let owner: number | undefined, prototype: number | undefined;
    let base: number | undefined;
    // A field immediately tested by a predicate can be absent on mixed inputs.
    // The test itself is untouched. Only a proven miss exits the result block.
    function primitiveRead(receiver: NeutralInstr, key: Extract<NeutralInstr, { op: "global.get" }>): NeutralInstr[] {
      const hash = nativeWtf16LiteralData(mod.globals[key.index], d.hashedString)?.hash.value;
      if (!hash || d.records?.objectPrototype === undefined) return [];
      const first = base === undefined;
      base ??= local("inlinePrimitiveBase", { kind: "anyref" });
      const proof = primitiveBaseMiss(d, base + 1, { base, hash, exit: { op: "br", depth: 2 } });
      if (first) locals.push(...proof.locals);
      predicateBudget--;
      return [
        receiver,
        objectIs(d.object),
        eqz,
        ifEmpty<NeutralInstr>([
          receiver,
          key,
          { op: "call", funcIdx: access.normalize },
          set(base),
          ...proof.body,
          // A collision or a live inherited property still needs the original receiver.
          get(base),
          key,
          receiver,
          { op: "call", funcIdx: access.get },
          { op: "br", depth: 1 },
        ]),
      ];
    }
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
                ...(predicateBudget && ops[i + 4]?.op === "call" && ops[i + 5]?.op === "if"
                  ? primitiveRead(op, key)
                  : []),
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
