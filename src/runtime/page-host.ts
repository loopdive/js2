// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9168) The page's side of `page-abi.ts`: does on the page what a program asks for. A program reaches the element
 * its embedder gave it and what is in there, not the document around it.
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
import type { DomCapabilityRoot } from "./dom-capability-adapter.js";
import { mutatesOutside } from "./dom-containment.js";

export type PageRoot = Element | ShadowRoot | Document | DomCapabilityRoot;

type Holder = Record<string, any>;

export interface PageHostOptions {
  readonly root: PageRoot | undefined;
  /** The program's exports, once its instance exists. */
  exports(): Record<string, Function> | undefined;
  /** Runs after each call the page makes, which may have settled a promise that JavaScript waits for. */
  afterCall(exports: Record<string, Function>): void;
  /** What the program throws, as JavaScript sees it. */
  toHostError(error: unknown, exports: Record<string, Function>): unknown;
}

/** Lists the page keeps up to date; a program gets the entries of now, as an array. */
const LISTS = new Set(["NodeList", "HTMLCollection", "DOMRectList", "FileList", "RadioNodeList"]);

const isHolder = (value: unknown): value is Holder =>
  value !== null && (typeof value === "object" || typeof value === "function");

const isNode = (value: Holder): boolean => typeof value.nodeType === "number";

const isList = (value: Holder): boolean =>
  Array.isArray(value) || LISTS.has(Object.prototype.toString.call(value).slice(8, -1));

/** `document` for a program that lives in `root`. */
function documentOf(root: PageRoot): Holder {
  if ("body" in root) return root;
  const byId = (id: unknown): Element | null => root.querySelector(`[id=${JSON.stringify(String(id))}]`);
  return { body: root, getElementById: byId };
}

export class PageHost {
  private readonly document: Holder;
  private readonly body: Holder;
  private readonly objects: Holder[] = [];
  private readonly numbers = new Map<Holder, number>();
  private readonly functions: Function[] = [];
  private readonly functionNumbers = new Map<Function, number>();
  /** The calls the page is making, the innermost last. */
  private readonly calls: { readonly args: readonly unknown[]; answer: unknown }[] = [];
  private request = "";
  private reply = "";

  constructor(private readonly options: PageHostOptions) {
    const { root } = options;
    if (!root) throw new Error("This program uses the page: buildCompiledImports needs the option domRoot");
    this.document = documentOf(root);
    this.body = this.document.body;
    this.numberOf(this.document);
  }

  /** The import: takes a unit of a request, sends the request, or answers a unit of the reply. */
  readonly exchange = (unit: number): number => {
    if (unit >= 0) {
      this.request += String.fromCharCode(unit);
      return 0;
    }
    if (unit !== SEND) return this.reply.charCodeAt(unitAt(unit));
    const request = JSON.parse(this.request) as PageRequest;
    this.request = "";
    // The page may call the program, which sends requests of its own, before there is an answer.
    const reply = JSON.stringify(this.answer(request));
    this.reply = reply;
    return reply.length;
  };

  private answer(request: PageRequest): PageReply {
    try {
      return { value: this.toProgram(this.perform(request)) };
    } catch (error) {
      const { name = "Error", message = String(error) } = isHolder(error) ? error : {};
      return { error: { name, message } };
    }
  }

  private perform(request: PageRequest): unknown {
    switch (request[0]) {
      case "arguments":
        return this.calls.at(-1)!.args;
      case "answer":
        this.calls.at(-1)!.answer = this.fromProgram(request[1]);
        return undefined;
      case "get":
        return this.receiver(request[1], request[2])[request[2]];
      case "set": {
        const [, id, member, value] = request;
        this.checkInside("set", id, member, []);
        this.receiver(id, member)[member] = this.fromProgram(value);
        return undefined;
      }
      case "call": {
        const [, id, member, wires] = request;
        const args = wires.map((wire) => this.fromProgram(wire));
        this.checkInside("method", id, member, args);
        const receiver = this.receiver(id, member);
        if (typeof receiver[member] !== "function")
          throw new TypeError(`${member} is not a function of the page's object`);
        return receiver[member](...args);
      }
    }
  }

  /**
   * What the document of a part of a page lacks: the page's own makes new nodes and events, and the element answers the
   * rest, such as `querySelector`.
   */
  private receiver(id: number, member: string): Holder {
    const object = this.objects[id]!;
    if (id !== DOCUMENT || member in object) return object;
    return member.startsWith("create") ? this.body.ownerDocument : this.body;
  }

  private checkInside(action: "set" | "method", id: number, member: string, args: unknown[]): void {
    if (this.receiver(id, member) === this.body && mutatesOutside(action, member, args))
      throw new Error(`The program may not change what is outside its element, as "${member}" does`);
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
    if (object.window === object) return false;
    if (!isNode(object) || object === this.body) return true;
    return object.nodeType !== 9 && (object.isConnected === false || this.body.contains?.(object) !== false);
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
    if ("o" in wire) return this.objects[wire.o as number];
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
      known = this.functions[number] = (...args: unknown[]): unknown => this.callProgram(number, args);
      this.functionNumbers.set(known, number);
    }
    return known;
  }

  private callProgram(number: number, args: readonly unknown[]): unknown {
    const exports = this.options.exports();
    if (!exports)
      throw new Error("The page called a program that is still starting, or whose imports got no setInstance");
    const call = { args, answer: undefined };
    this.calls.push(call);
    try {
      exports[CALL_BACK]!(number);
      return call.answer;
    } catch (error) {
      throw this.options.toHostError(error, exports);
    } finally {
      this.calls.pop();
      this.options.afterCall(exports);
    }
  }
}
