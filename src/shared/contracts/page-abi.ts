// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) How a program and the page it runs on talk to each other. The program's side is `ir-option/page-library.ts`,
 * the page's `runtime/page-host.ts`.
 *
 * All goes through one function of the host that takes and answers a number, so it works on every backend and while the
 * program starts: the program hands over the code units of a request, `SEND` sends it and answers the length of the
 * reply, and `unitAt` asks for one unit of it. Requests and replies are JSON texts.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** The runtime function `(unit: f64) -> f64` that a host with a page answers. */
export const PAGE_EXCHANGE = "js.object.page-exchange";
/** The IR path lowers a call of this name as {@link PAGE_EXCHANGE}. */
export const EXCHANGE_CALL = `${VALUE_BRIDGE_PREFIX}page_exchange`;
/** The program's export that calls one of its functions. The page asks for the answer, the program for the arguments. */
export const CALL_BACK = `${VALUE_BRIDGE_PREFIX}page_call`;

export const SEND = -1;
export const unitAt = (index: number): number => -2 - index;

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

/** A value on its way: a primitive or a list as it is, everything else under the letter of its kind. */
export type Wire =
  | null
  | boolean
  | number
  | string
  | readonly Wire[]
  /** `undefined`, `NaN` or an infinite number. */
  | { readonly v: string }
  /** An object of the page, or its method `m`. */
  | { readonly o: number; readonly m?: string }
  /** A promise of the page. */
  | { readonly p: number }
  /** A function of the program. */
  | { readonly f: number }
  /** An object of the program that listens to events. */
  | { readonly l: number }
  /** An error: its name and message, and whether it is a `DOMException`. */
  | { readonly e: readonly [name: string, message: string, dom: boolean] }
  /** The bytes of a buffer, a character each, and the name of its class. */
  | { readonly b: string; readonly t: string }
  /** A plain object, copied. */
  | { readonly r: Readonly<Record<string, Wire>> };

export type PageRequest =
  /** The global of the page. One whose reading fails fails again at each use, as it would where the program reads it. */
  | readonly [operation: "global", name: string]
  | readonly [operation: "get", object: number, member: string]
  | readonly [operation: "has", object: number, member: string]
  /** Answers whether the object has the member. Without it, nothing is set. */
  | readonly [operation: "set", object: number, member: string, value: Wire]
  | readonly [operation: "call" | "new", object: number, member: string, args: readonly Wire[]]
  /** The object's member, a class, as an object with members of its own. */
  | readonly [operation: "class", object: number, member: string]
  /** Registers a class of the program, which is its function `type`, as a custom element. */
  | readonly [operation: "define", registry: number, name: string, type: number, description: Wire, options: Wire]
  /** A new element of such a class, for the class's own constructor. */
  | readonly [operation: "element", type: number]
  /** Whether the value is an instance of the member, a class. */
  | readonly [operation: "instance", object: number, member: string, value: Wire]
  /** The functions of the program that a promise calls once it is settled. */
  | readonly [operation: "settle", promise: number, resolve: Wire, reject: Wire]
  /** `this` and the arguments of the function that the page is calling. */
  | readonly [operation: "arguments"]
  /** What that function answered. */
  | readonly [operation: "answer", value: Wire]
  /** What it threw. */
  | readonly [operation: "throw", value: Wire];

/** What the request answers or throws. `written` has the bytes after a call, for each argument that has any. */
export type PageReply =
  | { readonly value: Wire; readonly written?: readonly (string | null)[] }
  | { readonly error: Wire };
