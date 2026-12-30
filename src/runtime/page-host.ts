// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The host end of page@1. Only trusted programs may use native page objects directly. */
import { checkGrantRequest, PageGrants } from "./page-grants.js";
import {
  CALL_BACK,
  DOCUMENT,
  type PageReply,
  type PageRequest,
  SYMBOL,
  WINDOW,
  type Wire,
  CONVERSION,
} from "../shared/contracts/page-abi.js";
import { type ElementDescription, ProgramElements } from "./page-elements.js";
import { PageErrors } from "./page-errors.js";
import { pageExchange, type PageStrings } from "./page-line.js";
import {
  bytesAfter,
  bytesOf,
  conversionKey,
  type Holder,
  isClassPrototype,
  isHolder,
  isIterator,
  isPageList,
  isRecord,
  keyOf,
  membersOf,
  tagOf,
  takesValue,
} from "./page-values.js";
import { settleAfterCall } from "./value-bridge.js";
import { callsOutside, DomSubtree, setsOutside } from "./dom-containment.js";
import { scopedDocument } from "./page-document.js";

/** What a program calls of its page where that is no element of a browser. */
export interface PageFacade {
  readonly body: unknown;
  contains(candidate: unknown): boolean;
  createElement(tagName: string, options?: unknown): unknown;
}

export type PageRoot = Element | ShadowRoot | Document | PageFacade;

export type PageGlobals = Readonly<Record<string, unknown>>;

export interface PageOptions {
  /** Default: explicit capabilities. "trusted" enables the legacy, unrestricted JS bridge. */
  pageAccess?: "ocap" | "trusted";
  /** The program's element, or the document. Without one the program has no `document`. */
  domRoot?: PageRoot;
  /** Explicit global functions and data. In ocap mode supply narrow facades for native APIs. */
  pageGlobals?: PageGlobals;
  /** (#9909) Sees each request of the program before the page does. If it throws, that is the answer. */
  onRequest?: (request: PageRequest) => void;
}

/** The program's exports, once its instance exists. */
export type ProgramExports = () => Record<string, Function> | undefined;

/** Says what an object is, also of a window and a document that a program has only a part of. */
const TAG_MEMBER = `${SYMBOL}toStringTag`;

/** What the page's document makes for a program that lives in an element. A range, say, would reach around that. */
const MAKERS = new Set([
  TAG_MEMBER,
  "createElement",
  "createElementNS",
  "createTextNode",
  "createComment",
  "createDocumentFragment",
  "createEvent",
  "importNode",
]);

/**
 * What the window has for a program that lives in an element: the classes of events, nodes and observers, times and
 * sizes. What stores data or reaches the network is for the embedder to give.
 */
const PART_OF_WINDOW = new RegExp(
  `^(?:${[
    "(?:[A-Z]\\w*)?(?:Element|Event|Observer)",
    "EventTarget|Node|Text|Comment|DocumentFragment|ShadowRoot|DOMException|Image|Option",
    "AbortController|Blob|FormData|Headers|TextDecoder|TextEncoder|URL|URLSearchParams",
    "getComputedStyle|matchMedia|performance|atob|btoa",
    "(?:add|remove)EventListener|(?:request|cancel)AnimationFrame|(?:set|clear)(?:Interval|Timeout)|queueMicrotask",
    "(?:inner|outer)(?:Height|Width)|devicePixelRatio|scroll[XY]",
    TAG_MEMBER,
  ].join("|")})$`,
);

/** Methods that move the nodes they are given. */
const MOVERS =
  /^(?:append|appendChild|prepend|insertBefore|insertAdjacentElement|replaceChild|replaceChildren|replaceWith|after|before)$/;

const isObject = (value: unknown): value is Holder => isHolder(value) && typeof value === "object";

/** A function of the window works on the window alone. A class still has its prototype and members then. */
const boundTo = (window: Holder | undefined, value: unknown): unknown =>
  typeof value === "function" ? Object.setPrototypeOf(value.bind(window), value) : value;

/** Stands for an object of the page that cannot be read, such as the storage of a page without an origin. */
class Unreadable {
  constructor(readonly reason: unknown) {}
}

type CallRequest = Extract<PageRequest, readonly ["call" | "new", ...unknown[]]>;

const isCall = (request: PageRequest): request is CallRequest => request[0] === "call" || request[0] === "new";

export class PageHost {
  private readonly grants?: PageGrants;
  private readonly document: Holder | undefined;
  /** The window of the page, or only what the embedder gave where there is no page. */
  private readonly window: Holder;
  /** What the program finds in its window before all else. */
  private readonly given: Holder;
  private readonly body: Holder | undefined;
  /** Whether the program has the page to itself. */
  private readonly isWhole: boolean;
  private readonly part: DomSubtree | undefined;
  private readonly objects: Holder[] = [];
  private readonly numbers = new Map<Holder, number>();
  private readonly functions: Function[] = [];
  private readonly functionNumbers = new Map<Function, number>();
  /** What stands for the program's objects that listen to events. */
  private readonly listeners: EventListenerObject[] = [];
  private readonly elements = new ProgramElements();
  private readonly errors = new PageErrors();
  /** The calls the page is making, the innermost last; `args` starts with the call's `this`. */
  private readonly calls: { readonly args: readonly unknown[]; finish(): unknown }[] = [];
  private readonly onRequest: PageOptions["onRequest"];
  /** How many requests are being answered: the program waits for each. */
  private answering = 0;

  constructor(
    options: PageOptions,
    private readonly exports: ProgramExports,
    strings?: PageStrings,
  ) {
    this.exchange = pageExchange((request) => this.answer(request), strings);
    const root = Object.hasOwn(options, "domRoot") ? options.domRoot : undefined;
    const globals = Object.hasOwn(options, "pageGlobals") ? (options.pageGlobals ?? {}) : {};
    this.onRequest = Object.hasOwn(options, "onRequest") ? options.onRequest : undefined;
    if (!Object.hasOwn(options, "pageAccess") || options.pageAccess !== "trusted") {
      this.grants = new PageGrants(root, globals);
      this.isWhole = false;
      this.document = this.grants.document;
      this.window = this.given = this.grants.window;
      this.numberOf(this.document ?? Object.create(null));
      this.numberOf(this.window);
      // Reserve stable ABI numbers without making a guessed id usable before its grant.
      for (const view of this.grants.objects()) {
        if (!this.numbers.has(view)) this.numbers.set(view, this.objects.length++);
      }
      return;
    }
    if (root && "nodeType" in root) {
      this.part = new DomSubtree(root);
      this.isWhole = this.part.isDocument;
      this.document = this.isWhole ? root : scopedDocument(root as Element | ShadowRoot, this.part);
      this.body = this.document.body;
    } else {
      this.isWhole = false;
      this.document = root;
      this.body = root?.body as Holder | undefined;
      if (this.body) this.part = new DomSubtree(this.body);
    }
    const window = this.body?.ownerDocument?.defaultView as Holder | undefined;
    const entries = Object.entries(globals).map(([name, value]) => [name, boundTo(window, value)]);
    this.given = Object.fromEntries(entries);
    this.window = window ?? this.given;
    Object.assign(this.given, { document: this.document, window: this.window, self: this.window });
    // What the embedder gives is the program's as it is.
    this.objects.push(this.document ?? {}, this.window, ...Object.values(globals).filter(isObject));
    this.objects.forEach((object, number) => this.numbers.set(object, number));
  }

  /** The import. */
  readonly exchange: ReturnType<typeof pageExchange>;

  private answer(request: PageRequest): PageReply {
    this.answering++;
    try {
      this.onRequest?.(request);
      if (this.grants) {
        if (request[0] === "prototype") return { value: null };
        checkGrantRequest(request);
      }
      return isCall(request) ? this.run(request) : { value: this.perform(request) };
    } catch (error) {
      return { error: this.toProgram(error) };
    } finally {
      this.answering--;
    }
  }

  private perform(request: Exclude<PageRequest, CallRequest>): Wire {
    switch (request[0]) {
      case "global":
        try {
          return this.read(WINDOW, request[2]);
        } catch (error) {
          return { o: this.numberOf(new Unreadable(error)) };
        }
      case "settle": {
        const [, id, , resolve, reject] = request;
        if (this.grants) {
          const promise = this.objects[id];
          if (!Object.hasOwn(this.objects, id) || !(promise instanceof Promise))
            throw new TypeError("Unknown page promise");
          Promise.prototype.then.call(promise, this.fromProgram(resolve) as any, this.fromProgram(reject) as any);
        } else
          (this.object(id) as Promise<unknown>).then(this.fromProgram(resolve) as any, this.fromProgram(reject) as any);
        return null;
      }
      case "arguments":
        return this.toProgram(this.calls.at(-1)!.args);
      case "answer":
        return this.finish(() => this.fromProgram(request[3]));
      case "throw":
        return this.finish(() => {
          throw this.fromProgram(request[3]);
        });
      case "get":
        return this.read(request[1], request[2]);
      case "set": {
        const [, id, member, value] = request;
        this.changed(id, member)[member] = this.fromProgram(value);
        return null;
      }
      case "delete":
        return this.delete(request[1], request[2], request[3] === true);
      case "has":
        return request[2] in this.receiver(request[1], request[2]);
      case "takes":
        return takesValue(this.receiver(request[1], request[2]), request[2], request[3]);
      case "owns": {
        const own = Object.getOwnPropertyDescriptor(this.receiver(request[1], request[2]), request[2]);
        if (!own || "value" in own) return own?.enumerable;
        return [own.enumerable, !!own.get, !!own.set];
      }
      case "keys":
        return Object.keys(request[1] === WINDOW && !this.isWhole ? this.given : this.object(request[1]));
      case "class":
        return { o: this.numberOf(this.receiver(request[1], request[2])[request[2]]) };
      case "define": {
        const [, id, name, type, description, options] = request;
        const made = this.elements.classFor(type, this.window, this.fromProgram(description) as ElementDescription);
        this.know(made, type);
        this.object(id).define(name, made, this.fromProgram(options));
        return null;
      }
      case "element":
        return this.toProgram(this.elements.make(request[1]));
      case "prototype": {
        const [, id, member] = request;
        const prototype = member
          ? this.receiver(id, member)[member].prototype
          : Object.getPrototypeOf(this.objects[id]);
        return isClassPrototype(prototype) ? this.numberOf(prototype) : null;
      }
      case "members":
        return membersOf(this.objects[request[1]]!, (name) => this.receiver(WINDOW, name)[name]);
      case "instance": {
        const [, id, member, value] = request;
        return this.fromProgram(value) instanceof this.receiver(id, member)[member];
      }
    }
  }

  /** The holder of a member that the program changes. */
  private changed(id: number, member: string): Holder {
    if (this.isOutside(id, member)) throw this.outside(member);
    return this.receiver(id, member);
  }

  /** Whether the program may not change the member. */
  private isOutside(id: number, member: string): boolean {
    return this.receiver(id, member) === this.body ? setsOutside(member) : id === WINDOW && !this.isWhole;
  }

  private delete(id: number, member: string, isCovered: boolean): boolean {
    // Deleting what the document has changes nothing, but here it may be a stand-in.
    if (id === DOCUMENT || (isCovered && this.isOutside(id, member))) return true;
    return Reflect.deleteProperty(this.changed(id, member), member);
  }

  private read(id: number, member: string): Wire {
    const value = this.receiver(id, member)[this.grants ? member : keyOf(member)];
    const isMethod = typeof value === "function" && !this.functionNumbers.has(value);
    return isMethod ? { o: id, m: member } : this.toProgram(value);
  }

  private run(request: CallRequest): PageReply {
    const [operation, id, selection] = request;
    const member = typeof selection === "string" ? selection : selection.m;
    const receiver = this.receiver(id, member);
    const key = this.grants ? member : keyOf(member);
    const args: unknown[] = [];
    for (let i = 3; i < request.length; i++) args.push(this.fromProgram(request[i]!));
    if (receiver === this.body && callsOutside(member, args)) throw this.outside(member);
    if (this.body && MOVERS.test(member) && args.includes(this.body)) throw this.outside(member);
    let method;
    if (typeof selection === "string") method = receiver[key];
    else {
      const holder = this.objects[selection.o];
      if (!isClassPrototype(holder) || !Object.prototype.isPrototypeOf.call(holder, receiver))
        throw new TypeError("Illegal invocation");
      method = Object.getOwnPropertyDescriptor(holder, key)?.value;
    }
    if (typeof method !== "function") {
      const owner = receiver === this.given ? "what the program has of its window" : "the page's object";
      throw new TypeError(`${member} is not a function of ${owner}`);
    }
    const value = this.toProgram(
      operation === "new" ? Reflect.construct(method, args) : Reflect.apply(method, receiver, args),
    );
    const written = args.map((arg) => (isHolder(arg) ? bytesAfter(arg) : null));
    return { value, written: written.some((bytes) => bytes !== null) ? written : undefined };
  }

  /** Says how the call that the page is making ends. */
  private finish(how: () => unknown): null {
    this.calls.at(-1)!.finish = how;
    return null;
  }

  private outside(member: string): Error {
    return new Error(`The program may not change what is outside its element, as "${member}" does`);
  }

  /**
   * The holder of a member. What the document of a part of a page lacks: the page's own makes new nodes and events, and
   * the element answers the rest, such as `querySelector`.
   */
  private receiver(id: number, member: string): Holder {
    if (this.grants) return this.object(id);
    if (id === WINDOW)
      return Object.hasOwn(this.given, member) || !(this.isWhole || PART_OF_WINDOW.test(member))
        ? this.given
        : this.window;
    const object = this.object(id);
    if (id !== DOCUMENT || keyOf(member) in object) return object;
    return MAKERS.has(member) ? this.body!.ownerDocument : this.body!;
  }

  /** The object the program knows as `id`, which the page may have moved since. */
  private object(id: number): Holder {
    if (this.grants && !Object.hasOwn(this.objects, id)) throw new TypeError("Unknown page capability");
    const object = this.objects[id]!;
    if (object instanceof Unreadable) throw object.reason;
    if (this.grants) this.grants.check(object);
    else if (!this.isReachable(object)) throw new Error("The page has moved this node out of the program's element");
    return object;
  }

  private numberOf(object: Holder): number {
    let number = this.numbers.get(object);
    if (number === undefined) {
      number = this.objects.push(object) - 1;
      this.numbers.set(object, number);
    } else if (!Object.hasOwn(this.objects, number)) this.objects[number] = object;
    return number;
  }

  /** Whether the program may have `object`: in an element, no other window and no node of the page around it. */
  private isReachable(object: Holder): boolean {
    if (this.isWhole || object === this.document || object === this.window) return true;
    return this.part?.isNode(object) ? this.part.holds(object) : object.window !== object;
  }

  private toProgram(value: unknown): Wire {
    if (typeof value === "function") {
      const number = this.functionNumbers.get(value);
      return number === undefined ? undefined : { f: number };
    }
    if (typeof value === "bigint") return { n: String(value) };
    if (!isHolder(value)) return typeof value === "symbol" ? String(value) : (value as Wire);
    if (this.grants) {
      if (this.grants.isView(value)) return { o: this.numberOf(value) };
      if (Array.isArray(value))
        return Array.from({ length: value.length }, (_, index) =>
          this.toProgram(Object.getOwnPropertyDescriptor(value, index)?.value),
        );
      if (value instanceof Promise) return { p: this.numberOf(value) };
      if (value instanceof Error) return { e: this.errors.toProgram(value, false) };
      if (value instanceof Uint8Array || value instanceof ArrayBuffer) return bytesOf(value);
      const view = this.grants.project(value);
      if (!view) return null;
      if (this.numbers.has(view) || Object.values(view).some((entry) => typeof entry === "function"))
        return { o: this.numberOf(view) };
      return this.recordToProgram(view);
    }
    const tag = Array.isArray(value) ? undefined : tagOf(value);
    if (tag === undefined || isPageList(tag))
      return Array.from(value as unknown as unknown[], (entry) => this.toProgram(entry));
    const bytes = bytesOf(value, tag);
    if (bytes) return bytes;
    const isDomException = tag === "DOMException";
    if (isDomException || tag === "Error") return { e: this.errors.toProgram(value, isDomException) };
    if (tag === "Promise") return { p: this.numberOf(value) };
    if (isIterator(tag)) return { i: this.numberOf(value) };
    if (!this.numbers.has(value)) {
      // An event can name the page's storage. A tag alone never grants access.
      if (!this.isWhole && tag === "Storage") return null;
      if (isRecord(value)) return this.recordToProgram(value);
    }
    return this.isReachable(value) ? { o: this.numberOf(value) } : null;
  }

  private recordToProgram(value: Holder): Wire {
    return { r: Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.toProgram(entry)])) };
  }

  private fromProgram(wire: Wire): unknown {
    if (wire === null || typeof wire !== "object") return wire;
    if ("o" in wire) return this.object(wire.o as number);
    if ("f" in wire) return this.functionOf(wire.f as number);
    if ("l" in wire) {
      if (!Number.isSafeInteger(wire.l) || wire.l < 0) throw new TypeError("Invalid listener id");
      return (this.listeners[wire.l] ??= { handleEvent: this.functionOf(wire.l) as EventListener });
    }
    if ("e" in wire) return this.errors.fromProgram(wire.e);
    if ("n" in wire) return BigInt(wire.n);
    if ("b" in wire) return wire.b;
    if ("r" in wire) return this.recordOf(wire.r);
    return (wire as readonly Wire[]).map((entry) => this.fromProgram(entry));
  }

  /** What converts the record is a member of it, but no entry, as in a class. */
  private recordOf(entries: Readonly<Record<string, Wire>>): object {
    const descriptors = Object.entries(entries).map(([key, wire]) => {
      const isEntry = !key.startsWith(CONVERSION);
      const name = isEntry ? key : conversionKey(key.slice(CONVERSION.length));
      return [
        name,
        { value: this.fromProgram(wire), enumerable: isEntry, writable: true, configurable: true },
      ] as const;
    });
    return Object.defineProperties(this.grants ? Object.create(null) : {}, Object.fromEntries(descriptors));
  }

  /** The same function each time, so that `removeEventListener` finds it. */
  private functionOf(number: number): Function {
    const known = this.functions[number];
    if (known) return known;
    const { grants } = this;
    const call = (args: unknown[]): unknown => this.callProgram(number, args);
    return this.know(function (this: unknown, ...args: unknown[]): unknown {
      return call([grants && !(isHolder(this) && grants.isView(this)) ? undefined : this, ...args]);
    }, number);
  }

  /** Lets `value` stand for the program's function `number`. */
  private know(value: Function, number: number): Function {
    this.functions[number] = value;
    this.functionNumbers.set(value, number);
    return value;
  }

  private callProgram(number: number, args: readonly unknown[]): unknown {
    const exports = this.exports();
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
      // It may have settled a promise that JavaScript waits for.
      if (this.answering === 0) settleAfterCall(exports);
    }
  }
}
