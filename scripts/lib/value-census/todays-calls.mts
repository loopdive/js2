// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts about calls, held against the answers: which bodies a call runs directly and for which
// structs, and whether it can find no function. A direct call is implied where the spelling allows one, the answers
// name the functions, and the facts have a body for each: asked at every call of the code, so a missing one shows.
// `super(…)` in a class whose objects are structs runs the code of the class that the answers name above it.
import { type Known, objectsOf, only, present } from "../../../src/ir/analysis/object-flow/known.ts";
import { type AbstractObject, oneObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { onlyBuiltIn } from "../../../src/ir/analysis/object-flow/only-built-in.ts";
import { isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { silentValue } from "../../../src/ir/analysis/object-flow/steady.ts";
import { functionAround, spelledKey } from "../../../src/ir/classes/general-uses.ts";
import { hasNoCode, type SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { MethodAbsence, SealedTarget } from "../../../src/ir/classes/sealed-invocations.ts";
import type { Places } from "../../../src/ir/classes/sealed-places.ts";
import { skipOuterExpressions } from "../../../src/shared/binding-writes.ts";
import { classHeritage } from "../../../src/shared/class-syntax.ts";
import { ts } from "../../../src/ts-api.ts";
import { alike, bothWays, differing } from "./both-ways.mts";
import { FIELDS } from "./stated-facts.mts";
import type { AccessComparison } from "./todays-accesses.mts";
import type { Comparison } from "./todays-structs.mts";

/** The structs whose instances run each body; a call without a receiver has one body and no struct. */
type Targets = Map<SealedCallable, readonly SealedConstructor[]>;

interface ImpliedCall {
  readonly targets: Targets;
  readonly lacksMethod: MethodAbsence;
  readonly mayBeNullish: boolean;
}

const byBody = (targets: readonly SealedTarget[]): Targets => {
  const bodies: Targets = new Map();
  for (const { callable, receivers } of targets) bodies.set(callable, [...(bodies.get(callable) ?? []), ...receivers]);
  return bodies;
};

export type CallComparison = (view: SealedView, places: Pick<Places, "calls">) => void;

export function callComparison(
  { known, answers, structs, differs }: Comparison,
  { reached }: Pick<AccessComparison, "reached">,
): CallComparison {
  /** What a call of the value runs, as the answers name it: the body of its one function, or nothing at all. */
  const run = (value: Known) => {
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(value, false);
    const isNone = functions.length === 0 && !hasUnnamed;
    const callable = functions.length === 1 && !hasUnnamed ? structs.callableOf(functions[0]!) : undefined;
    return { callable, isNone, isLater: !isNone && mayThrow };
  };

  /** The `arguments` of the function around it, which alone a direct call can hand on as a list. */
  const isOwnArguments = (list: ts.Expression): boolean => {
    const fn = functionAround(list);
    if (!fn || !ts.isIdentifier(list) || list.text !== "arguments") return false;
    const { types, open } = known.expression(list);
    const isOfArrow = ts.findAncestor(list, ts.isFunctionLike) !== fn;
    return !isOfArrow && !open && types.size === 1 && types.has(known.flow.functions.activation(fn).all);
  };

  /** The expression that finds the function, and whether the call is spelled plainly: not `m.call(…)` or `m.apply(…)`. */
  const formOf = ({ expression: callee, arguments: args }: ts.CallExpression) => {
    if (ts.isIdentifier(callee)) return { callee, isPlain: true };
    if (!isAccess(callee)) return undefined;
    const path = onlyBuiltIn(known.expression(callee));
    const isApplied = path === "Function.prototype.apply" && args.length === 2 && isOwnArguments(args[1]!);
    if (path !== "Function.prototype.call" && !isApplied) return { callee, isPlain: true };
    return { callee: skipOuterExpressions(callee.expression), isPlain: false };
  };

  /** The call of a method that every receiver is a struct for, by what each struct keeps under the key. */
  const methodAt = (callee: ts.Expression): ImpliedCall | undefined => {
    const key = isAccess(callee) && !callee.questionDotToken ? spelledKey(callee) : undefined;
    if (!isAccess(callee) || key === undefined) return undefined;
    const access = reached(known.expression(callee.expression), key, true, false);
    if (!access || access.hasOtherReceivers || !access.receivers.every(({ kept }) => kept.has(key))) return undefined;
    const found = access.receivers.map((maker) => ({ maker, ...run(maker.kept.get(key)!) }));
    const running = found.filter(({ isNone }) => !isNone);
    if (running.length === 0 || running.some(({ callable }) => !callable)) return undefined;
    const targets: Targets = new Map();
    for (const { maker, callable } of running) targets.set(callable!, [...(targets.get(callable!) ?? []), maker]);
    // What each struct keeps is a value of the facts: the callee itself has to be these functions, and no other.
    const { functions, hasUnnamed } = answers.targetsOf(known.expression(callee), false);
    if (hasUnnamed || !alike(functions.map(structs.callableOf), [...targets.keys()]))
      differs(callee, "calls: the answers name other functions at the callee than its receivers keep");
    const isLater = found.some((each) => each.isLater);
    const lacksMethod = isLater ? "until stored" : running.length < found.length ? "on others" : "never";
    return { targets, lacksMethod, mayBeNullish: access.mayBeNullish };
  };

  /** The call of the one function that the callee is wherever its code runs, found without running anything. */
  const steadyAt = (callee: ts.Expression): ImpliedCall | undefined => {
    const value = silentValue(callee, known);
    const fn = value && oneObject(present(value));
    const { callable, isLater } = run(fn ? value : only());
    return (
      callable && {
        targets: new Map([[callable, []]]),
        lacksMethod: isLater ? "until stored" : "never",
        mayBeNullish: false,
      }
    );
  };

  /**
   * The code of the first class above that has any, where each is the one class that the answers name for a `new` of
   * what the class below inherits from. Only a class of the file takes a direct call.
   */
  const codeAbove = (made: AbstractObject): SealedCallable | "none" | undefined => {
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(made.prototypes, true);
    const [parent, ...others] = functions;
    if (!parent?.code?.isClass || others.length > 0 || hasUnnamed || mayThrow) return undefined;
    if (!hasNoCode(parent)) return structs.callableOf(parent);
    return classHeritage(parent.origin.at as ts.ClassLikeDeclaration) ? codeAbove(parent) : "none";
  };

  /** `super(…)` in a class whose objects are structs. */
  const superAt = (node: ts.CallExpression): ImpliedCall | undefined => {
    const around = functionAround(node)!.parent as ts.ClassLikeDeclaration;
    const made = known.flow.madeAt(around, "function");
    const isOfStruct = objectsOf(known.flow.functions.activation(around).self).some(structs.structOf);
    const callable = made && isOfStruct ? codeAbove(made) : undefined;
    const targets: Targets = new Map(callable === "none" || !callable ? [] : [[callable, []]]);
    return callable && { targets, lacksMethod: "never", mayBeNullish: false };
  };

  const callAt = (node: ts.CallExpression): ImpliedCall | undefined => {
    // The links behind a `?.` call the function object, and so does a call that spreads a list.
    if (ts.isOptionalChain(node) || node.arguments.some(ts.isSpreadElement)) return undefined;
    if (node.expression.kind === ts.SyntaxKind.SuperKeyword) return superAt(node);
    const form = formOf(node);
    const found = form && (methodAt(form.callee) ?? steadyAt(form.callee));
    // `undefined.call(…)` throws before it evaluates its arguments.
    return form?.isPlain || found?.lacksMethod === "never" ? found : undefined;
  };

  return (view, { calls }) => {
    const stated = new Map([...view.calls].map(([node, call]) => [node, { ...call, targets: byBody(call.targets) }]));
    bothWays(differs, "calls", calls, stated, callAt, (said, meant) => differing(FIELDS.calls, said, meant));
  };
}
