// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045, #9582) In which form direct calls give their results. §15.10: strict code gives up its frame for a call that it
 * returns, and a result that changed its form would need the frame. So functions that return each other's results give
 * them in one form.
 */
import { nodesOf } from "../../shared/syntax-nodes.js";
import { ts } from "../../ts-api.js";
import { codeAround } from "../analysis/object-flow/start-up.js";
import { hasTailCall, isReturnedCall } from "../functions/function-returns.js";
import type { SealedCallable } from "./sealed-callables.js";
import type { SealedFacts } from "./sealed-facts.js";
import { DYNAMIC, type ReferenceStorage, type SlotStorage } from "./sealed-shapes.js";

/** What holds a result of any of them: a type of its own where all agree, up to null and undefined. */
export function commonStorage(results: readonly (SlotStorage | undefined)[]): SlotStorage {
  const [first, ...others] = results;
  if (!first || first.kind === "dynamic") return DYNAMIC;
  if (first.kind === "optional-f64")
    return others.every((other) => other?.kind === first.kind && other.absent === first.absent) ? first : DYNAMIC;
  if (first.kind !== "reference") return others.every((other) => other?.kind === first.kind) ? first : DYNAMIC;
  const isOneClass = (each: SlotStorage | undefined): each is ReferenceStorage =>
    each?.kind === "reference" && each.classId === first.classId;
  if (!others.every(isOneClass)) return DYNAMIC;
  const absences = new Set([first, ...others].map(({ absent }) => absent).filter((absent) => absent !== "never"));
  return { ...first, absent: absences.size > 1 ? "both" : ([...absences][0] ?? "never") };
}

/** Functions that return each other's results. */
interface Chain {
  readonly members: Set<SealedCallable>;
  /** One of them also returns what a call gives that is not direct. */
  isOpen: boolean;
}

/**
 * The form of the results of the functions that return calls or that such calls run. Code that is no body for direct
 * calls may return one too: it keeps its own frame for that call, and no such call comes back to it without a frame.
 */
export function chainedResults(
  facts: SealedFacts,
  resultOf: (callable: SealedCallable) => SlotStorage | undefined,
  isStrict: (code: ts.FunctionLikeDeclaration) => boolean,
): ReadonlyMap<SealedCallable, SlotStorage> {
  const chains = new Map<SealedCallable, Chain>();
  const chainOf = (callable: SealedCallable): Chain => {
    const chain = chains.get(callable) ?? { members: new Set([callable]), isOpen: false };
    chains.set(callable, chain);
    return chain;
  };
  const link = (caller: SealedCallable, callee: SealedCallable): void => {
    const [chain, other] = [chainOf(caller), chainOf(callee)];
    if (chain === other) return;
    chain.isOpen ||= other.isOpen;
    for (const member of other.members) chains.set(member, chain.members.add(member) && chain);
  };
  for (const [callable, { calls }] of facts.bodies) {
    const { fn } = callable;
    if (!hasTailCall(fn, isStrict(fn))) continue;
    for (const call of returnedCalls(fn)) {
      const known = calls.get(call as ts.CallExpression);
      if (!known) chainOf(callable).isOpen = true;
      for (const { callable: callee } of known?.targets ?? []) link(callable, callee);
    }
  }
  const formOf = ({ members, isOpen }: Chain): SlotStorage => {
    const storage = isOpen ? DYNAMIC : commonStorage([...members].map(resultOf));
    // The site's value of an int32 is an f64, so that handing it on converts it.
    return storage.kind === "int32" ? DYNAMIC : storage;
  };
  const forms = new Map([...new Set(chains.values())].map((chain) => [chain, formOf(chain)]));
  return new Map([...chains].map(([callable, chain]) => [callable, forms.get(chain)!]));
}

const isCall = (node: ts.Node): node is ts.CallExpression | ts.TaggedTemplateExpression =>
  ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node);

/** The calls whose results `fn` itself returns as they are. */
const returnedCalls = (fn: ts.Node): readonly ts.Expression[] =>
  nodesOf(fn, isCall).filter((call) => isReturnedCall(call) && codeAround(call) === fn);
