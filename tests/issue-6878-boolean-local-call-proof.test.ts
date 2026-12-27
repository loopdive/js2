// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6878) What `delete` answers stays a boolean on its way through functions and a variable.
import { rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";

const EXPRESSIONS = ["remove(obj)", "identity(remove(obj))", "forward(remove(obj))"];

rowsAgreeWithNode(
  EXPRESSIONS.map((expression) => [
    expression,
    `function remove(value: any): any { return delete value.p; }
    function identity(value: any): any { return value; }
    function forward(value: any): any { return identity(value); }
    const obj: any = { p: 17 };
    const actual: any = ${expression};
    return typeof actual + String(actual) + ("p" in obj);`,
  ]),
);
