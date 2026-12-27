// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10009) What the library's declaration files say of a built-in's member or call. */
import { ts } from "../ts-api.js";
import type { BoundNames } from "./binder-names.js";
import { symbolOf } from "./symbols.js";

export interface LibraryMembers {
  /** The member `key` of the interface `type`, as `push` of `Array`. */
  readonly member: (type: string, key: string) => ts.Symbol | undefined;
  /** The interface that a library variable is declared with, as `Math` of `Math`. */
  readonly interfaceOf: (declaration: ts.Declaration) => string | undefined;
  /** The overload that stands for a call of what `declaration` declares. */
  readonly called: (declaration: ts.Declaration) => ts.SignatureDeclaration | undefined;
}

/** `InternalSymbolName.Call`, under which the binder keeps the call signatures of an interface. */
const CALL = "__call";

export function libraryMembers({ merged, named }: Pick<BoundNames, "merged" | "named">): LibraryMembers {
  const member = (type: string, key: string) =>
    named(type, undefined, ts.SymbolFlags.Interface)?.members?.get(key as ts.__String);
  const interfaceOf = (declaration: ts.Declaration): string | undefined => {
    const type = ts.isVariableDeclaration(declaration) ? declaration.type : undefined;
    return type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) ? type.typeName.text : undefined;
  };
  return {
    member: (type, key) => member(type, ts.escapeLeadingUnderscores(key) as string),
    interfaceOf,
    called(declaration) {
      const type = interfaceOf(declaration);
      const own = symbolOf(declaration);
      const { declarations = [] } = (type ? member(type, CALL) : own && merged(own)) ?? {};
      const overloads = declarations.filter(ts.isFunctionLike);
      // One that answers something else than a number, so that a number is one for all of them.
      return overloads.find((overload) => overload.type?.kind !== ts.SyntaxKind.NumberKeyword) ?? overloads[0];
    },
  };
}
