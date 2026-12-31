// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10099) The sources that js2 compiles around the visitor's files. They say what crosses between two modules: numbers,
 * texts and the like as they are, lists and objects as copies, functions not at all. Modules that are linked and those
 * that are compiled as one get the same rules, so swapping one form for the other changes no result.
 */
import type { FunctionKind } from "../../../src/isolate/parse-file.js";

/** The one function of a page that a module gets. js2 knows this name of a page's; what it does here is the system's. */
export const DOOR = "prompt";

/** The operations of the system that a file can import from "system", with how many arguments each takes. */
export const OPERATIONS = { list: 0, now: 0, read: 1, write: 2 } as const;
export type Operation = keyof typeof OPERATIONS;

/** An operation for the door that is none of the system's: a call of another module. */
export const LINK = "link";

/**
 * A value is packed as two: a list or an object as its text behind 1, all else as it is behind 0. An answer has -1 and
 * the kind of an error in front of its message.
 */
export const CROSSING = `

export function isPlain(value) {
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint")
    throw new TypeError("a " + typeof value + " cannot leave its module, only data can");
  return typeof value !== "object" || value === null;
}

export function copied(value) {
  return isPlain(value) ? value : JSON.parse(JSON.stringify(value));
}

/** An error as the other module sees it. */
export function plainError(error) {
  const isError = error instanceof Error;
  return errorOf(isError ? error.name : "Error", isError ? error.message : String(error));
}

export function errorOf(name, message) {
  if (name === "TypeError") return new TypeError(message);
  if (name === "RangeError") return new RangeError(message);
  if (name === "SyntaxError") return new SyntaxError(message);
  return new Error(message);
}

export function pack(list, value) {
  if (isPlain(value)) list.push(0, value);
  else list.push(1, JSON.stringify(value));
}

export function unpack(kind, value) {
  return kind === 1 ? JSON.parse(value) : value;
}
`;

/** Takes the door at the start, before any code of the visitor's runs. The page gives it only once. */
export const doorSource = (crossing: string): string => `
import { errorOf, pack, unpack } from "${crossing}";
const door = /** @type {any} */ (${DOOR});

export function ask(caller, operation, target, args) {
  const packed = [];
  for (let i = 0; i < args.length; i++) pack(packed, args[i]);
  const answer = door(caller, operation, target, packed);
  if (answer[0] === -1) throw errorOf(answer[1], answer[2]);
  return unpack(answer[0], answer[1]);
}
`;

export interface Named {
  readonly name: string;
  readonly kind: FunctionKind;
}

const parametersOf = ({ parameters, isVariadic }: FunctionKind): readonly string[] =>
  isVariadic ? ["...args"] : Array.from({ length: parameters }, (_, index) => `a${index}`);

/** The file "system" as the module `caller` finds it. */
export const systemSource = (door: string, caller: number): string => `
import { ask } from "${door}";
${Object.entries(OPERATIONS)
  .map(([name, count]) => {
    const args = parametersOf({ parameters: count }).join(", ");
    return `export function ${name}(${args}) { return ask(${caller}, "${name}", "", [${args}]); }`;
  })
  .join("\n")}
`;

/** A file that another module compiled by itself stands behind. */
export const linkedSource = (door: string, target: string, names: readonly string[]): string => `
import { ask } from "${door}";
${names.map((name) => `export function ${name}(...args) { return ask(0, "${LINK}", ${JSON.stringify(`${target}#${name}`)}, args); }`).join("\n")}
`;

/** The same file where both are compiled as one: a wall that the compiler can see through. */
export const joinedSource = (crossing: string, target: string, exports: readonly Named[]): string => `
import { copied, plainError } from "${crossing}";
${exports.map(({ name }) => `import { ${name} as own_${name} } from "${target}";`).join("\n")}
${exports
  .map(({ name, kind }) => {
    const parameters = parametersOf(kind);
    const args = kind.isVariadic ? "...args.map(copied)" : parameters.map((each) => `copied(${each})`).join(", ");
    return `export function ${name}(${parameters.join(", ")}) {
  try { return copied(own_${name}(${args})); } catch (error) { throw plainError(error); }
}`;
  })
  .join("\n")}
`;

/** How the page enters a module: `enter(name, packed arguments)` answers a packed value or an error. */
export const entrySource = (
  { door, crossing, target }: { door: string; crossing: string; target: string },
  exports: readonly Named[],
): string => `
import "${door}";
import { pack, plainError, unpack } from "${crossing}";
import { ${exports.map(({ name }) => `${name} as own_${name}`).join(", ")} } from "${target}";

function call(name, args) {
${exports
  .map(({ name, kind }) => {
    const args = kind.isVariadic
      ? "...args"
      : parametersOf(kind)
          .map((_, index) => `args[${index}]`)
          .join(", ");
    return `  if (name === "${name}") return own_${name}(${args});`;
  })
  .join("\n")}
  throw new TypeError("the module has no function " + name);
}

export function enter(name, packed) {
  try {
    const args = [];
    for (let i = 0; i < packed.length; i += 2) args.push(unpack(packed[i], packed[i + 1]));
    const answer = [];
    pack(answer, call(name, args));
    return answer;
  } catch (error) {
    const plain = plainError(error);
    return [-1, plain.name, plain.message];
  }
}
`;
