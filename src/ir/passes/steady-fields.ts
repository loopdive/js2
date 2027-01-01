// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10899) A constructor makes its instance and then fills it:
 *
 *     a = new C(prototype, null); a.items = list;   →   a = new C(prototype, list);
 *
 * As long as nothing else has the instance in between, that is the same. A field that nothing in the program writes then
 * has one value for as long as its object is there, so a read of it is the same in front of a loop or behind a call.
 */
import { functionContents } from "../analysis/function-contents.js";
import { irValueTypes } from "../analysis/value-types.js";
import {
  collectUses,
  mapArray,
  type IrFunction,
  type IrInstr,
  type IrInstrClassGet,
  type IrInstrClassNew,
  type IrInstrClassSet,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { type IrClassShape, irTypeEquals } from "../core/types.js";
import { isViewOf } from "./instance-uses.js";
import { withBuffers } from "./rewriting.js";

type Buffer = readonly IrInstr[];

/** A new instance whose first uses only store into it. */
interface Opening {
  readonly creation: IrInstrClassNew;
  /** The views of it, and the stores. */
  readonly uses: IrInstr[];
  /** How many of the `uses` there were with the last store. */
  filled: number;
}

const fieldIndex = (shape: IrClassShape, { fieldName }: IrInstrClassSet): number =>
  shape.fields.findIndex(({ name }) => name === fieldName);

/** What the instances that `buffer` makes are filled with before anything else has them. */
function openingsIn(buffer: Buffer, types: ReadonlyMap<IrValueId, IrType>): readonly Opening[] {
  const openings: Opening[] = [];
  /** The instances that nothing else has yet, by the values that hold them. */
  const open = new Map<IrValueId, Opening>();
  const close = ({ creation, uses }: Opening): void => {
    for (const { result } of [creation, ...uses]) if (result !== null) open.delete(result);
  };
  /** The instance that could have been made with what `instr` stores into it. */
  const filledBy = (instr: IrInstr): Opening | undefined => {
    const opening = instr.kind === "class.set" ? open.get(instr.value) : undefined;
    if (!opening || instr.kind !== "class.set" || open.get(instr.newValue) === opening) return;
    const field = opening.creation.shape.fields[fieldIndex(opening.creation.shape, instr)];
    return field && irTypeEquals(types.get(instr.newValue)!, field.type) ? opening : undefined;
  };
  for (const instr of buffer) {
    const filled = filledBy(instr);
    for (const value of open.size > 0 ? collectUses(instr, { deep: true }) : []) {
      const opening = open.get(value);
      if (!opening || opening === filled) continue;
      if (isViewOf(opening.creation.shape, instr)) {
        opening.uses.push(instr);
        open.set(instr.result!, opening);
      } else close(opening);
    }
    if (filled) filled.filled = filled.uses.push(instr);
    if (instr.kind === "class.new" && !instr.target) {
      const opening = { creation: instr, uses: [], filled: 0 };
      openings.push(opening);
      open.set(instr.result!, opening);
    }
  }
  return openings.filter(({ filled }) => filled > 0);
}

/** The instance with what `filling` stores into it, and the views of it. */
function filledInstance(creation: IrInstrClassNew, filling: Buffer): Buffer {
  const args = [...creation.args];
  for (const set of filling) if (set.kind === "class.set") args[fieldIndex(creation.shape, set)] = set.newValue;
  return [{ ...creation, args }, ...filling.filter(({ kind }) => kind !== "class.set")];
}

/** `fn` with each instance made where the last of its first values was stored, and with these values. */
function withFilledInstances(fn: IrFunction): IrFunction {
  const contents = functionContents(fn);
  if (contents.ofKind("class.set").length === 0 || contents.ofKind("class.new").length === 0) return fn;
  const types = irValueTypes(fn);
  return withBuffers(fn, (buffer) => {
    const moved = new Map<IrInstr, Buffer>();
    for (const { creation, uses, filled } of openingsIn(buffer, types)) {
      const filling = uses.slice(0, filled);
      for (const gone of [creation, ...filling]) moved.set(gone, []);
      moved.set(filling.at(-1)!, filledInstance(creation, filling));
    }
    return moved.size === 0 ? buffer : buffer.flatMap((instr) => moved.get(instr) ?? [instr]);
  });
}

/** The names of the fields that `functions` write, and of those that a constructor behind a `class.new` may write. */
function writtenFields(functions: readonly IrFunction[]): ReadonlySet<string> {
  const written = new Set<string>();
  for (const contents of functions.map(functionContents)) {
    for (const { fieldName } of contents.ofKind("class.set")) written.add(fieldName);
    for (const { target, shape } of contents.ofKind("class.new"))
      if (target) for (const { name } of shape.fields) written.add(name);
  }
  return written;
}

/** `functions`, which are all of a program, with a mark at each read of a field that nothing writes. */
export function steadyFields(functions: readonly IrFunction[]): readonly IrFunction[] {
  const filled = mapArray(functions, withFilledInstances);
  const written = writtenFields(filled);
  const isSteady = (instr: IrInstr) => instr.kind === "class.get" && !written.has(instr.fieldName);
  const marked = (instr: IrInstr) => (isSteady(instr) ? ({ ...instr, isSteady: true } as IrInstrClassGet) : instr);
  return mapArray(filled, (fn) => withBuffers(fn, (buffer) => mapArray(buffer, marked)));
}
