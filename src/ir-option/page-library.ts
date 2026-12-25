// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's objects as a program on the IR path sees them, in JavaScript that is compiled into the program.
 * `page-abi.ts` says what it sends to the page.
 */
import { DOCUMENT, EXCHANGE_CALL, SEND, unitAt } from "../shared/contracts/page-abi.js";
import { RUN_REALM_JOBS, VALUE_BRIDGE_PREFIX as B } from "../shared/contracts/value-bridge-abi.js";

/** A name that is a method on some of the page's objects only is a property: its value may be a method. */
export type MemberKind = "method" | "property";

/** The names the library exports. */
export const PAGE_NAMES = { document: `${B}document`, callBack: `${B}call_back` } as const;

/** A module that turns the marked function into the runtime's; only a typed function takes and returns plain numbers. */
export const PAGE_EXCHANGE_SOURCE = `
function ${EXCHANGE_CALL}(unit: number): number { return unit; }
export function ${B}exchange(unit: number): number { return ${EXCHANGE_CALL}(unit); }
`;

function accessor(name: string, kind: MemberKind): string {
  const key = JSON.stringify(name);
  if (kind === "method") return `  ${name}(...args) { return call(this, ${key}, args); }`;
  return `  get ${name}() { return ask("get", this.${B}id, ${key}); }
  set ${name}(value) { ask("set", this.${B}id, ${key}, toPage(value)); }`;
}

/** `members` are the names the program uses on the page's objects; `exchange` is where the exchange function is. */
export const pageLibrary = (members: ReadonlyMap<string, MemberKind>, exchange: string): string => `
import { ${B}exchange as exchange } from ${JSON.stringify(exchange)};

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
  const copy = {};
  for (const key of Object.keys(value)) copy[key] = toPage(value[key]);
  return { r: copy };
}

function fromPage(value) {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(fromPage);
  if (value.o !== undefined) {
    const object = objectOf(value.o);
    return value.m === undefined ? object : (...args) => call(object, value.m, args);
  }
  if (value.f !== undefined) return functions[value.f];
  return value.v === "undefined" ? undefined : Number(value.v);
}

/** How many requests of the program are being answered. */
let waiting = 0;

function ask(...request) {
  const text = JSON.stringify(request);
  for (let index = 0; index < text.length; index++) exchange(Number(text.charCodeAt(index)));
  waiting++;
  const length = exchange(${SEND});
  waiting--;
  let answer = "";
  for (let index = 0; index < length; index++) answer += String.fromCharCode(exchange(${unitAt(0)} - index));
  const { value, error } = JSON.parse(answer);
  if (error === undefined) return fromPage(value);
  const thrown = new (error.name === "TypeError" ? TypeError : Error)(String(error.message));
  thrown.name = error.name;
  throw thrown;
}

export const ${PAGE_NAMES.document} = ask("open") ? objectOf(${DOCUMENT}) : undefined;

function ${RUN_REALM_JOBS}() {}

/** A call of the page ends with the promise jobs it queued, unless code of the program waits for the page. */
export function ${PAGE_NAMES.callBack}(number) {
  try {
    const [self, ...args] = ask("arguments");
    const answer = functions[number].apply(self, args);
    // The page takes no object of the program as an answer.
    ask("answer", toPage(typeof answer === "object" ? undefined : answer));
  } catch (error) {
    if (error instanceof Error) ask("throw", String(error.message), String(error.name));
    else ask("throw", toPage(error), null);
  } finally {
    if (waiting === 0) ${RUN_REALM_JOBS}();
  }
}
`;
