// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's objects as a program on the IR path sees them, in JavaScript that is compiled into the program.
 * `page-abi.ts` says what it sends to the page.
 */
import {
  CONVERSION,
  EXCHANGE_CALL,
  WRITE_TEXT,
  READ_TEXT,
  SYMBOL,
  KEPT_TEXT,
  NEXT,
  operation,
  OPERATIONS,
  REPLY,
  SEND,
  SHORT,
  START,
  TAG,
  TAGS,
  WINDOW,
} from "../shared/contracts/page-abi.js";
import {
  RUN_REALM_JOBS,
  TEXT_CALL_TYPES,
  TEXT_CALLS,
  VALUE_BRIDGE_PREFIX as B,
} from "../shared/contracts/value-bridge-abi.js";
import { MAILBOX_CALLS } from "../shared/contracts/text-copy-abi.js";
import { type MemberKind, pageObjects } from "./page-objects.js";
import { errorsOf } from "./page-errors.js";
import { INSTANCES, LISTENERS, probes, PROTOTYPES, STATICS, SUBCLASSES } from "./page-classes.js";

/** The library's export through which the page calls a function of the program. */
export const CALLED_BY_PAGE = `${B}call_back`;
/** The library's export that holds the page's global `name`. */
export const pageGlobal = (name: string): string => `${B}page_${name}`;

function accessor(name: string, kind: MemberKind): string {
  const key = JSON.stringify(name);
  if (kind === "method") return `  ${name}(...args) { return run(${operation("call")}, this, ${key}, args); }`;
  return `  get ${name}() { return askEmpty(${operation("get")}, this.${B}id, ${key}); }
  set ${name}(value) {
    if (!writeToPage(this, ${key}, value, ${kind === "assignedMethod"}))
      Object.defineProperty(this, ${key}, { value, writable: true, enumerable: true, configurable: true });
  }`;
}

const accessors = (members: PageNames["members"]): string =>
  [...members].map(([name, kind]) => accessor(name, kind)).join("\n");

/** What a program uses of its page. */
export interface PageNames {
  /** The page's globals. */
  readonly globals: ReadonlySet<string>;
  /** The names that objects of a page have. */
  readonly members: ReadonlyMap<string, MemberKind>;
  /** The realm's globals that the program reads as members of its window, such as `window.Math`. */
  readonly realm: ReadonlySet<string>;
  /** What the program reads of the page's classes themselves, such as `Node.ELEMENT_NODE`. */
  readonly statics: ReadonlyMap<string, ReadonlySet<string>>;
  /** The members that the program looks for in the prototypes of the page's classes, with the names of the classes. */
  readonly probed: ReadonlyMap<string, ReadonlySet<string>>;
  /** The page's globals that the program may read as members of `globalThis`. */
  readonly mirrored: ReadonlySet<string>;
  /** The globals that the program may replace there, and reads by their name alone too. */
  readonly replaced: ReadonlySet<string>;
  readonly parts: ReadonlySet<LibraryPart>;
}

/** What only some programs need of the library, because each part brings much of the realm along. */
export type LibraryPart =
  | "classes"
  | "statics"
  | "subclasses"
  | "prototypes"
  | "promises"
  | "bytes"
  | "names"
  | "listeners"
  | "iterators"
  /** By which `Object.prototype.toString` tells the classes of the page apart. */
  | "tags"
  | "conversions"
  | "bigints";

const PROMISES = `    case ${TAG.promise}:
      return new Promise((...settle) => ask(${operation("settle")}, value.content, "", settle.map(toPage)));
`;

/** The getter of a member whose key is a well-known symbol. */
const symbolGetter = (name: string): string =>
  `  get [Symbol.${name}]() { return askEmpty(${operation("get")}, this.${B}id, "${SYMBOL}${name}"); }
`;

/** (#9760) What the page says one after the other, such as the entries of its `Headers`. */
const ITERATORS = {
  member: symbolGetter("iterator"),
  helper: `
class PageIterator extends Iterator {
  constructor(id) {
    super();
    Object.defineProperty(this, "${B}id", { value: id });
  }
  next() { return askEmpty(${operation("call")}, this.${B}id, "next"); }
}
`,
  toPage: `  if (value instanceof PageIterator) return objectOf(value.${B}id);
`,
  fromPage: `    case ${TAG.iterator}: return new PageIterator(value.content);
`,
};

/** (#9760) The page has a copy of an object without its class. Where it needs a text or a number, the object says which. */
const CONVERSIONS = `
function addConversions(entries, value) {
  const { toString, valueOf, [Symbol.toPrimitive]: toPrimitive } = value;
  if (toString !== Object.prototype.toString && !Object.getOwnPropertyDescriptor(value, "toString")?.enumerable)
    entries.push("${CONVERSION}toString", toString && (() => value.toString()));
  if (valueOf !== Object.prototype.valueOf && !Object.getOwnPropertyDescriptor(value, "valueOf")?.enumerable)
    entries.push("${CONVERSION}valueOf", valueOf && (() => value.valueOf()));
  if (toPrimitive) entries.push("${CONVERSION}toPrimitive", (hint) => value[Symbol.toPrimitive](hint));
  return entries;
}
`;

/** Only a program that names them has any. Another one gets the digits as a text. */
const BIGINTS = {
  toPage: `  if (typeof value === "bigint") return new Tagged(${TAG.bigint}, String(value));
`,
  fromPage: `    case ${TAG.bigint}: return BigInt(value.content);
`,
};

/** `formData.forEach(callback, self)`: the page would call back with a copy of `self`. */
const BOUND_CALLBACK = `  if (name === "forEach" && args.length > 1 && typeof args[0] === "function") args = [args[0].bind(args[1])];
`;

/** Bytes cross as they are, and the page writes into a copy of those it is given. */
const BYTES = {
  toPage: `  if (value instanceof ArrayBuffer || value instanceof Uint8Array) return value;
`,
  send: `  else if (value instanceof ArrayBuffer) writeBytes(${TAG.buffer}, new Uint8Array(value));
  else if (value instanceof Uint8Array) writeBytes(${TAG.bytes}, value);
`,
  fromPage: `  if (value instanceof ArrayBuffer || value instanceof Uint8Array) return value;
`,
  written: `  read()?.forEach((bytes, index) => {
    if (bytes === false) viewOf(args[index]).buffer.transfer();
    else if (bytes !== null) viewOf(args[index]).set(viewOf(bytes));
  });
`,
  helpers: `
const viewOf = (bytes) => bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;

function writeBytes(tag, bytes) {
  writeHead(tag, bytes.length);
  for (let index = 0; index < bytes.length; index++) ${EXCHANGE_CALL}(+bytes[index]);
}

function readBytes(tag, length) {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) bytes[index] = ${EXCHANGE_CALL}(${NEXT});
  return tag === ${TAG.buffer} ? bytes.buffer : bytes;
}
`,
};

/** A program that has no use for bytes may still meet some, as part of an event. `fromPage` refuses them. */
const SKIPPED_BYTES = `
function readBytes(tag, length) {
  for (let index = 0; index < length; index++) ${EXCHANGE_CALL}(${NEXT});
  return new Tagged(tag, null);
}
`;

/** How the program's side of `page-abi.ts` sends values and reads them. Nothing here runs code of the program. */
const LINE = (parts: ReadonlySet<LibraryPart>, prototyped: boolean, jsStrings: boolean, scalar: boolean): string => `
/** The compiler puts the import in place of a call of this, whose argument it must see to be a number. */
function ${EXCHANGE_CALL}(number) { return number; }
${TEXT_CALL_TYPES}
${jsStrings ? `function ${MAILBOX_CALLS.send}(t) {}\nfunction ${MAILBOX_CALLS.receive}(t) {}` : ""}
/** A value that is no primitive, list or object of the page: its tag, and its number or the value that follows. */
class Tagged {
  constructor(tag, content) { this.tag = tag; this.content = content; }
}

/** Only text keys. A page may see any spelling, including "__proto__". */
const sentTexts = Object.create(null);
/** The texts of the current request that get a number once the page has read them, each before its number. */
let newTexts;
let textCount = 0;
const receivedTexts = [];

function writeHead(tag, content) {
  ${EXCHANGE_CALL}(+(${TAGS} * content + tag));
}

function writeText(text) {
  const known = sentTexts[text];
  if (known !== undefined) return writeHead(${TAG.knownText}, known);
  if (text.length <= ${KEPT_TEXT.longest} && textCount < ${KEPT_TEXT.most}) {
    (newTexts ??= []).push(text, textCount);
    writeHead(${TAG.keptText}, textCount++);
    ${EXCHANGE_CALL}(+text.length);
  } else writeHead(${TAG.text}, text.length);
  ${
    jsStrings
      ? `${MAILBOX_CALLS.send}(text); ${EXCHANGE_CALL}(${WRITE_TEXT});`
      : `for (let index = 0; index < text.length; index++) ${EXCHANGE_CALL}(${TEXT_CALLS.unitAt}(text, index));`
  }
}

function writeNumber(number) {
  if (number !== number) return writeHead(${TAG.NaN}, 0);
  const isNegative = number < 0 || 1 / number < 0;
  writeHead(isNegative ? ${TAG.negative} : ${TAG.number}, 0);
  const size = isNegative ? -number : number;
  ${EXCHANGE_CALL}(+size);
}

function writeList(list) {
  writeHead(${TAG.list}, list.length);
  for (let index = 0; index < list.length; index++) write(list[index]);
}

function write(value) {
  if (typeof value === "string") writeText(value);
  else if (typeof value === "number") writeNumber(value);
  else if (value === undefined) writeHead(${TAG.undefined}, 0);
  else if (value === null) writeHead(${TAG.null}, 0);
  else if (typeof value === "boolean") writeHead(value ? ${TAG.true} : ${TAG.false}, 0);
${
  scalar
    ? ""
    : `  else if (value instanceof PageObject) writeHead(${TAG.object}, value.${B}id);
  else if (typeof value === "function") writeHead(${TAG.function}, numberOf(value));
${parts.has("bytes") ? BYTES.send : ""}  else if (value instanceof Tagged) {
    writeHead(value.tag, 0);
    write(value.content);
  } else writeList(value);`
}
}

function readText(length) {
  const text = ${TEXT_CALLS.create}(+length);
  ${
    jsStrings
      ? `${EXCHANGE_CALL}(${READ_TEXT}); ${MAILBOX_CALLS.receive}(text);`
      : `for (let index = 0; index < length; index++) ${TEXT_CALLS.put}(text, index, ${EXCHANGE_CALL}(${NEXT}));`
  }
  return text;
}

function readKeptText(number) {
  const text = readText(${EXCHANGE_CALL}(${NEXT}));
  receivedTexts[number] = text;
  return text;
}

function readList(length) {
  const list = [];
  for (let index = 0; index < length; index++) list.push(read());
  return list;
}

const read = () => valueFrom(${EXCHANGE_CALL}(${NEXT}));

/** The value that starts with the number \`head\`. */
function valueFrom(head) {
  const tag = head % ${TAGS};
  const content = (head - tag) / ${TAGS};
  switch (tag) {
    case ${TAG.undefined}: return undefined;
    case ${TAG.null}: return null;
    case ${TAG.false}: return false;
    case ${TAG.true}: return true;
    case ${TAG.NaN}: return NaN;
    case ${TAG.number}: return ${EXCHANGE_CALL}(${NEXT});
    case ${TAG.text}: return readText(content);
    case ${TAG.keptText}: return readKeptText(content);
    case ${TAG.knownText}: return receivedTexts[content];
    case ${TAG.list}: return readList(content);
    case ${TAG.object}: return ${prototyped ? "objects[content] ?? new Tagged(tag, content)" : "objectOf(content)"};
    case ${TAG.method}: return new Tagged(tag, [content, read()]);
    case ${TAG.promise}:
    case ${TAG.iterator}:
    case ${TAG.function}: return new Tagged(tag, content);
    case ${TAG.bytes}:
    case ${TAG.buffer}: return readBytes(tag, content);
    case ${TAG.bigint}: return ${parts.has("bigints") ? "new Tagged(tag, read())" : "read()"};
    case ${TAG.error}:
    case ${TAG.record}: return new Tagged(tag, read());
  }
}
${parts.has("bytes") ? BYTES.helpers : SKIPPED_BYTES}`;

/** Values of the page that a program reads by the name of `globalThis` or of a variable that holds it. */
const mirror = (names: ReadonlySet<string>): string => `
for (const name of ${JSON.stringify([...names])}) {
  const value = askEmpty(${operation("global")}, 0, name);
  if (value !== undefined) globalThis[name] = value;
}
`;

/** (#9760) What a program puts into such a member of `globalThis`, as a polyfill does, its name alone stands for too. */
const replaceable = (name: string): string => `Object.defineProperty(globalThis, "${name}", {
  configurable: true,
  get: () => ${pageGlobal(name)},
  set: (value) => { ${pageGlobal(name)} = value; },
});`;

/** (#9699) Read when the program asks for it: a program may lack the global that it asks its window for. */
const windowGlobal = (name: string): string =>
  `Object.defineProperty(objectOf(${WINDOW}), "${name}", { configurable: true, get: () => ${name} });`;

export function pageLibrary(names: PageNames, jsStrings = false, scalar = false): string {
  const { globals, members: used, realm, statics, probed, mirrored, replaced, parts } = names;
  const when = (part: LibraryPart, text: string, otherwise = ""): string => (parts.has(part) ? text : otherwise);
  const isExtended = parts.has("subclasses");
  // The program's `define` stands for the registry's.
  const members = new Map([...used].filter(([name]) => !(isExtended && name === "define")));
  const prototype = accessors(members) + when("subclasses", SUBCLASSES.define);
  const symbols = when("tags", symbolGetter("toStringTag")) + when("iterators", ITERATORS.member);
  const hasPrototypes = isExtended || parts.has("prototypes");
  const sendsOwner = hasPrototypes && parts.has("names");
  const owner = sendsOwner ? ", owner" : "";
  const memberSetup = [when("classes", INSTANCES.member), when("statics", STATICS.member)].join("");
  const helpers = [
    hasPrototypes ? PROTOTYPES.helper(parts.has("names")) : "",
    when("classes", INSTANCES.helper),
    when("statics", STATICS.helper(statics)),
    when("subclasses", SUBCLASSES.helper(memberSetup)),
    when("listeners", LISTENERS.helper),
    when("iterators", ITERATORS.helper),
    when("conversions", CONVERSIONS),
  ].join("");
  return `
${pageObjects({ members, accessors: prototype, symbols, hasNames: parts.has("names"), hasPrototypes })}

${LINE(parts, hasPrototypes, jsStrings, scalar)}
const objects = ${when("names", "slots()", "[]")};
const functions = [];
${scalar ? "" : "const numbers = new Map();"}

function run(operation, object, name, args${owner}) {
${when("listeners", LISTENERS.options)}${members.has("forEach") ? BOUND_CALLBACK : ""}  const id = object.${B}id;
  const value = exchange(operation, id, name, args${owner});
${when("bytes", BYTES.written)}  return fromPage(value);
}

/** Whether \`value\` is an object of the program, which the page can only copy. */
const isOwn = (value) => typeof value === "object" && value !== null && !(value instanceof PageObject);

/**
 * Whether the page takes the value of a member. Ask who owns a method before assigning it. A saved method still invokes
 * the page's implementation by name.
 */
function writeToPage(object, name, value, mayBeMethod) {
  const id = object.${B}id;
  const isOfPage = id !== undefined && ((!mayBeMethod && !isOwn(value)) || askEmpty(${operation("takes")}, id, name));
  if (isOfPage) askOne(${operation("set")}, id, name, toPage(value));
  return isOfPage;
}

/** A function of the page, which may be a class. */
function method(object, name) {
${hasPrototypes ? PROTOTYPES.known : ""}${when("subclasses", SUBCLASSES.element)}  const member = function (...args) {
    const value = run(new.target ? ${operation("new")} : ${operation("call")}, object, name, args);
    return ${when("subclasses", SUBCLASSES.result, "value")};
  };
${memberSetup}${hasPrototypes ? PROTOTYPES.member : ""}  return member;
}
${helpers}
function objectOf(id) {
  return (objects[id] ??= ${hasPrototypes ? 'pageObject(id, prototypeOf(id, ""))' : "pageObject(id)"});
}

${
  scalar
    ? "function toPage(value) { return value; }"
    : `function numberOf(value) {
  let number = numbers.get(value);
  if (number === undefined) {
    number = functions.push(value) - 1;
    numbers.set(value, number);
  }
  return number;
}

/** \`value\` as \`write\` takes it. This may run code of the program, such as getters. */
function toPage(value) {
${when("bigints", BIGINTS.toPage)}  if (typeof value === "symbol") return null;
${hasPrototypes ? PROTOTYPES.toPage : ""}  if (typeof value !== "object" || value === null || value instanceof PageObject) return value;
  if (Array.isArray(value)) return value.map(toPage);
  if (value instanceof Error) return errorToPage(value);
${when("listeners", LISTENERS.toPage)}${when("bytes", BYTES.toPage)}${when("iterators", ITERATORS.toPage)}  const entries = Object.keys(value).flatMap((key) => [key, toPage(value[key])]);
  return new Tagged(${TAG.record}, ${when("conversions", "addConversions(entries, value)", "entries")});
}`
}

function recordOf(entries) {
  const record = {};
  for (let index = 0; index < entries.length; index += 2) record[entries[index]] = fromPage(entries[index + 1]);
  return record;
}

${errorsOf(when("classes", INSTANCES.error))}
/** A value that \`read\` got, as the program knows it. */
function fromPage(value) {
  if (typeof value !== "object" || value === null || value instanceof PageObject) return value;
  if (Array.isArray(value)) return value.map(fromPage);
${when("bytes", BYTES.fromPage)}  switch (value.tag) {
${hasPrototypes ? `    case ${TAG.object}: return prototypes[value.content] ?? objectOf(value.content);\n` : ""}    case ${TAG.method}: return method(objectOf(value.content[0]), value.content[1]);
    case ${TAG.function}: return functions[value.content];
    case ${TAG.error}: return errorOf(value.content);
${when("promises", PROMISES)}${when("iterators", ITERATORS.fromPage)}${when("bigints", BIGINTS.fromPage)}    case ${TAG.record}: return recordOf(value.content);
  }
  throw new TypeError("js2 does not take this value from the page yet");
}

/** How many requests of the program are being answered. */
let waiting = 0;

/** What the next request says about the reply before it. */
let lastReply = ${REPLY.none};
let shortRequests = false;

const ask = (operation, object, name, values) => fromPage(sendValues(operation, object, name, values));

/** Zero asks the caller to use the ordinary stream. Preserve negative zero. */
function shortValue(value) {
  if (typeof value === "number") {
    return (value >>> 0) === value && value < ${SHORT.text - 1} && 1 / value > 0 ? value + 1 : 0;
  }
  if (typeof value !== "string") return 0;
  const known = sentTexts[value];
  return known < ${SHORT.slot - SHORT.text} ? ${SHORT.text} + known : 0;
}

function shortHeader(operation, object, name) {
  if (!shortRequests || lastReply !== ${REPLY.read} || typeof object !== "number" ||
      object >= ${SHORT.objects} || (object >>> 0) !== object) return 0;
  const member = sentTexts[name];
  if (member === undefined || member >= ${SHORT.slot}) return 0;
  return ${SHORT.start} - ${SHORT.object} * object - ${SHORT.operation} * operation - ${SHORT.member} * member;
}

/** Convert arguments before starting the request. Conversion can itself call the page. */
function askEmpty(operation, object, name) {
  const head = shortHeader(operation, object, name);
  if (head) return fromPage(finishRequest(head));
  beginRequest(operation, object, name);
  return fromPage(finishRequest(${SEND}));
}

function askOne(operation, object, name, value) {
  const head = shortHeader(operation, object, name);
  const a = head && shortValue(value);
  if (a) return fromPage(finishRequest(head - ${SHORT.slot} * a));
  beginRequest(operation, object, name);
  write(value);
  return fromPage(finishRequest(${SEND}));
}

function exchange(operation, object, name, values${owner}) {
  const count = values.length;
  if (count <= 2${sendsOwner ? " && owner === undefined" : ""}) {
    const head = shortHeader(operation, object, name);
    if (head) {
      const a = count ? shortValue(values[0]) : 0;
      const b = count === 2 ? shortValue(values[1]) : 0;
      if ((!count || a) && (count !== 2 || b)) return finishRequest(head - ${SHORT.slot} * a - b);
    }
  }
  // Numbers and strings already have their wire values. Convert the rest
  // in the caller's private array before any getter can interrupt a stream.
  for (let index = 0; index < count; index++) {
    const value = values[index];
    if (typeof value !== "string" && typeof value !== "number") values[index] = toPage(value);
  }
  return sendValues(operation, object, name, values${owner});
}

function sendValues(operation, object, name, values${owner}) {
  beginRequest(operation, object, name${owner});
  for (let index = 0; index < values.length; index++) write(values[index]);
  return finishRequest(${SEND});
}

function beginRequest(operation, object, name${owner}) {
  if (object === undefined) throw new TypeError("Illegal invocation");
  newTexts = undefined;
  shortRequests = ${EXCHANGE_CALL}(+(${START} - ${TAGS} * object - operation - ${OPERATIONS.length} * lastReply)) === ${SHORT.start};
${sendsOwner ? `  if (owner !== undefined) writeHead(${TAG.method}, owner);\n` : ""}  writeText(name);
}

/** Send the request and read the value of its reply, or throw it. */
function finishRequest(end) {
  const texts = end <= ${SHORT.start} ? undefined : newTexts;
  lastReply = ${REPLY.lost};
  waiting++;
  const head = ${EXCHANGE_CALL}(+end);
  waiting--;
  // The page may have called the program, whose requests are over.
  lastReply = ${REPLY.lost};
  if (texts !== undefined) {
    for (let index = 0; index < texts.length; index += 2) sentTexts[texts[index]] = texts[index + 1];
  }
  const value = head === ${TAG.thrown} ? read() : valueFrom(head);
  lastReply = ${REPLY.read};
  if (head === ${TAG.thrown}) throw fromPage(value);
  return value;
}

${[...globals].map((name) => `export ${replaced.has(name) ? "let" : "const"} ${pageGlobal(name)} = askEmpty(${operation("global")}, 0, ${JSON.stringify(name)});`).join("\n")}
${[...realm].map(windowGlobal).join("\n")}
${[...replaced].map(replaceable).join("\n")}
${mirrored.size > 0 ? mirror(mirrored) : ""}${probed.size > 0 ? probes(probed) : ""}
function ${RUN_REALM_JOBS}() {}

/** A call of the page ends with the promise jobs it queued, unless code of the program waits for the page. */
export function ${CALLED_BY_PAGE}(number) {
  try {
    const packet = askEmpty(${operation("arguments")}, 0, "");
    // The host sends a dense list starting with the receiver. Keep JS iteration out of this protocol.
    const self = packet[0], args = [];
    for (let i = 1; i < packet.length; i++) args[i - 1] = packet[i];
    const called = functions[number];
    const answer = ${when("listeners", LISTENERS.called, "called.apply(self, args)")};
    // The page takes no object of the program as an answer.
    askOne(${operation("answer")}, 0, "", toPage(typeof answer === "object" ? undefined : answer));
  } catch (error) {
    askOne(${operation("throw")}, 0, "", toPage(error));
  } finally {
    if (waiting === 0) ${RUN_REALM_JOBS}();
  }
}
`;
}
