// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) The bodies that hand a program's printed text to its WASI host. The text is read through the two functions a
 * module prints with in every environment, its length and one UTF-16 code unit, so they serve every way to store it.
 */
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import {
  i32Const,
  i32Local,
  ifEmpty,
  increment,
  localGet,
  localSet,
  localSlotTable,
  shifted,
  whileLoopInstrs,
} from "../../wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";

interface Body {
  readonly locals: LocalDef[];
  readonly body: Instr[];
}

const STDOUT = 1;
/** The most bytes UTF-8 needs for a code point. */
const LONGEST = 4;
const REPLACEMENT = 0xfffd;

const store = (address: number, value: Instr[]): Instr[] => [
  i32Const(address),
  ...value,
  { op: "i32.store", align: 2, offset: 0 },
];
const load = (address: number): Instr[] => [i32Const(address), { op: "i32.load", align: 2, offset: 0 }];

/** `(end) -> ()`: writes the bytes of the host area up to `end`; what the host refuses is lost, as in Node. */
export function writeBytesBody(fdWrite: number): Body {
  const end = 0;
  const { at, locals } = localSlotTable(1, { from: i32Local("from") });
  return {
    locals,
    body: [
      i32Const(HOST_AREA.bytes),
      localSet(at.from),
      ...whileLoopInstrs<Instr>([
        localGet(at.from),
        localGet(end),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 1 },
        ...store(HOST_AREA.vector, [localGet(at.from)]),
        ...store(HOST_AREA.vector + 4, [localGet(end), localGet(at.from), { op: "i32.sub" }]),
        i32Const(STDOUT),
        i32Const(HOST_AREA.vector),
        i32Const(1),
        i32Const(HOST_AREA.word),
        { op: "call", funcIdx: fdWrite },
        { op: "br_if", depth: 1 },
        localGet(at.from),
        ...load(HOST_AREA.word),
        { op: "i32.add" },
        localSet(at.from),
      ]),
    ],
  };
}

/** The code point in `point` as UTF-8 at the address in `to`, which moves behind it. */
function encodePoint(point: number, to: number): Instr[] {
  const byte = (value: Instr[]): Instr[] => [
    localGet(to),
    ...value,
    { op: "i32.store8", align: 0, offset: 0 },
    ...increment(to),
  ];
  const sequence = (length: number, lead: number): Instr[] =>
    Array.from({ length }, (_, index) => {
      const bits = shifted(point, 6 * (length - 1 - index), index === 0 ? 0xff >> (length + 1) : 0x3f);
      return byte([...bits, i32Const(index === 0 ? lead : 0x80), { op: "i32.or" }]);
    }).flat();
  const below = (bound: number, then: Instr[], otherwise: Instr[]): Instr[] => [
    localGet(point),
    i32Const(bound),
    { op: "i32.lt_u" },
    ifEmpty<Instr>(then, otherwise),
  ];
  return below(
    0x80,
    byte([localGet(point)]),
    below(0x800, sequence(2, 0xc0), below(0x10000, sequence(3, 0xe0), sequence(4, 0xf0))),
  );
}

/** Whether the code unit in `unit` is one of the 1024 surrogates from `first` on. */
const isSurrogate = (unit: number, first: number): Instr[] => [
  localGet(unit),
  i32Const(-0x400),
  { op: "i32.and" },
  i32Const(first),
  { op: "i32.eq" },
];

/** `() -> ()`: writes what was printed since the last flush; `flushed` counts the code units already written. */
export function flushBody(callees: { prepare: number; char: number; writeBytes: number }, flushed: number): Body {
  const { at, locals } = localSlotTable(0, {
    length: i32Local("length"),
    position: i32Local("position"),
    to: i32Local("to"),
    point: i32Local("point"),
    next: i32Local("next"),
  });
  const read = (into: number): Instr[] => [
    localGet(at.position),
    { op: "call", funcIdx: callees.char },
    localSet(into),
  ];
  const writeChunk: Instr[] = [localGet(at.to), { op: "call", funcIdx: callees.writeBytes }];
  const start: Instr[] = [i32Const(HOST_AREA.bytes), localSet(at.to)];
  // Past the end the program answers 0, which is no surrogate.
  const joinPair: Instr[] = [
    ...read(at.next),
    ...isSurrogate(at.next, 0xdc00),
    ifEmpty<Instr>([
      ...increment(at.position),
      localGet(at.point),
      i32Const(10),
      { op: "i32.shl" },
      localGet(at.next),
      { op: "i32.add" },
      i32Const(0x10000 - (0xd800 << 10) - 0xdc00),
      { op: "i32.add" },
      localSet(at.point),
    ]),
  ];
  return {
    locals,
    body: [
      { op: "call", funcIdx: callees.prepare },
      localSet(at.length),
      { op: "global.get", index: flushed },
      localSet(at.position),
      ...start,
      ...whileLoopInstrs<Instr>([
        localGet(at.position),
        localGet(at.length),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 1 },
        ...read(at.point),
        ...increment(at.position),
        ...isSurrogate(at.point, 0xd800),
        ifEmpty<Instr>(joinPair),
        // A surrogate that is still alone has no UTF-8 form.
        localGet(at.point),
        i32Const(-0x800),
        { op: "i32.and" },
        i32Const(0xd800),
        { op: "i32.eq" },
        ifEmpty<Instr>([i32Const(REPLACEMENT), localSet(at.point)]),
        ...encodePoint(at.point, at.to),
        localGet(at.to),
        i32Const(HOST_AREA.bytesEnd - LONGEST),
        { op: "i32.gt_u" },
        ifEmpty<Instr>([...writeChunk, ...start]),
      ]),
      ...writeChunk,
      localGet(at.length),
      { op: "global.set", index: flushed },
    ],
  };
}
