// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Gives a function a version for the functions that a call passes, where a loop calls them:
 *
 *     each(list, (x) => { sum += x; })   →   each$caller(list, sum)   whose loop calls literal$called(sum, x)
 *
 * The version gets what the function captures in place of it, so nothing makes a closure, and the call in its loop is one
 * that `inline-small.ts` can copy. A declared function that is passed by its name (`named-functions.ts`) is known as well.
 * `inline-callbacks.ts` does this for a function without a loop, which it copies into its caller.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { type CalledParameter, CalledParameters, callsOneOf } from "../analysis/called-parameters.js";
import { functionContents } from "../analysis/function-contents.js";
import { ofCallee } from "../analysis/known-callers.js";
import {
  literalOf,
  takesArgumentsOf,
  takesGeneralValues,
  throughCarriers,
  valueCall,
} from "../analysis/value-calls.js";
import { readsCallFrame } from "../core/closure-invocation-callables.js";
import { answerForFunction, calledIntrinsic } from "../core/node-questions.js";
import { type AllocSiteId, directUses, type IrInstrClosureNew } from "../core/nodes.js";
import { closureSignatureEquals, irTypeEquals } from "../core/types.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { irCallableBindingKey, irUnitFuncRef } from "../callable-bindings.js";
import type { IrFuncRef, IrFunction, IrInstr, IrInstrCall, IrParam, IrValueId } from "../nodes.js";
import type { OriginOf } from "./closure-uses.js";
import {
  canHaveVersions,
  refTo,
  type Version,
  versionBody,
  versionOf,
  versionProvenance,
  type VersionedFunctions,
} from "./function-versions.js";
import { namedFunctions } from "./named-functions.js";
import { NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

/** How many instructions all versions of a function have: these, or this share of the program if that is more. */
const MAX_COPIED_INSTRUCTIONS = 4800;
const MAX_COPIED_SHARE = 0.01;

/** A function that an argument is, as a version calls it. */
interface Callback {
  readonly fn: IrFunction;
  readonly creation: IrInstrClosureNew;
  readonly target: IrFuncRef;
  /** What a version gets in place of the function and passes on in front of the arguments of each call. */
  readonly params: readonly Pick<IrParam, "type" | "name">[];
  /** The function with its captures as parameters, if it does not get its closure. */
  readonly called?: Version;
}

/** An argument that is a known function. */
interface Passed {
  readonly callback: Callback;
  /** What a version gets in its place. */
  readonly values: readonly IrValueId[];
  /** Whether that is the closure as a general value. */
  readonly isGeneral?: boolean;
}

type Names = ReadonlyMap<IrValueId, Passed>;
type Arguments = ReadonlyMap<number, Passed>;

interface VersionsForCallbacks extends VersionedFunctions {
  /** The closures that may have lost their last use. */
  readonly callbacks: Set<AllocSiteId>;
}

/** `exported` are the globals that the host can store in as well. */
export function callbackVersions(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
  registry: AllocSiteRegistry,
  originOf: OriginOf,
): VersionsForCallbacks {
  const versions = new CallbackVersions(functions, registry);
  const named = namedFunctions(functions, exported, originOf);
  const changed = functions.map((fn) => versions.passingTo(fn, named(fn)));
  const { made, derivedUnits, callbacks } = versions;
  // A version passes functions as well, for which there can be more versions. It keeps the values of its original.
  for (const { body, original } of made) changed.push(versions.passingTo(body, named(original)));
  return { functions: made.length ? changed : functions, derivedUnits, callbacks };
}

class CallbackVersions {
  readonly made: { readonly body: IrFunction; readonly original: IrFunction }[] = [];
  readonly derivedUnits: IrDerivedUnitProvenance[] = [];
  readonly callbacks = new Set<AllocSiteId>();

  readonly #units: ReadonlyMap<IrUnitId, IrFunction>;
  readonly #parameters: CalledParameters;
  /** By the function and what it is called with. */
  readonly #versions = new Map<string, IrDerivedUnitProvenance>();
  readonly #count = new Map<IrFunction, number>();
  readonly #called = new Map<IrFunction, Version | undefined>();
  readonly #defined = new Set<Version>();
  readonly #room: number;

  constructor(
    functions: readonly IrFunction[],
    private readonly registry: AllocSiteRegistry,
  ) {
    this.#units = new Map(functions.map((fn) => [fn.unitId, fn]));
    this.#parameters = new CalledParameters(this.#units, canHaveVersions);
    const instructions = functions.reduce((sum, fn) => sum + functionContents(fn).blockSize, 0);
    this.#room = Math.max(MAX_COPIED_INSTRUCTIONS, instructions * MAX_COPIED_SHARE);
  }

  /** `fn`, which calls versions where it passes a known function. `named` are those that it reads from variables. */
  passingTo(fn: IrFunction, named: ReadonlyMap<IrValueId, IrInstrClosureNew>): IrFunction {
    const names = this.#functionsIn(fn, named);
    const versions = new Map<IrInstr, Arguments>();
    for (const call of names.size ? functionContents(fn).ofKind("call") : []) {
      const callee = ofCallee(this.#units, call);
      const passed = callee && this.#argumentsOf(call, callee, names);
      if (!passed || ![...passed.keys()].some((position) => this.#parameters.of(callee)[position]!.inLoop)) continue;
      if (!this.#versions.has(keyOf(callee, passed)) && !this.#hasRoom(callee, [...passed.keys()])) continue;
      this.#versionFor(callee, passed);
      versions.set(call, passed);
    }
    if (versions.size === 0) return fn;
    const fresh = new NewValues(fn.valueCount);
    const blocks = rewriteBlocks(fn, (instr, out) => {
      const passed = versions.get(instr);
      if (!passed) return void out.push(instr);
      const typed = new Map([...passed].map(([at, argument]) => [at, asClosure(argument, fresh, instr, out)]));
      out.push(this.#ofVersion(instr as IrInstrCall, typed));
    });
    return { ...fn, blocks, valueCount: fresh.valueCount };
  }

  /** What `fn` knows functions by: those of its literals, and the `named` ones. */
  #functionsIn(fn: IrFunction, named: ReadonlyMap<IrValueId, IrInstrClosureNew>): Names {
    const names = new Map<IrValueId, Passed>();
    for (const creation of functionContents(fn).ofKind("closure.new")) {
      const callback = this.#callbackOf(creation);
      const values = callback?.called?.captures.map(({ index }) => creation.captures[index]!);
      if (values) names.set(creation.result!, { callback: callback!, values });
    }
    for (const [value, creation] of named) {
      const callback = this.#callbackOf(creation, true);
      if (callback) names.set(value, { callback, values: callback.called ? [] : [value], isGeneral: !callback.called });
    }
    return throughCarriers(fn, names);
  }

  /** How to call the function of `creation`. One that is known by its name only can lack its captures. */
  #callbackOf(creation: IrInstrClosureNew, isNamed = false): Callback | undefined {
    const fn = literalOf(creation, this.#units);
    if (!fn) return undefined;
    if (!this.#called.has(fn)) this.#called.set(fn, this.#isCallable(fn) ? versionOf(fn, new Map(), true) : undefined);
    const version = this.#called.get(fn);
    if (!version) return undefined;
    if (isNamed && (version.argumentStart === 0 || version.captures.length > 0))
      return { fn, creation, target: irUnitFuncRef(fn), params: [{ type: fn.params[0]!.type, name: "callee" }] };
    if (version.argumentStart === 0) return undefined;
    const hasFields = version.captures.every(({ index, resultType }) =>
      irTypeEquals(creation.captureFieldTypes[index]!, resultType!),
    );
    const target = refTo(fn, versionProvenance(fn.unitId, "called"), "called");
    const params = version.body.params.slice(0, version.captures.length);
    return hasFields ? { fn, creation, target, params, called: version } : undefined;
  }

  /** Whether calls can name `fn` itself. The value of a declaration only calls it, so that one can read the call as well. */
  #isCallable(fn: IrFunction): boolean {
    if (!canHaveVersions(fn) || readsItsCall(fn)) return false;
    const callees = functionContents(fn)
      .ofKind("call")
      .map((call) => ofCallee(this.#units, call));
    return !callees.some((callee) => callee && readsItsCall(callee));
  }

  /** The arguments of `call` that are known functions and that `callee` only calls, by their positions. */
  #argumentsOf({ args }: IrInstrCall, callee: IrFunction, names: Names): Arguments {
    const passed = new Map<number, Passed>();
    args.forEach((value, position) => {
      const argument = names.get(value);
      const parameter = argument && this.#parameters.of(callee)[position];
      if (parameter && this.#accepts(argument.callback, callee, parameter)) passed.set(position, argument);
    });
    return passed;
  }

  /** Whether `callback` takes the calls of `parameter` in `fn`, and where that is handed on to. */
  #accepts(callback: Callback, fn: IrFunction, { names, handedOn }: CalledParameter): boolean {
    return (
      acceptsCalls(callback, fn, names) &&
      handedOn.every((call) => {
        const callee = ofCallee(this.#units, call)!;
        const isAccepted = (value: IrValueId, position: number) =>
          !names.has(value) || this.#accepts(callback, callee, this.#parameters.of(callee)[position]!);
        return call.args.every(isAccepted);
      })
    );
  }

  /** Whether there can be one more version of `fn`, and of what it hands the parameters at `positions` on to. */
  #hasRoom(fn: IrFunction, positions: readonly number[]): boolean {
    if (((this.#count.get(fn) ?? 0) + 1) * functionContents(fn).blockSize > this.#room) return false;
    return positions.every((position) => {
      const { names, handedOn } = this.#parameters.of(fn)[position]!;
      return handedOn.every((call) => {
        const taken = call.args.flatMap((value, at) => (names.has(value) ? [at] : []));
        return this.#hasRoom(ofCallee(this.#units, call)!, taken);
      });
    });
  }

  /** `call`, which has the arguments `passed`, as one of the version for them. */
  #ofVersion(call: IrInstrCall, passed: Arguments): IrInstrCall {
    const callee = ofCallee(this.#units, call)!;
    for (const { callback } of passed.values())
      if (callback.called && callback.creation.alloc !== undefined) this.callbacks.add(callback.creation.alloc);
    const args = call.args.flatMap((value, position) => passed.get(position)?.values ?? [value]);
    return { ...call, target: refTo(callee, this.#versionFor(callee, passed), "caller"), args };
  }

  #versionFor(fn: IrFunction, passed: Arguments): IrDerivedUnitProvenance {
    const key = keyOf(fn, passed);
    const known = this.#versions.get(key);
    if (known) return known;
    const count = this.#count.get(fn) ?? 0;
    this.#count.set(fn, count + 1);
    const version = versionProvenance(fn.unitId, "caller", count);
    this.#versions.set(key, version);
    this.derivedUnits.push(version);
    for (const { callback } of passed.values()) if (callback.called) this.#define(callback.called);
    const body = this.#callingDirectly(versionBody(fn, version, "caller", this.registry), fn, passed);
    this.made.push({ body, original: fn });
    return version;
  }

  #define(version: Version): void {
    if (this.#defined.has(version)) return;
    this.#defined.add(version);
    const called = versionProvenance(version.fn.unitId, "called");
    this.derivedUnits.push(called);
    this.made.push({ body: versionBody(version.body, called, "called", this.registry), original: version.fn });
  }

  /** `copy` of `fn`, which calls the functions `passed` itself. */
  #callingDirectly(copy: IrFunction, fn: IrFunction, passed: Arguments): IrFunction {
    const fresh = new NewValues(copy.valueCount);
    const names = new Map<IrValueId, Passed>();
    const params = copy.params.flatMap((param, position): IrParam[] => {
      const callback = passed.get(position)?.callback;
      if (!callback) return [param];
      const replaced = callback.params.map(({ type, name }): IrParam => ({ type, name, value: fresh.next() }));
      const inside: Passed = { callback, values: replaced.map(({ value }) => value) };
      for (const name of this.#parameters.of(fn)[position]!.names) names.set(name, inside);
      return replaced;
    });
    // What it hands on can stand beside literals of its own.
    const all = new Map([...this.#functionsIn(copy, new Map()), ...names]);
    const blocks = rewriteBlocks(copy, (instr, out) => {
      if (instr.result !== null && names.has(instr.result)) return;
      out.push(directUses(instr).some((value) => names.has(value)) ? this.#known(instr, all) : instr);
    });
    return { ...copy, params, blocks, valueCount: fresh.valueCount };
  }

  /** What `instr` does with functions that are known by `names`: it calls one, asks what it is, or hands it on. */
  #known(instr: IrInstr, names: Names): IrInstr {
    const { result, resultType, site } = instr;
    const answer = answerForFunction(instr);
    if (answer !== undefined) return { kind: "const", value: { kind: "i32", value: answer }, result, resultType, site };
    const call = valueCall(instr);
    const passed = call && names.get(call.callee);
    if (!passed) {
      const handedOn = instr as IrInstrCall;
      return this.#ofVersion(handedOn, this.#argumentsOf(handedOn, ofCallee(this.#units, handedOn)!, names));
    }
    const { creation, target } = passed.callback;
    const args = [...passed.values, ...call.args.slice(0, creation.signature.params.length)];
    return { kind: "call", target, args, result, resultType, site };
  }
}

const keyOf = (fn: IrFunction, passed: Arguments): string =>
  [
    fn.unitId,
    ...[...passed].map(([at, { callback }]) => `${at}:${irCallableBindingKey(callback.target.binding)}`),
  ].join("|");

/** `argument` as a version gets it: the closure itself in place of a general value. */
function asClosure(argument: Passed, fresh: NewValues, { site }: IrInstr, out: IrInstr[]): Passed {
  const { callback, values, isGeneral } = argument;
  if (!isGeneral) return argument;
  const [result, resultType] = [fresh.next(), callback.params[0]!.type];
  out.push({ kind: "coerce.from_externref", value: values[0]!, result, resultType, site });
  return { callback, values: [result] };
}

/** Whether `fn` reads what the dispatcher left for it. */
const readsItsCall = (fn: IrFunction): boolean =>
  functionContents(fn)
    .ofKind("call")
    .some((call) => readsCallFrame(calledIntrinsic(call) ?? ""));

/** Whether `callback` takes the calls of `names` in `fn` as they are. */
function acceptsCalls(callback: Callback, fn: IrFunction, names: CalledParameter["names"]): boolean {
  const { creation } = callback;
  const contents = functionContents(fn);
  const bySignature = contents.ofKind("coerce.to_externref").every(({ result, resultType }) => {
    const isFunction = resultType?.kind === "callable" || resultType?.kind === "closure";
    return !names.has(result!) || !isFunction || closureSignatureEquals(resultType.signature, creation.signature);
  });
  const found = contents.ofKind("call").filter((call) => callsOneOf(names, call));
  const takesFound = (call: IrInstr) => takesGeneralValues(callback.fn) && takesArgumentsOf(valueCall(call)!, creation);
  return bySignature && found.every(takesFound);
}
