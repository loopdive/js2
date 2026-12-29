// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9449) The page's end of the line to a program: `page-abi.ts` says how requests and replies cross as numbers. */
import {
  KEPT_TEXT,
  NEXT,
  OPERATIONS,
  type PageReply,
  type PageRequest,
  REPLY,
  SHORT,
  START,
  TAG,
  TAGS,
  type Wire,
  type WireError,
} from "../shared/contracts/page-abi.js";

const disagree = (): never => {
  throw new Error("The page and the program disagree about what crossed between them");
};

/** Strings travel in request order beside the headers. Finish decoding a
 * request before answering it, since the answer may reenter this instance. */
export class PageStrings {
  private incoming: string[] = [];
  private outgoing: string[] = [];
  private read = 0;
  private written = 0;

  resetRequest(): void {
    this.incoming.length = this.read = 0;
  }
  resetReply(): void {
    this.outgoing.length = this.written = 0;
  }
  take(length: number): string {
    const value = this.incoming[this.read++];
    return value?.length === length ? value : disagree();
  }
  put(value: string): void {
    this.outgoing.push(value);
  }
  readonly exchange = (value: string | null): string | null => {
    if (value === null) {
      const result = this.outgoing[this.written++] ?? disagree();
      if (this.written === this.outgoing.length) this.resetReply();
      return result;
    }
    if (typeof value !== "string") return disagree();
    this.incoming.push(value);
    return null;
  };
}

/** Collects the numbers of a request, has it answered, and hands out those of the reply. */
export function pageExchange(
  answer: (request: PageRequest) => PageReply,
  strings?: PageStrings,
): (number: number) => number {
  const texts: string[] = [];
  const read = requestReader(texts, strings);
  const writer = replyWriter(strings);
  let request: number[] = [];
  let reply: readonly number[] = [];
  let position = 0;
  let isStarted = false;
  // The page can call the program again before answering this request.
  const respond = (packet: PageRequest): number => {
    // A short request also supersedes any interrupted stream.
    if (request.length) request.length = 0;
    strings?.resetRequest();
    reply = writer.write(answer(packet));
    position = 1;
    return reply[0]!;
  };
  const send = (): number => {
    if (!request.length) return disagree();
    const head = START - request[0]!;
    const tag = head % TAGS;
    const lastReply = Math.floor(tag / OPERATIONS.length);
    if (lastReply === REPLY.none && isStarted)
      throw new Error("Another instance uses these imports already. Build imports for each instance");
    isStarted = true;
    writer.settle(lastReply === REPLY.read);
    const operation = OPERATIONS[tag % OPERATIONS.length]!;
    return respond(read(request, operation, Math.floor(head / TAGS)));
  };
  return (number) => {
    if (number >= 0) return request.push(number);
    if (number === NEXT) return position < reply.length ? reply[position++]! : disagree();
    if (Number.isNaN(number)) return send();
    if (number <= SHORT.start) {
      if (!isStarted || !Number.isSafeInteger(number)) return disagree();
      writer.settle(true);
      return respond(shortRequest(SHORT.start - number, texts));
    }
    strings?.resetRequest();
    request = [number];
    return SHORT.start;
  };
}

function shortValue(slot: number, texts: readonly string[]): Wire {
  return slot < SHORT.text ? slot - 1 : (texts[slot - SHORT.text] ?? disagree());
}

function shortRequest(code: number, texts: readonly string[]): PageRequest {
  const header = code / SHORT.member;
  const object = Math.floor(code / SHORT.object);
  const op = OPERATIONS[(code / SHORT.operation) & (TAGS - 1)] ?? disagree();
  const member = texts[header & (SHORT.slot - 1)] ?? disagree();
  const a = (code / SHORT.slot) & (SHORT.slot - 1);
  const b = code & (SHORT.slot - 1);
  if (!a) return b ? disagree() : ([op, object, member] as PageRequest);
  const first = shortValue(a, texts);
  if (!b) return [op, object, member, first] as PageRequest;
  return [op, object, member, first, shortValue(b, texts)] as PageRequest;
}

/** Reads the values that follow the first number of a request. */
function requestReader(texts: string[], strings?: PageStrings) {
  let numbers: readonly number[] = [];
  let at = 0;
  const text = (length: number): string => {
    if (strings) return strings.take(length);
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
      case TAG.undefined:
        return undefined;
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
      case TAG.negative:
        return -numbers[at++]!;
      case TAG.text:
        return text(content);
      case TAG.keptText:
        return (texts[content] = text(numbers[at++]!));
      case TAG.knownText:
        return texts[content] ?? disagree();
      case TAG.list:
        return list(content);
      case TAG.object:
        return { o: content };
      case TAG.function:
        return { f: content };
      case TAG.listener:
        return { l: value() as number };
      case TAG.error:
        return { e: value() as unknown as WireError };
      case TAG.bigint:
        return { n: value() as string };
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
    return disagree();
  }
  function value(): Wire {
    const head = numbers[at++]!;
    return valueFrom(head % TAGS, Math.floor(head / TAGS));
  }
  return (request: readonly number[], operation: PageRequest[0], object: number): PageRequest => {
    numbers = request;
    at = 1;
    const owner =
      operation === "call" && numbers[at]! % TAGS === TAG.method ? Math.floor(numbers[at++]! / TAGS) : undefined;
    const name = value();
    if (typeof name !== "string") return disagree();
    const member = owner === undefined ? name : { o: owner, m: name };
    // Build the common short tuples without growing an array. A nested call
    // can start immediately, so the decoded arguments belong to this request.
    if (at >= numbers.length) return [operation, object, member] as PageRequest;
    const first = value();
    if (at >= numbers.length) return [operation, object, member, first] as PageRequest;
    const values: [PageRequest[0], number, typeof member, ...Wire[]] = [operation, object, member, first, value()];
    while (at < numbers.length) values.push(value());
    return values as PageRequest;
  };
}

/** These values have no payload. Their tag is the entire word. */
function flag(value: null | undefined | boolean): number {
  return value === null ? TAG.null : value === undefined ? TAG.undefined : value ? TAG.true : TAG.false;
}

interface ReplyWriter {
  write(reply: PageReply): number[];
  /** Says whether the program read the last reply, and with it the new texts. */
  settle(isRead: boolean): void;
}

function replyWriter(strings?: PageStrings): ReplyWriter {
  const texts = new Map<string, number>();
  let newTexts: [text: string, number: number][] = [];
  let textCount = 0;
  let numbers: number[] = [];
  const head = (tag: number, content: number): number => numbers.push(TAGS * content + tag);
  const text = (value: string): void => {
    const known = texts.get(value);
    if (known !== undefined) {
      head(TAG.knownText, known);
      return;
    }
    if (value.length <= KEPT_TEXT.longest && textCount < KEPT_TEXT.most) {
      newTexts.push([value, textCount]);
      head(TAG.keptText, textCount++);
      numbers.push(value.length);
    } else head(TAG.text, value.length);
    if (strings) {
      strings.put(value);
      return;
    }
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
    else if (typeof wire !== "object" || wire === null) head(flag(wire), 0);
    else if ("o" in wire) {
      head(wire.m === undefined ? TAG.object : TAG.method, wire.o);
      if (wire.m !== undefined) text(wire.m);
    } else if ("p" in wire) head(TAG.promise, wire.p);
    else if ("i" in wire) head(TAG.iterator, wire.i);
    else if ("f" in wire) head(TAG.function, wire.f);
    else if ("e" in wire) {
      head(TAG.error, 0);
      list(wire.e);
    } else if ("n" in wire) {
      head(TAG.bigint, 0);
      text(wire.n);
    } else if ("b" in wire) bytes(wire.b);
    else if ("r" in wire) {
      head(TAG.record, 0);
      list(Object.entries(wire.r).flat());
    } else list(wire as readonly Wire[]);
  }
  const write = (reply: PageReply): number[] => {
    strings?.resetReply();
    if ("error" in reply) {
      numbers = [TAG.thrown];
      value(reply.error);
      return numbers;
    }
    const result = reply.value;
    const call = "written" in reply;
    const written = call ? reply.written : undefined;
    // Calls always answer with a second value, even without byte writeback.
    if (written === undefined && (result === null || result === undefined || typeof result === "boolean")) {
      const tag = flag(result);
      numbers = call ? [tag, TAG.undefined] : [tag];
    } else {
      numbers = [];
      value(result);
      if (call) value(written);
    }
    return numbers;
  };
  const settle = (isRead: boolean): void => {
    if (newTexts.length === 0) return;
    if (isRead) for (const [text, number] of newTexts) texts.set(text, number);
    newTexts = [];
  };
  return { write, settle };
}
