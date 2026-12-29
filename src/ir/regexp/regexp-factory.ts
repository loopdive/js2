// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { ts } from "../../ts-api.js";
import { tryOut } from "../eval/trial/trial-run.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { FunctionObjectLoweringHost } from "../functions/function-object-lowering.js";
import { onPreparedDynamicLane } from "../functions/prepared-lane.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { boxedString } from "../objects/boxed-constants.js";
import { lowerRealmIntrinsicRead } from "../realm/realm-intrinsics.js";

type Pair = { pattern: string; flags: string };
type Guesses = { sites: Map<ts.NewExpression, Pair>; patterns: Map<ts.VariableDeclaration, string> };
const byFile = new WeakMap<ts.SourceFile, Guesses>();

/** Trial values are guesses. Keep only the first string pair per site and bound the extra literal table. */
function candidates(file: ts.SourceFile): Guesses {
  const cached = byFile.get(file);
  if (cached) return cached;
  const found: Guesses = { sites: new Map(), patterns: new Map() };
  byFile.set(file, found);
  if (!/\bnew\s+RegExp\s*\(/.test(file.text)) return found;
  const sources = new Map<string, ts.VariableDeclaration>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const { name, initializer } = declaration;
      if (
        ts.isIdentifier(name) &&
        initializer &&
        (ts.isTemplateExpression(initializer) ||
          ts.isTaggedTemplateExpression(initializer) ||
          (ts.isBinaryExpression(initializer) && initializer.operatorToken.kind === ts.SyntaxKind.PlusToken))
      )
        sources.set(name.text, declaration);
    }
  }
  if (!sources.size) return found;
  tryOut(
    file,
    (site, { path }, args, _, inner) => {
      if (path !== "RegExp" || inner || !ts.isNewExpression(site) || found.sites.has(site) || found.sites.size >= 8)
        return;
      const source = site.arguments?.[0];
      const declaration = source && ts.isIdentifier(source) && sources.get(source.text);
      if (!declaration || args.length > 2) return;
      const pattern = args[0],
        flags = args.length === 1 ? "" : args[1];
      if (typeof pattern !== "string" || pattern.length > 1024 || typeof flags !== "string" || flags.length > 8) return;
      found.sites.set(site, { pattern, flags });
      found.patterns.set(declaration, pattern);
    },
    true,
    "RegExp",
  );
  return found;
}

/** A template that equals the guessed source can share its literal's identity, avoiding a scan on each use. */
export function internFactoryPattern(d: ts.VariableDeclaration, value: IrValueId, b: IrFunctionBuilder): IrValueId {
  const type = b.typeOf(value);
  if (type.kind !== "dynamic" && type.kind !== "string") return value;
  const file = d.getSourceFile();
  if (!file) return value;
  const text = candidates(file).patterns.get(d);
  if (text === undefined || forcesMiss()) return value;
  const literal = type.kind === "dynamic" ? boxedString(b, text) : b.emitStringConst(text);
  const equal =
    type.kind === "dynamic"
      ? b.emitDynEq(value, literal, { loose: false, negate: false })
      : b.emitStringEq(value, literal, false);
  return b.emitIfElseValue(
    equal,
    () => literal,
    () => value,
    type,
  );
}

/** Reuse the compiled literal only for equal primitive arguments. Misses see the same saved callee and operands. */
export function lowerRegExpFactory(
  site: ts.NewExpression,
  cx: FunctionObjectLoweringHost,
  callee: IrValueId,
  args: readonly IrValueId[],
): IrValueId | undefined {
  const name = site.expression;
  if (!ts.isIdentifier(name) || name.text !== "RegExp" || !onPreparedDynamicLane(cx)) return;
  if (args.length < 1 || args.length > 2) return;
  const file = site.getSourceFile();
  const pair = file && candidates(file).sites.get(site);
  if (!pair || !cx.resolver?.nativeRegExpCompiles?.(pair.pattern, pair.flags) || forcesMiss()) return;
  const b = cx.builder;
  const equals = (left: IrValueId, right: IrValueId) => b.emitDynEq(left, right, { loose: false, negate: false });
  // The program may replace the constructor through an alias, even while evaluating an argument.
  const checks = [
    equals(callee, lowerRealmIntrinsicRead(REGEXP_ID, b)),
    equals(args[0]!, boxedString(b, pair.pattern)),
  ];
  if (args.length === 2) checks.push(equals(args[1]!, boxedString(b, pair.flags)));
  const hit = checks.reduce((all, one) => b.emitBinary("i32.and", all, one, irBool()));
  return b.emitIfElseValue(
    hit,
    () => b.emitRegExpLiteral(pair, irDynamic()),
    () => b.emitDynConstruct(callee, args),
    irDynamic(),
  );
}
