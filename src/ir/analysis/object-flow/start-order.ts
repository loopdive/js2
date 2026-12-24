// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8943) In which order start-up code runs. A program gives its prototypes their methods before it makes objects, and
// its names their values before it calls the functions that read them. What code that runs once has stored by then is
// there, and what it has replaced is gone.
import { ts } from "../../../ts-api.js";
import { type Copy, runsWith } from "./copies.js";

/** Code that runs once: the top of the file, or a copy that one call has for itself. */
export interface Moment {
  readonly node: ts.Node;
  readonly copy?: Copy;
}

/** When code runs for the first time, at the earliest: before all others, at a moment, or after the last one. */
export type Time = "start" | "end" | Moment;

/** The nodes that are being run at the moment, the outermost first. */
function pathOf({ node, copy }: Moment): ts.Node[] {
  const path = [node];
  for (let running = copy; running; running = running.caller) path.unshift(running.site);
  return path;
}

/** Whether `earlier` has ended before `time` begins. */
export function isAfter(time: Time, earlier: Moment): boolean {
  if (typeof time === "string") return time === "end";
  if (!time.copy && !earlier.copy) return time.node.pos >= earlier.node.end;
  const [inner, outer] = [pathOf(time), pathOf(earlier)];
  const at = inner.findIndex((node, index) => node !== outer[index]);
  return at >= 0 && at < outer.length && inner[at]!.pos >= outer[at]!.end;
}

export function earlierOf(a: Time, b: Time): Time {
  if (a === "start" || b === "end") return a;
  if (b === "start" || a === "end") return b;
  const [left, right] = [pathOf(a), pathOf(b)];
  const at = left.findIndex((node, index) => node !== right[index]);
  if (at < 0) return a;
  if (at >= right.length || right[at]!.pos < left[at]!.pos) return b;
  // Two nodes that begin together: whatever comes after the one comes after the other, but not so inside of them.
  return left[at]!.pos === right[at]!.pos ? callAround(a, left.length - 1 - at) : a;
}

/** The moment `levels` calls further out. */
function callAround(moment: Moment, levels: number): Moment {
  let around = moment;
  for (let level = 0; level < levels && around.copy; level++)
    around = { node: around.copy.site, copy: around.copy.caller };
  return around;
}

/**
 * The statement that stores in `target`, where every run of the program gets there and nothing can run after it that
 * began before: it stands at the top of code that runs once.
 */
export function certainStore(target: ts.Node, copy: Copy | undefined): Moment | undefined {
  let node = target;
  while (ts.isParenthesizedExpression(node.parent) || isAssignment(node.parent)) node = node.parent;
  if (!ts.isExpressionStatement(node.parent)) return undefined;
  return isCertain(node.parent, copy) ? { node: node.parent, copy } : undefined;
}

const isAssignment = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** Whether every run of the program gets to `statement`, unless it throws before. */
function isCertain(statement: ts.Node, copy: Copy | undefined): boolean {
  if (runsWith(statement) !== copy?.fn) return false;
  if (!copy) return ts.isSourceFile(statement.parent);
  const { body, asteriskToken } = copy.fn;
  const isPlain = !asteriskToken && (ts.getCombinedModifierFlags(copy.fn) & ts.ModifierFlags.Async) === 0;
  if (!isPlain || statement.parent !== body || leavesBefore(body as ts.Block, statement)) return false;
  let call = copy.site;
  while (ts.isExpression(call.parent) && !isBranch(call.parent)) call = call.parent;
  const { parent } = call;
  const outer = ts.isVariableDeclaration(parent) ? parent.parent.parent : parent;
  return (ts.isExpressionStatement(outer) || ts.isVariableStatement(outer)) && isCertain(outer, copy.caller);
}

/** Some of whose operands do not always run. */
const isBranch = (node: ts.Node): boolean =>
  ts.isConditionalExpression(node) ||
  ts.isOptionalChain(node) ||
  (ts.isBinaryExpression(node) && /^(&&|\|\||\?\?)=?$/.test(node.operatorToken.getText()));

function leavesBefore(body: ts.Block, statement: ts.Node): boolean {
  const leaves = (node: ts.Node): boolean =>
    ts.isReturnStatement(node) || (!ts.isFunctionLike(node) && ts.forEachChild(node, leaves) === true);
  return body.statements.some((each) => each.end <= statement.pos && leaves(each));
}
