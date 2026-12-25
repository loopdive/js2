// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9359) An object literal with constant keys makes one record. The program creates the empty object and then
 * defines a property after each value, but nothing else sees the object before the last one. So the values stay on the
 * stack, in their order, and one helper for each list of keys takes them all.
 */
import { localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { callOperands, type CallOperands } from "./call-operands.js";
import { literalName } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { RewriteChildren } from "./record-table-reads.js";

type KeyLayout = Pick<NativeReceiverSlots, "hashedString" | "propEntry">;

/** The literal that starts at a creation: its object, its keys, and the instructions that leave its values. */
interface Literal {
  readonly object: number;
  readonly keys: readonly number[];
  readonly values: NeutralInstr[];
  /** The place after its last definition. */
  readonly end: number;
}

/** An array index is no named field: it comes before the others in the order of the keys. */
const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

function readsLocal(ops: NeutralInstr[], local: number): boolean {
  let found = false;
  walkInstructionDag(ops, (op) => {
    if (isLocalAccess(op) && op.index === local) found = true;
  });
  return found;
}

/** Reads the literal whose object the call at `start` creates. */
function literalReader(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: KeyLayout,
  calls: CallOperands,
  define: number,
  maxKeys: number,
) {
  const names = new Map<number, string | undefined>();
  const nameOf = (key: number) => {
    if (!names.has(key)) names.set(key, literalName(mod.globals[key], d));
    return names.get(key);
  };
  /** The key that the definition at `at` gives a plain field; its receiver stands at `receiver`. */
  function fieldKey(ops: NeutralInstr[], receiver: number, at: number, seen: ReadonlySet<string>): number | undefined {
    const [key, word] = [ops[receiver + 1], ops[at - 1]];
    // A computed key can start with a literal.
    if (calls.statementOperand(ops, at, 3) !== receiver + 1) return undefined;
    if (key?.op !== "global.get" || word?.op !== "f64.const" || word.value !== FULL_DATA_DESCRIPTOR) return undefined;
    const name = nameOf(key.index);
    return name === undefined || ARRAY_INDEX.test(name) || seen.has(name) ? undefined : key.index;
  }
  return (ops: NeutralInstr[], start: number): Literal | undefined => {
    const saved = ops[start + 1];
    if (saved?.op !== "local.set" && saved?.op !== "local.tee") return undefined;
    const object = saved.index;
    const keys: number[] = [];
    const values: NeutralInstr[] = [];
    const seen = new Set<string>();
    // A saved object that stays on the stack is the receiver of the first definition.
    const first = saved.op === "local.tee" ? start + 1 : undefined;
    let end = first ?? start + 2;
    for (let at = end; at < ops.length && keys.length < maxKeys; at++) {
      if (calls.target(ops[at]) !== define) continue;
      const place = calls.statementOperand(ops, at, 4);
      if (place === undefined) break;
      const receiver = ops[place];
      if (place !== first && (receiver?.op !== "local.get" || receiver.index !== object)) continue;
      const key = fieldKey(ops, place, at, seen);
      // What stands before the receiver are the statements that compute this value or a later one.
      const value = [...ops.slice(end, place), ...ops.slice(place + 2, at - 1)];
      if (key === undefined || readsLocal(value, object)) break;
      seen.add(nameOf(key)!);
      keys.push(key);
      values.push(...value);
      end = at + 1;
    }
    return keys.length > 0 ? { object, keys, values, end } : undefined;
  };
}

export interface LiteralCalls {
  /** What makes the empty object, and what defines a property of it. */
  readonly create: number;
  readonly define: number;
}

/**
 * Give the values of every object literal in `mod` to `makerOf`, the function that makes the object of these keys. It
 * can add functions behind those of `mod`. Answers the functions of `mod`, in their order.
 */
export function groupLiterals(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: KeyLayout,
  { create, define }: LiteralCalls,
  maxKeys: number,
  makerOf: (keys: readonly number[]) => number,
  children: RewriteChildren,
): WasmFunction<NeutralInstr>[] {
  const calls = callOperands(mod);
  const literalAt = literalReader(mod, d, calls, define, maxKeys);
  const makers = new Map<string, number>();
  const knownMaker = (keys: readonly number[]): number => {
    const id = keys.join();
    const known = makers.get(id) ?? makerOf(keys);
    makers.set(id, known);
    return known;
  };
  return mod.functions.map((fn) => {
    let changed = false;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const known = memo.get(ops);
      if (known) return known;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const literal = calls.target(ops[i]) === create ? literalAt(ops, i) : undefined;
        if (!literal) {
          out.push(children(ops[i]!, rewrite));
          continue;
        }
        changed = true;
        out.push(...rewrite(literal.values));
        out.push({ op: "call", funcIdx: knownMaker(literal.keys) }, set(literal.object));
        i = literal.end - 1;
      }
      return out;
    };
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
}
