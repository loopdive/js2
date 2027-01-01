// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The body of the realm's built-in caller (`src/ir/realm/realm-builtin-caller.ts`): the dispatcher's built-in arm
 * calls it with a built-in, the call's `this` (any value) and the call's argument vector. The body is one identity
 * ladder: (#7560) Function.prototype's `call`, `apply` and `bind` and a bound function where the source spells them
 * ({@link functionMethodRungs}), then every built-in a value of the program may be ({@link valueRungs}); any other
 * built-in is the run-time abort, as it was before the caller existed. None of them has a [[Construct]]
 * ({@link heldNonConstructors}). (#8602) A proxy reaches the caller too, for its [[Call]].
 *
 * (#8455) The ladder answers a value's built-in by a call of that built-in's shared function
 * ({@link dynamicBuiltinFunction}, the algorithm a method call writes at its site). One body holding every algorithm
 * grew with the built-ins a program holds until an engine took seconds and gigabytes to compile it. In place stay
 * the function methods, which pass the argument vector on, and String's statics ({@link stringStaticTests}), loops over
 * the whole vector that are no rungs of the held built-ins.
 */
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import { collectUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { builtinMethodChain, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { functionMethodRungs, type CallerCall, type FunctionMethodBuilders } from "./dynamic-function-methods.js";
import { heldAsValue, heldBuiltinRungs, type BuiltinRung } from "./dynamic-prototype-methods.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { argumentOf, builtinFunctionHelper } from "./dynamic-realm-calls.js";
import { proxyCall } from "./dynamic-proxy-invocation.js";
import { heldStringStaticIds, stringStaticTests } from "./dynamic-string-statics.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { wrapsFunction } from "./prototype-chain-links.js";

/** The most arguments a built-in of `program` reads: `Object.defineProperty`'s three, `Atomics.wait`'s and `Reflect.set`'s four. */
const builtinArguments = (program: LegalizationProgram): number =>
  holdsFamily(program, "atomics") || holdsFamily(program, "reflect") ? 4 : 3;

/** The rungs of the built-ins a value of `program` may be. */
const valueRungs = (program: LegalizationProgram, rungs = heldBuiltinRungs(program)): BuiltinRung[] =>
  rungs.filter((rung) => heldAsValue(program, rung));

export interface SourceBuiltinCalls {
  readonly rungs: readonly BuiltinRung[];
  readonly nonConstructors: readonly string[];
}

/**
 * (#9967) The source survey has finished before any body is legalized. Its realm families, names and catch policy
 * determine these lists. Keep them for those bodies alone, in the same order. Each call still runs the tests with
 * its own builder, operands and refusal site. In particular no emitted instructions or helper demand are shared.
 */
export function sourceBuiltinCalls(realm: () => LegalizationProgram): () => SourceBuiltinCalls {
  let calls: SourceBuiltinCalls | undefined;
  return () => {
    if (calls) return calls;
    const program = realm();
    const rungs = heldBuiltinRungs(program);
    return (calls = { rungs, nonConstructors: nonConstructors(program, rungs) });
  };
}

/**
 * The built-in functions a value of `program` may be that the caller answers: Function.prototype's methods the source
 * reads as values, and {@link valueRungs}' but (#8142) the constructors among them. `new` of one is IsConstructor's
 * TypeError (`dynamicConstruct`), never the caller's [[Call]].
 */
export const heldNonConstructors = (program: LegalizationProgram): readonly string[] =>
  program.sourceBuiltins?.().nonConstructors ?? nonConstructors(program, heldBuiltinRungs(program));

const nonConstructors = (program: LegalizationProgram, rungs: readonly BuiltinRung[]): readonly string[] => [
  ...[
    ...functionMethodRungs(program).filter((rung) => heldAsValue(program, rung)),
    ...valueRungs(program, rungs).filter((rung) => rung.constructible !== true),
  ].flatMap((rung) => rung.ids),
  ...heldStringStaticIds(program),
];

/** The call a caller's operands describe, and the reads that define its arguments. */
function callerCall(b: FunctionMethodBuilders, instr: Call): { readonly call: CallerCall; readonly reads: IrInstr[] } {
  const [callee, receiver, vector] = instr.args as [IrValueId, IrValueId, IrValueId];
  const reads = Array.from({ length: builtinArguments(b.program) }, (_, index) => argumentOf(b, vector, index));
  const args = reads.map((read) => read.value);
  const call: CallerCall = {
    instr,
    callee,
    receiver,
    args,
    radix: { value: args[0]! },
    detached: true,
    argumentVector: vector,
  };
  return { call, reads: reads.flatMap((read) => read.instrs) };
}

/** The key of a rung's shared function, the same in every program that holds the rung. */
const rungKey = (rung: BuiltinRung): string => rung.key ?? rung.ids[0]!;

/** (#9695) `steps`, reads and tests, without those whose results `body` does not need. */
function stepsFor(steps: readonly IrInstr[], body: readonly IrInstr[]): IrInstr[] {
  const used = new Set(body.flatMap((step) => collectUses(step, { deep: true })));
  const kept: IrInstr[] = [];
  for (const step of [...steps].reverse()) {
    if (step.result !== null && !used.has(step.result)) continue;
    for (const value of collectUses(step, { deep: true })) used.add(value);
    kept.push(step);
  }
  return kept.reverse();
}

/** (#8455) The legalized body of the shared function of a built-in: its algorithm, for a callee the ladder tested. */
export function dynamicBuiltinFunction(b: FunctionMethodBuilders, instr: Call, key: string): IrInstr[] {
  const { call, reads } = callerCall(b, instr);
  const { instrs, answer } = valueRungs(b.program)
    .find((rung) => rungKey(rung) === key)!
    .test(b, call);
  const algorithm = answer(instr.result!);
  return [...stepsFor([...reads, ...instrs], algorithm), ...algorithm];
}

/** Named constructors held as values are evidence for calls without a receiver. Implicit constructors
 * such as %Iterator% alone are not. Keep catalog order within each group and the source survey untouched. */
function dispatchRungs(program: LegalizationProgram): BuiltinRung[] {
  const values = valueRungs(program);
  if (!values.some((rung) => rung.constructible && rung.name !== undefined)) return values;
  const order = (rung: BuiltinRung): number => (rung.constructible ? 0 : rung.thisless ? 1 : 2);
  return values.sort((left, right) => order(left) - order(right));
}

/** The legalized body `__ir_realm_builtin_call(callee, this, args)`, into the call's result. */
export function dynamicBuiltinCall(b: FunctionMethodBuilders, instr: Call): IrInstr[] {
  const { call, reads } = callerCall(b, instr);
  const methods = functionMethodRungs(b.program);
  const shared =
    (rung: BuiltinRung): Arm =>
    (result) => [
      { ...instr, target: irRuntimeFuncRef(builtinFunctionHelper(rungKey(rung))), result, resultType: CARRIER },
    ];
  const fixed = (r: IrValueId): IrInstr[] => [
    // Only a function method's answer reads them here: a value rung's test reads the callee alone.
    ...(methods.length === 0 ? [] : reads),
    ...builtinMethodChain(
      b,
      [
        ...methods.map((rung) => () => rung.test(b, call)),
        ...dispatchRungs(b.program).map((rung) => () => ({ ...rung.test(b, call), answer: shared(rung) })),
      ],
      (answer) => b.abort(instr, "call through a value of a built-in the realm cannot call", answer),
      CARRIER,
    )(r),
  ];
  // The callees that read the whole vector: (#8602) a proxy, whose [[Call]] this is, and String's statics.
  const variadic = [...(b.admitted.includes("proxy") ? [() => proxyTest(b, call)] : []), ...stringStaticTests(b, call)];
  return builtinMethodChain(b, variadic, fixed, CARRIER)(instr.result!);
}

/**
 * Whether the callee is a proxy, answering its [[Call]], or a value of the proxy kind that is no function, whose answer is
 * the TypeError. (#9756) A built-in that inherits from a proxy is of that kind too: the ladder answers it.
 */
function proxyTest(b: FunctionMethodBuilders, call: CallerCall): BuiltinMethodTest {
  const { instr, callee, receiver, argumentVector } = call;
  const cond = b.fresh();
  const notCallable: Arm = (r) => {
    const callable = b.callable(instr, callee);
    return [...callable.instrs, { kind: "unary", op: "i32.eqz", rand: callable.cond, result: r, resultType: BOOLEAN }];
  };
  const instrs = wrapsFunction(b, callee, cond, notCallable);
  return { instrs, cond, answer: proxyCall(b, instr, callee, receiver, argumentVector) };
}
