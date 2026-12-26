// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What a value of unknown type likely is, for a compile that tests the guess before it relies on it: by what the
// code inside passes, and by what the code does with the value.
import type ts from "typescript";
import { isBinding, isFunction } from "../object-flow/source-index.js";
import { GivenKinds } from "./given-kinds.js";
import { isTypedArray, kindsOf, propertiesOf, withSame } from "./guessed-kinds.js";
import { type UsedProgram, UseGraph } from "./use-graph.js";
import type { Kind, ValueUses } from "./value-uses.js";

export interface Guess {
  readonly kind: Kind;
  /** `callers`: code inside passes such values. `use`: only what the code does with the value tells of the kind. */
  readonly origin: "callers" | "use";
  /** Of an object: the properties that the code reads. */
  readonly fields?: readonly string[];
  /** Of an array whose elements are all used as numbers. */
  readonly holdsNumbers?: boolean;
}

/** More kinds than this tell nothing where the use is silent. */
const MAX_GIVEN = 2;

export class ValueGuesses {
  #graph?: UseGraph;
  readonly #given: GivenKinds;

  /** Reads nothing yet: a program without a question costs nothing. */
  constructor(private readonly program: UsedProgram) {
    this.#given = new GivenKinds(program);
  }

  /** For each parameter; undefined where its type is known, or nothing tells of it. */
  ofParameters({ parameters }: ts.SignatureDeclaration): readonly (readonly Guess[] | undefined)[] {
    return parameters.map((parameter) => (parameter.dotDotDotToken ? undefined : this.of(parameter)));
  }

  /** The likely kinds of what a variable, a parameter or an expression holds, or of what a function returns. */
  of(node: ts.Node): readonly Guess[] | undefined {
    const { known } = this.program;
    const isDeclared = isBinding(node) || isFunction(node);
    if (!(isDeclared ? known.declared(node) : known.expression(node as ts.Expression)).open) return undefined;
    this.#graph ??= new UseGraph(this.program);
    const all = withSame([this.#graph.ofNode(node)]);
    const given = this.#givenTo(node);
    const kinds = likeliest(kindsOf(all, propertiesOf(all).size > 0), given);
    if (kinds.length === 0) return undefined;
    return kinds.map((kind) => ({ kind, origin: given.has(kind) ? "callers" : "use", ...detailsOf(kind, all) }));
  }

  #givenTo(node: ts.Node): ReadonlySet<Kind> {
    if (isFunction(node)) return NOTHING;
    if (!isBinding(node)) return this.#given.of(node as ts.Expression);
    if (node.parent && isFunction(node.parent)) return this.#given.ofParameter(node as ts.ParameterDeclaration);
    return node.initializer ? this.#given.of(node.initializer) : NOTHING;
  }
}

const NOTHING: ReadonlySet<Kind> = new Set();

/** The use decides, and what is given tells typed arrays from lists, which are used alike. */
function likeliest(byUse: ReadonlySet<Kind>, given: ReadonlySet<Kind>): readonly Kind[] {
  if (byUse.size === 0) return given.size <= MAX_GIVEN ? [...given] : [];
  const typedArrays = [...given].filter(isTypedArray);
  const isList = (kind: Kind): boolean => kind === "array" || isTypedArray(kind);
  if (typedArrays.length === 0 || given.has("array") || ![...byUse].some(isList)) return [...byUse];
  return [...[...byUse].filter((kind) => !isList(kind)), ...typedArrays];
}

function detailsOf(kind: Kind, all: ReadonlySet<ValueUses>): Pick<Guess, "fields" | "holdsNumbers"> {
  if (kind === "object") return { fields: [...propertiesOf(all).keys()] };
  if (kind !== "array") return {};
  const elements = withSame([...all].flatMap((each) => each.elements ?? []));
  const kinds = kindsOf(elements, propertiesOf(elements).size > 0);
  return { holdsNumbers: kinds.size === 1 && kinds.has("number") };
}
