// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { INSTR_WIDTH, ReOp } from "../../contracts/regexp-bytecode.js";
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import {
  add,
  block,
  br,
  brIf,
  c,
  eq,
  eqz,
  geU,
  get as read,
  if_,
  inc,
  loop,
  mul,
  ne,
  or,
  resolveLabels,
  set as write,
  shl,
  shrU,
  sub,
  type X,
} from "./regexp-pattern-compiler/dsl.js";

/** Read a program word at a flat array index, relative to the instruction start. */
export function programWord(type: TypeHandle, program: X, at: X, offset: number): X {
  return [...program, ...(offset ? add(at, c(offset)) : at), { op: "sequence.get", type }];
}

/**
 * Search checks residues modulo 32. The pattern compiler can keep exact
 * ASCII ranges for assertions. Both discard incomplete proofs.
 */
export function alternativeStarts(
  type: TypeHandle,
  program: X,
  classes: X,
  entry: X,
  {
    cursor,
    resume,
    budget,
    mask,
    ranges,
  }: { cursor: number; resume: number; budget: number; mask: number; ranges: number },
  mode: "search" | { outer: number; begin: X; include: (low: X, high: X) => X },
): X {
  const word = (offset: number, at = read(cursor)) => programWord(type, program, at, offset);
  const target = (offset: number) => mul(word(offset), c(INSTR_WIDTH));
  const check = (at: X, last = INSTR_WIDTH - 1) =>
    brIf("unknown", geU(add(at, c(last)), [...program, { op: "sequence.length" }]));
  const checkTable = (index: X) => brIf("unknown", geU(index, [...classes, { op: "sequence.length" }]));
  const is = (op: ReOp) => eq(word(0), c(op));
  const search = mode === "search";
  const include = (unit: X) => (search ? write(mask, or(read(mask), shl(c(1), unit))) : mode.include(unit, unit));
  // Rotate a contiguous run of bits into place, wrapping at residue 31.
  // A range of 32 units or more would accept every candidate.
  const table = (index: X): X => [...classes, ...index, { op: "sequence.get", type }];
  const high = add(word(1), mul(read(ranges), c(2)));
  const low = sub(high, c(1));
  const width = sub(table(high), table(low));
  const bits: X = [...shrU(c(-1), sub(c(31), width)), ...table(low), { op: "i32.rotl" }];
  const takeClass = [
    ...brIf("unknown", ne(word(0), c(ReOp.CLASS))),
    ...brIf("unknown", word(2)),
    ...checkTable(word(1)),
    ...write(ranges, table(word(1))),
    ...brIf("unknown", geU(read(ranges), read(budget))),
    ...checkTable(high),
    ...write(budget, sub(read(budget), read(ranges))),
    ...if_(
      read(ranges),
      loop("range", [
        ...(search
          ? [...brIf("unknown", geU(width, c(31))), ...write(mask, or(read(mask), bits))]
          : mode.include(table(low), table(high))),
        ...inc(ranges, -1),
        ...brIf("range", read(ranges)),
      ]),
    ),
  ];
  // A lookaround can itself exhaust the execution budget. Only step over
  // a one-unit assertion with no captures or alternatives.
  const assertion = [
    ...check(target(1), 2 * INSTR_WIDTH - 1),
    ...brIf("unknown", geU(word(0, target(1)), c(ReOp.CLASS + 1))),
    ...brIf("unknown", ne(word(INSTR_WIDTH, target(1)), c(ReOp.MATCH))),
  ];
  // A forward lookahead uses its mask only before the end of the subject.
  // A non-multiline end anchor cannot succeed there, so contributes no units.
  const consuming = if_(is(ReOp.CHAR), include(word(1)), takeClass);
  const collect = search ? consuming : if_(is(ReOp.EOL), brIf("unknown", word(1)), consuming);
  // Search keeps one pending right arm. At pattern compilation time a
  // second local also handles a choice behind a one-unit assertion.
  const pending = search ? resume : mode.outer;
  const save = search ? [] : write(mode.outer, read(resume));
  const pop = search ? write(resume, c(-1)) : [...write(resume, read(mode.outer)), ...write(mode.outer, c(-1))];
  return resolveLabels(
    block("finished", [
      ...block("unknown", [
        ...brIf("unknown", ne(word(0, entry), c(ReOp.SPLIT))),
        ...write(cursor, entry),
        ...write(resume, c(-1)),
        ...(search ? [] : write(mode.outer, c(-1))),
        ...write(budget, c(search ? 16 : 64)),
        ...(search ? write(mask, c(0)) : mode.begin),
        ...loop("arm", [
          ...brIf("unknown", eqz(read(budget))),
          ...inc(budget, -1),
          ...check(read(cursor)),
          ...if_(is(ReOp.SPLIT), [
            ...brIf("unknown", ne(read(pending), c(-1))),
            ...save,
            ...write(resume, target(2)),
            ...write(cursor, target(1)),
            ...br("arm"),
          ]),
          ...if_(or(is(search ? ReOp.SAVE : ReOp.WBOUND), is(ReOp.LOOKAROUND)), [
            ...if_(is(ReOp.LOOKAROUND), assertion),
            ...inc(cursor, INSTR_WIDTH),
            ...br("arm"),
          ]),
          ...collect,
          ...if_(eq(read(resume), c(-1)), br("finished")),
          ...write(cursor, read(resume)),
          ...pop,
          ...br("arm"),
        ]),
      ]),
      ...write(mask, c(0)),
    ]),
  );
}
