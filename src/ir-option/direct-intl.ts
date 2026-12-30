// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { checkerOracleOf, type TypeOracle } from "../checker/oracle.js";
import type { MultiTypedAST } from "../checker/index.js";
import { SourceEdits } from "../checker/source-edits.js";
import {
  INTL_CALL,
  INTL_METHOD,
  createAt,
  invokeAt,
  saveLeft,
  type IntlKind,
} from "../shared/contracts/direct-intl.js";
import { MAILBOX_CALLS } from "../shared/contracts/text-copy-abi.js";
import { TEXT_CALL_TYPES, TEXT_CALLS } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import type { JavaScriptProgram } from "./javascript-program.js";

const file = INTL_CALL + ".js";

// Only inert configuration can be serialized. Reject getters, spreads,
// computed keys, prototypes, executable expressions and dynamic locales.
function configuration(args: readonly ts.Expression[]): string | undefined {
  const values: unknown[] = [];
  if (args.length > 2) return;
  const [locale, options] = args;
  if (locale) {
    if (ts.isStringLiteralLike(locale)) values.push(locale.text);
    else if (ts.isArrayLiteralExpression(locale)) {
      const tags: string[] = [];
      for (const tag of locale.elements) {
        if (!ts.isStringLiteralLike(tag)) return;
        tags.push(tag.text);
      }
      values.push(tags);
    } else return;
  }
  if (options) {
    if (!ts.isObjectLiteralExpression(options)) return;
    const entries: Record<string, unknown> = Object.create(null);
    for (const prop of options.properties) {
      if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name))) return;
      const key = prop.name.text;
      if (key === "__proto__") return;
      const v = prop.initializer;
      if (ts.isStringLiteralLike(v)) entries[key] = v.text;
      else if (ts.isNumericLiteral(v) && Number.isFinite(Number(v.text))) entries[key] = Number(v.text);
      else if (v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword)
        entries[key] = v.kind === ts.SyntaxKind.TrueKeyword;
      else return;
    }
    values.push(entries);
  }
  return JSON.stringify(values);
}
function method(id: ts.Identifier, kind: IntlKind, oracle: TypeOracle) {
  const access = id.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== id || access.questionDotToken) return;
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access || call.questionDotToken) return;
  const compare = kind === "Collator";
  if (access.name.text !== (compare ? "compare" : "format") || call.arguments.length !== (compare ? 2 : 1)) return;
  const expected = compare ? "string" : "number";
  for (const arg of call.arguments) {
    if (ts.isSpreadElement(arg)) return;
    const fact = oracle.typeFactOf(arg);
    if (fact.kind === expected) continue;
    if (
      fact.kind !== "union" ||
      fact.nullable ||
      fact.undefinable ||
      !fact.parts.length ||
      fact.parts.some((part) => part.kind !== expected)
    )
      return;
  }
  return access;
}
function binding(node: ts.Identifier, checker: ts.TypeChecker) {
  const access = node.parent;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.expression !== node ||
    !Object.hasOwn(INTL_METHOD, access.name.text)
  )
    return;
  const ctor = access.parent;
  if (!ts.isNewExpression(ctor) || ctor.expression !== access) return;
  const decl = ctor.parent;
  if (!ts.isVariableDeclaration(decl) || decl.initializer !== ctor || !ts.isIdentifier(decl.name)) return;
  const list = decl.parent;
  if (
    !ts.isVariableDeclarationList(list) ||
    !(list.flags & ts.NodeFlags.Const) ||
    !ts.isVariableStatement(list.parent) ||
    list.parent.modifiers?.length ||
    !ts.isSourceFile(list.parent.parent)
  )
    return;
  const config = configuration(ctor.arguments ?? []);
  const symbol = checker.getSymbolAtLocation(decl.name);
  if (config !== undefined && symbol)
    return { ctor, config, symbol, id: decl.name, kind: access.name.text as IntlKind };
}
function helper(i: number, kind: IntlKind) {
  const start = INTL_CALL + "_new" + i;
  const use = INTL_CALL + "_use" + i;
  const { send, receive } = MAILBOX_CALLS;
  const construct = `export function ${start}(s){${send}(s);return ${INTL_CALL}(${createAt(i)},0);}`;
  const invoke =
    kind === "Collator"
      ? `(a,b){${send}(a);${INTL_CALL}(${saveLeft},0);${send}(b);return ${INTL_CALL}(${invokeAt(i)},0);}`
      : `(n){const size=${INTL_CALL}(${invokeAt(i)},+n);const t=${TEXT_CALLS.create}(+size);${receive}(t);return t;}`;
  return { start, use, body: `${construct}\nexport function ${use}${invoke}` };
}

/** Prove that every reference to Intl and every use of a receiver is covered.
 * Otherwise leave the entire program to the existing realm implementation. */
export function planIntl({ entryFile: source, checker }: MultiTypedAST) {
  const ids: ts.Identifier[] = [];
  let unsafe = false;
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      ids.push(node);
      if (node.text.startsWith(INTL_CALL) || ["globalThis", "Function", "eval", "Reflect", "Proxy"].includes(node.text))
        unsafe = true;
    }
    if (ts.isTryStatement(node) || ts.isWithStatement(node)) unsafe = true;
    ts.forEachChild(node, visit);
  }
  visit(source);
  const uses = ids.filter((id) => id.text === "Intl");
  if (unsafe || !uses.length) return;
  const oracle = checkerOracleOf(checker);
  const edits = new SourceEdits();
  const kinds: IntlKind[] = [];
  const names: string[] = [];
  const lines = [
    TEXT_CALL_TYPES,
    `function ${INTL_CALL}(op,n){return 0;}`,
    `function ${MAILBOX_CALLS.send}(s){}`,
    `function ${MAILBOX_CALLS.receive}(s){}`,
  ];
  for (const node of uses) {
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol?.declarations?.every((d) => d.getSourceFile().isDeclarationFile)) return;
    const entry = binding(node, checker);
    if (!entry) return;
    const { ctor, config, kind, id } = entry;
    const { start, use, body } = helper(kinds.length, kind);
    let count = 0;
    for (const ref of ids) {
      if (ref === id || ref.text !== id.text) continue;
      if (checker.getSymbolAtLocation(ref) !== entry.symbol || ref.pos < ctor.end) return;
      const access = method(ref, kind, oracle);
      if (!access) return;
      edits.add(access, { kind: "name", text: use });
      count++;
    }
    if (!count) return;
    edits.add(ctor, { kind: "replacement", text: start + "(" + JSON.stringify(config) + ")" });
    names.push(start, use);
    kinds.push(kind);
    lines.push(body);
  }
  return {
    kinds,
    edits,
    join(js: JavaScriptProgram) {
      js.files[js.entry] += `\nimport {${names.join(",")}} from ${JSON.stringify(file)};\n`;
      js.files[file] = lines.join("\n");
    },
  };
}
