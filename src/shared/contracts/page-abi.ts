// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) How a program and the page it runs on talk to each other. The program's side is `ir-option/page-library.ts`,
 * the page's `runtime/page-host.ts`.
 *
 * An optional JS adapter passes whole text payloads through EMBEDDER_PAGE_TEXT. The framing and all other data
 * go through one function of the host that takes and answers a number, so it works on every backend and while the
 * program starts. The program hands over the numbers of a request one by one, ends it with {@link SEND}, which answers
 * the first number of the reply, and asks with {@link NEXT} for each further one.
 *
 * In both directions a value starts with one number, its {@link TAG} plus {@link TAGS} times a count or the number of
 * something, and what the tag says follows. No number of a value in a request is negative, so a negative one starts a
 * request: {@link START} minus the same sum of the object that it is about and its operation, a position in
 * {@link OPERATIONS} to which one of {@link REPLY} adds as many positions as there are. The name of a member and the
 * values follow. A reply is its value, and for a call the bytes the page wrote into.
 *
 * A request may stop halfway, when the program runs out of stack. The next one then starts afresh. That is also why a
 * short text crosses with a number of its own, by which the sender names it later, but only once it knows that the
 * other side read it: the program after the reply, the page when the next request says so ({@link REPLY}).
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** The file that joins the program's side to the program. */
export const PAGE_LIBRARY = `${VALUE_BRIDGE_PREFIX}page.js`;
export const isPageLibrary = (fileName: string): boolean => fileName.endsWith(PAGE_LIBRARY);

/** The runtime function `(unit: f64) -> f64` that a host with a page answers. */
export const PAGE_EXCHANGE = "js.object.page-exchange";
/** The IR path lowers a call of this name as {@link PAGE_EXCHANGE}. */
export const EXCHANGE_CALL = `${VALUE_BRIDGE_PREFIX}page_exchange`;
/** The program's export that calls one of its functions. The page asks for the answer, the program for the arguments. */
export const CALL_BACK = `${VALUE_BRIDGE_PREFIX}page_call`;

/** Asks for the next number of the reply. */
export const NEXT = -1;

/** Private instructions of the JS adapter, between NEXT and START. They never enter the numeric stream. */
export const WRITE_TEXT = -1.25;
export const READ_TEXT = -1.5;

/** Ends a request. No other number of a request is `NaN`. */
export const SEND = NaN;

/** The highest number that starts a request. */
export const START = -2;

/** More than there are tags, or operations times the states of {@link REPLY}. */
export const TAGS = 64;

/**
 * A host can answer an ordinary request start with SHORT.start. Only after
 * this offer and a read reply, a program may send a whole request in one
 * exactly represented negative integer. Its distance below SHORT.start
 * contains 16 bits for the object, 6 for the operation, 10 for a known
 * member and 10 for each of two arguments, most significant field first.
 * A zero slot is absent. 1..text-1 are nonnegative integers plus one.
 * The other slots name acknowledged texts. The reply is unchanged.
 */
const slot = 2 ** 10;
const member = slot * slot;
const op = member * slot;
export const SHORT = {
  start: -(2 ** 52),
  objects: 2 ** 16,
  object: op * TAGS,
  operation: op,
  member,
  slot,
  text: slot / 2,
} as const;

export const TAG = {
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  NaN: 4,
  /** Any other number follows; in a request it is not negative. */
  number: 5,
  /** How many code units follow. */
  text: 6,
  /** The number that a short text gets, see {@link KEPT_TEXT}. How many code units it has and these follow. */
  keptText: 7,
  /** The number of a kept text. */
  knownText: 8,
  /** How many values follow. */
  list: 9,
  /** The number of an object of the page. */
  object: 10,
  /** The same, and the name of its method follows. In a call request the object is the declaring prototype. */
  method: 11,
  /** The number of a promise of the page. */
  promise: 12,
  /** The number of a function of the program. */
  function: 13,
  /** A {@link WireError} follows. */
  error: 14,
  /** How many bytes of a `Uint8Array` follow. */
  bytes: 15,
  /** The same for an `ArrayBuffer`. */
  buffer: 16,
  /** A list follows: the keys of a plain object, each before its value. */
  record: 17,
  /** The value follows that the reply throws. */
  thrown: 18,
  /** In a request: a number below zero, or -0, whose opposite follows. */
  negative: 19,
  /** In a request: an object of the program that listens to events. The value that follows is its number. */
  listener: 20,
  /** The number of an iterator of the page. */
  iterator: 21,
  /** A text with the digits of a `BigInt` follows. */
  bigint: 22,
} as const;

/** Which texts get a number, and how many numbers there are in each direction. */
export const KEPT_TEXT = { longest: 40, most: 4096 } as const;

/**
 * How many of its own errors, and of the other's, each side keeps, so that one that comes back is the same object. The two sides number them apart: the
 * program's are even, the page's odd.
 */
export const KEPT_ERRORS = 256;
/** An error has the place that its number says, modulo this. */
export const ERROR_SLOTS = 2 * KEPT_ERRORS;

/** An error, by its number. The rest is for a side that does not have it any more, or whose error says something else. */
export type WireError = readonly [name: string, message: string, isDOMException: boolean, number: number];

/**
 * (#9441) A module that moves its objects has this global: how many of its calls wait for the page, which may call the
 * program meanwhile. No variable of a program can have the name.
 */
export const CALLS_WAITING = "page:calls-waiting";

/** The capability `page@1` as an embedder provides it. */
export const EMBEDDER_PAGE = {
  capabilityId: "page",
  providerId: "embedder",
  module: "env",
  name: "__page_exchange",
} as const;

/** An optional companion to the numeric page import. A null argument reads the next reply string. */
export const EMBEDDER_PAGE_TEXT = { ...EMBEDDER_PAGE, name: "__page_text" } as const;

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
  /** An iterator of the page. */
  | { readonly i: number }
  /** A function of the program. */
  | { readonly f: number }
  /** An object of the program that listens to events. */
  | { readonly l: number }
  | { readonly e: WireError }
  /** The digits of a `BigInt`. */
  | { readonly n: string }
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
  "has",
  "takes",
  "keys",
  "owns",
  "delete",
  "class",
  "define",
  "element",
  "prototype",
  "members",
] as const;

/** An operation as the program sends it. */
export const operation = (name: (typeof OPERATIONS)[number]): number => OPERATIONS.indexOf(name);

/** What became of the reply before a request: there was none, the program read it, or it stopped before the end. */
export const REPLY = { none: 0, read: 1, lost: 2 } as const;

/** Begins the name of a member whose key is a well-known symbol, such as `Symbol.iterator`. */
export const SYMBOL = "@@";
/** Begins the key of a function in a record that converts the record and is no entry of it: `@@toString`. */
export const CONVERSION = "@@";

/** `object` is 0 and `member` is empty where they say nothing. */
export type PageRequest =
  /** The global of the page. One whose reading fails fails again at each use, as it would where the program reads it. */
  | readonly [operation: "global", object: number, member: string]
  | readonly [operation: "get", object: number, member: string]
  | readonly [operation: "set", object: number, member: string, value: Wire]
  | readonly [operation: "new", object: number, member: string, ...args: readonly Wire[]]
  /** A method selected on a page prototype retains that holder independently of the call receiver. */
  | readonly [
      operation: "call",
      object: number,
      member: string | { readonly o: number; readonly m: string },
      ...args: readonly Wire[],
    ]
  /** Whether the value is an instance of the member, a class. */
  | readonly [operation: "instance", object: number, member: string, value: Wire]
  /** The functions of the program that a promise calls once it is settled. */
  | readonly [operation: "settle", promise: number, member: string, resolve: Wire, reject: Wire]
  /** `this` and the arguments of the function that the page is calling. */
  | readonly [operation: "arguments", object: number, member: string]
  /** What that function answered. */
  | readonly [operation: "answer", object: number, member: string, value: Wire]
  /** What it threw. */
  | readonly [operation: "throw", object: number, member: string, value: Wire]
  /**
   * What a program with names that it only knows at run time asks about one: whether the object has the member, whether
   * it takes a value for it, and the kind of own member. For "owns", undefined means absent, a boolean means
   * an own data member's enumerability, and [enumerable, hasGetter, hasSetter] describes an own accessor.
   */
  | readonly [operation: "has" | "owns", object: number, member: string]
  /** A store probe asks about Storage and DOMStringMap independently of any write to the empty key. */
  | readonly [operation: "takes", object: number, member: string, storeProbe?: true]
  /** `isCovered`: the program had a value of its own there, which hid the page's. */
  | readonly [operation: "delete", object: number, member: string, isCovered: Wire]
  /** The names of the members that the object lists as its own. */
  | readonly [operation: "keys", object: number, member: string]
  /** The object's member, a class, as an object with members of its own. */
  | readonly [operation: "class", object: number, member: string]
  /** Registers a class of the program, its function `type`, as the custom element `member`. */
  | readonly [operation: "define", registry: number, member: string, type: number, description: Wire, options: Wire]
  /** A new element of such a class, for the class's own constructor. */
  | readonly [operation: "element", type: number, member: string]
  /**
   * The number of the object's prototype, or of the one that its member, a class, gives to instances. Null for that of
   * an object without a class.
   */
  | readonly [operation: "prototype", object: number, member: string]
  /** Of such a prototype, what the function `membersOf` of the page tells. */
  | readonly [operation: "members", prototype: number, member: string];

/**
 * What the request answers or throws. `written` has the bytes after a call, for each argument that has any, and false
 * for one whose bytes the page gave away, as a stream of bytes does with those it is handed.
 */
export type PageReply =
  | { readonly value: Wire; readonly written?: readonly ({ readonly b: ArrayBuffer | Uint8Array } | false | null)[] }
  | { readonly error: Wire };
