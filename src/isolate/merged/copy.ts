// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9655) The function that copies plain data for a box, as source of that box. */

/** Names of the program must not start like this. */
export const RESERVED = "js2$";
export const COPY = `${RESERVED}copy`;

const KINDS = "Int8 Uint8 Uint8Clamped Int16 Uint16 Int32 Uint32 Float32 Float64".split(" ");

/** The typed arrays that code can make: every kind costs space in the module. */
function typedArraysIn(program: string): string[] {
  const givesBytes = /TextEncoder|Buffer/.test(program);
  const isMade = (kind: string): boolean => program.includes(`${kind}Array`) || (kind === "Uint8" && givesBytes);
  return KINDS.filter(isMade).map((kind) => `${kind}Array`);
}

const copyTypedArray = (type: string): string => `if (value instanceof ${type}) {
    const items = new ${type}(+value.length);
    copies.set(value, items);
    for (let i = 0; i < items.length; i++) items[i] = +value[i];
    return items;
  }
  `;
const COPY_BIGINT = `if (typeof value === "bigint") return BigInt(value);
  `;

const REFUSE_SYMBOLS = `if (Object.getOwnPropertySymbols(value).length > 0)
      throw new TypeError("An object with properties under symbols cannot be copied");
    `;

/**
 * It never returns `value` or a part of it, so the analysis sees that no object crosses. An object that stands at two
 * places, or holds itself, does so in the copy too.
 */
export const copySource = (program: string): string => `export function ${COPY}(value, copies = new Map()) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value === false) return false;
  if (value === true) return true;
  if (typeof value === "number") return +value;
  if (typeof value === "string") return String(value);
  ${/BigInt|\dn\b/.test(program) ? COPY_BIGINT : ""}if (copies.has(value)) return copies.get(value);
  ${typedArraysIn(program).map(copyTypedArray).join("")}if (Array.isArray(value)) {
    // A hole, or a property besides the elements.
    if (Object.keys(value).length !== value.length)
      throw new TypeError("An array with more or less than its elements cannot be copied");
    const items = [];
    copies.set(value, items);
    for (let i = 0; i < value.length; i++) items.push(${COPY}(value[i], copies));
    return items;
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    ${program.includes("Symbol") ? REFUSE_SYMBOLS : ""}const object = {};
    copies.set(value, object);
    for (const key of Object.keys(value)) {
      if (key === "__proto__") throw new TypeError("An object with a property named __proto__ cannot be copied");
      object[key] = ${COPY}(value[key], copies);
    }
    return object;
  }
  throw new TypeError("Only plain data can be copied for another box");
}
`;
