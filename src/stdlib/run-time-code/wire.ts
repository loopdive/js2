// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) What the program and QuickJS say to each other, in numbers. A request is its operation, the id of the object
// that it is about and a list of values. The reply says whether the value behind it was thrown, and whether the other
// side has jobs waiting.

/** How the numbers cross. Each side has one; engine.c says when which side may use it. */
export interface Line {
  begin(): void;
  put(number: number): void;
  take(): number;
  putText(text: string): void;
  takeText(): string;
  /** Lets the other side answer. */
  run(): void;
  /** Whether this side has jobs waiting. */
  hasJobs(): boolean;
  /** The other side has some. */
  noteJobs(): void;
}

/** The tag of a value. What follows it: */
export const UNDEFINED = 0;
export const NULL = 1;
export const FALSE = 2;
export const TRUE = 3;
/** the number, */
export const NUMBER = 4;
/** the text, */
export const TEXT = 5;
/** the text of its digits, */
export const BIGINT = 6;
/** its place in `SYMBOLS`, */
export const SHARED_SYMBOL = 7;
/** its key, */
export const REGISTERED_SYMBOL = 8;
/** the sender's id and the description, */
export const SYMBOL = 9;
/** the sender's id and its kind, */
export const MINE = 10;
/** the receiver's id, */
export const YOURS = 11;
/** how many values there are, and those. */
export const LIST = 12;

/** The kinds of objects whose stand-ins differ. */
export const PLAIN = 0;
export const CALLABLE = 1;
export const ARRAY = 2;

/** The operations. The engine's C code asks for this one, and gets the number alone. */
export const NOW = 0;
/** Both sides ask these of an object: */
export const GET = 1;
export const SET = 2;
export const HAS = 3;
export const DELETE = 4;
export const KEYS = 5;
export const DESCRIPTOR = 6;
export const DEFINE = 7;
export const PROTOTYPE = 8;
export const SET_PROTOTYPE = 9;
export const IS_EXTENSIBLE = 10;
export const PREVENT_EXTENSIONS = 11;
export const CALL = 12;
export const CONSTRUCT = 13;
/** The other side has forgotten the object, which it got so many times. */
export const RELEASE = 14;
/** The program asks these: `(global object, console, …names of the shared classes)`, */
export const START = 15;
/** `(kind, …texts)`, */
export const RUN_TEXTS = 16;
/** `(text, this, isInFunction, isStrict, writable, get, set, …names)`, */
export const RUN_IN_FUNCTION = 17;
/** `()`. */
export const RUN_JOBS = 18;
/** The engine asks this one. */
export const RANDOM = 19;
/** `(writable, get, set, …names)`, after the start of a program that is a script. */
export const SCRIPT_SCOPE = 20;
