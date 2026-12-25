// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's side of `page-abi.ts`: does on the page what a program asks for. A program reaches the element
 * its embedder gave it and what is in there, not the document around it. That keeps programs apart that mean well. It
 * is no protection from a hostile one, which can add a `<script>` to its element. A program whose root is a document
 * reaches all of its window.
 */
import {
  CALL_BACK,
  DOCUMENT,
  type PageReply,
  type PageRequest,
  SEND,
  unitAt,
  WINDOW,
  type Wire,
} from "../shared/contracts/page-abi.js";
import type { DomCapabilityRoot } from "./dom-capability-adapter.js";
import { hostError } from "./thrown-value.js";
import { callsOutside, DomSubtree, setsOutside } from "./dom-containment.js";

export type PageRoot = Element | ShadowRoot | Document | DomCapabilityRoot;

export type PageGlobals = Readonly<Record<string, unknown>>;

type Holder = Record<string, any>;

export interface PageHostOptions {
  /** Without one the program has no `document`. */
  readonly root: PageRoot | undefined;
  /** More globals of the page for the program, such as `fetch` or a storage of its own. */
  readonly globals: PageGlobals | undefined;
  /** The program's exports, once its instance exists. */
  exports(): Record<string, Function> | undefined;
  /** Runs after a call the page makes, which may have settled a promise that JavaScript waits for. */
  afterCall(exports: Record<string, Function>): void;
}

/** Lists the page keeps up to date; a program gets the entries of now, as an array. */
const LISTS = new Set(["NodeList", "HTMLCollection", "DOMRectList", "FileList", "RadioNodeList"]);

const isHolder = (value: unknown): value is Holder =>
  value !== null && (typeof value === "object" || typeof value === "function");

/** What the page's document makes for a program that lives in an element. A range, say, would reach around that. */
const MAKERS = new Set([
  "createElement",
  "createElementNS",
  "createTextNode",
  "createComment",
  "createDocumentFragment",
  "createEvent",
]);

/**
 * What the window has for a program that lives in an element: the classes of events, nodes and observers, times and
 * sizes. What stores data or reaches the network is for the embedder to give.
 */
const PART_OF_WINDOW = new RegExp(
  `^(?:${[
    "[A-Z]\\w*(?:Element|Event|Observer)",
    "Event|EventTarget|Node|Text|Comment|DocumentFragment|ShadowRoot|DOMException|Image|Option",
    "AbortController|Blob|FormData|Headers|TextDecoder|TextEncoder|URL|URLSearchParams",
    "getComputedStyle|matchMedia|getSelection|performance|atob|btoa",
    "(?:add|remove)EventListener|(?:request|cancel)AnimationFrame|(?:set|clear)(?:Interval|Timeout)|queueMicrotask",
    "(?:inner|outer)(?:Height|Width)|devicePixelRatio|scroll[XY]",
  ].join("|")})$`,
);

/** Methods that move the nodes they are given. */
const MOVERS =
  /^(?:append|appendChild|prepend|insertBefore|insertAdjacentElement|replaceChild|replaceChildren|replaceWith|after|before)$/;

/** Whether `value` is a record of data, such as parsed JSON, and no object with a class. */
function isRecord(value: Holder): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

const tagOf = (value: Holder): string => Object.prototype.toString.call(value).slice(8, -1);

const isError = (value: Holder): boolean => tagOf(value) === "Error" || tagOf(value) === "DOMException";

/** The bytes of a buffer, as `page-abi.ts` sends them. */
function wireOfBytes(value: Holder, tag: string): Wire {
  const view = value as Uint8Array;
  const bytes = tag === "ArrayBuffer" ? new Uint8Array(value as ArrayBuffer) : view;
  return { b: Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""), t: tag };
}

function bytesOf(text: string, tag: string): ArrayBuffer | Uint8Array {
  const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
  return tag === "ArrayBuffer" ? bytes.buffer : bytes;
}

const isList = (value: Holder): boolean => Array.isArray(value) || LISTS.has(tagOf(value));

/** `document` for a program that lives in `root`. */
function documentOf(root: PageRoot): Holder {
  if ("body" in root) return root;
  const byId = (id: unknown): Element | null => root.querySelector(`[id=${JSON.stringify(String(id))}]`);
  return { body: root, getElementById: byId };
}

export class PageHost {
  private readonly document: Holder | undefined;
  /** The window of the page, or only what the embedder gave where there is no page. */
  private readonly window: Holder;
  /** What the program finds in its window before all else. */
  private readonly given: Holder;
  private readonly body: Holder | undefined;
  private readonly part: DomSubtree | undefined;
  private readonly objects: Holder[] = [];
  private readonly numbers = new Map<Holder, number>();
  private readonly functions: Function[] = [];
  private readonly functionNumbers = new Map<Function, number>();
  /** The calls the page is making, the innermost last; `args` starts with the call's `this`. */
  private readonly calls: { readonly args: readonly unknown[]; finish(): unknown }[] = [];
  /** How many requests are being answered: the program waits for each. */
  private answering = 0;
  private request = "";
  private reply = "";

  constructor(private readonly options: PageHostOptions) {
    const { root, globals = {} } = options;
    if (root) {
      this.document = documentOf(root);
      this.body = this.document.body as Holder;
      this.part = new DomSubtree("nodeType" in root ? root : this.body);
    }
    const window = this.body?.ownerDocument?.defaultView as Holder | undefined;
    // A function of the window works on the window alone.
    const bound = Object.entries(globals).map(([name, value]) => [
      name,
      typeof value === "function" ? value.bind(window) : value,
    ]);
    this.given = Object.fromEntries(bound);
    this.window = window ?? this.given;
    Object.assign(this.given, { document: this.document, window: this.window, self: this.window });
    this.objects.push(this.document ?? {}, this.window);
    this.objects.forEach((object, number) => this.numbers.set(object, number));
  }

  /** The import: takes a unit of a request, sends the request, or answers a unit of the reply. */
  readonly exchange = (unit: number): number => {
    if (unit >= 0) {
      this.request += String.fromCharCode(unit);
      return 0;
    }
    if (unit !== SEND) return this.reply.charCodeAt(unitAt(unit));
    const text = this.request;
    this.request = "";
    const request = JSON.parse(text) as PageRequest;
    // The page may call the program, which sends requests of its own, before there is an answer.
    const reply = JSON.stringify(this.answer(request));
    this.reply = reply;
    return reply.length;
  };

  private answer(request: PageRequest): PageReply {
    this.answering++;
    try {
      return { value: this.perform(request) };
    } catch (error) {
      return { error: this.toProgram(error) };
    } finally {
      this.answering--;
    }
  }

  private perform(request: PageRequest): Wire {
    switch (request[0]) {
      case "settle": {
        const [, id, resolve, reject] = request;
        (this.object(id) as Promise<unknown>).then(this.fromProgram(resolve) as any, this.fromProgram(reject) as any);
        return null;
      }
      case "arguments":
        return this.toProgram(this.calls.at(-1)!.args);
      case "answer":
        return this.finish(() => this.fromProgram(request[1]));
      case "throw":
        return this.finish(() => {
          throw this.fromProgram(request[1]);
        });
      case "get": {
        const [, id, member] = request;
        const value = this.receiver(id, member)[member];
        const isMethod = typeof value === "function" && !this.functionNumbers.has(value);
        return isMethod ? { o: id, m: member } : this.toProgram(value);
      }
      case "set": {
        const [, id, member, value] = request;
        const receiver = this.receiver(id, member);
        const isOutside = receiver === this.body ? setsOutside(member) : id === WINDOW && !this.isWhole;
        if (isOutside) throw this.outside(member);
        receiver[member] = this.fromProgram(value);
        return null;
      }
      case "call": {
        const [, id, member, wires] = request;
        const receiver = this.receiver(id, member);
        const args = wires.map((wire) => this.fromProgram(wire));
        if (receiver === this.body && callsOutside(member, args)) throw this.outside(member);
        if (MOVERS.test(member) && args.includes(this.body)) throw this.outside(member);
        if (typeof receiver[member] !== "function")
          throw new TypeError(`${member} is not a function of the page's object`);
        return this.toProgram(receiver[member](...args));
      }
      case "new": {
        const [, id, member, wires] = request;
        const made = this.receiver(id, member)[member];
        return this.toProgram(
          Reflect.construct(
            made,
            wires.map((wire) => this.fromProgram(wire)),
          ),
        );
      }
      case "instance": {
        const [, id, member, value] = request;
        return this.fromProgram(value) instanceof this.receiver(id, member)[member];
      }
    }
  }

  /** Says how the call that the page is making ends. */
  private finish(how: () => unknown): null {
    this.calls.at(-1)!.finish = how;
    return null;
  }

  private outside(member: string): Error {
    return new Error(`The program may not change what is outside its element, as "${member}" does`);
  }

  /** Whether the program has the page to itself. */
  private get isWhole(): boolean {
    return this.document !== undefined && this.document === this.options.root;
  }

  /**
   * The holder of a member. What the document of a part of a page lacks: the page's own makes new nodes and events, and
   * the element answers the rest, such as `querySelector`.
   */
  private receiver(id: number, member: string): Holder {
    if (id === WINDOW)
      return Object.hasOwn(this.given, member) || !(this.isWhole || PART_OF_WINDOW.test(member))
        ? this.given
        : this.window;
    const object = this.object(id);
    if (id !== DOCUMENT || member in object) return object;
    return MAKERS.has(member) ? this.body!.ownerDocument : this.body!;
  }

  /** The object the program knows as `id`, which the page may have moved since. */
  private object(id: number): Holder {
    const object = this.objects[id]!;
    if (!this.isReachable(object)) throw new Error("The page has moved this node out of the program's element");
    return object;
  }

  private numberOf(object: Holder): number {
    let number = this.numbers.get(object);
    if (number === undefined) {
      number = this.objects.push(object) - 1;
      this.numbers.set(object, number);
    }
    return number;
  }

  /** Whether the program may have `object`: not a window, and no node of the page outside its element. */
  private isReachable(object: Holder): boolean {
    if (object === this.document || object === this.window) return true;
    return this.part?.isNode(object) ? this.part.holds(object) : object.window !== object;
  }

  private toProgram(value: unknown): Wire {
    if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) return { v: String(value) };
    if (typeof value === "function") {
      const number = this.functionNumbers.get(value);
      return number === undefined ? { v: "undefined" } : { f: number };
    }
    if (!isHolder(value))
      return typeof value === "bigint" || typeof value === "symbol" ? String(value) : (value as Wire);
    const tag = tagOf(value);
    if (isList(value)) return Array.from(value as unknown as unknown[], (entry) => this.toProgram(entry));
    if (tag === "ArrayBuffer" || tag === "Uint8Array") return wireOfBytes(value, tag);
    if (isError(value)) return { e: [String(value.name), String(value.message)] };
    if (tag === "Promise") return { p: this.numberOf(value) };
    if (!this.numbers.has(value) && isRecord(value))
      return { r: Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.toProgram(entry)])) };
    return this.isReachable(value) ? { o: this.numberOf(value) } : null;
  }

  private fromProgram(wire: Wire): unknown {
    if (wire === null || typeof wire !== "object") return wire;
    if ("o" in wire) return this.object(wire.o as number);
    if ("f" in wire) return this.functionOf(wire.f as number);
    if ("e" in wire) return hostError(...(wire.e as [string, string]));
    if ("b" in wire) return bytesOf(wire.b as string, wire.t as string);
    if ("v" in wire) return wire.v === "undefined" ? undefined : Number(wire.v);
    if ("r" in wire)
      return Object.fromEntries(Object.entries(wire.r).map(([key, value]) => [key, this.fromProgram(value)]));
    return (wire as readonly Wire[]).map((entry) => this.fromProgram(entry));
  }

  /** The same function each time, so that `removeEventListener` finds it. */
  private functionOf(number: number): Function {
    let known = this.functions[number];
    if (!known) {
      const call = (args: unknown[]): unknown => this.callProgram(number, args);
      known = this.functions[number] = function (this: unknown, ...args: unknown[]): unknown {
        return call([this, ...args]);
      };
      this.functionNumbers.set(known, number);
    }
    return known;
  }

  private callProgram(number: number, args: readonly unknown[]): unknown {
    const exports = this.options.exports();
    if (!exports)
      throw new Error(
        "The page called a program that has no instance yet. Call setInstance of its imports. A program whose start " +
          "makes the page call it also needs the compile option deferTopLevelInit, and then a call of __module_init",
      );
    const call = { args, finish: (): unknown => undefined };
    this.calls.push(call);
    try {
      exports[CALL_BACK]!(number);
      return call.finish();
    } finally {
      this.calls.pop();
      // Promise jobs wait while code of the program does.
      if (this.answering === 0) this.options.afterCall(exports);
    }
  }
}
