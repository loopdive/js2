// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The source that every isolated module is compiled with. It copies values through the channel as numbers.
 *
 * Copies cross, never references: a function or a class instance throws a TypeError, a proxy arrives as a plain object. Each module has this code
 * for itself, so the code protects its own module only. What a module cannot do at all is up to the linker.
 */

/** Doubles that occur nowhere else. `importMarkedFunctions` finds the placeholders by them. */
const marker = (index: number): number => Number(`7.31845${String(index).padStart(5, "0")}e-289`);

export interface Gate {
  name: string;
  marker: number;
}

/** The placeholders of a module that calls `calls` functions of others, in the order `begin, put, end, take, call0, ...`. */
export function placeholders(calls: number): Gate[] {
  const names = ["begin", "put", "end", "take", ...Array.from({ length: calls }, (_, i) => `call${i}`)];
  return names.map((name, index) => ({ name, marker: marker(index) }));
}

/** The compiler must not see that a placeholder always throws, or it drops the code after each call. */
export function gateSource(calls: number): string {
  const [begin, put, end, take, ...others] = placeholders(calls);
  const test = ({ marker }: Gate) => `if (gate !== ${marker}) throw new Error("not linked");`;
  return `let gate = 0;
export function openGate(value: number): void { gate = value; }
export function begin(): void { ${test(begin!)} gate = 1; }
export function put(value: number): void { ${test(put!)} gate = value; }
export function end(): void { ${test(end!)} gate = 3; }
export function take(): number { ${test(take!)} return gate; }
${others.map((call) => `export function ${call.name}(): void { ${test(call)} gate = 2; }`).join("\n")}
`;
}

/** What in a source can make a byte array. The support for them is a quarter of a small module. */
export const usesBytes = (source: string): boolean => /Uint8|TextEncoder|Buffer/.test(source);

const ENCODE_BYTES = "else if (value instanceof Uint8Array) message.push(6, value.slice());\n  ";
const DECODE_BYTES = "if (kind === 6) return next(message);\n  ";
const SEND_BYTES = `else if (typeof part === "object") {
      const size = +part.length;
      put(-2);
      put(size);
      for (let k = 0; k < size; k++) put(+part[k]);
    } `;
const RECEIVE_BYTES = `else if (size === -2) {
      const bytes = new Uint8Array(take());
      for (let k = 0; k < bytes.length; k++) bytes[k] = take();
      message.push(bytes);
    } `;

/**
 * JavaScript, because it handles values of any type. `+` tells the compiler which of them are numbers.
 *
 * Reading a value can run code of the module, a getter for example, and that code can call other modules, which use the
 * same channel. So a message is complete before `send` starts, and `receive` takes all of it before anything reads it.
 * If the module has replaced `charCodeAt` or `push` with code that calls others, the channel stops the program.
 *
 * A message is a list of numbers and strings. The channel has its length and then each part: a string as its length and
 * its characters, a number behind -1, a byte array behind -2.
 */
export const codecSource = (
  gates: string,
  withBytes: boolean,
): string => `import { begin, end, put, take } from "${gates}";

export function send(message) {
  const length = +message.length;
  begin();
  put(length);
  for (let i = 0; i < length; i++) {
    const part = message[i];
    if (typeof part === "string") {
      const size = +part.length;
      put(size);
      for (let k = 0; k < size; k++) put(+part.charCodeAt(k));
    } ${withBytes ? SEND_BYTES : ""}else { put(-1); put(+part); }
  }
  end();
}

/** A message with the position of its next part in front. */
function receive() {
  const length = take();
  const message = [1];
  for (let i = 0; i < length; i++) {
    const size = take();
    if (size === -1) message.push(take());
    ${withBytes ? RECEIVE_BYTES : ""}else {
      let text = "";
      for (let k = 0; k < size; k++) text += String.fromCharCode(take());
      message.push(text);
    }
  }
  return message;
}

function next(message) {
  const at = +message[0];
  if (at >= +message.length) throw new TypeError("A message from an isolated module is too short");
  message[0] = at + 1;
  return message[at];
}

export function encode(message, value) {
  if (value === undefined) message.push(0);
  else if (value === null) message.push(1);
  else if (value === false) message.push(2);
  else if (value === true) message.push(3);
  else if (typeof value === "number") message.push(4, +value);
  else if (typeof value === "string") message.push(5, value);
  ${withBytes ? ENCODE_BYTES : ""}else if (Array.isArray(value)) {
    const length = +value.length;
    message.push(7, length);
    for (let i = 0; i < length; i++) encode(message, value[i]);
  } else if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const keys = Object.keys(value);
    const count = +keys.length;
    message.push(8, count);
    for (let i = 0; i < count; i++) { message.push(keys[i]); encode(message, value[keys[i]]); }
  } else throw new TypeError("Only copies of plain data can leave an isolated module");
}

function decode(message) {
  const kind = +next(message);
  if (kind === 0) return undefined;
  if (kind === 1) return null;
  if (kind === 2) return false;
  if (kind === 3) return true;
  if (kind === 4) return +next(message);
  if (kind === 5) return String(next(message));
  ${withBytes ? DECODE_BYTES : ""}if (kind === 7) {
    const length = +next(message);
    const items = [];
    for (let i = 0; i < length; i++) items.push(decode(message));
    return items;
  }
  if (kind === 8) {
    const count = +next(message);
    const object = {};
    for (let i = 0; i < count; i++) {
      const key = String(next(message));
      // An assignment to this key would change the prototype.
      if (key === "__proto__") throw new TypeError("An isolated module sent a property named __proto__");
      object[key] = decode(message);
    }
    return object;
  }
  throw new TypeError("An isolated module sent a value of an unknown kind");
}

/** The arguments of a call. */
export function received() { return decode(receive()); }

export function succeed(value) {
  const message = [1];
  encode(message, value);
  send(message);
}

export function fail(error) {
  let name = "Error";
  let message = "";
  try {
    if (error instanceof Error) {
      message = String(error.message);
      name = String(error.name);
    } else message = String(error);
  } catch (another) { message = "The error has no text"; }
  send([0, name, message]);
}

/** What the called function returned or threw. */
export function outcome() {
  const answer = receive();
  if (+next(answer) === 1) return decode(answer);
  const name = String(next(answer));
  const message = String(next(answer));
  if (name === "TypeError") throw new TypeError(message);
  if (name === "RangeError") throw new RangeError(message);
  if (name === "SyntaxError") throw new SyntaxError(message);
  throw new Error(message);
}
`;
