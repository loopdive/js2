// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Typed arrays for a program that is complete by guesses. The analysis takes what the built-in constructors make
// for unknown, but it follows a class whose code is there: this module writes one for each, which holds numbers.
import { TYPED_ARRAY_NAMES, type TypedArrayName } from "../shared/contracts/value-bridge-abi.js";
import { NUMBER, UNKNOWN_VALUE } from "./declared-values.js";

/** No file of a program has this name. */
export const TYPED_ARRAYS = "./js2 typed arrays.mjs";

/** Methods by what they do: the first ones give the array itself, or one like it. */
const SAME = "subarray slice fill reverse sort copyWithin toReversed toSorted with";
const WITH_ELEMENT = { map: "return this;", filter: "return this;", find: "return this[0];", forEach: "" };
const TESTS = "some every";
const NUMBERS = "indexOf lastIndexOf at findIndex";

/** The text of a module, with an import of the classes that it makes objects of. */
export function withTypedArrays(text: string): string {
  const used = TYPED_ARRAY_NAMES.filter((name) => text.includes(`new ${name}()`));
  return used.length === 0 ? text : `import { ${used.join(", ")} } from ${JSON.stringify(TYPED_ARRAYS)};\n${text}`;
}

export function typedArrays(names: Iterable<TypedArrayName>): string {
  return [UNKNOWN_VALUE, ...[...names].map(classOf)].join("\n");
}

function classOf(name: TypedArrayName): string {
  const element = name.startsWith("Big") ? "1n" : NUMBER;
  const methods = (all: string, body: string, given = ""): string[] =>
    all.split(" ").map((method) => `${method}(${given}) { ${body} }`);
  const use = `if (use) use(${element}, ${NUMBER}, this);`;
  return `export class ${name} {
constructor() { this[${NUMBER}] = ${element}; this.length = ${NUMBER}; this.byteLength = ${NUMBER}; this.byteOffset = ${NUMBER}; this.BYTES_PER_ELEMENT = ${NUMBER}; }
static from() { return new ${name}(); }
static of() { return new ${name}(); }
${methods(SAME, "return this;").join("\n")}
${Object.entries(WITH_ELEMENT)
  .flatMap(([method, body]) => methods(method, `${use} ${body}`, "use"))
  .join("\n")}
${methods(TESTS, `${use} return !!unknown;`, "use").join("\n")}
${methods(NUMBERS, `return ${NUMBER};`).join("\n")}
reduce(use, start) { let all = start; all = use(all, ${element}, ${NUMBER}, this); return all; }
join() { return String(unknown); }
includes() { return !!unknown; }
set() {}
values() { return [${element}].values(); }
[Symbol.iterator]() { return [${element}].values(); }
}
${name}.BYTES_PER_ELEMENT = ${NUMBER};`;
}
