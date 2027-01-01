// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A module that carries what the compiler knows about it in a section of its own.

import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import { bytesDigest, fnv1a64 } from "../shared/contracts/text-digest.js";

/** The section: a line with the format and the digest of all the rest, then the text. */
const HEAD = /^(\d+) ([0-9a-f]+)\n/;

const digestOf = (module: Uint8Array, text: string): string => bytesDigest(module) + fnv1a64(text);

interface ModuleRecord {
  /** Of the section. */
  readonly name: string;
  readonly format: number;
  readonly text: string;
}

export const withRecord = (module: Uint8Array, { name, format, text }: ModuleRecord): Uint8Array =>
  withCustomSection(module, name, new TextEncoder().encode(`${format} ${digestOf(module, text)}\n${text}`));

/** A damaged file does not reach a program. */
export function readRecord(file: Uint8Array, name: string, format: number) {
  const section = readCustomSections(file, "the compiled library").find((section) => section.name === name);
  if (!section) throw new Error("this module is not a compiled library");
  const record = new TextDecoder().decode(section.payload);
  const [head, found, digest] = HEAD.exec(record) ?? [""];
  if (found !== undefined && found !== String(format))
    throw new Error(`the compiled library has format ${found}, not ${format}`);
  const module = file.slice(0, section.start);
  const text = record.slice(head!.length);
  if (digest !== digestOf(module, text)) throw new Error("the compiled library is damaged");
  return { module, text };
}
