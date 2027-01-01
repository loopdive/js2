// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10817) Which reads of variables answer the function of a declaration, as nothing else is ever stored there. */
import { functionContents } from "../analysis/function-contents.js";
import { throughCarriers } from "../analysis/value-calls.js";
import type { IrFunction, IrInstr, IrInstrClosureNew, IrValueId } from "../core/nodes.js";
import { ClosureUses, declarationsAtEntry, preparesDeclarations, type OriginOf } from "./closure-uses.js";

type FunctionsRead = ReadonlyMap<IrValueId, IrInstrClosureNew>;

/** `exported` are the globals that the host can store in as well. */
export function namedFunctions(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
  originOf: OriginOf,
): (fn: IrFunction) => FunctionsRead {
  const globals = functionsInGlobals(functions, exported);
  const locals = functionsInCells(functions, originOf);
  return (fn) => {
    const read = new Map(locals.get(fn));
    for (const { result, target } of functionContents(fn).ofKind("global.get")) {
      const creation = globals.get(target.binding.bindingId);
      if (creation) read.set(result!, creation);
    }
    return read;
  };
}

function functionsInCells(
  functions: readonly IrFunction[],
  originOf: OriginOf,
): ReadonlyMap<IrFunction, FunctionsRead> {
  const read = new Map<IrFunction, Map<IrValueId, IrInstrClosureNew>>();
  let uses: ClosureUses | undefined;
  for (const owner of functions)
    for (const declaration of declarationsAtEntry(owner)) {
      uses ??= new ClosureUses(functions, originOf);
      for (const [fn, values] of uses.inspect(owner, declaration)?.reads ?? []) {
        const known = read.get(fn) ?? new Map<IrValueId, IrInstrClosureNew>();
        read.set(fn, known);
        for (const value of values) known.set(value, declaration.make);
      }
    }
  return read;
}

/** A module stores `undefined` in its variables first, and then the functions of its declarations, before its code runs. */
function functionsInGlobals(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
): ReadonlyMap<string, IrInstrClosureNew> {
  const stores = new Map<string, number>();
  const declared = new Map<string, IrInstrClosureNew>();
  for (const fn of functions) {
    const contents = functionContents(fn);
    const sets = contents.ofKind("global.set");
    if (sets.length === 0) continue;
    for (const { target } of sets)
      stores.set(target.binding.bindingId, (stores.get(target.binding.bindingId) ?? 0) + 1);
    const made = throughCarriers(fn, new Map(contents.ofKind("closure.new").map((make) => [make.result!, make])));
    const empty = new Set<string>();
    for (const instr of fromEntry(fn)) {
      if (!declares(instr)) break;
      if (instr.kind !== "global.set") continue;
      const creation = made.get(instr.value);
      if (!creation) empty.add(instr.target.binding.bindingId);
      else if (empty.has(instr.target.binding.bindingId)) declared.set(instr.target.binding.bindingId, creation);
    }
  }
  return new Map([...declared].filter(([id]) => stores.get(id) === 2 && !exported.has(id)));
}

/** What `fn` runs first, also inside of a `try`: a job queue puts the start of each module in one. */
function* fromEntry(fn: IrFunction): Iterable<IrInstr> {
  for (const instr of fn.blocks[0]!.instrs) {
    if (instr.kind === "try") return yield* instr.body;
    yield instr;
  }
}

const declares = (instr: IrInstr): boolean =>
  instr.kind === "global.set" ||
  instr.kind === "closure.new" ||
  instr.kind === "coerce.to_externref" ||
  preparesDeclarations(instr);
