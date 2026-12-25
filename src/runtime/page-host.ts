// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's side of `page-abi.ts`: does on the page what a program asks for. A program reaches the element
 * its embedder gave it and what is in there, not the document around it. That keeps programs apart that mean well. It
 * is no protection from a hostile one, which can add a `<script>` to its element.
 */
import {
  CALL_BACK,
  DOCUMENT,
  type PageReply,
  type PageRequest,
  SEND,
  unitAt,
  type Wire,
} from "../shared/contracts/page-abi.js";
import type { ImportIntent } from "../index.js";
import type { DomCapabilityRoot } from "./dom-capability-adapter.js";
import { hostError } from "./thrown-value.js";
import { settleAfterCall } from "./value-bridge.js";
import { callsOutside, DomSubtree, setsOutside } from "./dom-containment.js";

export type PageRoot = Element | ShadowRoot | Document | DomCapabilityRoot;

type Holder = Record<string, any>;

export interface PageOptions {
  /** The program's element, or the document. Without one the program has no `document`. */
  domRoot?: PageRoot;
}

/** The program's exports, once its instance exists. */
type ProgramExports = () => Record<string, Function> | undefined;

/** What the import of `intent` calls, if that is the page. */
export const pageBinding = (
  intent: ImportIntent,
  options: PageOptions | undefined,
  exports: ProgramExports,
): Function | undefined =>
  intent.type === "page_exchange" ? new PageHost(options?.domRoot, exports).exchange : undefined;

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

/** Methods that move the nodes they are given. */
const MOVERS =
  /^(?:append|appendChild|prepend|insertBefore|insertAdjacentElement|replaceChild|replaceChildren|replaceWith|after|before)$/;

const isList = (value: Holder): boolean =>
  Array.isArray(value) || LISTS.has(Object.prototype.toString.call(value).slice(8, -1));

/** `document` for a program that lives in `root`. */
function documentOf(root: PageRoot): Holder {
  if ("body" in root) return root;
  const byId = (id: unknown): Element | null => root.querySelector(`[id=${JSON.stringify(String(id))}]`);
  return { body: root, getElementById: byId };
}

export class PageHost {
  private readonly document: Holder | undefined;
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

  constructor(
    root: PageRoot | undefined,
    private readonly exports: ProgramExports,
  ) {
    if (!root) return;
    this.document = documentOf(root);
    this.body = this.document.body as Holder;
    this.part = new DomSubtree("nodeType" in root ? root : this.body);
    this.numberOf(this.document);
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
      const { name = "Error", message = String(error) } = isHolder(error) ? error : {};
      return { error: { name, message } };
    } finally {
      this.answering--;
    }
  }

  private perform(request: PageRequest): Wire {
    switch (request[0]) {
      case "open":
        return this.document !== undefined;
      case "arguments":
        return this.toProgram(this.calls.at(-1)!.args);
      case "answer":
        return this.finish(() => this.fromProgram(request[1]));
      case "throw": {
        const [, value, name] = request;
        return this.finish(() => {
          throw name === null ? this.fromProgram(value) : hostError(name, String(value));
        });
      }
      case "get": {
        const [, id, member] = request;
        const value = this.receiver(id, member)[member];
        const isMethod = typeof value === "function" && !this.functionNumbers.has(value);
        return isMethod ? { o: id, m: member } : this.toProgram(value);
      }
      case "set": {
        const [, id, member, value] = request;
        const receiver = this.receiver(id, member);
        if (receiver === this.body && setsOutside(member)) throw this.outside(member);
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

  /**
   * What the document of a part of a page lacks: the page's own makes new nodes and events, and the element answers the
   * rest, such as `querySelector`.
   */
  private receiver(id: number, member: string): Holder {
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
    if (object === this.document) return true;
    return this.part!.isNode(object) ? this.part!.holds(object) : object.window !== object;
  }

  private toProgram(value: unknown): Wire {
    if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) return { v: String(value) };
    if (typeof value === "function") {
      const number = this.functionNumbers.get(value);
      return number === undefined ? { v: "undefined" } : { f: number };
    }
    if (!isHolder(value))
      return typeof value === "bigint" || typeof value === "symbol" ? String(value) : (value as Wire);
    if (isList(value)) return Array.from(value as unknown as unknown[], (entry) => this.toProgram(entry));
    return this.isReachable(value) ? { o: this.numberOf(value) } : null;
  }

  private fromProgram(wire: Wire): unknown {
    if (wire === null || typeof wire !== "object") return wire;
    if ("o" in wire) return this.object(wire.o as number);
    if ("f" in wire) return this.functionOf(wire.f as number);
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
    const exports = this.exports();
    if (!exports)
      throw new Error("The page called a program that is still starting, or whose imports got no setInstance");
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
