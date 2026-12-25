// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where each value of an initializer goes. */
import { refuse } from "./diagnostics.js";
import type { Expression, Initializer, InitializerItem, InitializerList } from "./syntax.js";
import { type ArrayType, CHAR, type CType, describe, memberOf, sizeOf, type StructType } from "./types.js";

export interface InitializerPart {
  readonly offset: number;
  readonly type: CType;
  readonly value: Expression;
}

/** The parts of the initializer, and the type of the variable, whose length an initializer can give. */
export function initializerOf(
  type: CType,
  initializer: Initializer,
): { readonly type: CType; readonly parts: readonly InitializerPart[] } {
  const parts: InitializerPart[] = [];
  const length = place(type, initializer, 0, parts);
  return { type: type.kind === "array" && type.length === undefined ? { ...type, length } : type, parts };
}

/** Whether the bytes of a string are the elements of the array. */
const isCharacters = ({ of }: ArrayType): boolean => of.kind === "integer" && of.size === CHAR.size;

/** Answers how many elements an array has by its initializer. */
function place(type: CType, initializer: Initializer, offset: number, parts: InitializerPart[]): number {
  if (type.kind === "array") {
    const only =
      initializer.kind === "list" && initializer.items.length === 1 ? initializer.items[0]!.value : initializer;
    if (only.kind === "text" && isCharacters(type)) {
      const { length } = only.bytes;
      parts.push({ offset, type: { ...type, length: type.length ?? length }, value: only });
      return length;
    }
  }
  if (initializer.kind !== "list") {
    if (type.kind === "array") refuse(`${describe(type)} needs a list of values`, initializer);
    parts.push({ offset, type, value: initializer });
    return 1;
  }
  if (type.kind === "array") return placeElements(type, initializer, offset, parts);
  if (type.kind === "struct") return placeMembers(type, initializer, offset, parts);
  const [item, ...rest] = initializer.items;
  if (rest.length) refuse(`${describe(type)} takes one value`, rest[0]!.value);
  return item ? place(type, item.value, offset, parts) : 0;
}

/** C lets a list leave out the braces of an inner list. */
function requireBraces(type: CType, { value }: InitializerItem): void {
  const isInner = type.kind === "array" && !(value.kind === "text" && isCharacters(type));
  if (isInner && value.kind !== "list") refuse("write the values of an inner array in braces of their own", value);
}

function placeElements(type: ArrayType, { items }: InitializerList, start: number, parts: InitializerPart[]): number {
  const size = sizeOf(type.of)!;
  let [index, length] = [0, 0];
  for (const item of items) {
    if (typeof item.designator === "string") refuse(`an array has no member ${item.designator}`, item.value);
    index = item.designator ?? index;
    if (index >= (type.length ?? Infinity)) refuse(`${describe(type)} has no element ${index}`, item.value);
    requireBraces(type.of, item);
    place(type.of, item.value, start + index * size, parts);
    length = Math.max(length, ++index);
  }
  return length;
}

function placeMembers(type: StructType, { items }: InitializerList, start: number, parts: InitializerPart[]): number {
  const members = type.members ?? [];
  let next = 0;
  for (const item of items) {
    const { designator } = item;
    const named = typeof designator === "string" ? memberOf(type, designator) : undefined;
    if (named) next = members.findIndex(({ offset }) => offset === named.offset);
    const member = designator === undefined ? members[next] : named;
    // `{0}` for a struct whose first member is a struct or an array.
    if (!member) refuse(`${describe(type)} has no member ${designator ?? `number ${next + 1}`}`, item.value);
    const inner = member.type.kind === "struct" || member.type.kind === "array";
    if (inner && item.value.kind === "number")
      place(member.type, { ...item.value, kind: "list", items: [{ value: item.value }] }, start + member.offset, parts);
    else {
      requireBraces(member.type, item);
      place(member.type, item.value, start + member.offset, parts);
    }
    next++;
  }
  return 1;
}
