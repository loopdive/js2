// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045, #9582) In which form direct calls give their results. §15.10: strict code gives up its frame for a call that it
 * returns, and a result that changed its form would need the frame. So functions that return each other's results give
 * them in one form.
 */
import { ts } from "../../ts-api.js";
import { isOneOfSeveral, tailCallsOf } from "../../shared/function-returns.js";
import type { SealedCallable } from "./sealed-callables.js";
import type { SealedFacts } from "./sealed-facts.js";
import { type CharacterStorage, DYNAMIC, NUMBER, type ReferenceStorage, type SlotStorage } from "./sealed-shapes.js";
import { valueType } from "./sealed-values.js";

/**
 * What holds numbers of several forms: an f64, with a hole where all that some give besides is undefined, or is null. The
 * general form where one result is no number.
 */
function commonNumber(results: readonly (SlotStorage | undefined)[]): SlotStorage {
  const optional = results.filter((each) => each?.kind === "optional-f64");
  const plain = results.filter((each) => each?.kind === "int32" || each?.kind === "f64");
  const areNumbers = optional.length + plain.length === results.length;
  return areNumbers && new Set(optional.map(({ absent }) => absent)).size < 2 ? (optional[0] ?? NUMBER) : DYNAMIC;
}

/** The string that holds texts of any length. */
const commonText = (results: readonly (SlotStorage | undefined)[]): SlotStorage | undefined =>
  results.every((each) => each?.kind === "string" || (each?.kind === "character" && each.absent === "never"))
    ? results.find((each) => each?.kind === "string")
    : undefined;

/** One class or characters, with what any of them can be besides. */
function commonContent([first, ...others]: readonly (SlotStorage | undefined)[]): SlotStorage | undefined {
  if (first?.kind !== "reference" && first?.kind !== "character") return undefined;
  const isLikeFirst = (each: SlotStorage | undefined): each is ReferenceStorage | CharacterStorage =>
    first.kind === "reference"
      ? each?.kind === "reference" && each.classId === first.classId
      : each?.kind === "character";
  if (!others.every(isLikeFirst)) return undefined;
  const absences = new Set([first, ...others].map(({ absent }) => absent).filter((absent) => absent !== "never"));
  return { ...first, absent: absences.size > 1 ? "both" : ([...absences][0] ?? "never") };
}

/** What holds a result of any of them: a type of its own where all agree, up to null and undefined. */
export function commonStorage(results: readonly (SlotStorage | undefined)[]): SlotStorage {
  const [first] = results;
  if (!first) return DYNAMIC;
  const areAlike = !("absent" in first) && results.every((each) => each?.kind === first.kind);
  return areAlike ? first : (commonContent(results) ?? commonText(results) ?? commonNumber(results));
}

/** Functions that return each other's results. */
interface Chain {
  readonly members: Set<SealedCallable>;
  /** One of them also returns what a call gives that is not direct. */
  isOpen: boolean;
  /** (#9609) One of them returns such a result as one of several values. */
  isJoined: boolean;
}

/**
 * The form of the results of the functions that return calls or that such calls run. Code that is no body for direct
 * calls may return one too: it keeps its own frame for that call, and no such call comes back to it without a frame.
 */
export function chainedResults(
  facts: SealedFacts,
  resultOf: (callable: SealedCallable) => SlotStorage | undefined,
  isStrict: (code: ts.FunctionLikeDeclaration) => boolean,
  isOperator: (call: ts.CallExpression) => boolean,
): ReadonlyMap<SealedCallable, SlotStorage> {
  const chains = new Map<SealedCallable, Chain>();
  const chainOf = (callable: SealedCallable): Chain => {
    const chain = chains.get(callable) ?? { members: new Set([callable]), isOpen: false, isJoined: false };
    chains.set(callable, chain);
    return chain;
  };
  const link = (caller: SealedCallable, callee: SealedCallable): void => {
    const [chain, other] = [chainOf(caller), chainOf(callee)];
    if (chain === other) return;
    chain.isOpen ||= other.isOpen;
    chain.isJoined ||= other.isJoined;
    for (const member of other.members) {
      chain.members.add(member);
      chains.set(member, chain);
    }
  };
  for (const [callable, { calls, callees }] of facts.bodies) {
    if (ts.isClassLike(callable.fn)) continue; // the code of its fields returns nothing
    for (const call of tailCallsOf(callable.fn, isStrict(callable.fn))) {
      // The language gives the result, so that no function of the program runs in the place of the frame.
      if (ts.isCallExpression(call) && (isOperator(call) || callees.isAnswering(call.expression))) continue;
      const known = ts.isCallExpression(call) ? calls.get(call) : undefined;
      if (!known) chainOf(callable).isOpen = true;
      if (isOneOfSeveral(call)) chainOf(callable).isJoined = true;
      for (const { callable: callee } of known?.targets ?? []) link(callable, callee);
    }
  }
  const formOf = ({ members, isOpen, isJoined }: Chain): SlotStorage => {
    const storage = isOpen ? DYNAMIC : commonStorage([...members].map(resultOf));
    // The site's value of an int32 is an f64, so that handing it on would convert it.
    if (storage.kind === "int32") return NUMBER;
    // A reference is handed on as it is, but not when it is one of several values.
    return isJoined && valueType(storage).kind === "dynamic" ? DYNAMIC : storage;
  };
  const forms = new Map([...new Set(chains.values())].map((chain) => [chain, formOf(chain)]));
  return new Map([...chains].map(([callable, chain]) => [callable, forms.get(chain)!]));
}
