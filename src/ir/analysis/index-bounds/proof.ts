// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9238) Proves that an index names an element of an array, by walking back from the access.
 *
 * A claim about a place (`j <= a.length - 1` before `a[j]`) follows from what ran before it: a condition says so, a
 * store turns it into a claim about the stored value, and code that changes neither side leaves it as it is. At the
 * head of a loop the claim has to hold where the loop is entered and after each iteration. There the walk may arrive at
 * the same claim again, about an earlier iteration, and takes it for proven: every way round leads back in time, so the
 * first place where the claim failed would have to lie before itself.
 *
 * Fail-closed: code this walk does not model proves nothing.
 */
import { isStoreTarget, outermostParenthesized } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import { finallyBlocksOf, type JumpKind, jumpsTo, leavesEarly } from "../../control-flow/jumps.js";
import { isInside } from "../loop-shape.js";
import { beforeAllocation, beforeGrowth, type Change, changedIn } from "./changes.js";
import { type Claim, followsFrom, isAboutTheSame, isEvident, type Quantity, quantitiesOf, ZERO } from "./claims.js";
import { followsFromCondition } from "./conditions.js";
import { conditionOf, headOf, isLoopOverValues, leavesInArm, runsInOrder, startsWith } from "./control-flow.js";
import { operands } from "./operands.js";
import { valueClaims, type ValueSources } from "./values.js";

export interface IndexProgram extends ValueSources {
  /** Everything that may change the quantity, `undefined` if that is not known. */
  readonly changesOf: (quantity: Quantity) => readonly Change[] | undefined;
  /** How many elements `loop` surely adds to the array that is `length` long, unless it takes some away. */
  readonly leastGrowth: (loop: ts.IterationStatement, length: Quantity) => number;
}

type IsWithin = (access: ts.ElementAccessExpression, length: Quantity, greatest: Quantity, slack: number) => boolean;

export interface IndexProof {
  /**
   * The index is an integer, not negative and at most `greatest + slack` when `access`, to the array that is `length`
   * long, is evaluated.
   */
  readonly isWithin: IsWithin;
}

/** How many places and values one proof may look at. */
const MOST_STEPS = 4000;
/** How many places may ask for each other: the walk is recursive, and the stack is not endless. */
const MOST_DEPTH = 200;
/** How many claims about the same two quantities it may need at one loop. */
const MOST_ROUNDS = 3;

export function indexProof(program: IndexProgram): IndexProof {
  const isQuantityChangedIn = changedIn(program.changesOf);
  const proofs = new Map<Quantity, ReturnType<typeof proofFor>>();
  return {
    isWithin(access, length, greatest, slack) {
      if (!proofs.has(length)) proofs.set(length, proofFor(program, isQuantityChangedIn, length));
      return proofs.get(length)!(access, greatest, slack);
    },
  };
}

/** The proof for the indexes of the array that is `length` long. */
function proofFor(
  program: IndexProgram,
  isQuantityChangedIn: ReturnType<typeof changedIn>,
  length: Quantity,
): (access: ts.ElementAccessExpression, greatest: Quantity, slack: number) => boolean {
  const values = valueClaims(program, length);
  const { changesOf, leastGrowth } = program;
  let steps = 0;
  let depth = 0;
  const deeper = (asked: () => boolean): boolean => {
    if (++steps > MOST_STEPS || depth === MOST_DEPTH) return false;
    depth++;
    const answer = asked();
    depth--;
    return answer;
  };
  /** The claims that count as proven at the head of a loop while the loop is looked at. */
  const assumed = new Map<ts.IterationStatement, Claim[]>();

  /** The claims that the current proof did not find to hold before a node. */
  const refuted = new Map<ts.Node, Claim[]>();

  const isChangedIn = (node: ts.Node, claim: Claim): boolean =>
    quantitiesOf(claim).some((quantity) => isQuantityChangedIn(node, quantity));
  const holdsBefore = (node: ts.Node, claim: Claim): boolean => {
    if (isEvident(claim)) return true;
    const failed = refuted.get(node) ?? [];
    if (failed.some((other) => isAboutTheSame(claim, other) && followsFrom(other, claim))) return false;
    if (deeper(() => followsBefore(node, claim))) return true;
    refuted.set(node, [...failed, claim]);
    return false;
  };
  const followsBefore = (node: ts.Node, claim: Claim): boolean => {
    const { parent } = node;
    if (ts.isBlock(parent) || ts.isCaseOrDefaultClause(parent)) return holdsBeforeStatement(node, parent, claim);
    if (ts.isIterationStatement(parent, false)) return holdsInLoop(node, parent, claim);
    if (ts.isIfStatement(parent) && node !== parent.expression)
      return holdsBehind(parent.expression, node === parent.thenStatement, claim);
    if (ts.isConditionalExpression(parent) && node !== parent.condition)
      return holdsBehind(parent.condition, node === parent.whenTrue, claim);
    if (ts.isBinaryExpression(parent) && node === parent.right) {
      const operator = parent.operatorToken.kind;
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return holdsBehind(parent.left, true, claim);
      if (operator === ts.SyntaxKind.BarBarToken) return holdsBehind(parent.left, false, claim);
    }
    if (ts.isTryStatement(parent) && node !== parent.tryBlock)
      return !isChangedIn(parent, claim) && holdsBefore(parent, claim);
    if (ts.isVariableDeclarationList(parent)) {
      const { declarations } = parent;
      const at = declarations.indexOf(node as ts.VariableDeclaration);
      return at > 0 ? holdsAfter(declarations[at - 1]!, claim) : holdsBefore(parent, claim);
    }
    if (startsWith(parent, node)) return holdsBefore(parent, claim);
    if (!runsInOrder(parent)) return false;
    // The operands before this one have been evaluated.
    const isChangedBefore = ts.forEachChild(parent, (part) => part.pos < node.pos && isChangedIn(part, claim));
    return !isChangedBefore && holdsBefore(parent, claim);
  };

  const holdsBeforeStatement = (node: ts.Node, block: ts.Block | ts.CaseOrDefaultClause, claim: Claim): boolean => {
    const statements: readonly ts.Node[] = block.statements;
    for (let at = statements.indexOf(node) - 1; at >= 0; at--) {
      const before = statements[at]!;
      if (isChangedIn(before, claim) || (ts.isIfStatement(before) && leavesInArm(before)))
        return holdsAfter(before, claim);
    }
    if (ts.isBlock(block)) return holdsBefore(block, claim);
    const choice = block.parent.parent;
    return !isChangedIn(choice, claim) && holdsBefore(choice, claim);
  };

  /** Something in `node` may make the array shorter. */
  const isShortenedIn = (node: ts.Node): boolean =>
    changesOf(length)?.some(
      (change) =>
        isInside(change.node, node) && change.kind !== "stores" && !(change.kind === "resizes" && change.least >= 0),
    ) !== false;

  /** `condition` came out as `isMet` right before the place asked about. */
  const holdsBehind = (condition: ts.Expression, isMet: boolean, claim: Claim): boolean =>
    isEvident(claim) ||
    (!isChangedIn(condition, claim) &&
      (followsFromCondition(values, condition, isMet, claim, operandOf(condition).holds) ||
        holdsBefore(condition, claim)));

  const holdsInLoop = (node: ts.Node, loop: ts.IterationStatement, claim: Claim): boolean => {
    if (node === loop.statement) {
      const condition = ts.isDoStatement(loop) ? undefined : conditionOf(loop);
      if (condition) return holdsBehind(condition, true, claim);
      return !isHeadOfEach(loop, claim) && holdsAtHead(loop, claim);
    }
    if (ts.isForStatement(loop)) {
      if (node === loop.initializer) return holdsBefore(loop, claim);
      return node === loop.incrementor ? holdsAfterBody(loop, claim) : holdsAtHead(loop, claim);
    }
    if (isLoopOverValues(loop)) return node === loop.expression && holdsBefore(loop, claim);
    return ts.isDoStatement(loop) ? holdsAfterBody(loop, claim) : holdsAtHead(loop, claim);
  };

  /** The claim is about a variable that a `for-of` or `for-in` gives another value in each iteration. */
  const isHeadOfEach = (loop: ts.IterationStatement, claim: Claim): boolean =>
    isLoopOverValues(loop) &&
    (isChangedIn(loop.initializer, claim) ||
      quantitiesOf(claim).some(
        (quantity) => quantity.kind !== "zero" && isInside(quantity.declaration, loop.initializer),
      ));

  /** Whenever the loop's condition, or a body without one, is about to run. */
  const holdsAtHead = (loop: ts.IterationStatement, claim: Claim): boolean => {
    if (isEvident(claim)) return true;
    const known = assumed.get(loop) ?? [];
    const alike = known.filter((other) => isAboutTheSame(claim, other));
    if (alike.some((other) => followsFrom(claim, other))) return true;
    // Each time round the claim got stricter.
    if (alike.length === MOST_ROUNDS) return false;
    assumed.set(loop, [...known, claim]);
    const holds = holdsOnEntry(loop, claim) && holdsAfterEach(loop, claim);
    assumed.set(loop, known);
    return holds;
  };
  const holdsOnEntry = (loop: ts.IterationStatement, claim: Claim): boolean => {
    const first = isLoopOverValues(loop) ? loop.expression : ts.isForStatement(loop) ? loop.initializer : undefined;
    return first ? holdsAfter(first, claim) : holdsBefore(loop, claim);
  };
  const holdsAfterEach = (loop: ts.IterationStatement, claim: Claim): boolean => {
    if (!isChangedIn(loop.statement, claim) && !headOf(loop).some((part) => isChangedIn(part, claim))) return true;
    if (ts.isDoStatement(loop)) return holdsBehind(loop.expression, true, claim);
    return ts.isForStatement(loop) && loop.incrementor
      ? holdsAfter(loop.incrementor, claim)
      : holdsAfterBody(loop, claim);
  };
  const holdsAfterBody = (loop: ts.IterationStatement, claim: Claim): boolean =>
    (leavesEarly(loop.statement) || holdsAfter(loop.statement, claim)) &&
    holdsAtJumps(loop, ts.SyntaxKind.ContinueStatement, claim);

  const holdsAtJumps = (loop: ts.IterationStatement, kind: JumpKind, claim: Claim): boolean =>
    jumpsTo(loop, kind).every(
      (jump) => !finallyBlocksOf(jump, loop).some((block) => isChangedIn(block, claim)) && holdsBefore(jump, claim),
    );

  /** When `node` has completed normally. */
  const holdsAfter = (node: ts.Node, claim: Claim): boolean => {
    return isEvident(claim) || deeper(() => followsAfter(node, claim));
  };
  const followsAfter = (node: ts.Node, claim: Claim): boolean => {
    if (ts.isIfStatement(node) && (isChangedIn(node, claim) || leavesInArm(node))) return holdsAfterIf(node, claim);
    if (!isChangedIn(node, claim)) return holdsBefore(node, claim);
    if (ts.isBlock(node)) return holdsAfter(node.statements.at(-1)!, claim);
    if (ts.isIterationStatement(node, false)) return holdsAfterLoop(node, claim);
    for (const quantity of quantitiesOf(claim)) {
      const change = changesOf(quantity)!.find((candidate) => candidate.node === node);
      if (change) return holdsAfterChange(quantity, change, claim);
    }
    return runsInOrder(node) && holdsAfterParts(node, claim);
  };
  /** When every part of `node` has been evaluated, and `node` has not done anything itself. */
  const holdsAfterParts = (node: ts.Node, claim: Claim): boolean => {
    let last: ts.Node | undefined;
    ts.forEachChild(node, (part) => {
      if (isChangedIn(part, claim)) last = part;
    });
    return last ? holdsAfter(last, claim) : holdsBefore(node, claim);
  };

  const holdsAfterIf = ({ expression, thenStatement, elseStatement }: ts.IfStatement, claim: Claim): boolean => {
    const holdsAfterArm = (arm: ts.Statement | undefined, isMet: boolean): boolean => {
      if (arm === undefined) return holdsBehind(expression, isMet, claim);
      return leavesEarly(arm) || holdsAfter(arm, claim);
    };
    return holdsAfterArm(thenStatement, true) && holdsAfterArm(elseStatement, false);
  };

  const holdsAfterLoop = (loop: ts.IterationStatement, claim: Claim): boolean =>
    followsFromGrowth(loop, claim) || followsFromExits(loop, claim);
  /** The loop makes the array so much longer that the claim holds, however long it was before. */
  const followsFromGrowth = (loop: ts.IterationStatement, claim: Claim): boolean => {
    if (claim.kind === "integer" || claim.greatest !== length || isShortenedIn(loop)) return false;
    const least = leastGrowth(loop, length);
    const isLeastChanged = isChangedIn(loop, { kind: "integer", variable: claim.least });
    return least > 0 && !isLeastChanged && holdsBefore(loop, beforeGrowth(claim, length, { least, most: least }));
  };
  const followsFromExits = (loop: ts.IterationStatement, claim: Claim): boolean => {
    const condition = conditionOf(loop);
    const isLeftByCondition = condition
      ? holdsBehind(condition, false, claim)
      : ts.isForStatement(loop) || (!isHeadOfEach(loop, claim) && holdsAtHead(loop, claim));
    return isLeftByCondition && holdsAtJumps(loop, ts.SyntaxKind.BreakStatement, claim);
  };

  const holdsAfterChange = (changed: Quantity, change: Change, claim: Claim): boolean => {
    const { node } = change;
    if (claim.kind === "integer") {
      if (change.kind === "step") return holdsAfterParts(node, claim);
      return change.kind === "value" && isInteger(storedBy(change));
    }
    const { least, greatest, slack } = claim;
    if (least === greatest) return false;
    const isGreatest = greatest === changed;
    switch (change.kind) {
      case "unknown":
        return false;
      case "value":
        return isGreatest ? isAtLeast(storedBy(change), least, slack) : isAtMost(storedBy(change), greatest, slack);
      case "step":
        return holdsAfterParts(node, beforeGrowth(claim, changed, { least: change.by, most: change.by }));
      case "resizes":
        return holdsAfterParts(node, beforeGrowth(claim, changed, change));
      case "allocates":
        return holdsAfterParts(node, beforeAllocation(claim, changed, change));
      case "stores": {
        // The length becomes `index + 1` if it was less.
        const index = operandOf(change.index, node);
        return isGreatest
          ? isAtLeast(index, least, slack + 1) || holdsAfterParts(node, claim)
          : isAtMost(index, greatest, slack - 1) && holdsAfterParts(node, claim);
      }
    }
  };

  const { operandOf, storedBy, isInteger, isAtMost, isAtLeast } = operands(values, {
    changesOf,
    isChangedIn,
    holdsBefore,
    holdsAfter,
  });

  /** One question of a proof. What one did not find, another may: it stands behind other claims at the loops. */
  const answers = (asked: () => boolean): boolean => {
    steps = 0;
    refuted.clear();
    return asked();
  };
  return (access, greatest, slack) => {
    const store = isStoreTarget(access) ? outermostParenthesized(access).parent : access;
    // The value to store is evaluated after the index.
    if (isShortenedIn(store)) return false;
    const index = operandOf(access.argumentExpression);
    return (
      answers(() => isAtMost(index, greatest, slack)) &&
      answers(() => isAtLeast(index, ZERO, 0)) &&
      answers(() => isInteger(index))
    );
  };
}
