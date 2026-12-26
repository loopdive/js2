// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's objects as a program on the IR path sees them, in JavaScript that is compiled into the program.
 * `page-abi.ts` says what it sends to the page.
 */
import {
  CONVERSION,
  EXCHANGE_CALL,
  ITERATOR,
  KEPT_TEXT,
  NEXT,
  operation,
  OPERATIONS,
  REPLY,
  SEND,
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
import { INSTANCES, LISTENERS, probes, PROTOTYPE, STATICS, SUBCLASSES } from "./page-classes.js";

/** A name that is a method on some of the page's objects only is a property: its value may be a method. */
export type MemberKind = "method" | "property";

/** The library's export through which the page calls a function of the program. */
export const CALLED_BY_PAGE = `${B}call_back`;
/** The library's export that holds the page's global `name`. */
export const pageGlobal = (name: string): string => `${B}page_${name}`;

function accessor(name: string, kind: MemberKind): string {
  const key = JSON.stringify(name);
  if (kind === "method") return `  ${name}(...args) { return run(${operation("call")}, this, ${key}, args); }`;
  return `  get ${name}() { return ask(${operation("get")}, this.${B}id, ${key}, []); }
  set ${name}(value) { assign(this, ${key}, value); }`;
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
  | "conversions";

const PROMISES = `    case ${TAG.promise}:
      return new Promise((...settle) => ask(${operation("settle")}, value.content, "", settle.map(toPage)));
`;

/** (#9760) What the page says one after the other, such as the entries of its `Headers`. */
const ITERATORS = {
  member: `  get [Symbol.iterator]() { return ask(${operation("get")}, this.${B}id, "${ITERATOR}", []); }
`,
  helper: `
class PageIterator extends Iterator {
  constructor(id) {
    super();
    Object.defineProperty(this, "${B}id", { value: id });
  }
  next() { return ask(${operation("call")}, this.${B}id, "next", []); }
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
  const isOwn = (name) => Object.prototype.propertyIsEnumerable.call(value, name);
  if (toString !== Object.prototype.toString && !isOwn("toString"))
    entries.push("${CONVERSION}toString", toString && (() => value.toString()));
  if (valueOf !== Object.prototype.valueOf && !isOwn("valueOf"))
    entries.push("${CONVERSION}valueOf", valueOf && (() => value.valueOf()));
  if (toPrimitive) entries.push("${CONVERSION}toPrimitive", (hint) => value[Symbol.toPrimitive](hint));
  return entries;
}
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
const LINE = (parts: ReadonlySet<LibraryPart>): string => `
/** The compiler puts the import in place of a call of this, whose argument it must see to be a number. */
function ${EXCHANGE_CALL}(number) { return number; }
${TEXT_CALL_TYPES}
/** A value that is no primitive, list or object of the page: its tag, and its number or the value that follows. */
class Tagged {
  constructor(tag, content) { this.tag = tag; this.content = content; }
}

/** The numbers of the texts that the page has read. */
const sentTexts = new Map();
/** The texts of the current request that get a number once the page has read them, each before its number. */
let newTexts = [];
let textCount = 0;
const receivedTexts = [];

function writeHead(tag, content) {
  ${EXCHANGE_CALL}(+(${TAGS} * content + tag));
}

function writeText(text) {
  const known = sentTexts.get(text);
  if (known !== undefined) return writeHead(${TAG.knownText}, known);
  if (text.length <= ${KEPT_TEXT.longest} && textCount < ${KEPT_TEXT.most}) {
    newTexts.push(text, textCount);
    writeHead(${TAG.keptText}, textCount++);
    ${EXCHANGE_CALL}(+text.length);
  } else writeHead(${TAG.text}, text.length);
  for (let index = 0; index < text.length; index++) ${EXCHANGE_CALL}(${TEXT_CALLS.unitAt}(text, index));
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
  else if (value instanceof PageObject) writeHead(${TAG.object}, value.${B}id);
  else if (typeof value === "function") writeHead(${TAG.function}, numberOf(value));
${parts.has("bytes") ? BYTES.send : ""}  else if (value instanceof Tagged) {
    writeHead(value.tag, 0);
    write(value.content);
  } else writeList(value);
}

function readText(length) {
  const text = ${TEXT_CALLS.create}(+length);
  for (let index = 0; index < length; index++) ${TEXT_CALLS.put}(text, index, ${EXCHANGE_CALL}(${NEXT}));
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
    case ${TAG.object}: return objectOf(content);
    case ${TAG.method}: return new Tagged(tag, [content, read()]);
    case ${TAG.promise}:
    case ${TAG.iterator}:
    case ${TAG.function}: return new Tagged(tag, content);
    case ${TAG.bytes}:
    case ${TAG.buffer}: return readBytes(tag, content);
    case ${TAG.error}:
    case ${TAG.record}: return new Tagged(tag, read());
  }
}
${parts.has("bytes") ? BYTES.helpers : SKIPPED_BYTES}`;

/** A class of the program may have members with the names of the page's. */
const ADDED_BY_CLASS = `function isAdded(target, key) {
  for (let at = target; at !== PageObject.prototype; at = Object.getPrototypeOf(at))
    if (Object.hasOwn(at, key)) return true;
  return false;
}`;

/** (#9760) What the program puts into the prototype of the page's classes stands for the page's member. */
const REPLACED_IN_PROTOTYPE = `const ofPage = Object.getOwnPropertyDescriptors(PageObject.prototype);
function isReplaced(key) {
  const now = Object.getOwnPropertyDescriptor(PageObject.prototype, key);
  return now !== undefined && (now.value !== ofPage[key].value || now.get !== ofPage[key].get);
}`;

/**
 * How a program finds the page's members by their names. The names that it writes out are accessors, which cost nothing
 * else. One that has a name only at run time asks the page about each, through a proxy.
 */
const OBJECTS = {
  byWrittenName: (accessors: string): string => `
class PageObject {
  constructor(id) { this.${B}id = id; }
${accessors}
}

const pageObject = (id) => new PageObject(id);
`,
  byAnyName: (members: PageNames["members"], accessors: string, iterable: string, isExtended: boolean): string => `
class PageObject {
  constructor(id) { Object.defineProperty(this, "${B}id", { value: id }); }
${accessors}
${iterable}}

/** The names that are written out, as far as they are known: whether each is a method. */
const written = new Map(${JSON.stringify([...members].map(([name, kind]) => [name, kind === "method"]))});
const methods = new Map();

/** The function that calls the page's method \`name\` of its \`this\`, which is never the global object. */
function methodNamed(name) {
  "use strict";
  let known = methods.get(name);
  if (known === undefined) {
    known = function (...args) { return run(${operation("call")}, this, name, args); };
    methods.set(name, known);
  }
  return known;
}

/** Whether the page has no say about \`key\`: the program added it, it is a symbol, or every object has the same. */
const isKept = (target, key) =>
  typeof key === "symbol" ||
  (key in target && ((key !== "toString" && !written.has(key)) || isAdded(target, key)${accessors ? " || (written.has(key) && isReplaced(key))" : ""}));
${accessors ? REPLACED_IN_PROTOTYPE : ""}

/** Whether the program gave \`key\` to the object${isExtended ? " or to the class it wrote for it" : ""}. */
${isExtended ? ADDED_BY_CLASS : "const isAdded = Object.hasOwn;"}

const askAbout = (operation, target, key) => ask(operation, target.${B}id, key, []);

/** Whether each object keeps a value under any name, so that an entry may have the name of a method. */
const stores = [];
const isStore = (target) => (stores[target.${B}id] ??= askAbout(${operation("takes")}, target, ""));

/** The target has the number of the page's object and the properties that the program added. */
const traps = {
  get(target, key, receiver) {
    if (isKept(target, key)) return Reflect.get(target, key, receiver);
    return written.get(key) && !isStore(target) ? methodNamed(key) : askAbout(${operation("get")}, target, key);
  },
  set(target, key, value, receiver) {
    const isOfPage = !isKept(target, key) && ((written.get(key) === false && !isOwn(value)) || askAbout(${operation("takes")}, target, key));
    if (!isOfPage) return Reflect.set(target, key, value, receiver);
    ask(${operation("set")}, target.${B}id, key, [toPage(value)]);
    return true;
  },
  has: (target, key) => (isKept(target, key) ? key in target : askAbout(${operation("has")}, target, key)),
  deleteProperty: (target, key) =>
    isKept(target, key) ? Reflect.deleteProperty(target, key) : askAbout(${operation("delete")}, target, key),
  ownKeys: (target) => [...new Set([...askAbout(${operation("keys")}, target, ""), ...Reflect.ownKeys(target)])],
  getOwnPropertyDescriptor(target, key) {
    if (isKept(target, key)) return Reflect.getOwnPropertyDescriptor(target, key);
    if (!askAbout(${operation("owns")}, target, key)) return undefined;
    return { value: askAbout(${operation("get")}, target, key), writable: true, enumerable: true, configurable: true };
  },
};

const pageObject = (id) => new Proxy(new PageObject(id), traps);
`,
};

/** Values of the page that a program reads by the name of `globalThis` or of a variable that holds it. */
const mirror = (names: ReadonlySet<string>): string => `
for (const name of ${JSON.stringify([...names])}) {
  const value = ask(${operation("global")}, 0, name, []);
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

export function pageLibrary(names: PageNames): string {
  const { globals, members: used, realm, statics, probed, mirrored, replaced, parts } = names;
  const when = (part: LibraryPart, text: string, otherwise = ""): string => (parts.has(part) ? text : otherwise);
  const isExtended = parts.has("subclasses");
  // The program's `define` stands for the registry's.
  const members = new Map([...used].filter(([name]) => !(isExtended && name === "define")));
  const prototype = accessors(members) + when("subclasses", SUBCLASSES.define);
  const iterable = when("iterators", ITERATORS.member);
  const hasPrototypes = isExtended || parts.has("prototypes");
  const memberSetup = [
    when("classes", INSTANCES.member),
    when("statics", STATICS.member),
    hasPrototypes ? PROTOTYPE : "",
  ].join("");
  const helpers = [
    when("classes", INSTANCES.helper),
    when("statics", STATICS.helper(statics)),
    when("subclasses", SUBCLASSES.helper(memberSetup)),
    when("listeners", LISTENERS.helper),
    when("iterators", ITERATORS.helper),
    when("conversions", CONVERSIONS),
  ].join("");
  return `
${parts.has("names") ? OBJECTS.byAnyName(members, hasPrototypes ? prototype : "", iterable, isExtended) : OBJECTS.byWrittenName(prototype + "\n" + iterable)}

${LINE(parts)}
const objects = [];
const functions = [];
const numbers = new Map();

function run(operation, object, name, args) {
${when("listeners", LISTENERS.options)}  const value = exchange(operation, object.${B}id, name, args.map(toPage));
${when("bytes", BYTES.written)}  return fromPage(value);
}

/** Whether \`value\` is an object of the program, which the page can only copy. */
const isOwn = (value) => typeof value === "object" && value !== null && !(value instanceof PageObject);

/** An object under a name that the page's object does not have stays the program's own, and the same. */
function assign(object, name, value) {
  const id = object.${B}id;
  const isOfPage = id !== undefined && (!isOwn(value) || ask(${operation("takes")}, id, name, []));
  if (isOfPage) ask(${operation("set")}, id, name, [toPage(value)]);
  else Object.defineProperty(object, name, { value, writable: true, enumerable: true, configurable: true });
}

/** A function of the page, which may be a class. */
function method(object, name) {
${when("subclasses", SUBCLASSES.element)}  const member = function (...args) {
    const value = run(new.target ? ${operation("new")} : ${operation("call")}, object, name, args);
    return ${when("subclasses", SUBCLASSES.result, "value")};
  };
${memberSetup}  return member;
}
${helpers}
function objectOf(id) {
  return (objects[id] ??= pageObject(id));
}

function numberOf(value) {
  let number = numbers.get(value);
  if (number === undefined) {
    number = functions.push(value) - 1;
    numbers.set(value, number);
  }
  return number;
}

/** \`value\` as \`write\` takes it. This may run code of the program, such as getters. */
function toPage(value) {
  if (typeof value === "bigint") throw new TypeError("The IR path does not hand a BigInt to the page yet");
  if (typeof value === "symbol") return null;
  if (typeof value !== "object" || value === null || value instanceof PageObject) return value;
  if (Array.isArray(value)) return value.map(toPage);
  if (value instanceof Error) return new Tagged(${TAG.error}, [String(value.name), String(value.message), false]);
${when("listeners", LISTENERS.toPage)}${when("bytes", BYTES.toPage)}${when("iterators", ITERATORS.toPage)}  const entries = Object.keys(value).flatMap((key) => [key, toPage(value[key])]);
  return new Tagged(${TAG.record}, ${when("conversions", "addConversions(entries, value)", "entries")});
}

function recordOf(entries) {
  const record = {};
  for (let index = 0; index < entries.length; index += 2) record[entries[index]] = fromPage(entries[index + 1]);
  return record;
}

const errors = { TypeError, RangeError, SyntaxError };

function errorOf([name, message, dom]) {
  const error = new (errors[name] ?? Error)(String(message));
  if (error.name !== name) error.name = name;
${when("classes", INSTANCES.error)}  return error;
}

/** A value that \`read\` got, as the program knows it. */
function fromPage(value) {
  if (typeof value !== "object" || value === null || value instanceof PageObject) return value;
  if (Array.isArray(value)) return value.map(fromPage);
${when("bytes", BYTES.fromPage)}  switch (value.tag) {
    case ${TAG.method}: return method(objectOf(value.content[0]), value.content[1]);
    case ${TAG.function}: return functions[value.content];
    case ${TAG.error}: return errorOf(value.content);
${when("promises", PROMISES)}${when("iterators", ITERATORS.fromPage)}    case ${TAG.record}: return recordOf(value.content);
  }
  throw new TypeError("The IR path does not take this value from the page yet");
}

/** How many requests of the program are being answered. */
let waiting = 0;

/** What the next request says about the reply before it. */
let lastReply = ${REPLY.none};

const ask = (operation, object, name, values) => fromPage(exchange(operation, object, name, values));

/** Sends a request and reads the value of its reply, or throws it. */
function exchange(operation, object, name, values) {
  if (newTexts.length > 0) newTexts = [];
  ${EXCHANGE_CALL}(+(${START} - ${TAGS} * object - operation - ${OPERATIONS.length} * lastReply));
  writeText(name);
  for (let index = 0; index < values.length; index++) write(values[index]);
  const texts = newTexts;
  lastReply = ${REPLY.lost};
  waiting++;
  const head = ${EXCHANGE_CALL}(${SEND});
  waiting--;
  // The page may have called the program, whose requests are over.
  lastReply = ${REPLY.lost};
  for (let index = 0; index < texts.length; index += 2) sentTexts.set(texts[index], texts[index + 1]);
  const value = head === ${TAG.thrown} ? read() : valueFrom(head);
  lastReply = ${REPLY.read};
  if (head === ${TAG.thrown}) throw fromPage(value);
  return value;
}

${[...globals].map((name) => `export ${replaced.has(name) ? "let" : "const"} ${pageGlobal(name)} = ask(${operation("global")}, 0, ${JSON.stringify(name)}, []);`).join("\n")}
${[...realm].map(windowGlobal).join("\n")}
${[...replaced].map(replaceable).join("\n")}
${mirrored.size > 0 ? mirror(mirrored) : ""}${probed.size > 0 ? probes(probed) : ""}
function ${RUN_REALM_JOBS}() {}

/** A call of the page ends with the promise jobs it queued, unless code of the program waits for the page. */
export function ${CALLED_BY_PAGE}(number) {
  try {
    const [self, ...args] = ask(${operation("arguments")}, 0, "", []);
    const called = functions[number];
    const answer = ${when("listeners", LISTENERS.called, "called.apply(self, args)")};
    // The page takes no object of the program as an answer.
    ask(${operation("answer")}, 0, "", [toPage(typeof answer === "object" ? undefined : answer)]);
  } catch (error) {
    ask(${operation("throw")}, 0, "", [toPage(error)]);
  } finally {
    if (waiting === 0) ${RUN_REALM_JOBS}();
  }
}
`;
}
