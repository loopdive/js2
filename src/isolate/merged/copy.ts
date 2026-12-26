// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9655) The function that copies plain data for a box, as source of that box. */

export const COPY = "js2$copy";

const KINDS = "Int8 Uint8 Uint8Clamped Int16 Uint16 Int32 Uint32 Float32 Float64".split(" ");

/** The typed arrays that code can make: every kind costs space in the module. */
export function typedArraysIn(sources: readonly string[]): string[] {
  const isNamed = (kind: string): boolean => sources.some((source) => source.includes(`${kind}Array`));
  const givesBytes = sources.some((source) => /TextEncoder|Buffer/.test(source));
  return KINDS.filter((kind) => isNamed(kind) || (kind === "Uint8" && givesBytes)).map((kind) => `${kind}Array`);
}

const copyTypedArray = (type: string): string => `if (value instanceof ${type}) {
    const items = new ${type}(+value.length);
    for (let i = 0; i < items.length; i++) items[i] = +value[i];
    return items;
  }
  `;

/** It never returns `value` or a part of it, so the analysis sees that no object crosses. */
export const copySource = (typedArrays: readonly string[]): string => `export function ${COPY}(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value === false) return false;
  if (value === true) return true;
  if (typeof value === "number") return +value;
  if (typeof value === "string") return String(value);
  ${typedArrays.map(copyTypedArray).join("")}if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i++) items.push(${COPY}(value[i]));
    return items;
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const object = {};
    for (const key of Object.keys(value)) {
      if (key === "__proto__") throw new TypeError("An object with a property named __proto__ cannot be copied");
      object[key] = ${COPY}(value[key]);
    }
    return object;
  }
  throw new TypeError("Only plain data can be copied for another box");
}
`;
