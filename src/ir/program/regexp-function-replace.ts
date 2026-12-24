// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8347) The replacement a function `replaceValue` gives in RegExp.prototype[@@replace] (§22.2.6.11 step 15.k):
 * ToString(Call(replaceValue, undefined, « matched, captures…, 𝔽(position), S » plus `groups` where it is not
 * `undefined`)). Reading the match and splicing its replacement in are `regexp-symbol-replace.ts`'s.
 */
import { IR_CLOSURE_ARGUMENT_LIST } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { appendAt } from "./dynamic-array-like.js";
import { INDEX, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCallWithList, closureCall } from "./dynamic-realm-calls.js";
import { statementIf } from "./dynamic-value-types.js";
import type { ReplaceMatch, Replacement } from "./regexp-symbol-replace.js";

/**
 * Whether the program can hand a replacer its argument list, the dispatcher's: its `replace` calls may pass a function
 * (`argumentLists`) and (#8720) it has top-level code, which installs the caller that reads the list's elements.
 */
export const callsReplacers = ({ objects, sharedBuiltinCaller }: ObjectStaticBuilders["program"]): boolean =>
  objects.argumentLists === true && sharedBuiltinCaller === true;

/** The replacement the function `replaceValue`, passed to `method`, answers for each match. */
export const functionReplacement =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string, replaceValue: IrValueId): Replacement =>
  (match, text) => {
    const [self, answer] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.undefined", [], self),
      ...callbackCallWithList(
        b,
        instr,
        method,
        replaceValue,
        self,
        (list) => replacerArguments(b, instr, match, list),
        answer,
      ),
      ...b.stringOf(instr, answer, text),
    ];
  };

/**
 * The replacer's arguments as the list the dispatcher's `argument-list` builds (CreateListFromArrayLike) into `list`:
 * the match's own « matched, captures… » extended in place with its position, the subject and, where it is not
 * `undefined`, `groups`.
 */
function replacerArguments(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { list: elements, count, position, subject, groups }: ReplaceMatch,
  list: IrValueId,
): IrInstr[] {
  const [boxed, absent, passed] = Array.from({ length: 3 }, b.fresh);
  const next = b.slot("replace argument count", INDEX);
  return [
    writeSlot(next, count),
    b.intrinsic(instr, "js.number.box", [position], boxed),
    ...appendAt(b, next, elements, boxed),
    ...appendAt(b, next, elements, subject),
    ...b.anyKind(instr, ["undefined"], groups, absent),
    statementIf(absent, [], appendAt(b, next, elements, groups)),
    readSlot(next, passed),
    closureCall(IR_CLOSURE_ARGUMENT_LIST, [elements, passed], list),
  ];
}
