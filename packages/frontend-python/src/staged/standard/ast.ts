// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** PyCF_ONLY_AST exposes the same parser as compile(). Only scalar literals are evaluated here. */
import { byteOffset } from "../code-positions.js";
import { compileSource } from "../dynamic-source.js";
import { type PythonPosition, refuse } from "../../diagnostics.js";
import { AstPositions, endOf } from "../../expressions.js";
import { behind } from "../../tokens.js";
import type { ArithmeticOperator, ComparisonOperator, Expression, Node, Parameter, Statement } from "../../syntax.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { evaluate } from "../expressions.js";
import { FileScope } from "../scope.js";
import { Cells, int, ListObject, NONE, str, type Value } from "../values.js";

const binary: Record<ArithmeticOperator, string> = {
  "+": "Add",
  "-": "Sub",
  "*": "Mult",
  "/": "Div",
  "%": "Mod",
  "@": "MatMult",
  "**": "Pow",
  "//": "FloorDiv",
  "|": "BitOr",
  "^": "BitXor",
  "&": "BitAnd",
  "<<": "LShift",
  ">>": "RShift",
};
const compare: Record<ComparisonOperator, string> = {
  "<": "Lt",
  "<=": "LtE",
  "==": "Eq",
  "!=": "NotEq",
  ">": "Gt",
  ">=": "GtE",
  in: "In",
  "not in": "NotIn",
  is: "Is",
  "is not": "IsNot",
};
const unary = { negate: "USub", plus: "UAdd", not: "Not", invert: "Invert" };

function statementEnd(s: Statement): PythonPosition | undefined {
  if (s.kind === "if") return statementEnd(s.otherwise.at(-1) ?? s.then.at(-1)!);
  if ((s.kind === "function" || s.kind === "class") && s.body?.length) return statementEnd(s.body.at(-1)!);
  return endOf(s);
}

export function syntaxTree(
  run: Evaluator,
  text: string,
  filename: string,
  mode: string,
  at: Node,
  flags: number,
): Value {
  const ends = new AstPositions();
  const { body } = compileSource(run, text, filename, mode, at, flags, ends);
  const offset = byteOffset(text);
  function end(e: Expression): PythonPosition | undefined {
    if (e.kind === "comprehension") return e.end;
    const known = endOf(e);
    if (known) return known;
    if ("operand" in e) return end(e.operand);
    if ("right" in e) return end(e.right);
    if (e.kind === "starred" || e.kind === "named") return end(e.value);
    if (e.kind === "conditional") return end(e.whenFalse);
    if (e.kind === "comparison") return end(e.operands.at(-1)!);
    return undefined;
  }
  const types = run.importModule("_ast", at).cells;
  const literals = new FileScope(new Cells(), "<unknown>", false, "");
  const make = (name: string, ...values: Value[]) => {
    const cls = types.get(name);
    if (cls?.kind !== "class") return refuse(`expected _ast.${name}`, at);
    return run.construct(cls, { values, keywords: new Map() }, at);
  };
  const location = (node: Node, value: Value, last?: PythonPosition) => {
    if (value.kind !== "instance") return refuse("expected an AST node", at);
    value.cells.set("lineno", int(node.position.line));
    value.cells.set("col_offset", offset(node.position));
    if (last) {
      value.cells.set("end_lineno", int(last.line));
      value.cells.set("end_col_offset", offset(last));
    }
    return value;
  };
  const expr = (e: Expression, store = false): Value => location(e, convert(e, store), end(e));
  const many = (items: readonly Expression[], store = false) => new ListObject(items.map((e) => expr(e, store)));
  const optional = (e?: Expression) => (e ? expr(e) : NONE);
  const keywords = (pairs: Extract<Expression, { kind: "call" }>["keywords"]) =>
    new ListObject(pairs.map((k) => make("keyword", k.name ? str(k.name) : NONE, expr(k.value))));
  function convert(e: Expression, store: boolean): Value {
    const ctx = () => make(store ? "Store" : "Load");
    switch (e.kind) {
      case "int":
      case "float":
      case "imaginary":
      case "bool":
      case "none":
      case "bytes":
      case "str":
      case "ellipsis":
        return make("Constant", evaluate(run, literals, e));
      case "name":
        return make("Name", str(e.name), ctx());
      case "attribute":
        return make("Attribute", expr(e.object), str(e.name), ctx());
      case "index":
        return make("Subscript", expr(e.object), expr(e.index), ctx());
      case "slice":
        return make("Slice", optional(e.start), optional(e.stop), optional(e.step));
      case "list":
      case "tuple":
        return make(e.kind === "list" ? "List" : "Tuple", many(e.elements, store), ctx());
      case "set":
        return make("Set", many(e.elements));
      case "dict":
        return make(
          "Dict",
          new ListObject(e.entries.map((pair) => optional(pair.key))),
          many(e.entries.map((pair) => pair.value)),
        );
      case "comprehension": {
        const clauses = new ListObject(
          e.clauses.map(({ target, iterable, conditions, isAsync }) =>
            make("comprehension", expr(target, true), expr(iterable), many(conditions), int(isAsync ? 1 : 0)),
          ),
        );
        if (e.key) return make("DictComp", expr(e.key), expr(e.element), clauses);
        const kind = e.result === "list" ? "ListComp" : e.result === "set" ? "SetComp" : "GeneratorExp";
        return make(kind, expr(e.element), clauses);
      }
      case "await":
        return make("Await", expr(e.operand));
      case "starred":
        return make("Starred", expr(e.value, store), ctx());
      case "named":
        return make("NamedExpr", expr(e.target, true), expr(e.value));
      case "conditional":
        return make("IfExp", expr(e.condition), expr(e.whenTrue), expr(e.whenFalse));
      case "arithmetic":
        return make("BinOp", expr(e.left), make(binary[e.operator]), expr(e.right));
      case "negate":
      case "plus":
      case "not":
      case "invert":
        return make("UnaryOp", make(unary[e.kind]), expr(e.operand));
      case "comparison":
        return make(
          "Compare",
          expr(e.operands[0]!),
          new ListObject(e.operators.map((op) => make(compare[op]))),
          many(e.operands.slice(1)),
        );
      case "call":
        return make("Call", expr(e.callee), many(e.args), keywords(e.keywords));
      case "format": {
        if (e.template) return refuse("template strings in ast.parse are not supported", e);
        return make(
          "JoinedStr",
          new ListObject(
            e.parts.map((part) =>
              part.kind === "str" || part.kind === "formatted"
                ? expr(part)
                : make("FormattedValue", expr(part), int(-1), NONE),
            ),
          ),
        );
      }
      case "formatted":
        return make(
          "FormattedValue",
          expr(e.value),
          int(e.conversion?.charCodeAt(0) ?? -1),
          e.spec.kind === "str" && !e.spec.value ? NONE : make("JoinedStr", new ListObject([expr(e.spec)])),
        );
      default:
        return refuse(`ast.parse does not support ${e.kind} expressions`, e);
    }
  }
  function parameters(params: readonly Parameter[]): Value {
    const pos: Value[] = [],
      args: Value[] = [],
      kw: Value[] = [],
      kwDefaults: Value[] = [],
      defaults: Value[] = [];
    let vararg: Value = NONE,
      kwargs: Value = NONE;
    for (const p of params) {
      const annotation = p.annotation && ends.annotations.get(p.annotation);
      const position = p.rest ? behind(p.position, p.rest) : p.position;
      const item = location(
        { position },
        make("arg", str(p.name), optional(annotation)),
        annotation ? end(annotation) : behind(position, p.name),
      );
      if (p.rest === "*") vararg = item;
      else if (p.rest === "**") kwargs = item;
      else if (p.only === "keyword") {
        kw.push(item);
        kwDefaults.push(optional(p.standard));
      } else {
        (p.only === "position" ? pos : args).push(item);
        if (p.standard) defaults.push(expr(p.standard));
      }
    }
    return make(
      "arguments",
      new ListObject(pos),
      new ListObject(args),
      vararg,
      new ListObject(kw),
      new ListObject(kwDefaults),
      kwargs,
      new ListObject(defaults),
    );
  }
  const suite = (statements: readonly Statement[]) => new ListObject(statements.map(statement));
  function statement(s: Statement): Value {
    if (s.kind === "if")
      return location(s, make("If", expr(s.condition), suite(s.then), suite(s.otherwise)), statementEnd(s));
    if (s.kind === "class" && s.body && !s.typeParameters) {
      return location(
        s,
        make(
          "ClassDef",
          str(s.declaredName ?? s.name),
          many(s.bases ?? []),
          keywords(s.classKeywords ?? []),
          suite(s.body),
          many(s.decorators ?? []),
        ),
        statementEnd(s),
      );
    }
    if (s.kind === "function" && !s.typeParameters) {
      const returns = s.returns && ends.annotations.get(s.returns);
      return location(
        s,
        make(
          s.isAsync ? "AsyncFunctionDef" : "FunctionDef",
          str(s.declaredName ?? s.name),
          parameters(s.parameters),
          suite(s.body),
          many(s.decorators ?? []),
          optional(returns),
        ),
        statementEnd(s),
      );
    }
    if (s.kind === "raise") return location(s, make("Raise", optional(s.error), optional(s.cause)), statementEnd(s));
    if (s.kind === "assert")
      return location(s, make("Assert", expr(s.condition), optional(s.message)), statementEnd(s));
    if (s.kind === "return") return location(s, make("Return", optional(s.value)), statementEnd(s));
    if (s.kind === "import" || s.kind === "from" || s.kind === "future") {
      const aliases = new ListObject(
        ends.imports
          .get(s)!
          .map((a) => location(a, make("alias", str(a.name), a.asname ? str(a.asname) : NONE), endOf(a))),
      );
      if (s.kind === "import") return location(s, make("Import", aliases), endOf(s));
      const module = s.kind === "future" ? "__future__" : s.module;
      const level = module.match(/^\.+/)?.[0].length ?? 0;
      const name = module.slice(level);
      return location(s, make("ImportFrom", name ? str(name) : NONE, aliases, int(level)), endOf(s));
    }
    if (s.kind === "expression") return location(s, make("Expr", expr(s.value)), end(s.value));
    if (s.kind === "assign" && !s.annotation)
      return location(s, make("Assign", many([...(s.also ?? []), s.target], true), expr(s.value)), end(s.value));
    if (s.kind === "pass") return location(s, make("Pass"), statementEnd(s));
    return refuse(`ast.parse does not support ${s.kind} statements`, s);
  }
  if (mode === "exec") return make("Module", suite(body), new ListObject([]));
  const first = body[0];
  return first?.kind === "expression"
    ? make("Expression", expr(first.value))
    : raise("SyntaxError", "invalid syntax", at);
}
