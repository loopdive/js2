// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) The path a computed specifier of an `import()` names in the program, for the loader that compares it with the
 * paths of the program's modules (`modules/dynamic-import-lowering.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, statementIf } from "./dynamic-value-types.js";
import { startText } from "./slot-instrs.js";
import { codeUnitAt, substringText } from "./string-operands.js";
import { positions } from "./string-positions.js";

type Call = Extract<IrInstr, { kind: "call" }>;
const [DOT, SLASH] = [".", "/"].map((unit) => unit.charCodeAt(0)) as [number, number];

/** The reads of the string carrier `text` this module compares code units with, each appended to `body`. */
function unitTests(b: ObjectStaticBuilders, body: IrInstr[], text: IrValueId) {
  const p = positions(b.fresh, body);
  const unit = (at: IrValueId): IrValueId => codeUnitAt(b, body, text, at);
  return { p, unit, isDot: (at: IrValueId): IrValueId => p.inRange(unit(at), DOT, 1) };
}

/** `IR_DYN_IMPORTED_PATH(specifier, directory)`: a specifier that is not relative is its own path, which no module has. */
export function importedPath(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [specifier, directory] = instr.args as [IrValueId, IrValueId];
  const instrs: IrInstr[] = [];
  const { p, unit, isDot } = unitTests(b, instrs, specifier);
  const [zero, one, two] = [0, 1, 2].map(p.constant) as [IrValueId, IrValueId, IrValueId];
  const afterDots = p.select(isDot(one), unit(two), unit(one));
  const relative = p.both(isDot(zero), p.inRange(afterDots, SLASH, 1));
  const resolved = resolvedPath(b, instr, directory, specifier);
  instrs.push(b.branch(relative, resolved, (r) => [carried(specifier, r)], instr.result!, CARRIER));
  return instrs;
}

/** The slots of the walk over a path: the text kept, the slash that ends what is unread, the directories to drop. */
interface Walk {
  readonly path: IrValueId;
  readonly kept: number;
  readonly unread: number;
  readonly drop: number;
}

/** Append the read of the position of the last slash of the string carrier `path` up to `from` to `body`. */
function lastSlash(b: ObjectStaticBuilders, body: IrInstr[], path: IrValueId, from: IrValueId): IrValueId {
  const [text, needle, at] = Array.from({ length: 3 }, b.fresh);
  body.push(b.text("/", text), carried(text, needle));
  body.push(realmCall("js.object.string-last-index-of", [path, needle, from], at));
  return at;
}

/**
 * `directory + specifier` without its `.` and `..` segments: the file's name, and before it each directory from the right
 * that no `..` drops. A `..` with no directory left stays at the root.
 */
const resolvedPath =
  (b: ObjectStaticBuilders, instr: Call, directory: IrValueId, specifier: IrValueId): Arm =>
  (result) => {
    const [before, after, joined, path, file, unread] = Array.from({ length: 6 }, b.fresh);
    const walk: Walk = {
      path,
      kept: b.slot("import path", VALUE),
      unread: b.slot("import path unread", { kind: "i32" }),
      drop: b.slot("import path dropped", { kind: "i32" }),
    };
    const start: IrInstr[] = [
      b.intrinsic(instr, "js.value.as_string", [directory], before),
      b.intrinsic(instr, "js.value.as_string", [specifier], after),
      b.concat(before, after, joined),
      carried(joined, path),
    ];
    const p = positions(b.fresh, start);
    const [zero, length] = [p.constant(0), p.length(joined)];
    const last = lastSlash(b, start, path, length);
    const cond: IrInstr[] = [readSlot(walk.unread, unread, I32)];
    const condValue = positions(b.fresh, cond).below(zero, unread);
    return [
      ...start,
      ...substringText(b, instr, path, last, length, file),
      ...startText(b, walk.kept, file),
      writeSlot(walk.unread, last),
      writeSlot(walk.drop, zero),
      { kind: "while.loop", cond, condValue, body: directoryStep(b, instr, walk), result: null, resultType: null },
      readSlot(walk.kept, result, CARRIER),
    ];
  };

/** Read the last unread directory of `walk`, with the slash before it: `.`, `..`, one to drop, or one to keep. */
function directoryStep(b: ObjectStaticBuilders, instr: Call, { path, kept, unread, drop }: Walk): IrInstr[] {
  const [end, count, name, stored, rest, longer] = Array.from({ length: 6 }, b.fresh);
  const body: IrInstr[] = [readSlot(unread, end, I32), readSlot(drop, count, I32)];
  const { p, isDot } = unitTests(b, body, path);
  const [zero, one, two] = [0, 1, 2].map(p.constant) as [IrValueId, IrValueId, IrValueId];
  const start = lastSlash(b, body, path, p.sub(end, one));
  const width = p.sub(end, start);
  const first = isDot(p.add(start, one));
  const same = p.both(first, p.inRange(width, "/.".length, 1));
  const parent = p.both(p.both(first, isDot(p.add(start, two))), p.inRange(width, "/..".length, 1));
  const dropped = p.below(zero, count);
  const left = p.select(dropped, p.sub(count, one), zero);
  const keep = [
    ...substringText(b, instr, path, start, end, name),
    readSlot(kept, stored, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [stored], rest),
    b.concat(name, rest, longer),
    ...startText(b, kept, longer),
  ];
  const next = p.select(parent, p.add(count, one), p.select(same, count, left));
  return [
    ...body,
    writeSlot(unread, start),
    writeSlot(drop, next),
    ...[same, parent, dropped].reduceRight((otherwise, test) => [statementIf(test, [], otherwise)], keep),
  ];
}
