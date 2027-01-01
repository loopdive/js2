// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A function whose `body` is made when it is asked for, as its instructions are kept in another form (see
 * `stored-bodies.ts`). The first read of `body` keeps the objects that it makes. A step over all functions of a large
 * program reads them with what is here instead, so that only one body at a time is there as objects.
 */
import type { Instr } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";

const makers = new WeakMap<object, () => Instr[]>();
const OWN = { enumerable: true, configurable: true };

type FunctionHead = Omit<WasmFunction, "body">;

/** `fn` with the body that `make` makes, each time another one. */
export function storeBody<F extends FunctionHead>(fn: F, make: () => Instr[]): F {
  const settle = (value: Instr[]): Instr[] => {
    makers.delete(fn);
    Object.defineProperty(fn, "body", { value, writable: true, ...OWN });
    return value;
  };
  makers.set(fn, make);
  return Object.defineProperty(fn, "body", { get: () => settle(make()), set: settle, ...OWN });
}

export const isStored = (fn: FunctionHead): boolean => makers.has(fn);

/** The body of `fn` for one look, to read only. A stored body stays stored: each look makes other instructions of it. */
export const lookAtBody = <I extends LoweredInstr>(fn: WasmFunction<I>): I[] =>
  (makers.get(fn)?.() as I[] | undefined) ?? fn.body;

/**
 * Has `change` write to the body of `fn`: now, or to each that is made of a stored one. Equal parts of stored bodies, such
 * as block types, are one object in every look and function, so `change` is one that can be made again and to all.
 */
export function changeBody(fn: WasmFunction, change: (body: Instr[]) => void): void {
  const make = makers.get(fn);
  if (!make) {
    change(fn.body);
    return;
  }
  storeBody(fn, () => {
    const body = make();
    change(body);
    return body;
  });
}

/** A function like `fn`, with what `change` makes of its body: now, or of a stored one at each look. */
export function withChangedBody(
  fn: WasmFunction<LoweredInstr>,
  change: (body: LoweredInstr[]) => Instr[],
): WasmFunction {
  const make = makers.get(fn);
  return make ? storeBody(headOf(fn) as WasmFunction, () => change(make())) : { ...fn, body: change(fn.body) };
}

/** All of `fn` but its body, which stays stored. */
export const headOf = <I extends LoweredInstr>(fn: WasmFunction<I>): FunctionHead => {
  const fields = Object.keys(fn).filter((key) => key !== "body") as (keyof FunctionHead)[];
  return Object.fromEntries(fields.map((key) => [key, fn[key]])) as unknown as FunctionHead;
};
