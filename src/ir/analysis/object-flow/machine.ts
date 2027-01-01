// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of the language, as `built-ins.ts` and its tables describe them, can do to a program.
import type { StartUpRun } from "./start-up.js";
import type ts from "typescript";
import type { Audit } from "./audit.js";
import type { Clock } from "./clock.js";
import type { Conversions } from "./conversions.js";
import type { Functions } from "./functions.js";
import type { Known } from "./known.js";
import type { Growth } from "./facts.js";
import type { CallLimit } from "./call-limit.js";
import type { LeadingKeys } from "./leading-keys.js";
import type { AbstractObject, Accessor, Arguments, Cell, Key, Shape } from "./objects.js";
import type { Outside } from "./outside.js";

/** What the tables ask of the analysis. */
export interface Machine {
  readonly growth: Growth;
  readonly clock: Clock;
  readonly functions: Pick<Functions, "isOnlyCallee">;
  cell(): Cell;
  /** A cell that `at` keeps from round to round; `role` tells those of one place apart. */
  cellAt(at: ts.Node, role: string): Cell;
  /** The object that `at` creates; one place can create several, told apart by `role`. */
  objectAt(at: ts.Node | string, role: string, shape: Shape): AbstractObject;
  /** The same object, once it is there. */
  madeAt(at: ts.Node | string, role: string): AbstractObject | undefined;
  call(callee: Known, self: Known, args: Arguments, at: ts.Node): Known;
  construct(callee: Known, args: Arguments, at: ts.Node): Known;
  /** `self` is what a getter runs on, where it is not the object itself. */
  read(of: Known, key: Key, at: ts.Node, self?: Known): Known;
  /** The same without the undefined of a property that is not there. */
  stored(of: Known, key: Key, at: ts.Node): Known;
  /** What a property of the object itself is, whatever its prototypes have, or undefined. */
  owned(of: Known, key: Key, at: ts.Node): Known;
  store(into: Known, key: Key, value: Known): void;
  /** The same for a property that the language itself creates, which runs no setter. */
  define(into: Known, key: Key, value: Known): void;
  defineAccessor(into: Known, key: Key, accessor: Accessor, fn: Known, at: ts.Node): void;
  runByStartUp(node: ts.Node): StartUpRun;
  ownKey(key: Key): Key;
  readonly leadingKeys: Pick<LeadingKeys, "apart" | "areFollowed" | "canBe" | "lose" | "ofText" | "parseJson">;
  remove(from: Known, key: Key): void;
  list(values: Known, reason: string, at: ts.Node): void;
  convert(values: Known, reason: string, at: ts.Node, builtIn?: string): void;
  /** The console prints the values. */
  print(values: Known): void;
  iterate(value: Known, at: ts.Node): Known;
  /** What an array, or an object like one, holds under its indexes. */
  elements(of: Known, at: ts.Node): Known;
  /** What a call passes that takes its arguments from `list`. */
  spread(list: Known, at: ts.Node): Arguments;
  /** What `await` gives. */
  settled(value: Known, at: ts.Node): Known;
  /** What the walked code gave an expression. */
  valueAt(node: ts.Expression): Known;
  /** Whether reading the property `name` of the value runs code of the program. */
  runsGetter(value: Known, name: string, at: ts.Node): boolean;
  /** The prototypes of the values. */
  above(of: Known, at: ts.Node): Known;
  /** Every built-in that puts a value into an object in another way than `store` and `define` tells so. */
  keptIn(object: AbstractObject, value: Known): void;
  /** The code that is walked. */
  readonly at: ts.Node;
  readonly audit?: Audit;
  readonly limit: CallLimit;
  /** Everything that a `throw` or a rejection hands on. */
  readonly thrown: { add(value: Known): void } & Known;
  readonly conversions: Pick<Conversions, "addOperands" | "answersAs" | "giveTexts">;
  readonly outside: Pick<
    Outside,
    "anything" | "call" | "changed" | "has" | "keepsBuiltIns" | "leaves" | "touch" | "handOutLoose" | "mayStore"
  >;
}
