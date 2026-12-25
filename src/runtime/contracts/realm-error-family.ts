// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1, #8353) §20.5: the names, parameters, selectors and tags of the realm's Error family, which the catalog
 * (`native-realm-catalog.ts`), the IR and the backend share. Semantic data only.
 */

/** (#7354 G1) The ES5 Error constructors (§20.5.1, §20.5.6.1): `Error` first, then the six NativeErrors. */
export const ES5_ERROR_CONSTRUCTORS = [
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
] as const;
/**
 * The Error constructors, in `js.object.create-error`'s selector order: (#8096) AggregateError (§20.5.7.1) and (#8459)
 * SuppressedError follow the ES5 ones, so their selectors stay.
 */
export const NATIVE_ERROR_CONSTRUCTORS = Object.freeze([
  ...ES5_ERROR_CONSTRUCTORS,
  "AggregateError",
  "SuppressedError",
] as const);
export type NativeErrorConstructor = (typeof NATIVE_ERROR_CONSTRUCTORS)[number];
const ERROR_REQUIRES = ["OrdinaryCreateFromConstructor", "ToString", "CreateNonEnumerableDataPropertyOrThrow"];
/**
 * The `length` of the Error constructor `name`, whose own operands come before `message`, and its abstract operations.
 * SuppressedError takes no `options`.
 */
export function errorParameters(name: NativeErrorConstructor): { length: number; requires: readonly string[] } {
  if (name === "SuppressedError") return { length: 3, requires: ERROR_REQUIRES };
  const requires = [...ERROR_REQUIRES, "InstallErrorCause"];
  return name === "AggregateError"
    ? { length: 2, requires: [...requires, "IterableToList", "CreateArrayFromList"] }
    : { length: 1, requires };
}
/** (#8353) Error's static (§20.5.2.1): whether its argument has an [[ErrorData]]. */
export const ERROR_IS_ERROR = "isError";
/** (#8686) The accessor property of Error.prototype (the error-stack-accessor proposal), and its functions' ids. */
export const ERROR_STACK = "stack";
export const ERROR_STACK_GETTER_ID = `%get Error.prototype.${ERROR_STACK}%`;
export const ERROR_STACK_SETTER_ID = `%set Error.prototype.${ERROR_STACK}%`;
/**
 * (#8927) V8's own data properties of the Error constructor. A realm holds both where the program names one of them, or
 * (#8547) lists the constructor's keys.
 */
export const ERROR_CAPTURE_STACK_TRACE = "captureStackTrace";
export const ERROR_STACK_TRACE_LIMIT = "stackTraceLimit";
/**
 * (#9105) What a program sets on the Error constructor to form the `stack` of each error itself. V8's Error lacks it (Node
 * adds a function of its own), so a program that set none reads undefined.
 */
export const ERROR_PREPARE_STACK_TRACE = "prepareStackTrace";
export const ERROR_CAPTURE_STACK_TRACE_ID = `%Error.${ERROR_CAPTURE_STACK_TRACE}%`;
/**
 * (#8686) The accessor functions whose algorithms only the program can run, by half: a [[Get]] or [[Set]] of the realm
 * calls one through the program's dispatcher, whose built-in caller answers it.
 */
export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = {
  [ERROR_STACK_GETTER_ID]: "get",
  [ERROR_STACK_SETTER_ID]: "set",
};
/**
 * (#7350 B3e) The builtin tags of the errors the invocation substrate builds as `$Error_struct` where the realm holds
 * no Error family: the one table, which `BUILTIN_TYPE_TAGS` (`src/codegen/builtin-tags.ts`) reads too.
 */
export const NATIVE_ERROR_TAGS = Object.freeze({ TypeError: -11, RangeError: -12, SyntaxError: -13 } as const);
/** (#7350 B3e, #7699) The errors a realm builds beyond its TypeError, each only where the program can raise it. */
export type RaisedErrorName = Exclude<keyof typeof NATIVE_ERROR_TAGS, "TypeError">;
