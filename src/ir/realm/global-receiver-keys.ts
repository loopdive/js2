// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8813) The keys `this.k` names in the sloppy functions some call reaches without a receiver, by a bare name (`f()`)
 * or at once (`(function () { … })()`): there `this` is the global object (§10.2.1.2 OrdinaryCallBindThis) and `k` one
 * of its keys. By name, not by binding: an uncalled function of a called name only adds a key the global object is
 * asked for.
 */
import { ts } from "../../ts-api.js";
import { outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { mayBeGlobalFunctionThis } from "./global-object-escape.js";

/** The name a bare call reaches `fn` by: its declaration's, or that of the variable it initializes. */
function callName(fn: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text;
  const { parent } = fn;
  return ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) ? parent.name.text : undefined;
}

function isCalledAtOnce(fn: ts.Node): boolean {
  if (!ts.isFunctionExpression(fn)) return false;
  const callee = outermostParenthesized(fn);
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

/** Collects over one walk of the program, in any order of its functions and calls. */
export class GlobalReceiverKeys {
  private readonly called = new Set<string>();
  private readonly uses: { readonly key: string; readonly fn: ts.Node }[] = [];

  noteCall(call: ts.CallExpression): void {
    const callee = skipOuterExpressions(call.expression);
    if (ts.isIdentifier(callee)) this.called.add(callee.text);
  }

  noteMember(receiver: ts.Expression, key: string): void {
    if (!mayBeGlobalFunctionThis(receiver)) return;
    const fn = ts.findAncestor(receiver, (node) => ts.isFunctionLike(node) && !ts.isArrowFunction(node))!;
    this.uses.push({ key, fn });
  }

  keys(): readonly string[] {
    return this.uses
      .filter(({ fn }) => isCalledAtOnce(fn) || this.called.has(callName(fn) ?? ""))
      .map(({ key }) => key);
  }
}
