// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Keep one command's linear code in a watch process or the CLI store. Rebuild the static image every time.
// A global's initializer matters both for what it stores there and for which types and functions
// it names. The integer payload of a fixed-size record may differ only if evaluating
// the initializers again produced exactly the same globals (including all object addresses).

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { watchSession } from "../../shared/contracts/watch-session.js";
import { methodInputs } from "./method-results.js";
import type { StaticImage } from "./static-image.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import {
  comparisonInputs,
  observeLiterals,
  rebindLiterals,
  type SavedLiterals,
} from "../../wasm/physical/literal-inputs.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";

type InitialValues = ReturnType<StaticImage["globals"]>;
type Program = PhysicalModuleStorage<NeutralInstr>;
export type LinearCode = Partial<PhysicalModuleStorage>;
export type StoredCode = LinearCode & { readonly comparisons?: SavedLiterals };
type Lower = (program: Program) => LinearCode;

/** A store reads a private, mutable copy and takes its snapshot before returning.
 * The caller may change both the key and the code immediately afterwards. */
export type LinearCodeStore = (
  key: object,
) => { read(): StoredCode | undefined; write(code: StoredCode): void } | undefined;

let invocation: LinearCodeStore | undefined;

export function storeLinearCode(store: LinearCodeStore) {
  invocation = store;
  return () => {
    if (invocation === store) invocation = undefined;
  };
}

/** A body that only stores scalar literals does not use any object operations.
 * A store can name a different global after lowering on a library, which commands here never do.
 * Still require the whole lowered body to match before saving any such template. */
function literalStores(program: Program, body: NeutralInstr[]): boolean {
  const end = body.at(-1)?.op === "return" ? body.length - 1 : body.length;
  if (!end || end % 2) return false;
  for (let i = 0; i < end; i += 2) {
    const literal = body[i]!,
      store = body[i + 1]!;
    if (store.op !== "global.set") return false;
    const target = program.globals[store.index];
    if (
      !target?.mutable ||
      !(
        (literal.op === "f64.const" && target.type.kind === "f64") ||
        (literal.op === "i32.const" && target.type.kind === "i32")
      )
    )
      return false;
  }
  return true;
}

function inputs(program: Program, initial: InitialValues, start: number, end: number) {
  const { types, functions, globals, tags, exports, memories, funcOrdinalToPosition, startFuncIdx } = program;
  const payload: number[] = [];
  const stores: number[] = [];
  const key = {
    methods: methodInputs(program),
    types,
    functions: functions.map((fn, index) => {
      if (!literalStores(program, fn.body)) return fn;
      stores.push(index);
      return {
        ...fn,
        body: fn.body.map((op) => {
          if (op.op !== "f64.const" && op.op !== "i32.const") return op;
          payload.push(op.value);
          return { ...op, value: 0 };
        }),
      };
    }),
    globals: globals.map((global) => {
      const { init } = global;
      if (
        init.at(-1)?.op !== "record.new" ||
        init.some((op) => op.op === "sequence.new" || op.op === "sequence.new_default")
      )
        return global;
      return {
        ...global,
        init: init.map((op) => {
          if (op.op !== "i32.const") return op;
          payload.push(op.value);
          return { ...op, value: 0 };
        }),
      };
    }),
    tags,
    exports,
    memories,
    funcOrdinalToPosition,
    startFuncIdx,
    initial,
    start,
    end,
  };
  return { key, payload, stores };
}

type Fields = Record<string, unknown>;
/** Plain instruction trees. Preserve negative zero and check every field, including optional ones. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    if (typeof a !== "number" || !Number.isNaN(a)) return true;
    const bits = new DataView(new ArrayBuffer(16));
    bits.setFloat64(0, a);
    bits.setFloat64(8, b as number);
    return bits.getBigUint64(0) === bits.getBigUint64(8);
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (!Object.hasOwn(b, k) || !same((a as Fields)[k], (b as Fields)[k])) return false;
  return true;
}

/** Host imports renumber calls in place. Neither a client nor a later hit may see a previous
 * build's modifications. Bound both the retained tree and the work of copying shared bodies. */
function snapshot<T>(tree: T): T | undefined {
  let left = 1_000_000;
  function copy(value: unknown, depth: number): unknown {
    if (--left < 0 || depth > 160) throw tooLarge;
    if (typeof value === "string") {
      left -= value.length;
      if (left < 0) throw tooLarge;
    }
    if (typeof value === "function") throw tooLarge;
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      if (value.length > left) throw tooLarge;
      return value.map((item) => copy(item, depth + 1));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) throw tooLarge;
    const out: Fields = proto === null ? Object.create(null) : {};
    for (const k in value) {
      if (k === "__proto__" || !Object.hasOwn(value, k)) throw tooLarge;
      out[k] = copy((value as Fields)[k], depth + 1);
    }
    return out;
  }
  const tooLarge = {};
  try {
    return copy(tree, 0) as T;
  } catch (error) {
    if (error !== tooLarge) throw error;
    return;
  }
}

interface Entry {
  readonly key: ReturnType<typeof inputs>["key"];
  readonly code: LinearCode;
}
interface Session {
  last?: Entry;
  payload?: readonly number[];
  changing?: boolean;
}
const sessions = new WeakMap<object, Session>();

/** A copy costs about as much as a hit saves. Wait for two successive edits of payloads
 * of the same size before taking one. This only governs retention, never agreement. */
function worthKeeping(session: Session, payload: readonly number[]) {
  const changed = session.payload?.length === payload.length && !same(session.payload, payload);
  const keep = session.changing === true && changed;
  session.payload = payload;
  session.changing = changed;
  return keep;
}

function rebound(result: LinearCode | undefined, program: Program, stores: readonly number[]) {
  if (!result) return;
  for (const index of stores) {
    // A disk snapshot may preserve a shared body. Rebind this function alone.
    const fn = result.functions![index]!;
    const current = program.functions[index]!.body;
    const body = fn.body.map((old, i) => {
      const op = current[i]!;
      return op.op === "f64.const" || op.op === "i32.const" ? { ...op } : old;
    });
    result.functions![index] = { ...fn, body };
  }
  return result;
}

function inStore(store: LinearCodeStore, program: Program, input: ReturnType<typeof inputs>, lower: Lower): LinearCode {
  const { key, stores } = input;
  const words: SavedLiterals["words"] = [];
  const values: number[] = [];
  const bodies = comparisonInputs(program.functions, words, values);
  // Restoring IR from the CLI store may change which locals share a type
  // object with a signature. The serializer remembers sharing. Give each
  // local its own type in the key without changing the compiler's objects.
  const functions = key.functions.map((original, i) => {
    // Literal global stores have their own normalization in inputs().
    const fn = original === program.functions[i] ? bodies[i]! : original;
    return fn.locals.length ? { ...fn, locals: fn.locals.map((local) => ({ ...local, type: { ...local.type } })) } : fn;
  });
  const entry = store({ ...key, functions, words });
  if (!entry) return lower(program);
  const saved = entry.read();
  if (saved) {
    const { comparisons, ...code } = saved;
    if (comparisons ? rebindLiterals(comparisons, values) : !words.length) return rebound(code, program, stores)!;
  }
  const { result, required } = observeLiterals(words, values, () =>
    lower(words.length ? { ...program, functions: bodies } : program),
  );
  if (unchanged(result, program, stores))
    entry.write(words.length ? { ...result, comparisons: { words, required } } : result);
  return result;
}

function unchanged(code: LinearCode, program: Program, stores: readonly number[]) {
  return stores.every((index) => same(code.functions?.[index]?.body, program.functions[index]!.body));
}

export function codeForImage(
  program: Program,
  initial: InitialValues,
  start: number,
  end: number,
  lower: Lower,
): LinearCode {
  const watch = watchSession();
  const store = preparedValidationEnabled() ? undefined : invocation;
  if (!watch && !store) return lower(program);
  // Bound the temporary initializer lists as well as both retained trees.
  let operations = 0;
  for (const { init } of program.globals) {
    operations += init.length + 1;
    if (operations > 100_000) return lower(program);
  }
  for (const fn of program.functions) {
    operations += fn.body.length + 1;
    if (fn.code || fn.runsLoopPasses || operations > 100_000) return lower(program);
  }
  const input = inputs(program, initial, start, end);
  if (!watch) return inStore(store!, program, input, lower);
  let session = sessions.get(watch);
  if (!session) {
    session = {};
    sessions.set(watch, session);
  }
  const { key, payload, stores } = input;
  const keep = worthKeeping(session, payload);
  const last = session.last;
  if (last && same(last.key, key)) return rebound(snapshot(last.code), program, stores) ?? lower(program);
  session.last = undefined;
  if (!keep) return lower(program);
  const saved = snapshot(key);
  const code = lower(program);
  if (saved && unchanged(code, program, stores)) {
    const kept = snapshot(code);
    if (kept) session.last = { key: saved, code: kept };
  }
  return code;
}
