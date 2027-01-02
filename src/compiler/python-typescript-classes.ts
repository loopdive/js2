// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9520) A class of TypeScript as a class of Python, with a method for each thing that Python can do with an object. */
import { getterOf, setterOf } from "../../packages/frontend-python/src/member-names.js";
import type {
  ClassDefinition,
  Foreign,
  FunctionDefinition,
  Parameter,
} from "../../packages/frontend-python/src/syntax.js";
import { ts } from "../ts-api.js";
import {
  constant,
  type Described,
  has,
  isPublic,
  named,
  nothing,
  READONLY,
  type Signatures,
} from "./python-typescript-signatures.js";

/** `local`: its name in Python. */
export function classDefinition(
  found: ts.ClassDeclaration,
  local: string,
  signatures: Signatures,
): Described<ClassDefinition> {
  if (found.typeParameters) return "its types have parameters";
  const methods = new ForeignMethods(found, local, signatures).all();
  return { kind: "class", name: local, isForeign: true, fields: [], methods, ...signatures.at };
}

class ForeignMethods {
  private readonly methods = new Map<string, FunctionDefinition>();
  private readonly self: Parameter;

  constructor(
    private readonly found: ts.ClassDeclaration,
    private readonly local: string,
    private readonly signatures: Signatures,
  ) {
    const { at } = signatures;
    this.self = { name: "self", annotation: named(local, at), standard: undefined, ...at };
  }

  all(): readonly FunctionDefinition[] {
    const { signatures, self } = this;
    // `is`, a word of Python's own, cannot be one of the class's methods.
    const same: Foreign = { use: ([left, right]) => `${left} === ${right}`, result: "" };
    this.add(signatures.foreign("is", [self, { ...self, name: "other" }], named("bool", signatures.at), same));
    this.addConstructor();
    for (const member of this.found.members)
      if (member.name && ts.isIdentifier(member.name) && isPublic(member) && !member.name.text.startsWith("__"))
        this.addMember(member, member.name.text);
    return [...this.methods.values()];
  }

  /** A member of a type that Python lacks stays unknown there. */
  private add(method: Described<FunctionDefinition>): void {
    if (typeof method !== "string" && !this.methods.has(method.name)) this.methods.set(method.name, method);
  }

  private addConstructor(): void {
    const { found, local, signatures, self } = this;
    const own = found.members.filter(ts.isConstructorDeclaration).at(-1);
    for (const parameter of own?.parameters ?? [])
      if (ts.isParameterPropertyDeclaration(parameter, own!) && isPublic(parameter) && !parameter.questionToken)
        this.addField((parameter.name as ts.Identifier).text, parameter, !has(parameter, READONLY));
    if (has(found, ts.SyntaxKind.AbstractKeyword) || (own && !isPublic(own))) return;
    const make: Foreign = { use: (args) => `new $_${local}(${args.join(", ")})`, result: `a new ${local}` };
    const returns = nothing(signatures.at);
    const isDerived = found.heritageClauses?.some(({ token }) => token === ts.SyntaxKind.ExtendsKeyword);
    if (own) this.add(signatures.function(own, "__init__", [self], make, returns));
    else if (!isDerived) this.add(signatures.foreign("__init__", [self], returns, make));
  }

  private addMember(member: ts.ClassElement, name: string): void {
    const { found, local } = this;
    if (ts.isPropertyDeclaration(member) && !member.questionToken) this.addField(name, member, !has(member, READONLY));
    else if (ts.isGetAccessorDeclaration(member)) {
      const isSetter = (each: ts.ClassElement) =>
        ts.isSetAccessorDeclaration(each) && isPublic(each) && each.name.getText() === name;
      this.addField(name, { type: member.type }, found.members.some(isSetter));
    } else if (ts.isMethodDeclaration(member) && !member.questionToken) {
      const call: Foreign = {
        use: ([object, ...args]) => `${object}.${name}(${args.join(", ")})`,
        result: `what ${local}.${name}() returns`,
      };
      const method = name === "toString" && !member.parameters.length ? "__str__" : name;
      this.add(this.signatures.function(member, method, [this.self], call));
    }
  }

  private addField(
    name: string,
    { type, initializer }: Pick<ts.PropertyDeclaration, "type" | "initializer">,
    canChange: boolean,
  ): void {
    const { signatures, self, local } = this;
    const { at } = signatures;
    const annotation = signatures.declaredType(type, initializer && constant(initializer, at));
    if (!annotation || typeof annotation === "string") return;
    const result = `${local}.${name}`;
    const read: Foreign = { use: ([object]) => `${object}.${name}`, result };
    const write: Foreign = { use: ([object, value]) => `${object}.${name} = ${value}`, result };
    this.add(signatures.foreign(getterOf(name), [self], annotation, read));
    if (canChange)
      this.add(signatures.foreign(setterOf(name), [self, { ...self, name, annotation }], nothing(at), write));
  }
}
