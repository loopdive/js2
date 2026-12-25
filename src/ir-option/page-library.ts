// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's objects as a program on the IR path sees them, in JavaScript that is compiled into the program.
 * `page-abi.ts` says what it sends to the page.
 */
import { EXCHANGE_CALL, SEND, unitAt, WINDOW } from "../shared/contracts/page-abi.js";
import { RUN_REALM_JOBS, VALUE_BRIDGE_PREFIX as B } from "../shared/contracts/value-bridge-abi.js";

/** A name that is a method on some of the page's objects only is a property: its value may be a method. */
export type MemberKind = "method" | "property";

/** The library's export through which the page calls a function of the program. */
export const CALLED_BY_PAGE = `${B}call_back`;
/** The library's export that holds the page's global `name`. */
export const pageGlobal = (name: string): string => `${B}page_${name}`;

function accessor(name: string, kind: MemberKind): string {
  const key = JSON.stringify(name);
  if (kind === "method") return `  ${name}(...args) { return call(this, ${key}, args); }`;
  return `  get ${name}() { return ask("get", this.${B}id, ${key}); }
  set ${name}(value) { ask("set", this.${B}id, ${key}, toPage(value)); }`;
}

/** What a program uses of its page. */
export interface PageNames {
  /** The page's globals. */
  readonly globals: ReadonlySet<string>;
  /** The names that objects of a page have. */
  readonly members: ReadonlyMap<string, MemberKind>;
  readonly parts: ReadonlySet<LibraryPart>;
}

/** What only some programs need of the library, because each part brings much of the realm along. */
export type LibraryPart = "classes" | "promises" | "bytes";

const CLASSES = `  Object.defineProperty(member, Symbol.hasInstance, {
    value: (value) => value instanceof PageObject && ask("instance", object.${B}id, name, toPage(value)),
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
  helpers: `
function textOf(bytes) {
  let text = "";
  for (let index = 0; index < bytes.length; index++) text += String.fromCharCode(bytes[index]);
  return text;
}

function bufferOf(text, name) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return name === "ArrayBuffer" ? bytes.buffer : bytes;
}
`,
};

export const pageLibrary = ({ globals, members, parts }: PageNames): string => `
class PageObject {
  constructor(id) { this.${B}id = id; }
${[...members].map(([name, kind]) => accessor(name, kind)).join("\n")}
}

const objects = [];
const functions = [];
const numbers = new Map();

function call(object, name, args) {
  return ask("call", object.${B}id, name, args.map(toPage));
}

/** A function of the page, which may be a class. */
function method(object, name) {
  const member = function (...args) {
    return ask(new.target ? "new" : "call", object.${B}id, name, args.map(toPage));
  };
${parts.has("classes") ? CLASSES : ""}  return member;
}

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
  if (value instanceof Error) return { e: [String(value.name), String(value.message)] };
${parts.has("bytes") ? BYTES.toPage : ""}  return { r: copyOf(value, toPage) };
}

function copyOf(record, convert) {
  const copy = {};
  for (const key of Object.keys(record)) copy[key] = convert(record[key]);
  return copy;
}

${parts.has("bytes") ? BYTES.helpers : ""}
function errorOf([name, message]) {
  const error = new (name === "TypeError" ? TypeError : Error)(String(message));
  error.name = name;
  return error;
}

function fromPage(value) {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(fromPage);
  if (value.o !== undefined) {
    const object = objectOf(value.o);
    return value.m === undefined ? object : method(object, value.m);
  }
${parts.has("promises") ? PROMISES : ""}  if (value.f !== undefined) return functions[value.f];
  if (value.e !== undefined) return errorOf(value.e);
${parts.has("bytes") ? BYTES.fromPage : ""}  if (value.r !== undefined) return copyOf(value.r, fromPage);
  if (value.v === undefined) throw new TypeError("The IR path does not take this value from the page yet");
  return value.v === "undefined" ? undefined : Number(value.v);
}

/** How many requests of the program are being answered. */
let waiting = 0;

/** The compiler puts the import in place of a call of this. */
function ${EXCHANGE_CALL}(unit) { return unit; }

function ask(...request) {
  const text = JSON.stringify(request);
  for (let index = 0; index < text.length; index++) ${EXCHANGE_CALL}(+text.charCodeAt(index));
  waiting++;
  const length = ${EXCHANGE_CALL}(${SEND});
  waiting--;
  let answer = "";
  for (let index = 0; index < length; index++) answer += String.fromCharCode(${EXCHANGE_CALL}(${unitAt(0)} - index));
  const { value, error } = JSON.parse(answer);
  if (error === undefined) return fromPage(value);
  throw fromPage(error);
}

${[...globals].map((name) => `export const ${pageGlobal(name)} = ask("get", ${WINDOW}, ${JSON.stringify(name)});`).join("\n")}

function ${RUN_REALM_JOBS}() {}

/** A call of the page ends with the promise jobs it queued, unless code of the program waits for the page. */
export function ${CALLED_BY_PAGE}(number) {
  try {
    const [self, ...args] = ask("arguments");
    const answer = functions[number].apply(self, args);
    // The page takes no object of the program as an answer.
    ask("answer", toPage(typeof answer === "object" ? undefined : answer));
  } catch (error) {
    ask("throw", toPage(error));
  } finally {
    if (waiting === 0) ${RUN_REALM_JOBS}();
  }
}
`;
