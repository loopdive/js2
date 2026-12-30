// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The arguments and the environment that a WASI host started the program with. */
import { BYTES, BYTES_SIZE, WORDS, check, loadBytes, __js2b_load_word } from "./memory.js";
import { decode } from "./text-coding.js";

function __js2b_args_get(places: number, _bytes: number): number {
  return places;
}
function __js2b_args_sizes_get(count: number, _size: number): number {
  return count;
}
function __js2b_environ_get(places: number, _bytes: number): number {
  return places;
}
function __js2b_environ_sizes_get(count: number, _size: number): number {
  return count;
}

/** The texts that end with a zero: the host writes their addresses, then the texts. */
function hostTexts(what: string, errno: number, fill: (places: number, bytes: number) => number): string[] {
  check(errno, what);
  const [count, size] = [__js2b_load_word(WORDS), __js2b_load_word(WORDS + 4)];
  // Node's host answers an error to a question for no texts.
  if (count === 0) return [];
  const bytes = BYTES + 4 * count;
  if (4 * count + size > BYTES_SIZE) throw new RangeError(`${what} has ${size} bytes, more than there is room for`);
  check(fill(BYTES, bytes), what);
  return decode(loadBytes(bytes, size - 1)).split("\0");
}

let heldArguments: string[] | undefined;
let heldEnvironment: Record<string, string> | undefined;

/** As node's: the program that runs, the script, and what the user wrote behind it. */
export const programArguments = (): string[] => (heldArguments ??= readArguments());

/** The environment; what the program writes into it is for itself. */
export function programEnvironment(launcher = false): Record<string, string> {
  if (heldEnvironment === undefined) {
    heldEnvironment = readEnvironment();
    // The full Node library consumes this at startup. The small process module has no os binding.
    if (!launcher) Reflect.deleteProperty(heldEnvironment, "JS2_WASI_TOTAL_MEMORY");
  }
  return heldEnvironment;
}

function readArguments(): string[] {
  const [script = "", ...rest] = hostTexts("argv", __js2b_args_sizes_get(WORDS, WORDS + 4), (places, bytes) =>
    __js2b_args_get(places, bytes),
  );
  return ["wasi", script, ...rest];
}

function readEnvironment(): Record<string, string> {
  const variables = hostTexts("env", __js2b_environ_sizes_get(WORDS, WORDS + 4), (places, bytes) =>
    __js2b_environ_get(places, bytes),
  );
  return Object.fromEntries(
    variables.map((variable) => {
      const end = variable.indexOf("=");
      return [variable.slice(0, end), variable.slice(end + 1)];
    }),
  );
}
