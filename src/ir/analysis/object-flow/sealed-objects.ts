// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) The sealed layouts of a program, from the flow of its values: the constructors whose objects are used only in
// ways that a fixed layout allows, the types of their fields, and every place that such an object reaches.
import type { IrSourceId, IrUnitId } from "../../../shared/contracts/ir-identity.js";
import { ts } from "../../../ts-api.js";
import type { IrPlanningIdentityContext } from "../../planning-identity.js";
import {
  NO_SEALED_LAYOUTS,
  type SealedAccess,
  type SealedConstruction,
  type SealedConstructorId,
  type SealedLayout,
  type SealedLayouts,
  type SealedLayoutVerdict,
  type SealedSignature,
  type SealedSite,
  sealedSite,
  type SealedSource,
  type SealedValueKind,
  type SealedValueType,
} from "../../program/sealed-layouts.js";
import { type Access, spelledKey } from "./keys.js";
import { chainAbove, hasOnePrototype, prototypesOf, whyOpen } from "./instance-layouts.js";
import { isPrimitive, join, type Known, NONE, objectsOf, type Type, UNDEFINED } from "./known.js";
import { knownTypes, type KnownTypes } from "./known-types.js";
import type { AbstractObject } from "./objects.js";
import { type FunctionNode, hasModifier } from "./source-index.js";

type Identity = Pick<
  IrPlanningIdentityContext,
  "sourceIdBySourceFile" | "unitIdByDeclaration" | "classIdByDeclaration"
>;

const DYNAMIC: SealedValueType = { kind: "dynamic" };

const isNullish = (type: Type) => type === "null" || type === "undefined";

/** Proves the layouts of a program. Takes about as long as checking its types, so nothing calls it without need. */
export function sealedLayoutsOf(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  identity: Identity,
): SealedLayouts {
  // Scripts of one program share their names, which the flow of one file does not see.
  if (sources.length > 1 && !sources.every(ts.isExternalModule)) return NO_SEALED_LAYOUTS;
  const files = sources.map((source) => new SealedFile(source, checker, identity, sources.length === 1));
  return {
    constructors: new Map(files.flatMap(({ constructors }) => [...constructors])),
    sources: new Map(files.map(({ id, places }) => [id, places])),
    signatures: new Map(files.flatMap(({ signatures }) => [...signatures])),
  };
}

class SealedFile {
  readonly id: IrSourceId;
  readonly constructors = new Map<SealedConstructorId, SealedLayoutVerdict>();
  readonly places: SealedSource;
  readonly signatures = new Map<IrUnitId, SealedSignature>();
  readonly #types: KnownTypes;
  readonly #sealed = new Map<AbstractObject, SealedConstructorId>();
  readonly #layouts = new Map<SealedConstructorId, SealedLayout>();

  constructor(
    source: ts.SourceFile,
    checker: ts.TypeChecker,
    private readonly identity: Identity,
    isWholeProgram: boolean,
  ) {
    this.id = identity.sourceIdBySourceFile.get(source)!;
    this.#types = knownTypes(source, checker, { isWholeProgram });
    this.#decide(source);
    for (const [instance, id] of this.#sealed) this.#layouts.set(id, this.#layoutOf(instance));
    for (const [id, layout] of this.#layouts) this.constructors.set(id, layout);
    this.places = this.#placesIn(source);
    if (!this.#types.isDynamic) for (const fn of this.#types.functions) this.#sign(fn);
  }

  /** A field can hold an object of any sealed constructor, so all of them are decided before the first type. */
  #decide(source: ts.SourceFile): void {
    const { flow, isDynamic } = this.#types;
    const prototypes = prototypesOf(flow);
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (!ts.isClassLike(node) && !ts.isFunctionLike(node)) return;
      if (flow.allMadeAt(node, "instance").length === 0) return;
      const id = this.identity.unitIdByDeclaration.get(node) ?? this.#classId(node);
      if (id === undefined) return;
      const open = isDynamic
        ? ({ kind: "open", reason: "dynamic code" } as const)
        : ts.isClassLike(node)
          ? ({ kind: "open", reason: "ES2015 class" } as const)
          : whyOpen(flow, node, prototypes);
      if (open) this.constructors.set(id, open);
      else this.#sealed.set(flow.allMadeAt(node, "instance")[0]!, id);
    };
    visit(source);
  }

  #classId = (node: ts.Node): SealedConstructorId | undefined =>
    this.identity.classIdByDeclaration.get(node as ts.ClassDeclaration);

  #layoutOf(instance: AbstractObject): SealedLayout {
    const fields = [...instance.own()].map(([key, value]) => {
      const isInitialized = instance.isAlways(key);
      return { key, type: this.#typeOf(isInitialized ? value : join(value, UNDEFINED)), isInitialized };
    });
    const keys = new Set<string>();
    for (const above of chainAbove(instance))
      if (!above.isBuiltIn) for (const key of above.own().keys()) if (!instance.own().has(key)) keys.add(key);
    return {
      kind: "sealed",
      fields: [...fields.filter((field) => field.isInitialized), ...fields.filter((field) => !field.isInitialized)],
      methods: [...keys].map((key) => ({ key })),
      hasOnePrototype: hasOnePrototype(this.#types.flow, instance),
    };
  }

  #typeOf({ types, open }: Known): SealedValueType {
    if (open) return DYNAMIC;
    const nullish = [...types].filter(isNullish);
    const kind = this.#kindOf({ types: new Set([...types].filter((type) => !isNullish(type))) });
    if (!kind || nullish.length > 1) return DYNAMIC;
    const [absent] = nullish;
    return absent ? { ...kind, absent } : kind;
  }

  #kindOf(value: Known): SealedValueKind | undefined {
    const objects = objectsOf(value);
    if (objects.length > 0) {
      const constructors = this.#receivers(objects);
      return objects.length === value.types.size && constructors.length === objects.length
        ? { kind: "object", constructors }
        : undefined;
    }
    const [type, other] = [...value.types].sort();
    if (other !== undefined)
      return type === "int32" && other === "number" && value.types.size === 2 ? { kind: "f64" } : undefined;
    if (type === "int32") return { kind: "i32" };
    if (type === "number") return { kind: "f64" };
    return type === "boolean" || type === "string" ? { kind: type } : undefined;
  }

  #receivers = (objects: readonly AbstractObject[]): SealedConstructorId[] =>
    objects.flatMap((object) => this.#sealed.get(object) ?? []).sort();

  // ── Places ──────────────────────────────────────────────────────────────────────────────────────────────────────

  #placesIn(source: ts.SourceFile): SealedSource {
    const accesses = new Map<SealedSite, SealedAccess>();
    const constructions = new Map<SealedSite, SealedConstruction>();
    const visit = (node: ts.Node): void => {
      const site = (): SealedSite => sealedSite(node.getStart(source), node.end);
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const access = this.#accessAt(node);
        if (access) accesses.set(site(), access);
      } else if (ts.isNewExpression(node)) {
        const made = this.#constructedAt(node);
        if (made) constructions.set(site(), { constructor: made });
      }
      ts.forEachChild(node, visit);
    };
    if (this.#sealed.size > 0) visit(source);
    return { accesses, constructions };
  }

  #accessAt(node: Access): SealedAccess | undefined {
    const value = this.#types.exact(node.expression);
    const receivers = this.#receivers(objectsOf(value));
    const key = spelledKey(node);
    if (receivers.length === 0 || key === undefined) return undefined;
    const layouts = receivers.map((id) => this.#layouts.get(id)!);
    const isField = layouts.every(({ fields }) => fields.some((field) => field.key === key));
    const isMethod = layouts.every(({ methods }) => methods.some((method) => method.key === key));
    const nullish = Number(value.types.has("null")) + Number(value.types.has("undefined"));
    return {
      key,
      receivers,
      hasOtherReceivers: value.open !== undefined || value.types.size - nullish > receivers.length,
      mayBeNullish: value.open !== undefined || nullish > 0,
      target: isField ? "field" : isMethod ? "method" : "other",
    };
  }

  #constructedAt(node: ts.NewExpression): SealedConstructorId | undefined {
    const [callee, made] = [this.#types.exact(node.expression), this.#types.exact(node)];
    const [instance] = objectsOf(made);
    const isOne = [callee, made].every(({ types, open }) => types.size === 1 && !open);
    const isDirect = instance && this.#types.flow.madeWith(instance, "function") === objectsOf(callee)[0];
    return isOne && isDirect ? this.#sealed.get(instance) : undefined;
  }

  // ── Functions ───────────────────────────────────────────────────────────────────────────────────────────────────

  #sign(fn: FunctionNode): void {
    const { flow } = this.#types;
    const id = this.identity.unitIdByDeclaration.get(fn);
    const reached = flow.functions.reached(fn);
    const isSpecial =
      fn.asteriskToken ||
      hasModifier(fn, ts.ModifierFlags.Async) ||
      fn.parameters.some((parameter) => parameter.dotDotDotToken);
    const isOutside = flow.allMadeAt(fn, "function").some((object) => object.isHandedOut);
    if (id === undefined || reached.length === 0 || isSpecial || isOutside) return;
    const typeOf = (values: readonly Known[]): SealedValueType => this.#typeOf(join(NONE, ...values));
    this.signatures.set(id, {
      self: ts.isArrowFunction(fn) ? undefined : typeOf(reached.map(({ self }) => self)),
      parameters: fn.parameters.map((_, index) => typeOf(reached.map(({ parameters }) => parameters[index]!))),
      result: typeOf(reached.map(({ result }) => result)),
    });
  }
}
