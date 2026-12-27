// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The built-in names that a program can use for objects. */
import type { PythonBody, PythonValue } from "../body.js";

const SCALARS: readonly string[] = ["bool", "float", "int", "str"];
const CONTAINERS: readonly string[] = ["bytes", "dict", "frozenset", "list", "range", "set", "slice", "tuple"];
/** The types that are values too. */
const TYPES: ReadonlySet<string> = new Set([...SCALARS, ...CONTAINERS]);
const ITERATORS: ReadonlySet<string> = new Set(["enumerate", "reversed", "zip"]);

/** Whether a program can call `name`. */
export const isBuiltin = (body: PythonBody, name: string): boolean =>
  TYPES.has(name) || ITERATORS.has(name) || body.runtime!.library.functions.has(name);

export const typeNamed = (body: PythonBody, name: string): PythonValue | undefined =>
  body.objects && TYPES.has(name) ? body.objects.builtin(body, name) : undefined;

/** Whether an annotation names a type of which only CPython knows more. */
export const isObjectType = (name: string): boolean => name === "object" || CONTAINERS.includes(name);
