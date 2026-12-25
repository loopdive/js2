// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) How a program and the page it runs on talk to each other. The program's side is `ir-option/page-library.ts`,
 * the page's `runtime/page-host.ts`.
 *
 * All goes through one function of the host that takes and answers a number, so it works on every backend and while the
 * program starts. The program hands over the numbers of a request one by one and then {@link SEND}, which answers the
 * first number of the reply. {@link NEXT} in place of a request asks for the next one, as long as something is missing.
 *
 * In both directions a value starts with one number, its {@link TAG} plus {@link TAGS} times a count or the number of
 * something, and what the tag says follows. A request starts likewise with its operation, a position in
 * {@link OPERATIONS}, and the object that it is about. The name of a member and the values follow. A reply is its value, and for a call the
 * bytes the page wrote into. A short text gets a number when it crosses first, counted for each direction, and later
 * only that number crosses.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** The runtime function `(unit: f64) -> f64` that a host with a page answers. */
export const PAGE_EXCHANGE = "js.object.page-exchange";
/** The IR path lowers a call of this name as {@link PAGE_EXCHANGE}. */
export const EXCHANGE_CALL = `${VALUE_BRIDGE_PREFIX}page_exchange`;
/** The program's export that calls one of its functions. The page asks for the answer, the program for the arguments. */
export const CALL_BACK = `${VALUE_BRIDGE_PREFIX}page_call`;

/** Asks for the next number of the reply. */
export const NEXT = -1;

/** Ends a request. No other number of a request is `NaN`. */
export const SEND = NaN;

/** More than there are tags or operations. */
export const TAGS = 32;

export const TAG = {
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  NaN: 4,
  /** Any other number follows. */
  number: 5,
  /** How many code units follow. */
  text: 6,
  /** The same for a text that gets the next number, see {@link KEPT_TEXT}. */
  keptText: 7,
  /** The number of a kept text. */
  knownText: 8,
  /** How many values follow. */
  list: 9,
  /** The number of an object of the page. */
  object: 10,
  /** The same, and the name of its method follows. */
  method: 11,
  /** The number of a promise of the page. */
  promise: 12,
  /** The number of a function of the program. */
  function: 13,
  /** A list follows: name, message, and whether it is a `DOMException`. */
  error: 14,
  /** How many bytes of a `Uint8Array` follow. */
  bytes: 15,
  /** The same for an `ArrayBuffer`. */
  buffer: 16,
  /** A list follows: the keys of a plain object, each before its value. */
  record: 17,
  /** The value follows that the reply throws. */
  thrown: 18,
} as const;

/** Which texts are kept, and how many of them in each direction. */
export const KEPT_TEXT = { longest: 40, most: 4096 } as const;

/** The capability `page@1` as an embedder provides it. */
export const EMBEDDER_PAGE = {
  capabilityId: "page",
  providerId: "embedder",
  module: "env",
  name: "__page_exchange",
} as const;

/** The objects of the page that are the program's `document` and `window`. */
export const DOCUMENT = 0;
export const WINDOW = 1;

/** A value on its way as the page's side handles it: a primitive or a list as it is, everything else by its kind. */
export type Wire =
  | undefined
  | null
  | boolean
  | number
  | string
  | readonly Wire[]
  /** An object of the page, or its method `m`. */
  | { readonly o: number; readonly m?: string }
  /** A promise of the page. */
  | { readonly p: number }
  /** A function of the program. */
  | { readonly f: number }
  /** An error: its name and message, and whether it is a `DOMException`. */
  | { readonly e: readonly [name: string, message: string, dom: boolean] }
  | { readonly b: ArrayBuffer | Uint8Array }
  /** A plain object, copied. */
  | { readonly r: Readonly<Record<string, Wire>> };

export const OPERATIONS = [
  "global",
  "get",
  "set",
  "call",
  "new",
  "instance",
  "settle",
  "arguments",
  "answer",
  "throw",
] as const;

/** `object` is 0 and `member` is empty where they say nothing. */
export type PageRequest =
  /** The global of the page. One whose reading fails fails again at each use, as it would where the program reads it. */
  | readonly [operation: "global", object: number, member: string]
  | readonly [operation: "get", object: number, member: string]
  | readonly [operation: "set", object: number, member: string, value: Wire]
  | readonly [operation: "call" | "new", object: number, member: string, ...args: readonly Wire[]]
  /** Whether the value is an instance of the member, a class. */
  | readonly [operation: "instance", object: number, member: string, value: Wire]
  /** The functions of the program that a promise calls once it is settled. */
  | readonly [operation: "settle", promise: number, member: string, resolve: Wire, reject: Wire]
  /** `this` and the arguments of the function that the page is calling. */
  | readonly [operation: "arguments", object: number, member: string]
  /** What that function answered. */
  | readonly [operation: "answer", object: number, member: string, value: Wire]
  /** What it threw. */
  | readonly [operation: "throw", object: number, member: string, value: Wire];

/** What the request answers or throws. `written` has the bytes after a call, for each argument that has any. */
export type PageReply =
  | { readonly value: Wire; readonly written?: readonly ({ readonly b: ArrayBuffer | Uint8Array } | null)[] }
  | { readonly error: Wire };
