import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { collectDynamicStringLocalWidening } from "../src/ir/dynamic/dynamic-local-widening.js";
import { asBlockId, asValueId, irDynamic, irVal, type IrFunction } from "../src/ir/nodes.js";
import { lowerIrFunctionToWasm, type IrDynamicLowering, type IrLowerResolver } from "../src/ir/lower.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import type { FuncTypeDef, Instr, ValType } from "../src/ir/types.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const identities = createTestIrFunctionIdentityFactory("issue-3795-ir-dynamic-member-set");
const DYN = irDynamic();
const F64 = irVal({ kind: "f64" });

const PRIVATE_NAME_SOURCE = `
export function isPrivateNameConflicted(privateNameMap: any, element: any) {
  var name = element.key.name;
  var curr = privateNameMap[name];

  var next = "true";
  if (element.type === "MethodDefinition" && (element.kind === "get" || element.kind === "set")) {
    next = (element.static ? "s" : "i") + element.kind;
  }

  if (
    curr === "iget" && next === "iset" ||
    curr === "iset" && next === "iget" ||
    curr === "sget" && next === "sset" ||
    curr === "sset" && next === "sget"
  ) {
    privateNameMap[name] = "true";
    return false;
  } else if (!curr) {
    privateNameMap[name] = next;
    return false;
  } else {
    return true;
  }
}
`;

describe("#3795 IR dynamic local widening and strict member set", () => {
  it("proves only Acorn's whole-local dynamic string widening", () => {
    const source = ts.createSourceFile(
      "issue-3795-analysis.ts",
      PRIVATE_NAME_SOURCE,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const fn = source.statements.find(ts.isFunctionDeclaration);
    expect(fn).toBeDefined();
    expect([...collectDynamicStringLocalWidening(fn!, new Set(["privateNameMap", "element"]))]).toEqual(["next"]);
  });
});

describe("#3795 dyn.member_set node and lowering contract", () => {
  it("builds and verifies the canonical void node", () => {
    const builder = new IrFunctionBuilder(identities.next("builder"), [], false);
    const recv = builder.addParam("recv", DYN);
    const key = builder.addParam("key", DYN);
    const value = builder.addParam("value", DYN);
    builder.openBlock();
    builder.emitDynMemberSet(recv, key, value);
    builder.terminate({ kind: "return", values: [] });
    const fn = builder.finish();

    expect(fn.blocks[0]?.instrs[0]).toMatchObject({ kind: "dyn.member_set", recv, key, value });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("rejects concrete operands at construction and verification", () => {
    const builder = new IrFunctionBuilder(identities.next("builder-bad"), [], false);
    const recv = builder.addParam("recv", DYN);
    const key = builder.addParam("key", DYN);
    const concrete = builder.addParam("value", F64);
    builder.openBlock();
    expect(() => builder.emitDynMemberSet(recv, key, concrete)).toThrow(/value operand .* is not dynamic/);

    builder.terminate({ kind: "return", values: [] });
    const fn = builder.finish();
    const bad: IrFunction = {
      ...fn,
      blocks: [
        {
          ...fn.blocks[0]!,
          instrs: [{ kind: "dyn.member_set", recv, key, value: concrete } as never],
        },
      ],
    };
    expect(verifyIrFunction(bad).some((error) => /dyn\.member_set value must be a dynamic/.test(error.message))).toBe(
      true,
    );
  });

  it("lowers receiver, key, and value once in left-to-right order", () => {
    const recv = asValueId(0);
    const key = asValueId(1);
    const value = asValueId(2);
    const fn: IrFunction = {
      ...identities.next("lower"),
      params: [
        { value: recv, type: DYN, name: "recv" },
        { value: key, type: DYN, name: "key" },
        { value, type: DYN, name: "value" },
      ],
      resultTypes: [],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [{ kind: "dyn.member_set", recv, key, value, result: null, resultType: null }],
          terminator: { kind: "return", values: [] },
        },
      ],
      exported: false,
      valueCount: 3,
    };
    const carrier: ValType = { kind: "externref" };
    const dynamic: IrDynamicLowering = {
      strategy: "host",
      carrier,
      emitBox: () => [],
      emitUnbox: () => [],
      emitAdd: () => [],
      emitEq: () => [],
      emitToNumber: () => [],
      emitMemberGet: () => [],
      emitElementGet: () => [],
      emitMemberSet: () => [{ op: "call", funcIdx: 0xbeef } as Instr],
    };
    const resolver: IrLowerResolver = {
      resolveFunc: () => 0,
      resolveGlobal: () => 0,
      resolveType: () => 0,
      internFuncType: (_type: FuncTypeDef) => 0,
      resolveDynamic: () => carrier,
      resolveDynamicLowering: () => dynamic,
    };

    const { func } = lowerIrFunctionToWasm(fn, resolver);
    const flattened: Instr[] = [];
    walkInstructions(func.body, (instruction) => flattened.push(instruction));
    const call = flattened.findIndex(
      (instruction) => instruction.op === "call" && (instruction as { funcIdx: number }).funcIdx === 0xbeef,
    );
    const operands = flattened
      .slice(0, call)
      .filter((instruction) => instruction.op === "local.get")
      .map((instruction) => (instruction as { index: number }).index);
    expect(operands.slice(-3)).toEqual([0, 1, 2]);
  });
});

describe("#3795 IR dynamic local widening and strict member set", () => {
  itAnswersAsNode([
    [
      "nullish direct",
      `function directNullValue(): any {
  var holder: any = { value: null };
  return holder.value;
}

function directUndefinedValue(): any {
  var holder: any = {};
  return holder.missing;
}

function directGet(recv: any): number {
  try {
    var value = recv["x"]++;
    return value ? 0 : 0;
  } catch {
    return 1;
  }
}

function directSet(recv: any): number {
  try {
    var value = recv["x"] += "true";
    return value ? 0 : 0;
  } catch {
    return 1;
  }
}

export function directGetNull(): number {
  return directGet(directNullValue());
}

export function directGetUndefined(): number {
  return directGet(directUndefinedValue());
}

export function directSetNull(): number {
  return directSet(directNullValue());
}

export function directSetUndefined(): number {
  return directSet(directUndefinedValue());
}`,
      { directGetNull: [], directGetUndefined: [], directSetNull: [], directSetUndefined: [] },
    ],
    [
      "rejects annotated/wider writes before claim in overlay and IR-first",
      `function assignmentValue(map: any, key: any): any {
  var next = "true";
  next = key.kind + "x";
  return map[key] = next;
}

function widerValue(map: any, key: any, other: any): boolean {
  var next = "true";
  next = key.kind + "x";
  next = other;
  map[key] = next;
  return false;
}

function annotatedValue(map: any, key: any): boolean {
  var next: string = "true";
  next = key.kind + "x";
  map[key] = next;
  return false;
}

export function run(): number {
  return assignmentValue({}, "x") === "undefinedx" &&
    !widerValue({}, "x", "y") &&
    !annotatedValue({}, "x") ? 1 : 0;
}`,
      { run: [] },
    ],
  ]);
});
