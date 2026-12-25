// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) Finds the reads and writes of literal keys, numbers their places and calls the functions that remember
// (`wide-record-key-reads.ts`, `wide-record-key-writes.ts`).
import { i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { atPosition, SOURCE_POS } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { literalOperands } from "./receiver-helper-sites.js";
import type { WideLayout } from "./wide-record-layout.js";

/** A general access of a key, and the function that takes the number of the place instead of the last operand. */
export interface KeyAccess {
  /** What the last operand is: a mark, or the object once more. */
  readonly kind: "fused" | "get" | "set";
  readonly index: number;
  readonly remembering: number;
}

/** `all` is the global with the array of the places. */
export function rememberPlaces<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: WideLayout,
  accesses: readonly KeyAccess[],
  all: number,
): M {
  const isCall = directCallMatcher(mod);
  const signatures = indexPhysicalTypes(mod.types).entries;
  let places = 0;
  const own = new Set(accesses.flatMap(({ index, remembering }) => [index, remembering]));
  const functions = mod.functions.map((fn, index) => {
    if (own.has(index)) return fn;
    const type = signatures[fn.typeIdx]!.definition as FuncTypeDef;
    const literalOf = literalOperands(fn);
    /** Whether the key of the access at `i` is a literal. A parameter can hold another key than the function's writes to it say. */
    const isLiteral = (ops: readonly NeutralInstr[], i: number, { kind }: KeyAccess): boolean => {
      const last = ops[i - 1];
      const [object, key] = kind === "set" ? [ops[i - 4], ops[i - 3]] : [ops[i - 3], ops[i - 2]];
      if (kind === "fused" ? last?.op !== "i32.const" : !sameLocal(object, last)) return false;
      if (kind === "set" && ops[i - 2]?.op !== "local.get") return false;
      if (key?.op === "local.get" && key.index < type.params.length) return false;
      const global = literalOf(key);
      return global !== undefined && !!literalPropertyKey(mod.globals[global], d.hashedString);
    };
    const rewrite = projectionRewriter((ops, child) => {
      const out: NeutralInstr[] = [];
      for (const [i, op] of ops.entries()) {
        const access = accesses.find((candidate) => isCall(op, candidate.index));
        if (access && isLiteral(ops, i, access) && !forcesMiss())
          out.splice(
            -1,
            1,
            n(places++),
            atPosition<NeutralInstr>({ op: "call", funcIdx: access.remembering }, op[SOURCE_POS]),
          );
        else out.push(rewriteChildren(op, child));
      }
      return out;
    });
    return { ...fn, body: rewrite(fn.body) };
  });
  const init: NeutralInstr[] = [n(places), { op: "sequence.new_default", type: d.places }];
  const globals = mod.globals.map((global, index) => (index === all ? { ...global, init } : global));
  return { ...mod, globals, functions };
}

const sameLocal = (a: NeutralInstr | undefined, b: NeutralInstr | undefined): boolean =>
  a?.op === "local.get" && b?.op === "local.get" && a.index === b.index;
