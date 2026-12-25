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

/** The object of the page that is the program's `document`. */
export const DOCUMENT = 0;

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
  /** A function of the program. */
  | { readonly f: number }
  /** A plain object of the program, copied. */
  | { readonly r: Readonly<Record<string, Wire>> };

export type PageRequest =
  /** Whether there is a page. */
  | readonly [operation: "open"]
  | readonly [operation: "get", object: number, member: string]
  | readonly [operation: "set", object: number, member: string, value: Wire]
  | readonly [operation: "call", object: number, member: string, args: readonly Wire[]]
  /** `this` and the arguments of the function that the page is calling. */
  | readonly [operation: "arguments"]
  /** What that function answered. */
  | readonly [operation: "answer", value: Wire]
  /** What it threw: the message of an error and its name, or another value. */
  | readonly [operation: "throw", value: Wire, name: string | null];

export type PageReply =
  | { readonly value: Wire }
  | { readonly error: { readonly name: string; readonly message: string } };
