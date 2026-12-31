// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whom a certificate is for and who issued it: names of several parts (RFC 5280, RFC 2253). */
import type { DerReader } from "../cryptography/der.js";
import { SEQUENCE, countedBits, hexOf, part } from "../cryptography/der.js";
import { textOfLatin1 } from "../cryptography/number-bytes.js";
import { attributeName, dotted } from "./object-names.js";

/** The kinds of text whose letters have more than one byte, and the others. */
const [UTF8, UNIVERSAL, BMP, NUMERIC] = [0x0c, 0x1c, 0x1e, 0x12];
const TEXTS = new Set([UTF8, UNIVERSAL, BMP, NUMERIC, 0x13, 0x14, 0x16]);
const BITS = 0x03;

export const COMMON_NAME = "2.5.4.3";
export const EMAIL_ADDRESS = "1.2.840.113549.1.9.1";

interface Attribute {
  /** The identifier, with dots. */
  readonly kind: string;
  readonly tag: number;
  readonly bytes: Uint8Array;
}
/** Groups of attributes, most of one alone. */
export type Name = readonly (readonly Attribute[])[];

/** Throws where a text has bytes that are none of its kind. */
export function readName(reader: DerReader): Name {
  return reader.all((groups) => groups.set().all((group) => group.sequence().exactly(readAttribute)));
}
function readAttribute(reader: DerReader): Attribute {
  const kind = dotted(reader.identifier());
  const attribute = { kind, tag: reader.kind!, bytes: reader.contents() };
  const { tag, bytes } = attribute;
  if (tag === BITS) countedBits(bytes);
  else if (tag !== SEQUENCE && textOf(attribute) === undefined) throw new Error("no name");
  return attribute;
}

/** The text of UTF-8, or undefined where it is none. */
export function textOfUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The text of an attribute, or undefined where it is none. */
export function textOf({ tag, bytes }: Attribute): string | undefined {
  if (!TEXTS.has(tag)) return undefined;
  if (tag === UTF8) return textOfUtf8(bytes);
  const width = tag === BMP ? 2 : tag === UNIVERSAL ? 4 : 1;
  if (width === 1) return textOfLatin1(bytes);
  if (bytes.length % width !== 0) return undefined;
  let text = "";
  for (let at = 0; at < bytes.length; at += width) {
    let code = 0;
    for (let index = 0; index < width; index++) code = code * 256 + bytes[at + index]!;
    if (code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) return undefined;
    text += String.fromCodePoint(code);
  }
  return text;
}

const documentOf = ({ tag, bytes }: Attribute): Uint8Array => part(tag, bytes);
const hexOfDocument = (attribute: Attribute): string => hexOf(documentOf(attribute)).toUpperCase();

/** RFC 2253 puts a backslash before what separates parts, and before what may get lost at the ends. */
function escaped(text: string, hidesControls: boolean): string {
  const letters = [...text];
  return letters
    .map((letter, index) => {
      const isAtEnd = letter === " " && (index === 0 || index === letters.length - 1);
      if (isAtEnd || (letter === "#" && index === 0) || /[,+"\\<>;]/.test(letter)) return `\\${letter}`;
      const code = letter.charCodeAt(0);
      if (!hidesControls || (code >= 0x20 && code !== 0x7f)) return letter;
      return `\\${code.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");
}

const labelOf = (kind: string): string => attributeName(kind) ?? kind;

/** What OpenSSL prints of an attribute that is no text: its bytes. */
function printed(attribute: Attribute): string {
  const { tag, bytes } = attribute;
  const text = textOf(attribute);
  if (text !== undefined) return text;
  // The first byte of bits says how many of them do not count.
  return textOfLatin1(tag === BITS ? bytes.subarray(1) : documentOf(attribute));
}

/** One group in each line, as people read it. */
export const linesOf = (name: Name): string =>
  name.map((group) => group.map((one) => `${labelOf(one.kind)}=${escaped(printed(one), true)}`).join(" + ")).join("\n");

/** In one line, the last group first (RFC 2253). An attribute that nobody named stands there as its bytes. */
export function lineOf(name: Name): string | undefined {
  const groups: string[] = [];
  for (const group of name) {
    const parts: string[] = [];
    for (const attribute of [...group].reverse()) {
      const isNamed = attributeName(attribute.kind) !== undefined;
      const text = isNamed ? textOf(attribute) : `#${hexOfDocument(attribute)}`;
      if (text === undefined) return undefined;
      parts.push(`${labelOf(attribute.kind)}=${isNamed ? escaped(text, false) : text}`);
    }
    groups.unshift(parts.join("+"));
  }
  return groups.join(",");
}

/** By the label of an attribute its text, or several texts where it comes again. */
export function objectOf(name: Name): Record<string, string | string[]> {
  const object: Record<string, string | string[]> = Object.create(null);
  for (const attribute of name.flat()) {
    const text = textOf(attribute);
    if (text === undefined) continue;
    const label = labelOf(attribute.kind);
    const given = object[label];
    object[label] = given === undefined ? text : Array.isArray(given) ? [...given, text] : [given, text];
  }
  return object;
}

/** Letters beyond ASCII stay as they are. */
export const lower = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** What is the same for two names that mean the same: letters of any size, and any number of spaces. */
export const groupKeys = (name: Name): string[] => name.map((group) => JSON.stringify(group.map(attributeKey).sort()));
export const keyOf = (name: Name): string => JSON.stringify(groupKeys(name));

function attributeKey(attribute: Attribute): string {
  const { kind, tag } = attribute;
  const text = tag === NUMERIC ? undefined : textOf(attribute);
  if (text === undefined) return JSON.stringify([kind, tag, hexOfDocument(attribute)]);
  const plain = lower(text)
    .replace(/[ \t\n\v\f\r]+/g, " ")
    .replace(/^ | $/g, "");
  return JSON.stringify([kind, plain]);
}
