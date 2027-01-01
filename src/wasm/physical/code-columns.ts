// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9923) The code of a program as columns of 32-bit words, for the passes that look for something in it. A row is one
// instruction, a list is one buffer of them, and both are named by their place. A list that several instructions share
// is there once, and so is a list that a pass left as it was: a pass makes new lists for what it changes, and only
// those are written down here. Beside its rows a list says which operations and functions occur anywhere below it, so
// that a search passes over the code that holds nothing of what it looks for.
//
// Whoever searches gets the places as a list of rows and goes over them in a plain loop. The columns say what is there;
// the instruction object itself is needed only by a pass that writes a new one.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { claimWords, withRoomFor, withRows } from "../../shared/contracts/word-memory.js";
import { nests, walkChildren } from "../model/instruction-walk.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import { STABLE_FUNC_BASE } from "./function-handles.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { opNumber } from "./operation-numbers.js";

export type Code = readonly NeutralInstr[];
type OpName = NeutralInstr["op"];

const CALL = opNumber("call");
const RETURN_CALL = opNumber("return_call");
const FUNCTION_VALUE = opNumber("function.value");

/** The words per list that say what is below it: a bit per operation, and a bit per group of function handles. */
const OP_WORDS = 2;
const NAME_WORDS = 4;
const BELOW_WORDS = OP_WORDS + NAME_WORDS;
/** All operations with a later number share the last bit. */
const LAST_OP_BIT = OP_WORDS * 32 - 1;

const opBit = (op: number): number => (op < LAST_OP_BIT ? op : LAST_OP_BIT);
const nameBit = (handle: number): number =>
  OP_WORDS * 32 + (Math.imul(handle, 0x9e3779b1) >>> (32 - Math.log2(NAME_WORDS * 32)));

/** Per row. `list` and `first` lead from a row to its place in its list. */
export interface RowColumns {
  op: Int32Array;
  /** What the instruction names first: a local, global, function, type or label, or the 32 bits of an i32 constant. */
  operand: Int32Array;
  /** The field of a record access, the length of a `sequence.new_fixed`. */
  detail: Int32Array;
  /** The nested lists: `nestedCount` places in `nested` from `firstNested`. */
  firstNested: Int32Array;
  nestedCount: Int32Array;
  list: Int32Array;
}

/** Per list. */
interface ListColumns {
  first: Int32Array;
  length: Int32Array;
  /** The last search that came by. */
  visit: Int32Array;
}

const FIRST_ROOM = 1 << 12;

class CodeColumns {
  readonly rows: RowColumns;
  readonly lists: ListColumns;
  below = claimWords(FIRST_ROOM * BELOW_WORDS);
  nested = claimWords(FIRST_ROOM);
  /** For TypeScript only: the buffers the lists were read from. */
  readonly buffers: NeutralInstr[][] = [];
  readonly listOf = new Map<Code, number>();
  /** What `localsWritten` answered, per list. */
  readonly written = new Map<number, readonly number[]>();
  rowCount = 0;
  nestedCount = 0;
  visits = 0;

  constructor() {
    const column = () => claimWords(FIRST_ROOM);
    this.rows = {
      op: column(),
      operand: column(),
      detail: column(),
      firstNested: column(),
      nestedCount: column(),
      list: column(),
    };
    this.lists = { first: column(), length: column(), visit: column() };
  }

  /** The rows of `buffer`, without what is nested in them. */
  addList(buffer: NeutralInstr[]): number {
    const list = this.buffers.push(buffer) - 1;
    this.listOf.set(buffer, list);
    const { lists } = this;
    if (list === lists.first.length) {
      [lists.first, lists.length, lists.visit] = withRows([lists.first, lists.length, lists.visit], list * 2);
      [this.below] = withRows([this.below], list * 2 * BELOW_WORDS);
    }
    const first = this.rowCount;
    lists.first[list] = first;
    lists.length[list] = buffer.length;
    this.rowCount += buffer.length;
    this.makeRoomForRows();
    const { op, operand, detail, list: owner } = this.rows;
    const { below } = this;
    const words = list * BELOW_WORDS;
    for (let at = 0; at < buffer.length; at++) {
      const instr = buffer[at]!;
      const row = first + at;
      const number = opNumber(instr.op);
      op[row] = number;
      owner[row] = list;
      operand[row] = operandOf(instr);
      detail[row] = detailOf(instr);
      setBit(below, words, opBit(number));
      if (number === CALL || number === RETURN_CALL || number === FUNCTION_VALUE)
        setBit(below, words, nameBit(operand[row]!));
    }
    return list;
  }

  private makeRoomForRows(): void {
    const { rows } = this;
    [rows.op, rows.operand, rows.detail, rows.firstNested, rows.nestedCount, rows.list] = withRoomFor(
      [rows.op, rows.operand, rows.detail, rows.firstNested, rows.nestedCount, rows.list],
      this.rowCount,
    );
  }

  addNested(row: number, count: number): number {
    const first = this.nestedCount;
    this.nestedCount += count;
    if (this.nestedCount > this.nested.length) [this.nested] = withRows([this.nested], this.nested.length * 2);
    this.rows.firstNested[row] = first;
    this.rows.nestedCount[row] = count;
    return first;
  }
}

function setBit(words: Int32Array, start: number, bit: number): void {
  words[start + (bit >>> 5)]! |= 1 << (bit & 31);
}

function operandOf(instr: NeutralInstr): number {
  switch (instr.op) {
    case "local.get":
    case "local.set":
    case "local.tee":
    case "global.get":
    case "global.set":
      return instr.index;
    case "call":
    case "return_call":
      return instr.funcIdx;
    case "function.value":
      return instr.function;
    case "i32.const":
      return instr.value;
    case "br":
    case "br_if":
      return instr.depth;
    case "sequence.copy":
      return instr.to;
    default:
      return "type" in instr && typeof instr.type === "number" ? instr.type : 0;
  }
}

function detailOf(instr: NeutralInstr): number {
  switch (instr.op) {
    case "record.get":
    case "record.set":
      return instr.field;
    case "sequence.new_fixed":
      return instr.length;
    default:
      return 0;
  }
}

let columns = new CodeColumns();

/** Gives up what is written down. The passes over one program share the columns, and nobody needs them afterwards. */
export function forgetCode(): void {
  columns = new CodeColumns();
}

/** So many rows, and the instructions they were read from, take about 100 MB. */
const MANY_ROWS = 1_000_000;

/**
 * (#10739) For between two passes, the first of which wrote most of the code anew: what is written down keeps the code
 * before it alive. Of a small program it stays, because the next pass asks for some of it again.
 */
export function forgetMuchCode(): void {
  if (columns.rowCount >= MANY_ROWS) forgetCode();
}

/** What `passes` over one program answer. What they write down is given up behind them, also where they fail. */
export function forgettingCode<R>(passes: () => R): R {
  try {
    return passes();
  } finally {
    forgetCode();
  }
}

/** The lists {@link describe} is at, the innermost last. */
const unwritten: NeutralInstr[][] = [];
const noteUnwritten = (buffer: NeutralInstr[]): void => {
  if (!columns.listOf.has(buffer)) unwritten.push(buffer);
};
const innerLists: number[] = [];
const noteInner = (buffer: NeutralInstr[]): void => void innerLists.push(columns.listOf.get(buffer)!);

/** Writes down `root` and all that is nested in it, the inner lists first. It takes no JavaScript stack: code can be nested deeply. */
function describe(root: NeutralInstr[]): number {
  noteUnwritten(root);
  while (unwritten.length) {
    const depth = unwritten.length;
    const buffer = unwritten[depth - 1]!;
    for (let at = 0; at < buffer.length; at++) walkChildren(buffer[at]!, noteUnwritten);
    if (unwritten.length > depth) continue;
    unwritten.length--;
    // Two instructions can wait for the same list.
    if (!columns.listOf.has(buffer)) writeList(buffer);
  }
  return columns.listOf.get(root)!;
}

/** Writes down `buffer`, whose inner lists are complete. */
function writeList(buffer: NeutralInstr[]): void {
  const list = columns.addList(buffer);
  const first = columns.lists.first[list]!;
  for (let at = 0; at < buffer.length; at++) {
    const instr = buffer[at]!;
    if (!nests(instr)) continue;
    innerLists.length = 0;
    walkChildren(instr, noteInner);
    const start = columns.addNested(first + at, innerLists.length);
    const { below, nested } = columns;
    for (let i = 0; i < innerLists.length; i++) {
      const child = innerLists[i]!;
      nested[start + i] = child;
      for (let word = 0; word < BELOW_WORDS; word++)
        below[list * BELOW_WORDS + word] = below[list * BELOW_WORDS + word]! | below[child * BELOW_WORDS + word]!;
    }
  }
}

function nestedBuffers(instr: NeutralInstr): NeutralInstr[][] {
  const found: NeutralInstr[][] = [];
  walkChildren(instr, (child) => found.push(child));
  return found;
}

/** With the self-checks on: what is written down is what `root` still holds, unless `alone` also in nested lists. */
function assertUnchanged(root: Code, alone = false): void {
  const { rows, lists, listOf, nested } = columns;
  const pending = [root];
  const seen = new Set<Code>();
  const changed = (): never => {
    throw new Error("code columns: code changed in place after a pass asked what it contains");
  };
  for (let code = pending.pop(); code; code = pending.pop()) {
    if (seen.has(code)) continue;
    seen.add(code);
    const list = listOf.get(code) ?? changed();
    if (lists.length[list] !== code.length) changed();
    for (let at = 0; at < code.length; at++) {
      const instr = code[at]!;
      const row = lists.first[list]! + at;
      const inner = nestedBuffers(instr);
      if (
        rows.op[row] !== opNumber(instr.op) ||
        rows.operand[row] !== (operandOf(instr) | 0) ||
        rows.detail[row] !== detailOf(instr) ||
        rows.nestedCount[row] !== inner.length ||
        inner.some((child, i) => nested[rows.firstNested[row]! + i] !== listOf.get(child))
      )
        changed();
      if (!alone) pending.push(...inner);
    }
  }
}

/** The list of `body`, written down now unless it already is. */
function listFor(body: Code): number {
  const known = columns.listOf.get(body);
  if (known === undefined) return describe(body as NeutralInstr[]);
  if (preparedValidationEnabled()) assertUnchanged(body);
  return known;
}

/** Resolved function indices; one that is `undefined` stands for no function. */
export type Targets = Iterable<number | undefined> | ReadonlyMap<number, unknown>;

/** What a pass looks for: any of these operations, and calls and values of these functions. */
export interface Sought {
  /** Per operation number, whether each instruction of it counts. */
  readonly ops: Uint8Array;
  /** The functions a call or a tail call counts for, by every handle that names them. */
  readonly callees: ReadonlySet<number>;
  readonly values: ReadonlySet<number>;
  /** What of `below` a list with a match has. */
  readonly mask: Int32Array;
}

/** The ways an instruction can name one of `targets`: by its index, and by the stable handles that lead to it. */
function handlesOf(mod: PhysicalModuleStorage<unknown>, targets: Targets): Set<number> {
  const handles = new Set<number>();
  for (const target of targets instanceof Map ? targets.keys() : targets) if (target !== undefined) handles.add(target);
  if (!handles.size) return handles;
  const imported = mod.imports.filter(({ desc }) => desc.kind === "func").length;
  const indices = [...handles];
  const wanted = new Set(indices.map((index) => index - imported));
  mod.funcOrdinalToPosition.forEach((position, ordinal) => {
    if (wanted.has(position)) handles.add(STABLE_FUNC_BASE + ordinal);
  });
  return handles;
}

export function seek(ops: readonly OpName[]): Sought;
export function seek(
  ops: readonly OpName[],
  mod: PhysicalModuleStorage<unknown>,
  targets: { calls?: Targets; values?: Targets },
): Sought;
export function seek(
  ops: readonly OpName[],
  mod?: PhysicalModuleStorage<unknown>,
  { calls = [], values = [] }: { calls?: Targets; values?: Targets } = {},
): Sought {
  const numbers = ops.map(opNumber);
  const wanted = new Uint8Array(Math.max(-1, ...numbers) + 1);
  const mask = new Int32Array(BELOW_WORDS);
  for (const number of numbers) {
    wanted[number] = 1;
    setBit(mask, 0, opBit(number));
  }
  const callees = mod ? handlesOf(mod, calls) : new Set<number>();
  const taken = mod ? handlesOf(mod, values) : new Set<number>();
  for (const handle of [...callees, ...taken]) setBit(mask, 0, nameBit(handle));
  return { ops: wanted, callees, values: taken, mask };
}

const mayHold = (list: number, { mask }: Sought): boolean => {
  const { below } = columns;
  for (let word = 0; word < BELOW_WORDS; word++) if (below[list * BELOW_WORDS + word]! & mask[word]!) return true;
  return false;
};

// An opcode query on a flat record can rule out a match without decoding
// its operands. In particular this need not read any of a text's code units.
function excludesRecord(body: Code, sought: Sought) {
  if (body[body.length - 1]?.op !== "record.new" || preparedValidationEnabled()) return false;
  for (const { op } of body) {
    if (op !== "i32.const" && op !== "object.null" && op !== "sequence.new_fixed" && op !== "record.new") return false;
    if (sought.ops[opNumber(op)]) return false;
  }
  return true;
}

/** False only for code that holds nothing of what is `sought`, at any depth. */
export function mayContain(body: Code, sought: Sought): boolean {
  const known = columns.listOf.get(body);
  if (known === undefined && excludesRecord(body, sought)) return false;
  const found = mayHold(known ?? describe(body as NeutralInstr[]), sought);
  // After a yes the caller goes on and asks about the nested lists itself.
  if (known !== undefined && preparedValidationEnabled()) assertUnchanged(body, found);
  return found;
}

/**
 * The rows of `body` that are `sought`, at any depth and in the order of the code: an instruction, then what is nested
 * in it, then the next one. A list that several instructions share is looked at where the first of them is.
 * `walkInstructionDag` can take such a list later: there an instruction claims all its lists before the first is walked.
 */
export function rowsOf(body: Code, sought: Sought): number[] {
  return search(body, sought, false);
}

/** Whether `body` holds anything `sought`, at any depth. */
export function contains(body: Code, sought: Sought): boolean {
  return search(body, sought, true).length > 0;
}

function search(body: Code, sought: Sought, onlyFirst: boolean): number[] {
  const found: number[] = [];
  if (excludesRecord(body, sought)) return found;
  const root = listFor(body);
  const { nested, lists } = columns;
  const { op, operand, firstNested, nestedCount } = columns.rows;
  const { ops, callees, values } = sought;
  const visit = ++columns.visits;
  /** What is left to do, the next one last: a list to enter, as `-1 - list`, or the rest of one, as its end and row. */
  const waiting = [-1 - root];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    let row = next;
    let end: number;
    if (next < 0) {
      const list = -1 - next;
      if (lists.visit[list] === visit || !mayHold(list, sought)) continue;
      lists.visit[list] = visit;
      row = lists.first[list]!;
      end = row + lists.length[list]!;
    } else end = waiting.pop()!;
    while (row < end) {
      const number = op[row]!;
      if (
        ops[number] ||
        ((number === CALL || number === RETURN_CALL) && callees.has(operand[row]!)) ||
        (number === FUNCTION_VALUE && values.has(operand[row]!))
      ) {
        found.push(row);
        if (onlyFirst) return found;
      }
      const count = nestedCount[row]!;
      const inner = firstNested[row]!;
      row++;
      if (!count) continue;
      if (row < end) waiting.push(end, row);
      for (let i = count - 1; i >= 0; i--) waiting.push(-1 - nested[inner + i]!);
      break;
    }
  }
  return found;
}

/** The lists nested in `body` that several instructions share, or one of them twice. */
export function sharedIn(body: Code): Set<NeutralInstr[]> {
  const shared = new Set<NeutralInstr[]>();
  const root = listFor(body);
  const { nested, lists, buffers } = columns;
  const { firstNested, nestedCount } = columns.rows;
  const visit = ++columns.visits;
  const waiting = [root];
  lists.visit[root] = visit;
  for (let list = waiting.pop(); list !== undefined; list = waiting.pop()) {
    const end = lists.first[list]! + lists.length[list]!;
    for (let row = lists.first[list]!; row < end; row++) {
      const last = firstNested[row]! + nestedCount[row]!;
      for (let at = firstNested[row]!; at < last; at++) {
        const child = nested[at]!;
        if (lists.visit[child] === visit) shared.add(buffers[child]!);
        else {
          lists.visit[child] = visit;
          waiting.push(child);
        }
      }
    }
  }
  return shared;
}

/** The columns the rows of a search are in. A list written down later can move them: ask again behind every search. */
export const codeRows = (): Readonly<RowColumns> => columns.rows;

/** Tells whether a body holds one of `ops`, at any depth. */
export function holding(...ops: OpName[]): (body: Code) => boolean {
  const sought = seek(ops);
  return (body) => contains(body, sought);
}

/** Tells whether a body calls a function of `mod` whose resolved index is one of `targets`, tail calls included. */
export function callersOf(mod: PhysicalModuleStorage<unknown>, targets: Targets): (body: Code) => boolean {
  const sought = seek([], mod, { calls: targets });
  return (body) => contains(body, sought);
}

/** Tells whether a body takes a function of `mod` whose resolved index is one of `targets` as a value. */
export function holdersOf(mod: PhysicalModuleStorage<unknown>, targets: Targets): (body: Code) => boolean {
  const sought = seek([], mod, { values: targets });
  return (body) => contains(body, sought);
}

const FUNCTION_VALUES = seek(["function.value"]);

/** What the `function.value` instructions of `body` name, as written. */
export function valuesIn(body: Code): number[] {
  const rows = rowsOf(body, FUNCTION_VALUES);
  const { operand } = columns.rows;
  return rows.map((row) => operand[row]!);
}

/** Where the instruction of a row stands: the buffer, its place in it, and the instruction itself. */
export function siteAt(row: number): { readonly ops: NeutralInstr[]; readonly i: number; readonly op: NeutralInstr } {
  const ops = columns.buffers[columns.rows.list[row]!]!;
  const i = row - columns.lists.first[columns.rows.list[row]!]!;
  return { ops, i, op: ops[i]! };
}

export const LOCAL_READS = seek(["local.get"]);
export const LOCAL_WRITES = seek(["local.set", "local.tee"]);

/** The locals that `body` writes, at any depth. */
export function localsWritten(body: Code): readonly number[] {
  const list = listFor(body);
  let locals = columns.written.get(list);
  if (!locals) {
    const rows = rowsOf(body, LOCAL_WRITES);
    const { operand } = columns.rows;
    locals = [...new Set(rows.map((row) => operand[row]!))];
    columns.written.set(list, locals);
  }
  return locals;
}
