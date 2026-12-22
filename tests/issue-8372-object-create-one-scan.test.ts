// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { ts } from "../src/frontend/typescript.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { prepareObjectCreateProof } from "../src/frontend/builtins/prepare-object-create.js";
import { forEachInstrDeep } from "../src/ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { sourcePacket } from "./helpers/typed-program-fixtures.js";

const UNITS = 40;
const unit = (i: number, body = "") =>
  `export function f${i}(n: number){ ${body} const o = Object.create(null); return n + ${i}; }`;
const program = (body = "") => Array.from({ length: UNITS }, (_, i) => unit(i, body)).join("\n");

function analyzed(text: string) {
  const ast = analyzeMultiSource({ "./entry.ts": text }, "./entry.ts");
  const roots = ast.entryFile.statements.filter(ts.isFunctionDeclaration);
  const callOf = (root: ts.Node): ts.CallExpression => {
    let found: ts.CallExpression | undefined;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) found ??= node;
      ts.forEachChild(node, visit);
    };
    visit(root);
    return found!;
  };
  return { ast, roots, calls: roots.map(callOf) };
}

/** `checker`, counting every call of one of its methods. */
function counting(checker: ts.TypeChecker) {
  const count = { queries: 0 };
  const counted = new Proxy(checker, {
    get(target, key) {
      const member = Reflect.get(target, key);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        count.queries++;
        return Reflect.apply(member, target, args);
      };
    },
  });
  return { counted, count };
}

describe("#8372 one Object.create(null) source proof per program", () => {
  it("scans once: a unit's resolver asks the checker nothing until a call is answered", () => {
    const { ast, roots } = analyzed(program());
    const { counted, count } = counting(ast.checker);
    const proof = prepareObjectCreateProof(counted, ast.sourceFiles);
    const scanned = count.queries;
    expect(scanned).toBeGreaterThan(UNITS);
    roots.forEach((root) => proof.resolver(root));
    expect(count.queries).toBe(scanned);
  });

  it("answers each unit for its own roots only", () => {
    const { ast, roots, calls } = analyzed(program());
    const proof = prepareObjectCreateProof(ast.checker, ast.sourceFiles);
    const [first, last] = [proof.resolver(roots[0]!), proof.resolver(roots[UNITS - 1]!)];
    expect(first.preparedObjectCreateCall(calls[0]!)).toBe("null");
    expect(first.preparedObjectCreateCall(calls[UNITS - 1]!)).toBeUndefined();
    expect(last.preparedObjectCreateCall(calls[UNITS - 1]!)).toBe("null");
    expect(last.preparedObjectCreateCall(calls[0]!)).toBeUndefined();
    expect(proof.resolver(roots).preparedObjectCreateCall(calls[7]!)).toBe("null");
  });

  it("revokes every unit, made before or after, once the source is edited", () => {
    const { ast, roots, calls } = analyzed(program());
    const proof = prepareObjectCreateProof(ast.checker, ast.sourceFiles);
    const before = proof.resolver(roots[3]!);
    expect(before.preparedObjectCreateCall(calls[3]!)).toBe("null");
    const edited = (roots[20]!.body!.statements[1] as ts.ReturnStatement).expression as ts.BinaryExpression;
    Object.defineProperty(edited.right, "text", { value: "99" });
    expect(before.preparedObjectCreateCall(calls[3]!)).toBeUndefined();
    expect(proof.resolver(roots[5]!).preparedObjectCreateCall(calls[5]!)).toBeUndefined();
  });

  it("keeps an edited flag revoked when a later unit's resolver is made", () => {
    const { ast, roots, calls } = analyzed(program());
    const proof = prepareObjectCreateProof(ast.checker, ast.sourceFiles);
    const before = proof.resolver(roots[1]!);
    expect(before.preparedObjectCreateCall(calls[1]!)).toBe("null");
    const list = (roots[4]!.body!.statements[0] as ts.VariableStatement).declarationList;
    (list as { flags: ts.NodeFlags }).flags = (list.flags & ~ts.NodeFlags.Const) | ts.NodeFlags.Let;
    expect(before.preparedObjectCreateCall(calls[1]!)).toBeUndefined();
    expect(proof.resolver(roots[2]!).preparedObjectCreateCall(calls[2]!)).toBeUndefined();
    expect(before.preparedObjectCreateCall(calls[1]!)).toBeUndefined();
  });

  it("does not read the checker's flow-type marks of earlier units as an edit", () => {
    const flow = "let s = 0; for (let i = 0; i < n; i++) { s += i; } const t = s > 1 ? s : n;";
    const { ast, roots, calls } = analyzed(program(flow));
    const proof = prepareObjectCreateProof(ast.checker, ast.sourceFiles);
    const flags = (root: ts.Node) => {
      const all: ts.NodeFlags[] = [];
      const visit = (node: ts.Node): void => {
        all.push(node.flags);
        ts.forEachChild(node, visit);
      };
      visit(root);
      return all;
    };
    const original = flags(roots[0]!);
    const query = (node: ts.Node): void => {
      if (ts.isExpression(node)) ast.checker.getTypeAtLocation(node);
      ts.forEachChild(node, query);
    };
    query(roots[0]!);
    expect(flags(roots[0]!)).not.toEqual(original);
    expect(proof.resolver(roots[1]!).preparedObjectCreateCall(calls[1]!)).toBe("null");
  });

  it("keeps the admitted call of every unit of a Prepared program", () => {
    const { source } = sourcePacket({ "./entry.ts": program() });
    const createNull = irIntrinsicFuncRef("js.object.create-null");
    let admitted = 0;
    for (const fn of source.ir.functions)
      for (const block of fn.blocks)
        for (const instr of block.instrs)
          forEachInstrDeep(instr, (row) => {
            if (row.kind === "call" && isDeepStrictEqual(row.target, createNull)) admitted++;
          });
    expect(admitted).toBe(UNITS);
  });
});
