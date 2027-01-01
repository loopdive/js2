// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The walk through one function for `local-reference-facts.ts`: what holds before each row, and which tests that saves. */
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { writtenLocal } from "../../../wasm/physical/packed-lists.js";
import type { Entry, FunctionFacts, ListWalk } from "./function-references.js";
import type { OpName, ReferenceAnalysis } from "./reference-analysis.js";
import { operandEffect, trackOperands } from "./reference-operands.js";
import {
  type Condition,
  fact,
  forgetMutable,
  fork,
  type Label,
  newValue,
  type Proof,
  record,
  reference,
  type State,
  type Value,
} from "./reference-proofs.js";
import { isRead, type Transfer, transferReference } from "./reference-transfer.js";

const EXITS: ReadonlySet<OpName> = new Set<OpName>(["br", "br_if", "br_table", "br_on_non_null", "try_table"]);
const RETURNS: ReadonlySet<OpName> = new Set<OpName>([
  "return",
  "return_call",
  "return_call_indirect",
  "function.tail_call",
]);

/** What a test answers for a value of which `proof` holds. */
function answerOf({ subtype, excludes }: ReferenceAnalysis, proof: Proof, { test, type }: Condition) {
  if (test === "null") return proof.nonNull === undefined ? undefined : !proof.nonNull;
  if (proof.nonNull === false) return test === "nullable-type";
  if (subtype(proof.type, type) && (test === "nullable-type" || proof.nonNull === true)) return true;
  if (excludes(proof, type) && (test === "type" || proof.nonNull === true)) return false;
  return undefined;
}

/** A null or type test. The constant takes its place where the value that it tests is not needed. */
function testReference(ctx: FunctionFacts, row: number, state: State, last: Value, { from, out }: ListWalk) {
  const { code } = ctx.analysis;
  const op = code.name(row);
  const asked: Condition = {
    value: last,
    test: op === "object.is_null" ? "null" : code.isMarked(row, "nullable") ? "nullable-type" : "type",
    type: op === "object.is" ? code.word(row, 0) : undefined,
  };
  const known = answerOf(ctx.analysis, fact(state, last), asked);
  const condition: Condition = { ...asked, known };
  const producer = out.at(-1);
  if (known === undefined || producer === undefined) return { condition };
  const made = typeof producer === "number" ? code.name(producer) : producer.op;
  if (producer !== row - 1 && !(made === "local.get" && row > from && code.name(row - 1) === "record.get"))
    return { condition };
  // An unreplaced record.get must still consume its receiver and may trap.
  if (made === "record.get") out.push({ op: "drop" });
  else if (made === "local.get") out.pop();
  else if (made === "local.tee" && typeof producer === "number") {
    out.pop();
    out.push({ ...code.instruction(producer), op: "local.set", index: code.word(producer, 0) });
  } else return { condition };
  return { condition, output: constant(known) };
}

const constant = (value: boolean): NeutralInstr => ({ op: "i32.const", value: Number(value) });

/** Whether two references are the same. `beneath` is the left one, and its push is right before the right one's. */
function compareReferences(
  { analysis: { code, excludes, globals } }: FunctionFacts,
  row: number,
  state: State,
  beneath: Value,
  last: Value,
  { from, out }: ListWalk,
) {
  const left = fact(state, beneath);
  const right = fact(state, last);
  const same = beneath === last || (left.global !== undefined && left.global === right.global);
  const different =
    (left.nonNull === true || right.nonNull === true) &&
    (left.nonNull === false || right.nonNull === false || excludes(left, right.type) || excludes(right, left.type));
  if (!same && !different) return {};
  const condition: Condition = { known: same };
  const nameAt = (at: number) => (at < from ? undefined : code.name(at));
  if (!isRead(nameAt(row - 1)) || out.at(-1) !== row - 1) return { condition };
  out.pop(); // The plain right-hand read and its result are dead.
  const producer = row - 2;
  const op = nameAt(producer);
  if (isRead(op) && out.at(-1) === producer) out.pop();
  else {
    const nonNull = left.global !== undefined && globals[left.global]?.nonNull === true;
    const isCast = op === "object.as" && code.word(producer, 0) === COMPARABLE_OBJECT;
    // The right operand is already comparable, and we know the two
    // are identical. A nullable COMPARABLE_OBJECT cast is total;
    // a non-null guard still needs an independent non-null proof.
    const isTotal =
      same && ((isCast && code.isMarked(producer, "nullable")) || (nonNull && (op === "object.non_null" || isCast)));
    if (isTotal && out.at(-1) === producer && out.at(-2) === row - 3 && isRead(nameAt(row - 3))) out.splice(-2);
    else out.push({ op: "drop" }); // Preserve a trap, store or call on the left.
  }
  return { condition, output: constant(same) };
}

type Outcome = { state: State | undefined; last?: Value };

/** Walks a list and what is nested in it from `input`, and where `ctx` emits, writes what the list becomes. */
export function referenceScanner(ctx: FunctionFacts) {
  const { shared, referenceStores, calls } = ctx.contents;
  const { code, results, refined, strengthen, contains, localsWritten } = ctx.analysis;
  const { emit, followed, result } = ctx;
  const labels: Label[] = [];
  /** `state` leaves for the label `depth`, or for the function's end, with the reference `payload`. */
  function leave(depth: number, state: State, payload?: Value) {
    const target = labels[labels.length - 1 - depth];
    if (target) record(target, state, payload);
    else result(payload && fact(state, payload));
  }

  function weakened(s: State, list: number, loop = false) {
    const out = fork(s);
    forgetMutable(out);
    const type = loop && emit ? ctx.analysis.graph.truth?.type : undefined;
    let flags: Set<number> | undefined;
    for (const index of localsWritten(list)) {
      const value = type !== undefined && s.locals.get(index);
      const entry = value && fact(s, value);
      if (entry && entry.nonNull && entry.type === type) (flags ??= new Set()).add(index);
      out.locals.delete(index);
    }
    if (!flags) return out;
    // Every store, including nested arms, must consume a proved call result
    // in the same list. Only the Boolean type survives, never the entry alias.
    code.some(list, (row) => {
      const index = writtenLocal(code, row);
      if (index === undefined || !flags.has(index)) return false;
      const call = calls.get(row - 1);
      const proof = call && row < code.end(call.list) && code.is(row - 1, "call") && results[call.target];
      if (!proof || !proof.nonNull || proof.type !== type) flags.delete(index);
      return !flags.size;
    });
    for (const index of flags) out.locals.set(index, newValue({ type, nonNull: true }));
    return out;
  }

  /** A list that is not walked: only what it writes and where it may leave to count. */
  function skip(list: number, input: State): Outcome {
    const state = weakened(input, list);
    const escapes = contains(list, EXITS);
    if (escapes) for (const target of labels) record(target, state);
    if (escapes || contains(list, RETURNS)) result();
    return { state };
  }

  function nest(row: number, state: State, condition: Condition | undefined): Outcome {
    const { instr, nested } = code.kept(row)!;
    if (instr.op !== "if" && instr.op !== "block" && instr.op !== "loop") throw new Error("not a nesting instruction");
    const [first, otherwise] = nested;
    const declared = instr.blockType.kind === "val" ? reference(instr.blockType.type) : undefined;
    const target: Label = instr.op === "loop" ? { loop: true } : { floor: declared?.initial };
    // Merge fallthrough results and explicit label branches separately.
    // A loop's label is its header, so only normal fallthrough produces
    // the loop's result; backedges are already handled by weakened().
    const exit: Label = target.loop ? { floor: declared?.initial } : target;
    labels.push(target);
    if (instr.op === "if") {
      const yes = scan(first!, refined(state, condition, true));
      const without = refined(state, condition, false);
      const no = otherwise === undefined ? { state: without } : scan(otherwise, without);
      record(exit, yes.state, yes.last);
      record(exit, no.state, no.last);
    } else {
      const body = scan(first!, instr.op === "loop" ? weakened(state, first!, true) : state);
      record(exit, body.state, body.last);
    }
    labels.pop();
    const last = declared && (exit.result ? newValue(strengthen(declared.initial, exit.result)) : declared);
    return { state: exit.incoming, last };
  }

  /** What stays of `state` behind a branch that is taken only where `condition` holds. */
  function branch(row: number, state: State, condition: Condition | undefined, payload?: Value): State | undefined {
    const depth = code.word(row, 0);
    const taken = labels[labels.length - 1 - depth]?.loop ? undefined : refined(state, condition, true);
    if (taken) leave(depth, taken, payload);
    return refined(state, condition, false);
  }

  /** `row` ends the way through its list with `last` on top. */
  function exit(row: number, op: OpName, state: State, last: Value | undefined) {
    if (op === "br") leave(code.word(row, 0), state, last);
    else if (op === "return") result(last && fact(state, last));
    else if (RETURNS.has(op)) result();
    const table = code.part(row);
    if (table?.op === "br_table") for (const depth of [table.defaultDepth, ...table.targets]) leave(depth, state);
  }

  /** Catchers can observe writes preceding a throw and try_table can leave an enclosing block. */
  function enterTry(row: number, state: State) {
    forgetMutable(state);
    for (const inner of code.nestedIn(row)) {
      for (const index of localsWritten(inner)) state.locals.delete(index);
      if (contains(inner, RETURNS)) result();
    }
    result();
    for (const target of labels) record(target, state);
  }

  function scan(list: number, input: State | undefined): Outcome {
    if (!input) return { state: undefined };
    if (shared.has(list) || labels.length > 96) return skip(list, input);
    const [from, to] = [code.start(list), code.end(list)];
    const stores = referenceStores.has(list);
    const operands = stores || (!emit && followed.lists.has(list)) ? [] : undefined;
    const walk: ListWalk = { from, out: [], operands, open: true, dirty: false };
    let state: State | undefined = input;
    let last: Value | undefined;
    let beneath: Value | undefined;
    let condition: Condition | undefined;
    for (let row = from; row < to; row++) {
      if (!state) {
        if (emit) for (; row < to; row++) walk.out.push(row);
        break;
      }
      // In non-store buffers, only argument analysis tracks the operand suffix.
      // Use the same local proof in both analysis and emission.
      const top: Value | undefined = stores ? walk.operands!.at(-1) : last;
      const op = code.name(row);
      let done: Partial<Transfer> & { condition?: Condition } = {};
      switch (op) {
        case "object.same":
          // Only a plain RHS push leaves the prior top in second place.
          // In particular a call, tee or structured multi-result can never
          // create a penultimate operand witness in this one-value scan.
          if (beneath && last) done = compareReferences(ctx, row, state, beneath, last, walk);
          break;
        case "object.is_null":
        case "object.is":
          if (last) done = testReference(ctx, row, state, last, walk);
          break;
        case "i32.const":
          done = { condition: { known: (code.word(row, 0) | 0) !== 0 } };
          break;
        case "i32.eqz":
          if (condition) {
            const known: boolean | undefined = condition.known === undefined ? undefined : !condition.known;
            done = { condition: { ...condition, inverted: !condition.inverted, known } };
          }
          break;
        case "if":
        case "block":
        case "loop": {
          const outcome: Outcome = nest(row, state, condition);
          state = outcome.state;
          done = { value: outcome.last };
          break;
        }
        case "br_if":
          // The condition was on top and the prior result is unknown.
          state = branch(row, state, condition);
          break;
        case "br_on_non_null":
          // It transfers the tested reference itself.
          state = branch(row, state, last && { value: last, test: "null", inverted: true }, last);
          break;
        case "br":
        case "br_table":
        case "return":
        case "return_call_indirect":
        case "function.tail_call":
        case "throw":
        case "rethrow":
        case "unreachable":
          exit(row, op, state, last);
          state = undefined;
          break;
        case "try_table":
          enterTry(row, state);
          break;
        case "sequence.scan":
          // A scan computes in variables of its own, which may hold a value of the caller before it.
          for (const inner of code.nestedIn(row)) for (const index of localsWritten(inner)) state.locals.delete(index);
          break;
        default: {
          const transfer: Transfer = transferReference(ctx, row, state, top, walk);
          state = transfer.state;
          done = transfer;
        }
      }
      if (operands) trackOperands(operands, done.signatureEffect ?? operandEffect(code, row), done.value);
      if (emit) walk.out.push(done.output ?? row);
      walk.dirty ||= done.output !== undefined;
      beneath = isRead(op) ? last : undefined;
      last = done.value;
      condition = done.condition;
    }
    finish(list, walk);
    return { state, last };
  }

  /** Writes the list, with each value that a later read needs kept in a local. */
  function finish(list: number, walk: ListWalk) {
    walk.open = false;
    const { out, dirty, tees } = walk;
    if (tees)
      code.rewrite(
        list,
        out.flatMap((entry, position): Entry[] => {
          const index = tees.get(position);
          return index === undefined ? [entry] : [entry, { op: "local.tee", index }];
        }),
      );
    else if (dirty) code.rewrite(list, out);
  }

  return scan;
}
