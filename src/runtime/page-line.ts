// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9438) The page's end of the line to a program: `page-abi.ts` says how requests and replies cross as numbers. */
import {
  KEPT_TEXT,
  NEXT,
  OPERATIONS,
  type PageReply,
  type PageRequest,
  TAG,
  TAGS,
  type Wire,
} from "../shared/contracts/page-abi.js";

/** Collects the numbers of a request, has it answered, and hands out those of the reply. */
export function pageExchange(answer: (request: PageRequest) => PageReply): (number: number) => number {
  const read = requestReader();
  const write = replyWriter();
  let request: number[] = [];
  let reply: readonly number[] = [];
  let position = 0;
  return (number) => {
    if (number === NEXT && request.length === 0) return reply[position++]!;
    if (!Number.isNaN(number)) return request.push(number);
    const complete = request;
    // The page may call the program, which sends requests of its own, before there is an answer.
    request = [];
    reply = write(answer(read(complete)));
    position = 1;
    return reply[0]!;
  };
}

function requestReader(): (numbers: readonly number[]) => PageRequest {
  const texts: string[] = [];
  let numbers: readonly number[] = [];
  let at = 0;
  const text = (length: number): string => {
    let units = "";
    for (const end = at + length; at < end; at++) units += String.fromCharCode(numbers[at]!);
    return units;
  };
  const list = (length: number): Wire[] => {
    const values: Wire[] = [];
    for (let left = length; left > 0; left--) values.push(value());
    return values;
  };
  const bytes = (length: number): Uint8Array<ArrayBuffer> => Uint8Array.from(numbers.slice(at, (at += length)));
  /** The value whose first number is `tag + TAGS * content`. */
  function valueFrom(tag: number, content: number): Wire {
    switch (tag) {
      case TAG.null:
        return null;
      case TAG.false:
        return false;
      case TAG.true:
        return true;
      case TAG.NaN:
        return NaN;
      case TAG.number:
        return numbers[at++]!;
      case TAG.text:
        return text(content);
      case TAG.keptText:
        return (texts[texts.length] = text(content));
      case TAG.knownText:
        return texts[content]!;
      case TAG.list:
        return list(content);
      case TAG.object:
        return { o: content };
      case TAG.function:
        return { f: content };
      case TAG.error:
        return { e: value() as unknown as readonly [string, string, boolean] };
      case TAG.bytes:
        return { b: bytes(content) };
      case TAG.buffer:
        return { b: bytes(content).buffer };
      case TAG.record: {
        const entries = value() as readonly Wire[];
        const pairs = Array.from({ length: entries.length / 2 }, (_, index) => entries.slice(2 * index, 2 * index + 2));
        return { r: Object.fromEntries(pairs) as Record<string, Wire> };
      }
    }
    return undefined;
  }
  function value(): Wire {
    const head = numbers[at++]!;
    return valueFrom(head % TAGS, Math.floor(head / TAGS));
  }
  return (request) => {
    numbers = request;
    const head = numbers[0]!;
    at = 1;
    const parts: Wire[] = [OPERATIONS[head % TAGS]!, Math.floor(head / TAGS)];
    while (at < numbers.length) parts.push(value());
    return parts as unknown as PageRequest;
  };
}

function replyWriter(): (reply: PageReply) => number[] {
  const texts = new Map<string, number>();
  let numbers: number[] = [];
  const head = (tag: number, content: number): number => numbers.push(TAGS * content + tag);
  const text = (value: string): void => {
    const known = texts.get(value);
    if (known !== undefined) {
      head(TAG.knownText, known);
      return;
    }
    const isKept = value.length <= KEPT_TEXT.longest && texts.size < KEPT_TEXT.most;
    if (isKept) texts.set(value, texts.size);
    head(isKept ? TAG.keptText : TAG.text, value.length);
    for (let index = 0; index < value.length; index++) numbers.push(value.charCodeAt(index));
  };
  const list = (values: readonly Wire[]): void => {
    head(TAG.list, values.length);
    values.forEach(value);
  };
  const bytes = (content: ArrayBuffer | Uint8Array): void => {
    const isView = ArrayBuffer.isView(content);
    const view = isView ? content : new Uint8Array(content);
    head(isView ? TAG.bytes : TAG.buffer, view.length);
    for (const byte of view) numbers.push(byte);
  };
  const number = (value: number): void => {
    if (Number.isNaN(value)) head(TAG.NaN, 0);
    else numbers.push(TAG.number, value);
  };
  function value(wire: Wire): void {
    if (typeof wire === "string") text(wire);
    else if (typeof wire === "number") number(wire);
    else if (typeof wire !== "object" || wire === null)
      head(TAG[`${wire}` as "undefined" | "null" | "true" | "false"], 0);
    else if ("o" in wire) {
      head(wire.m === undefined ? TAG.object : TAG.method, wire.o);
      if (wire.m !== undefined) text(wire.m);
    } else if ("p" in wire) head(TAG.promise, wire.p);
    else if ("f" in wire) head(TAG.function, wire.f);
    else if ("e" in wire) {
      head(TAG.error, 0);
      list(wire.e);
    } else if ("b" in wire) bytes(wire.b);
    else if ("r" in wire) {
      head(TAG.record, 0);
      list(Object.entries(wire.r).flat());
    } else list(wire as readonly Wire[]);
  }
  return (reply) => {
    numbers = [];
    if ("error" in reply) {
      head(TAG.thrown, 0);
      value(reply.error);
    } else {
      value(reply.value);
      if (reply.written) list(reply.written);
    }
    return numbers;
  };
}
