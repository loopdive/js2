// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Rules about constants, operators and branches that no row can say. The lowering would write Wasm that is not valid. */
import type { IrInstrOf } from "../core/instruction-fields.js";
import type { IrValueId } from "../core/nodes.js";
import { NUMBER_OPERATORS } from "../core/number-operators.js";
import { asVal, irTypeEquals, type IrType } from "../core/types.js";
import { describeKind, valKindOf } from "./value-kinds.js";

type TypeOf = ReadonlyMap<IrValueId, IrType>;

const CONSTANTS_WITH_A_TYPE: ReadonlySet<string> = new Set(["i32", "i64", "f32", "f64"]);

export function constantProblems({ value, resultType }: IrInstrOf<"const">): string[] {
  const wanted = value.kind === "bool" ? "i32" : CONSTANTS_WITH_A_TYPE.has(value.kind) ? value.kind : null;
  const given = resultType && asVal(resultType)?.kind;
  if (!wanted || !given || given === wanted) return [];
  return [`const ${value.kind} resultType must be ${wanted}, got ${given}`];
}

export function operatorProblems(instr: IrInstrOf<"binary" | "unary">, typeOf: TypeOf): string[] {
  const { operand: wanted, result } = NUMBER_OPERATORS[instr.op];
  const problems: string[] = [];
  const check = (name: string, value: IrValueId): void => {
    const given = valKindOf(typeOf, value);
    // (#2949) A dynamic value has no Wasm type to compare, but no operator takes it.
    if (typeOf.get(value)?.kind === "dynamic")
      problems.push(`${instr.op} ${name} is dynamic — scalar ops require an explicit unbox (#2949) (value ${value})`);
    else if (wanted && given && given !== wanted)
      problems.push(`${instr.op} ${name} must be ${wanted}, got ${given} (value ${value})`);
  };
  if (instr.kind === "unary") check("operand", instr.rand);
  else {
    check("lhs", instr.lhs);
    check("rhs", instr.rhs);
  }
  const made = instr.resultType && asVal(instr.resultType)?.kind;
  if (result && made && made !== result) problems.push(`${instr.op} resultType must be ${result}, got ${made}`);
  return problems;
}

/** Both values that the result may be have its type. */
export function choiceProblems(instr: IrInstrOf<"if" | "select">, typeOf: TypeOf): string[] {
  const { kind, resultType } = instr;
  const choices: readonly (readonly [string, IrValueId])[] =
    kind === "if"
      ? [
          ["thenValue", instr.thenValue],
          ["elseValue", instr.elseValue],
        ]
      : [
          ["whenTrue", instr.whenTrue],
          ["whenFalse", instr.whenFalse],
        ];
  const isExact = [resultType, ...choices.map(([, value]) => typeOf.get(value))].some(
    (type) => type?.kind === "support-ref",
  );
  if (isExact)
    return choices.flatMap(([name, value]) => {
      const actual = typeOf.get(value);
      const isSame = actual && resultType && irTypeEquals(actual, resultType);
      return isSame ? [] : [`${kind} ${name} support-ref identity/nullability mismatch`];
    });
  const wanted = resultType && asVal(resultType)?.kind;
  if (!wanted) return [];
  return choices.flatMap(([name, value]) => {
    const given = valKindOf(typeOf, value);
    if (!given || given === wanted) return [];
    return [`${kind} ${name} must be ${wanted} (the resultType), got ${given} (value ${value})`];
  });
}

export function switchProblems({ disc, tests, bodies }: IrInstrOf<"switch">, typeOf: TypeOf): string[] {
  const problems: string[] = [];
  const type = typeOf.get(disc);
  const given = type && describeKind(type);
  if (given && given !== "i32" && given !== "f64") problems.push(`switch disc must be i32/f64, got ${given}`);
  if (tests.length !== bodies.length)
    problems.push(`switch tests (${tests.length}) and bodies (${bodies.length}) must be parallel`);
  if (tests.filter((test) => test === null).length > 1) problems.push("switch has more than one default clause");
  return problems;
}
