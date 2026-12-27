// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10122) The waiters of all threads in one doubly linked list, in the order of their waits. The specification has a list for
 * each address (§25.4.1); a waiter here names its own. A free record is in a second list, through `next`.
 */
import type { SharedBytesFunction } from "../../../shared/contracts/shared-bytes.js";
import { get, i32, I32, op, set, when } from "../../../wasm/model/instruction-builders.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import {
  allocateWords,
  assign,
  at,
  atomic,
  type Body,
  field,
  guarded,
  load,
  type Place,
  store,
  WORD,
} from "./shared-words.js";

const RECORD = { next: 0, previous: 4, address: 8, mailbox: 12, woken: 16, size: 24 } as const;

const link = (local: number, name: keyof typeof RECORD): Instr[] => load(field(local, RECORD[name]));
const setLink = (local: number, name: keyof typeof RECORD, value: readonly Instr[]): Instr[] =>
  store(field(local, RECORD[name]), value);

/** Takes the record in `waiter` out of the list; `next` and `previous` are locals for it. */
const unlink = (waiter: number, next: number, previous: number): Instr[] => [
  ...assign(next, link(waiter, "next")),
  ...assign(previous, link(waiter, "previous")),
  get(previous),
  when(setLink(previous, "next", [get(next)]), store(at(WORD.first), [get(next)])),
  get(next),
  when(setLink(next, "previous", [get(previous)]), store(at(WORD.last), [get(previous)])),
];

/** `while (local) body`. */
const whileSet = (local: number, body: Instr[]): Instr => ({
  op: "block",
  blockType: { kind: "empty" },
  body: [
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [get(local), op("i32.eqz"), { op: "br_if", depth: 1 }, ...body, { op: "br", depth: 0 }],
    },
  ],
});

/** A thread that cannot even wait has no room for anything else either. */
const orStop = (local: number): Instr[] => [get(local), op("i32.eqz"), when([op("unreachable")])];

/** Milliseconds as nanoseconds; without end from about 292 years on. */
const nanoseconds = (milliseconds: Instr[]): Instr[] => [
  ...milliseconds,
  { op: "f64.const", value: 1e6 },
  op("f64.mul"),
  op("i64.trunc_sat_f64_s"),
];

/** The word that the waiters of this instance are woken through, which the first who asks for it takes. */
const MAILBOX: { readonly get: Instr; readonly set: Instr } = {
  get: { op: "global.get", index: 0 },
  set: { op: "global.set", index: 0 },
};
/** `fresh` is a local for it. */
const openMailbox = (fresh: number): Instr[] => [
  MAILBOX.get,
  op("i32.eqz"),
  when([...guarded(allocateWords([i32(8)], fresh)), ...orStop(fresh), get(fresh), MAILBOX.set]),
];
const mailbox: Place = { base: [MAILBOX.get], offset: 0 };

/** `own` calls another function of the module. */
export function listBodies(own: (name: SharedBytesFunction) => Instr) {
  const enlist = (): Body => {
    const [address, size, expected, waiter, last, isExpected] = [0, 1, 2, 3, 4, 5];
    const isAsExpected = [get(address), get(size), own("read"), get(expected), op("i64.eq")];
    return {
      locals: [I32, I32, I32],
      body: [
        ...openMailbox(last),
        // An address outside the memory traps here.
        ...[...isAsExpected, op("drop")],
        ...guarded([
          ...assign(isExpected, isAsExpected),
          get(isExpected),
          when([
            ...assign(waiter, load(at(WORD.free))),
            get(waiter),
            when(store(at(WORD.free), link(waiter, "next")), allocateWords([i32(RECORD.size)], waiter)),
            get(waiter),
            when([
              ...assign(last, load(at(WORD.last))),
              ...setLink(waiter, "next", [i32(0)]),
              ...setLink(waiter, "previous", [get(last)]),
              ...setLink(waiter, "address", [get(address)]),
              ...setLink(waiter, "mailbox", [MAILBOX.get]),
              ...setLink(waiter, "woken", [i32(0)]),
              get(last),
              when(setLink(last, "next", [get(waiter)]), store(at(WORD.first), [get(waiter)])),
              ...store(at(WORD.last), [get(waiter)]),
            ]),
          ]),
        ]),
        get(isExpected),
        when(orStop(waiter)),
        get(waiter),
      ],
    };
  };
  const notify = (): Body => {
    const [address, most, woken, waiter, next, previous, box] = [0, 1, 2, 3, 4, 5, 6];
    const wake: Instr[] = [
      ...unlink(waiter, next, previous),
      ...assign(box, link(waiter, "mailbox")),
      ...setLink(waiter, "woken", [i32(1)]),
      ...atomic("i32.atomic.rmw.add", field(box, 0), [i32(1)]),
      op("drop"),
      ...atomic("memory.atomic.notify", field(box, 0), [i32(-1)]),
      op("drop"),
      ...assign(woken, [get(woken), i32(1), op("i32.add")]),
    ];
    return {
      locals: Array<typeof I32>(5).fill(I32),
      body: [
        ...guarded([
          ...assign(waiter, load(at(WORD.first))),
          whileSet(waiter, [
            // Its record may be free as soon as it is woken.
            ...assign(next, link(waiter, "next")),
            ...[...link(waiter, "address"), get(address), op("i32.eq")],
            ...[get(woken), op("f64.convert_i32_u"), get(most), op("f64.lt"), op("i32.and")],
            when(wake),
            ...assign(waiter, [get(next)]),
          ]),
        ]),
        get(woken),
      ],
    };
  };
  const leave = (): Body => {
    const [waiter, woken, next, previous] = [0, 1, 2, 3];
    return {
      locals: [I32, I32, I32],
      body: [
        ...guarded([
          ...assign(woken, link(waiter, "woken")),
          get(woken),
          op("i32.eqz"),
          when(unlink(waiter, next, previous)),
          ...setLink(waiter, "next", load(at(WORD.free))),
          ...store(at(WORD.free), [get(waiter)]),
        ]),
        get(woken),
      ],
    };
  };
  return {
    enlist: enlist(),
    notify: notify(),
    leave: leave(),
    isWoken: { body: link(0, "woken") },
    mail: { locals: [I32], body: [...openMailbox(0), ...load(mailbox)] },
    // Whoever sleeps has asked for the mail before.
    sleep: { body: [...atomic("memory.atomic.wait32", mailbox, [get(0)], nanoseconds([get(1)])), op("drop")] },
  } satisfies Partial<Record<SharedBytesFunction, Body>>;
}
