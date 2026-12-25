// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) The bodies that hand a program's text to its WASI host. The text is read through a function that answers one of
 * its UTF-16 code units, as every program has one for what it prints, so they serve every way to store it.
 */
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import {
  equals,
  i32Const,
  i32Local,
  ifEmpty,
  increment,
  localGet,
  localSet,
  localSlotTable,
  localTee,
  whileLoopInstrs,
} from "../../wasmgc/values/emit-idioms.js";
import {
  HIGH_SURROGATE,
  joinSurrogates,
  LOW_SURROGATE,
  masked,
  utf8Sequence,
} from "../../wasmgc/values/utf8-encode-instrs.js";
import { HOST_AREA, storeAt } from "./host-area.js";
import { waitForWrite } from "./host-wait.js";

interface Body {
  readonly locals: LocalDef[];
  readonly body: Instr[];
}

/** The host's numbers for the two streams a program writes to. */
export const STREAM = { output: 1, error: 2 } as const;
/** `errno`: the call would block. */
const ERRNO_AGAIN = 6;
/** The most bytes UTF-8 needs for a code point. */
const LONGEST = 4;
const REPLACEMENT = 0xfffd;

const load = (address: number): Instr[] => [i32Const(address), { op: "i32.load", align: 2, offset: 0 }];

/**
 * `(end, stream) -> (failed)`: writes the bytes of the host area up to `end`. A pipe that is full for now is waited for; whatever
 * else the host refuses is lost.
 */
export function writeBytesBody(callees: { fdWrite: number; pollOneoff: number }): Body {
  const [end, stream] = [0, 1];
  const { at, locals } = localSlotTable(2, { from: i32Local("from"), error: i32Local("error") });
  const failed: Instr[] = [i32Const(1), { op: "return" }];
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
        ...storeAt("i32.store", HOST_AREA.vector, [localGet(at.from)]),
        ...storeAt("i32.store", HOST_AREA.vector + 4, [localGet(end), localGet(at.from), { op: "i32.sub" }]),
        ...storeAt("i32.store", HOST_AREA.word, [i32Const(0)]),
        localGet(stream),
        i32Const(HOST_AREA.vector),
        i32Const(1),
        i32Const(HOST_AREA.word),
        { op: "call", funcIdx: callees.fdWrite },
        localTee(at.error),
        ifEmpty<Instr>(
          [
            ...equals(at.error, ERRNO_AGAIN),
            { op: "i32.eqz" },
            ifEmpty<Instr>(failed),
            ...waitForWrite(localGet(stream), callees.pollOneoff),
            ifEmpty<Instr>(failed),
          ],
          [
            ...load(HOST_AREA.word),
            { op: "i32.eqz" },
            // Taking nothing without an error, a host would do so forever.
            ifEmpty<Instr>(failed),
            localGet(at.from),
            ...load(HOST_AREA.word),
            { op: "i32.add" },
            localSet(at.from),
          ],
        ),
      ]),
      i32Const(0),
    ],
  };
}

/** `(stream) -> ()`: writes the text the program keeps, which `forget` then drops. */
export const flushBody = (callees: { prepare: number; writeText: number }, forget: Instr[]): Body => ({
  locals: [],
  body: [{ op: "call", funcIdx: callees.prepare }, localGet(0), { op: "call", funcIdx: callees.writeText }, ...forget],
});

/** `(length, stream) -> ()`: writes the text of so many code units that `char` answers. */
export function writeTextBody(callees: { char: number; writeBytes: number }): Body {
  const [length, stream] = [0, 1];
  const { at, locals } = localSlotTable(2, {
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
  const putByte = (octet: Instr[]): Instr[] => [
    localGet(at.to),
    ...octet,
    { op: "i32.store8", align: 0, offset: 0 },
    ...increment(at.to),
  ];
  const start: Instr[] = [i32Const(HOST_AREA.bytes), localSet(at.to)];
  /** Whether the host refused the chunk stays on the stack. */
  const writeChunk: Instr[] = [
    localGet(at.to),
    localGet(stream),
    { op: "call", funcIdx: callees.writeBytes },
    ...start,
  ];
  // Past the end the program answers 0, which is no surrogate.
  const joinPair: Instr[] = [
    ...read(at.next),
    ...masked(at.next, 0xfc00, LOW_SURROGATE),
    ifEmpty<Instr>([...increment(at.position), ...joinSurrogates(at.point, at.next, at.point)]),
  ];
  return {
    locals,
    body: [
      ...start,
      ...whileLoopInstrs<Instr>([
        localGet(at.position),
        localGet(length),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 1 },
        ...read(at.point),
        ...increment(at.position),
        ...masked(at.point, 0xfc00, HIGH_SURROGATE),
        ifEmpty<Instr>(joinPair),
        // A surrogate that is still alone has no UTF-8 form.
        ...masked(at.point, 0xf800, HIGH_SURROGATE),
        ifEmpty<Instr>([i32Const(REPLACEMENT), localSet(at.point)]),
        ...utf8Sequence(at.point, putByte),
        localGet(at.to),
        i32Const(HOST_AREA.end - LONGEST),
        { op: "i32.gt_u" },
        // The rest would follow a gap.
        ifEmpty<Instr>([...writeChunk, { op: "br_if", depth: 2 }]),
      ]),
      ...writeChunk,
      { op: "drop" },
    ],
  };
}
