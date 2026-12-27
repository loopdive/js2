// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The state of one inspection, and what a kind of object says about its text. */
import { MAX_ENTRIES } from "./layout.js";
import { more } from "./text.js";

export interface Printer {
  /** How many levels below the printed object another one is still opened. */
  readonly depth: number;
  indentation: number;
  /** The level of the object opened last. */
  innermost: number;
  /** The objects around the current one. */
  readonly open: object[];
  /** The objects one of whose parts refers back to them, in the order they were met. */
  readonly circular: object[];
}

export const newPrinter = (depth: number): Printer => ({
  depth,
  indentation: 0,
  innermost: 0,
  open: [],
  circular: [],
});

/** What `print` writes, `by` columns further in. */
export function nested(printer: Printer, by: number, print: () => string): string {
  printer.indentation += by;
  const text = print();
  printer.indentation -= by;
  return text;
}

export interface Shape {
  /** What stands before the brackets: a function's or an error's text. */
  base: string;
  open: string;
  close: string;
  /** The own properties to write; absent: the enumerable ones, without the elements of a list. */
  keys: readonly PropertyKey[] | undefined;
  /** What the object holds besides its properties; absent: nothing. */
  entries: ((level: number) => string[]) | undefined;
  /** Its entries are elements, which stand in columns where there are many. */
  isList: boolean;
  /** With no property and no entry, `base` stands without brackets. */
  standsAlone: boolean;
}

/** An object of no kind. Every field is its own, as a program may add keys to `Object.prototype`. */
export const newShape = (): Shape => ({
  base: "",
  open: "{",
  close: "}",
  keys: undefined,
  entries: undefined,
  isList: false,
  standsAlone: false,
});

/** An object as its kind finds it: its class name, its @@toStringTag unless that is a property to write, its shape. */
export interface Inspected {
  readonly printer: Printer;
  readonly value: object;
  readonly name: string | null;
  readonly tag: string;
  readonly shape: Shape;
}

/** Fills in the shape of an object of its kind and answers whether it is one. */
export type Kind = (inspected: Inspected) => boolean;

/** The kinds of objects this program can hold: each module below adds its own. */
export const KINDS: Kind[] = [];

/** The text that an object gives of itself, undefined where it gives none. */
export type OwnText = (printer: Printer, value: object, level: number) => string | undefined;

/** Holds `custom-text.ts` in a program that can have such objects. */
export const OWN_TEXTS: OwnText[] = [];

/** `base` is all there is to write, unless the object has properties. */
export function standsAlone(shape: Shape, base: string): true {
  shape.base = base;
  shape.standsAlone = true;
  return true;
}

/** The first entries of `size`, each from `entry`, and how many more there are. */
export function firstEntries(size: number, entry: (index: number) => string, what = "item"): string[] {
  const entries: string[] = [];
  for (let i = 0; i < size && i < MAX_ENTRIES; i++) entries.push(entry(i));
  if (size > MAX_ENTRIES) entries.push(more(size - MAX_ENTRIES, what));
  return entries;
}
