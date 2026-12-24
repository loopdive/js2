// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The source that every isolated module is compiled with. It copies values through the channel as numbers.
 *
 * Copies cross, never references: a function, a class instance or a proxy throws a TypeError. Each module has this code
 * for itself, so the code protects its own module only. What a module cannot do at all is up to the linker.
 */

/** Doubles that occur nowhere else. `importMarkedFunctions` finds the placeholders by them. */
const marker = (index: number): number => Number(`7.31845${String(index).padStart(5, "0")}e-289`);

export interface Placeholder {
  name: string;
  marker: number;
}

/** The placeholders of a module that calls `calls` functions of others, in the order `begin, put, take, call0, ...`. */
export function placeholders(calls: number): Placeholder[] {
  const names = ["begin", "put", "take", ...Array.from({ length: calls }, (_, i) => `call${i}`)];
  return names.map((name, index) => ({ name, marker: marker(index) }));
}

/** The compiler must not see that a placeholder always throws, or it drops the code after each call. */
export function gateSource(calls: number): string {
  const [begin, put, take, ...others] = placeholders(calls);
  const test = ({ marker }: Placeholder) => `if (gate !== ${marker}) throw new Error("not linked");`;
  return `let gate = 0;
export function openGate(value: number): void { gate = value; }
export function begin(): void { ${test(begin!)} gate = 1; }
export function put(value: number): void { ${test(put!)} gate = value; }
export function take(): number { ${test(take!)} return gate; }
${others.map((call) => `export function ${call.name}(): void { ${test(call)} gate = 2; }`).join("\n")}
`;
}

/** What in a source can make a byte array. The support for them is a quarter of a small module. */
export const usesBytes = (source: string): boolean => /Uint8|TextEncoder|Buffer/.test(source);

const ENCODE_BYTES = `else if (value instanceof Uint8Array) {
    const length = +value.length;
    put(6);
    put(length);
    for (let i = 0; i < length; i++) put(+value[i]);
  } `;

const DECODE_BYTES = `if (kind === 6) {
    const length = take();
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = take();
    return bytes;
  }
  `;

/** JavaScript, because it handles values of any type. `+` tells the compiler which of them are numbers. */
export const codecSource = (gates: string, withBytes: boolean): string => `import { begin, put, take } from "${gates}";

export function putListHeader(length) { put(7); put(+length); }

function putString(text) {
  const length = +text.length;
  put(length);
  for (let i = 0; i < length; i++) put(+text.charCodeAt(i));
}

function takeString() {
  const length = take();
  let text = "";
  for (let i = 0; i < length; i++) text += String.fromCharCode(take());
  return text;
}

export function encode(value) {
  if (value === undefined) put(0);
  else if (value === null) put(1);
  else if (value === false) put(2);
  else if (value === true) put(3);
  else if (typeof value === "number") { put(4); put(+value); }
  else if (typeof value === "string") { put(5); putString(value); }
  ${withBytes ? ENCODE_BYTES : ""}else if (Array.isArray(value)) {
    const length = +value.length;
    putListHeader(length);
    for (let i = 0; i < length; i++) encode(value[i]);
  } else if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const keys = Object.keys(value);
    const count = +keys.length;
    put(8);
    put(count);
    for (let i = 0; i < count; i++) { putString(keys[i]); encode(value[keys[i]]); }
  } else throw new TypeError("Only copies of plain data can leave an isolated module");
}

export function decode() {
  const kind = take();
  if (kind === 0) return undefined;
  if (kind === 1) return null;
  if (kind === 2) return false;
  if (kind === 3) return true;
  if (kind === 4) return take();
  if (kind === 5) return takeString();
  ${withBytes ? DECODE_BYTES : ""}if (kind === 7) {
    const length = take();
    const items = [];
    for (let i = 0; i < length; i++) items.push(decode());
    return items;
  }
  if (kind === 8) {
    const count = take();
    const object = {};
    for (let i = 0; i < count; i++) {
      const key = takeString();
      // An assignment to this key would change the prototype.
      if (key === "__proto__") throw new TypeError("An isolated module sent a property named __proto__");
      object[key] = decode();
    }
    return object;
  }
  throw new TypeError("An isolated module sent a value of an unknown kind");
}

export function succeed(value) {
  begin();
  put(1);
  encode(value);
}

export function fail(error) {
  const isError = error instanceof Error;
  begin();
  put(0);
  putString(isError ? String(error.name) : "Error");
  putString(isError ? String(error.message) : String(error));
}

/** What the called function returned or threw. */
export function outcome() {
  if (take() === 1) return decode();
  const name = takeString();
  const message = takeString();
  if (name === "TypeError") throw new TypeError(message);
  if (name === "RangeError") throw new RangeError(message);
  if (name === "SyntaxError") throw new SyntaxError(message);
  throw new Error(message);
}
`;
