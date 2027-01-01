// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9021) The policy `unlowerableBodies: "throw"`: code the Prepared path cannot compile throws an ordinary Error, with
 * the reason and its place, when it is reached. `"abort"` (`abort-bodies.ts`) ends the program with a trap instead.
 *
 * What throws is the smallest piece that can take a refusal: the innermost statement or field initializer around the
 * refused construct; else a function's body, whose call then throws (or, for an async function, answers a rejected
 * promise); else the function, whose parameters are not read either and whose call throws at once. Each is tried in turn, outwards to the declaration of the unit: where a piece
 * does not remove the refusal, the next one takes its place. The effects a refused statement would have had before the
 * construct are not made.
 *
 * A refusal found before any body is lowered (an import without a home, a signature) stays the program's, as does every
 * error that JavaScript reports early. A gap inside the runtime's own built-in functions still traps.
 */
import { ts } from "../../ts-api.js";
import type { IrFunction, IrValueId } from "../nodes.js";
import type { IrUnsupportedError } from "../outcomes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { emitThrowNativeError } from "../realm/throw-reference-error.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { AbortAnswer } from "../program/dynamic-value-chains.js";
import { AbortBodies, owningRefusals, type AbortSiteRow, type SourcePlace } from "./abort-bodies.js";

/** One place of a compiled program that is not supported. */
export interface UnsupportedCode extends Partial<SourcePlace> {
  /**
   * `code`: reaching it always throws. `operation`: the function holds an operation that throws for some values, such as
   * a kind of object the runtime does not handle; without a file it is in the compiler's own runtime functions.
   */
  readonly kind: "code" | "operation";
  readonly reason: string;
}

/** The place in the user's source of one in the compiled text, where the two differ; `{}` where it has none. */
export type LocatePlace = (place: SourcePlace) => Partial<SourcePlace>;

/** Every message starts with this, so a program or a person can tell it from an error of the program's own. */
export const UNSUPPORTED_PREFIX = "Not supported by js2: ";

const messageAt = (reason: string, { file, line, column }: Partial<SourcePlace>): string => {
  const place = [file, line, column].filter((part) => part !== undefined).join(":");
  return UNSUPPORTED_PREFIX + reason + (place && ` (${place})`);
};

/** A refusal's text without the compiler's own names: the module that refused, and the lowered function's. */
const reasonOf = (detail: string): string =>
  detail
    .replace(/^ir\/[\w-]+: /, "")
    .replace(/^body \S+ (?=intrinsic )/, "")
    .replace(/ (in \S*<[\w-]+>\S*|\([^\s()]+\))$/, "");

/** The function's own statements or concise body, or a field's initializer: code that runs as a whole. */
function isCodePart(node: ts.Node): boolean {
  const { parent } = node;
  if (parent && ts.isPropertyDeclaration(parent)) return parent.initializer === node;
  return parent !== undefined && ts.isFunctionLike(parent) && bodyOf(parent) === node;
}

const bodyOf = (fn: ts.SignatureDeclaration): ts.Node | undefined => (fn as ts.FunctionLikeDeclaration).body;

/** Whether `node` can throw in place of its code. A function declaration's statement only makes the function. */
const canThrow = (node: ts.Node): boolean => ts.isFunctionLike(node) || isCodePart(node) || ts.isStatement(node);

function placeOf(node: ts.Node): SourcePlace {
  const source = node.getSourceFile();
  if (node === source) return { file: source.fileName };
  const at = ts.isBlock(node) && isCodePart(node) ? node.parent : node;
  const { line, character } = source.getLineAndCharacterOfPosition(at.getStart(source));
  const fn = ts.findAncestor(at, ts.isFunctionLike) as ts.SignatureDeclaration | undefined;
  const name = fn?.name ?? (fn && ts.isVariableDeclaration(fn.parent) ? fn.parent.name : undefined);
  return {
    file: source.fileName,
    line: line + 1,
    column: character + 1,
    ...(name && { function: name.getText() }),
  };
}

const inSourceOrder = (a: UnsupportedCode, b: UnsupportedCode): number =>
  (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0);

/** The record of a build whose refused code throws. */
export class UnsupportedThrows extends AbortBodies {
  override readonly throwsErrors = true;

  constructor(
    private readonly located: LocatePlace = (place) => place,
    meet?: (reason: string) => boolean,
  ) {
    super(meet);
  }

  private placeOf(node: ts.Node): Partial<SourcePlace> {
    return this.located(placeOf(node));
  }

  override messageOf(node: ts.Node): string | undefined {
    const refusal = this.refusals.size > 0 ? this.refusals.get(ts.getOriginalNode(node)) : undefined;
    return refusal && messageAt(reasonOf(refusal.message), this.placeOf(ts.getOriginalNode(node)));
  }

  protected override ownerOf(origin: ts.Node | undefined, unitDeclaration: ts.Node | undefined): ts.Node | undefined {
    const raisedAt = origin ?? unitDeclaration;
    // What a function as a whole raised is its body's, until the body is refused and raises it again.
    const start = (raisedAt && ts.isFunctionLike(raisedAt) && bodyOf(raisedAt)) || raisedAt;
    const unit = unitDeclaration && ts.getOriginalNode(unitDeclaration);
    let owner: ts.Node | undefined;
    for (let node = start && ts.getOriginalNode(start); node; node = node.parent) {
      // What was refused before did not remove the refusal: only a node around it can.
      if (this.refusals.has(node)) owner = undefined;
      else if (owner === undefined && canThrow(node)) owner = node;
      if (node === unit) break;
    }
    return owner;
  }

  /** The refusals inside `owner` are gone with its code. */
  protected override refuse(owner: ts.Node, error: IrUnsupportedError): void {
    for (const inner of this.refusals.keys())
      if (ts.findAncestor(inner, (node) => node === owner)) this.refusals.delete(inner);
    super.refuse(owner, error);
  }

  protected override siteRow(fn: IrFunction, reason: string, source: ts.Node | undefined): AbortSiteRow {
    return { name: fn.name, detail: reason, ...(source && { place: this.placeOf(ts.getOriginalNode(source)) }) };
  }

  protected override answerAt(_id: number, { detail, place }: AbortSiteRow): AbortAnswer {
    return messageAt(detail, place ?? {});
  }

  /** The places the program holds, refused code first, each in source order. */
  unsupported(): readonly UnsupportedCode[] {
    const code = [...this.refusals].map(
      ([node, refusal]): UnsupportedCode => ({
        kind: "code",
        ...this.placeOf(node),
        reason: reasonOf(refusal.message),
      }),
    );
    // A function repeats a reason once per site, and the program's shared functions hold reasons of no place at all.
    const sites = this.sites().filter((site) => !this.provisional.has(site));
    const operations = new Map(
      sites.map(({ detail, place }): [string, UnsupportedCode] => [
        messageAt(detail, place ?? {}),
        { kind: "operation", ...place, reason: detail },
      ]),
    );
    return [...code.sort(inSourceOrder), ...[...operations.values()].sort(inSourceOrder)];
  }
}

interface RefusedCodeHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { refusedCode?(node: ts.Node): string | undefined };
}

/** Throw in place of the statement, field initializer or function body `code`, where it was refused. Answers whether it was. */
function throwsRefused(code: ts.Node, { builder, resolver }: RefusedCodeHost): boolean {
  const message = ts.isFunctionDeclaration(code) ? undefined : resolver?.refusedCode?.(code);
  if (message === undefined) return false;
  emitThrowNativeError(builder, "Error", message);
  return true;
}

/** The same for `code` that ends its function: control does not come back from the throw. */
export function endsRefused(code: ts.Node, host: RefusedCodeHost): boolean {
  const refused = throwsRefused(code, host);
  if (refused) host.builder.terminate({ kind: "unreachable" });
  return refused;
}

/** `lower(statement)`, whose refusals originate in it, or its throw. Answers whether it throws. */
export function lowerOrThrow(statement: ts.Statement, host: RefusedCodeHost, lower: () => void): boolean {
  const refused = throwsRefused(statement, host);
  if (!refused) owningRefusals(statement, lower);
  return refused;
}

/** `lower()`, the value of the field initializer `code`, whose refusals originate in it, or its throw. */
export function valueOrThrow(code: ts.Expression, host: RefusedCodeHost, lower: () => IrValueId): IrValueId {
  return throwsRefused(code, host) ? host.builder.emitDynUndefined(JS_TAG_IDS.Undefined) : owningRefusals(code, lower);
}
