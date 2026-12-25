// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's objects as a program on the IR path sees them, in JavaScript that is compiled into the program.
 * `page-abi.ts` says what it sends to the page.
 */
import { EXCHANGE_CALL, SEND, unitAt, WINDOW } from "../shared/contracts/page-abi.js";
import {
  RUN_REALM_JOBS,
  TEXT_CALL_TYPES,
  TEXT_CALLS,
  VALUE_BRIDGE_PREFIX as B,
} from "../shared/contracts/value-bridge-abi.js";
import { INSTANCES, STATICS, subclasses } from "./page-classes.js";

/** A name that is a method on some of the page's objects only is a property: its value may be a method. */
export type MemberKind = "method" | "property";

/** The library's export through which the page calls a function of the program. */
export const CALLED_BY_PAGE = `${B}call_back`;
/** The library's export that holds the page's global `name`. */
export const pageGlobal = (name: string): string => `${B}page_${name}`;

const isListening = (name: string): boolean => name === "addEventListener" || name === "removeEventListener";

function accessor([name, kind]: readonly [name: string, kind: MemberKind]): string {
  const key = JSON.stringify(name);
  if (isListening(name))
    return `  ${name}(type, listener, options) { return call(this, ${key}, [type, listener, listenerOptions(options)]); }`;
  if (kind === "method") return `  ${name}(...args) { return call(this, ${key}, args); }`;
  return `  get ${name}() { return ask("get", this.${B}id, ${key}); }
  set ${name}(value) { assign(this, ${key}, value); }`;
}

/** What a program uses of its page. */
export interface PageNames {
  /** The page's globals. */
  readonly globals: ReadonlySet<string>;
  /** The names that objects of a page have. */
  readonly members: ReadonlyMap<string, MemberKind>;
  /** The names that a program may compute, when it does. */
  readonly computed: readonly string[];
  /** The realm's globals that the program reads as members of its window, such as `window.Math`. */
  readonly realm: ReadonlySet<string>;
  /** What the program reads of the page's classes themselves, such as `Node.ELEMENT_NODE`. */
  readonly statics: ReadonlyMap<string, ReadonlySet<string>>;
  /** The page's globals that the program may read as members of `globalThis`. */
  readonly mirrored: ReadonlySet<string>;
  readonly parts: ReadonlySet<LibraryPart>;
}

/** What only some programs need of the library, because each part brings much of the realm along. */
export type LibraryPart = "classes" | "subclasses" | "promises" | "bytes" | "listeners";

/** The page's errors arrive as the program's, but for the class that only the page has. */
const ERROR_CLASS = `  if (dom) Object.defineProperty(error, "${B}dom", { value: true });
`;

/** An object that listens gets the call itself, with the `handleEvent` it has then. */
const LISTENERS = {
  toPage: `  if (typeof value.handleEvent === "function") return { l: numberOf(value) };
`,
  called: `typeof called === "function" ? called.apply(self, args) : called.handleEvent(...args)`,
};

/** Any object of the program can hold the options of a listener: lit passes the listener itself. */
const LISTENER_OPTIONS = `
function listenerOptions(options) {
  if ((typeof options !== "object" && typeof options !== "function") || options === null) return options;
  const copy = {};
  for (const name of ["capture", "once", "passive", "signal"]) {
    const value = options[name];
    if (value !== undefined) copy[name] = value;
  }
  return copy;
}
`;

/** Members for the names that the program computes, a table of names where a class would hold two functions for each. */
const accessors = (names: readonly string[]): string =>
  names.length === 0
    ? ""
    : `
for (const name of ${JSON.stringify(names.join())}.split(","))
  Object.defineProperty(PageObject.prototype, name, {
    configurable: true,
    get() { return this.${B}id === undefined ? undefined : ask("get", this.${B}id, name); },
    set(value) { assign(this, name, value); },
  });
`;

const PROMISES = `  if (value.p !== undefined)
    return new Promise((...settle) => ask("settle", value.p, ...settle.map(toPage)));
`;

const BYTES = {
  toPage: `  if (value instanceof ArrayBuffer) return { b: textOf(new Uint8Array(value)), t: "ArrayBuffer" };
  if (value instanceof Uint8Array) return { b: textOf(value), t: "Uint8Array" };
`,
  fromPage: `  if (value.b !== undefined) return bufferOf(value.b, value.t);
`,
  /** The page writes into a copy of the bytes it is given. */
  written: `  if (written) args.forEach((value, index) => { if (written[index] !== null) write(value, written[index]); });
`,
  helpers: `
function write(target, text) {
  const bytes = target instanceof ArrayBuffer ? new Uint8Array(target) : target;
  for (let index = 0; index < bytes.length; index++) bytes[index] = text.charCodeAt(index);
}

function textOf(bytes) {
  let text = "";
  for (let index = 0; index < bytes.length; index++) text += String.fromCharCode(bytes[index]);
  return text;
}

function bufferOf(text, name) {
  const bytes = new Uint8Array(text.length);
  write(bytes, text);
  return name === "ArrayBuffer" ? bytes.buffer : bytes;
}
`,
};

/** Values of the page that a program reads by the name of `globalThis` or of a variable that holds it. */
const mirror = (names: ReadonlySet<string>): string =>
  names.size === 0
    ? ""
    : `
for (const name of ${JSON.stringify([...names])}) {
  const value = ask("global", name);
  if (value !== undefined && !(name in globalThis)) globalThis[name] = value;
}
`;

export function pageLibrary({ globals, members, computed, realm, statics, mirrored, parts }: PageNames): string {
  const when = (part: LibraryPart, text: string): string => (parts.has(part) ? text : "");
  const ofClass = when("classes", INSTANCES.member) + (statics.size > 0 ? STATICS.member : "");
  const classes = subclasses(ofClass);
  const listens = [...members.keys()].some(isListening);
  const ofMembers = [...members].filter(([name]) => name !== "define" || !parts.has("subclasses")).map(accessor);
  return `
class PageObject {
  constructor(id) { this.${B}id = id; }
${[...ofMembers, when("subclasses", classes.define)].join("\n")}
}

const objects = [];
const functions = [];
const numbers = new Map();

function run(operation, object, name, args) {
  const { value, written } = exchange([operation, object.${B}id, name, args.map(toPage)]);
${when("bytes", BYTES.written)}  return fromPage(value);
}

const call = (object, name, args) => run("call", object, name, args);

/** A name that the page's object does not have is the program's own, whose value stays the same object. */
function assign(object, name, value) {
  const isPlain = typeof value !== "object" || value === null || value instanceof PageObject;
  const id = object.${B}id;
  if (id !== undefined && (isPlain || ask("has", id, name)) && ask("set", id, name, toPage(value))) return;
  Object.defineProperty(object, name, { value, writable: true, enumerable: true, configurable: true });
}

/** A function of the page, which may be a class. */
function method(object, name) {
${when("subclasses", classes.element)}  const member = function (...args) {
    const value = run(new.target ? "new" : "call", object, name, args);
    return ${parts.has("subclasses") ? classes.result : "value"};
  };
${when("subclasses", classes.prototype)}${ofClass}  return member;
}
${when("classes", INSTANCES.helper)}${statics.size > 0 ? STATICS.helper(statics) : ""}${when("subclasses", classes.helper)}
function objectOf(id) {
  return (objects[id] ??= new PageObject(id));
}

function numberOf(value) {
  let number = numbers.get(value);
  if (number === undefined) {
    number = functions.push(value) - 1;
    numbers.set(value, number);
  }
  return number;
}

function toPage(value) {
  if (typeof value === "function") return { f: numberOf(value) };
  if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) return { v: String(value) };
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof PageObject) return { o: value.${B}id };
  if (Array.isArray(value)) return value.map(toPage);
  if (value instanceof Error) return { e: [String(value.name), String(value.message), false] };
${when("listeners", LISTENERS.toPage)}${when("bytes", BYTES.toPage)}  return { r: copyOf(value, toPage) };
}

${listens ? LISTENER_OPTIONS : ""}
function copyOf(record, convert) {
  const copy = {};
  for (const key of Object.keys(record)) copy[key] = convert(record[key]);
  return copy;
}

${when("bytes", BYTES.helpers)}
const errors = { TypeError, RangeError, SyntaxError };

function errorOf([name, message, dom]) {
  const error = new (errors[name] ?? Error)(String(message));
  if (error.name !== name) error.name = name;
${when("classes", ERROR_CLASS)}  return error;
}

function fromPage(value) {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(fromPage);
  if (value.o !== undefined) {
    const object = objectOf(value.o);
    return value.m === undefined ? object : method(object, value.m);
  }
${when("promises", PROMISES)}  if (value.f !== undefined) return functions[value.f];
  if (value.e !== undefined) return errorOf(value.e);
${when("bytes", BYTES.fromPage)}  if (value.r !== undefined) return copyOf(value.r, fromPage);
  if (value.v === undefined) throw new TypeError("The IR path does not take this value from the page yet");
  return value.v === "undefined" ? undefined : Number(value.v);
}
/** How many requests of the program are being answered. */
let waiting = 0;

/** The compiler puts the import in place of a call of this. */
function ${EXCHANGE_CALL}(unit) { return unit; }
${TEXT_CALL_TYPES}
const ask = (...request) => fromPage(exchange(request).value);

function exchange(request) {
  const text = JSON.stringify(request);
  for (let index = 0; index < text.length; index++) ${EXCHANGE_CALL}(${TEXT_CALLS.unitAt}(text, index));
  waiting++;
  const length = ${EXCHANGE_CALL}(${SEND});
  waiting--;
  const answer = ${TEXT_CALLS.create}(length);
  for (let index = 0; index < length; index++)
    ${TEXT_CALLS.put}(answer, index, ${EXCHANGE_CALL}(${unitAt(0)} - index));
  const reply = JSON.parse(answer);
  if (reply.error !== undefined) throw fromPage(reply.error);
  return reply;
}
${accessors(computed)}
${[...globals].map((name) => `export const ${pageGlobal(name)} = ask("global", ${JSON.stringify(name)});`).join("\n")}
${realm.size > 0 ? `Object.assign(objectOf(${WINDOW}), { ${[...realm].join(", ")} });` : ""}
${mirror(mirrored)}
function ${RUN_REALM_JOBS}() {}

/** A call of the page ends with the promise jobs it queued, unless code of the program waits for the page. */
export function ${CALLED_BY_PAGE}(number) {
  try {
    const [self, ...args] = ask("arguments");
    const called = functions[number];
    const answer = ${parts.has("listeners") ? LISTENERS.called : "called.apply(self, args)"};
    // The page takes no object of the program as an answer.
    ask("answer", toPage(typeof answer === "object" ? undefined : answer));
  } catch (error) {
    ask("throw", toPage(error));
  } finally {
    if (waiting === 0) ${RUN_REALM_JOBS}();
  }
}
`;
}
