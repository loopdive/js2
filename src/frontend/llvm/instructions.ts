// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the instructions of a function. */
import { isCast, type LlvmReader } from "./reader.js";
import type { Instruction, LlvmType, Value } from "./syntax.js";
import type { Token } from "./tokens.js";

const BINARY = new Set("add sub mul udiv sdiv urem srem shl lshr ashr and or xor fadd fsub fmul fdiv frem".split(" "));
/** What can stand before a call and its result. */
const CALL_WORDS = new Set("tail musttail notail call fastcc ccc coldcc dso_local".split(" "));

type Read = (reader: LlvmReader, word: Token) => Instruction;

/** An operand of the type that the one before has. */
function another(reader: LlvmReader, type: LlvmType): Value {
  reader.expect(",");
  return { type, operand: reader.operand(type) };
}

function following(reader: LlvmReader): Value {
  reader.expect(",");
  return reader.value();
}

function label(reader: LlvmReader): string {
  reader.expect("label");
  return reader.name("local");
}

const binary: Read = (reader, { text }) => {
  reader.skipFlags();
  const left = reader.value();
  return { kind: "binary", operator: text, left, right: another(reader, left.type) };
};

const compare: Read = (reader) => {
  reader.skipFlags();
  const predicate = reader.name("word");
  const left = reader.value();
  return { kind: "compare", predicate, left, right: another(reader, left.type) };
};

const cast: Read = (reader, { text }) => {
  reader.skipFlags();
  const value = reader.value();
  reader.expect("to");
  return { kind: "cast", operator: text, value, to: reader.type() };
};

const call: Read = (reader) => {
  reader.skipWords(CALL_WORDS);
  reader.skipFlags();
  reader.attributes();
  const type = reader.type();
  const callee = reader.operand({ kind: "pointer", space: 0 });
  reader.expect("(");
  const passed = reader.list(")", () => reader.value());
  return { kind: "call", callee, returns: type.kind === "function" ? type.returns : type, arguments: passed };
};

/** Calls that can end with an exception end a block; the program ends where one is thrown. */
const invoke: Read = (reader, word) => {
  const called = call(reader, word) as Extract<Instruction, { kind: "call" }>;
  while (!reader.takes("to")) reader.take();
  return { ...called, next: label(reader) };
};

function path(reader: LlvmReader): Value[] {
  const indexes: Value[] = [];
  while (reader.takes(",")) {
    if (reader.next.kind !== "number") break;
    const value = BigInt(reader.integer());
    indexes.push({ type: { kind: "integer", bits: 32 }, operand: { kind: "integer", value } });
  }
  return indexes;
}

const READERS: Readonly<Record<string, Read>> = {
  icmp: compare,
  fcmp: compare,
  call,
  tail: call,
  musttail: call,
  notail: call,
  invoke,
  fneg: (reader) => {
    reader.skipFlags();
    return { kind: "negate", value: reader.value() };
  },
  freeze: (reader) => ({ kind: "freeze", value: reader.value() }),
  select: (reader) => {
    reader.skipFlags();
    return { kind: "select", condition: reader.value(), then: following(reader), else: following(reader) };
  },
  load: (reader) => {
    reader.takes("volatile");
    return { kind: "load", type: reader.type(), address: following(reader) };
  },
  store: (reader) => {
    reader.takes("volatile");
    return { kind: "store", value: reader.value(), address: following(reader) };
  },
  getelementptr: (reader) => {
    reader.skipFlags();
    const of = reader.type();
    const base = following(reader);
    const indexes: Value[] = [];
    while (reader.takes(",") && !reader.next.text.startsWith("!")) indexes.push(reader.value());
    return { kind: "address", of, base, indexes };
  },
  alloca: (reader, { line }) => {
    const type = reader.type();
    let [count, alignment]: [Value | undefined, number] = [undefined, 4];
    while (reader.takes(",") && reader.next.line === line) {
      if (reader.takes("align")) alignment = reader.integer();
      else count = reader.value();
    }
    return { kind: "allocate", type, count, alignment };
  },
  phi: (reader) => {
    reader.skipFlags();
    const type = reader.type();
    const arm = () => {
      reader.expect("[");
      const value: Value = { type, operand: reader.operand(type) };
      reader.expect(",");
      const from = reader.name("local");
      reader.expect("]");
      return { value, from };
    };
    const incoming = [arm()];
    while (reader.takes(",") && reader.next.text === "[") incoming.push(arm());
    return { kind: "phi", type, incoming };
  },
  extractvalue: (reader) => ({ kind: "extract", from: reader.value(), path: path(reader) }),
  insertvalue: (reader) => ({
    kind: "insert",
    into: reader.value(),
    value: following(reader),
    path: path(reader),
  }),
  extractelement: (reader) => ({ kind: "extract", from: reader.value(), path: [following(reader)] }),
  insertelement: (reader) => ({
    kind: "insert",
    into: reader.value(),
    value: following(reader),
    path: [following(reader)],
  }),
  shufflevector: (reader) => ({
    kind: "shuffle",
    left: reader.value(),
    right: following(reader),
    mask: following(reader),
  }),
  landingpad: (reader) => ({ kind: "landing", type: reader.type() }),
  br: (reader) => {
    if (reader.next.text === "label") return { kind: "jump", to: label(reader) };
    const condition = reader.value();
    reader.expect(",");
    const then = label(reader);
    reader.expect(",");
    return { kind: "branch", condition, then, else: label(reader) };
  },
  switch: (reader) => {
    const value = reader.value();
    reader.expect(",");
    const otherwise = label(reader);
    reader.expect("[");
    const cases: { value: bigint; to: string }[] = [];
    while (!reader.takes("]")) {
      reader.type();
      const found = BigInt(reader.name("number"));
      reader.expect(",");
      cases.push({ value: found, to: label(reader) });
    }
    return { kind: "switch", value, otherwise, cases };
  },
  ret: (reader) => {
    const type = reader.type();
    return { kind: "return", value: type.kind === "void" ? undefined : { type, operand: reader.operand(type) } };
  },
  resume: () => ({ kind: "unreachable" }),
  unreachable: () => ({ kind: "unreachable" }),
};

export function readInstruction(reader: LlvmReader): Instruction {
  const word = reader.take();
  const read = BINARY.has(word.text) ? binary : isCast(word.text) ? cast : READERS[word.text];
  return read ? read(reader, word) : reader.fail("an instruction that is supported", word);
}
