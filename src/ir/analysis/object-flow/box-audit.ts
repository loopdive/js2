// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9655) Where the code of one box changes an object of another. A box is a group of files, such as a package. An
// object belongs to the box that makes it and to those of its classes. A value without known objects, such as a typed
// array, carries a bit for every box whose code had it: a box that finds another bit there changes what may be foreign.
import type ts from "typescript";
import { Audit, CHANGES_ITS_OBJECT, GLOBAL_OBJECT } from "./audit.js";
import { BOXES, join, type Known, objectsOf } from "./known.js";
import { type AbstractObject, type Arguments, argumentsFrom, type Key } from "./objects.js";
import { reachable } from "./provenance.js";

/** What a box changes and did not make. */
export interface ForeignChange {
  readonly at: ts.Node;
  readonly objects: Set<AbstractObject>;
  /** The boxes that had what is changed, where its objects are not known. */
  boxes: number;
  /** Code of another box makes the change, or could: the program does not show which. */
  isHidden: boolean;
}

/** Of the functions of the language without a row in the tables, these change what they get besides `this`. */
const CHANGES_ARGUMENTS = /^Atomics\.|\.(encodeInto|getRandomValues)$/;

const FIRST = 7;
export const MOST_BOXES = 31 - FIRST;

export class BoxAudit extends Audit {
  override readonly tracksObjects = true;
  readonly #changes = new Map<ts.Node, ForeignChange>();
  readonly #bits = new Map<string, number>();

  constructor(private readonly boxOf: (node: ts.Node) => string) {
    super(true);
  }

  get changes(): ForeignChange[] {
    return [...this.#changes.values()];
  }

  bitOf(node: ts.Node): number {
    const box = this.boxOf(node);
    if (!this.#bits.has(box)) {
      if (this.#bits.size === MOST_BOXES) throw new Error(`A program can have ${MOST_BOXES} boxes in one memory`);
      this.#bits.set(box, 1 << (FIRST + this.#bits.size));
    }
    return this.#bits.get(box)!;
  }

  /** The boxes that may change the object; none for one that no code of the program makes. */
  ownersOf(object: AbstractObject): number {
    let owners = 0;
    for (const { origin } of object.chain()) if (typeof origin.at !== "string") owners |= this.bitOf(origin.at);
    return owners;
  }

  /** The boxes that the values, or what they hold, come from. */
  #from(values: Known): number {
    const held = reachable(values);
    return objectsOf(held).reduce((boxes, each) => boxes | this.ownersOf(each), (held.open?.from ?? 0) & BOXES);
  }

  /** What an unknown function makes of the values can be one of them. */
  #mixed(result: Known, ...values: readonly Known[]): Known {
    const from = this.#from(join(...values));
    return result.open ? { ...result, open: { ...result.open, from: result.open.from | from } } : result;
  }

  /** The program is compiled with `freezeBuiltIns`. */
  override isFrozen({ isBuiltIn, origin }: AbstractObject): boolean {
    return isBuiltIn && origin.at !== GLOBAL_OBJECT;
  }

  override seen(node: ts.Node, value: Known): Known {
    return value.open ? { ...value, open: { ...value.open, from: value.open.from | this.bitOf(node) } } : value;
  }

  override change(changed: Known, _key: Key | undefined, at: ts.Node): void {
    this.#changeAs(this.bitOf(at), changed, at);
  }

  /** The code of the boxes `own` changes the values at a place that may belong to another one. */
  #changeAs(own: number, changed: Known, at: ts.Node): void {
    const isForeign = (object: AbstractObject): boolean => {
      const owners = object.isBuiltIn ? 0 : this.ownersOf(object);
      return owners !== 0 && (owners & own) === 0;
    };
    const objects = objectsOf(changed).filter(isForeign);
    const boxes = (changed.open?.from ?? 0) & BOXES & ~own;
    if (objects.length === 0 && boxes === 0) return;
    if (!this.#changes.has(at)) this.#changes.set(at, { at, objects: new Set(), boxes: 0, isHidden: false });
    const change = this.#changes.get(at)!;
    for (const object of objects) change.objects.add(object);
    change.boxes |= boxes;
    change.isHidden ||= own !== this.bitOf(at);
  }

  override running(path: string, self: Known, args: Arguments, at: ts.Node): void {
    this.reportMethod(self, path.slice(path.lastIndexOf(".") + 1), at);
    if (CHANGES_ARGUMENTS.test(path)) this.handOver(argumentsFrom(args, 0), at);
  }

  override reportMethod(self: Known, key: Key, at: ts.Node): void {
    if (typeof key !== "string" || CHANGES_ITS_OBJECT.test(key)) this.change(self, key, at);
  }

  override handOver(values: Known, at: ts.Node): void {
    this.change(reachable(values), undefined, at);
  }

  /** `running` has seen to the few built-in functions that change something. */
  protected override passToBuiltIn(): void {}

  override madeOf(given: Known, at: ts.Node, run: Parameters<Audit["madeOf"]>[2]): number {
    return super.madeOf(given, at, run) | this.#from(given);
  }

  override reportCall(callee: Known, self: Known, args: Arguments, at: ts.Node): Known {
    const given = this.#pass(callee, args, at, self);
    return this.#mixed(super.reportCall(callee, self, args, at), callee, given);
  }

  override reportNew(callee: Known, args: Arguments, at: ts.Node): Known {
    const given = this.#pass(callee, args, at);
    return this.#mixed(super.reportNew(callee, args, at), callee, given);
  }

  /** An unknown function may change what it gets. */
  #pass(callee: Known, args: Arguments, at: ts.Node, ...self: readonly Known[]): Known {
    const given = join(...self, argumentsFrom(args, 0));
    this.handOver(given, at);
    // The code of another box, by a name that the analysis does not follow.
    const others = (callee.open?.from ?? 0) & BOXES & ~this.bitOf(at);
    if (others !== 0) this.#changeAs(others, reachable(given), at);
    return given;
  }
}
