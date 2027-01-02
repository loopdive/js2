// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements. */
import { checkDirectives, LATE_FUTURE } from "./declarations.js";
import { FEATURES } from "./future.js";
import { typedInstance } from "./member-names.js";
import { expressionsIn } from "./names.js";
import { KEYWORDS, type AstPositions, endOf } from "./expressions.js";
import { invalid, invalidDeclaration, PythonIndentationError, refuse } from "./diagnostics.js";
import { checkAssignments } from "./named-expressions.js";
import { PatternParser } from "./patterns.js";
import type {
  Annotation,
  ArithmeticOperator,
  ClassDefinition,
  Declaration,
  Expression,
  FunctionDefinition,
  Handler,
  Node,
  Parameter,
  TypeParameter,
  Statement,
} from "./syntax.js";
import { deferred } from "./annotation-expressions.js";
import { behind, tokenize } from "./tokens.js";
import { isImported, ITERATORS, offersType, ownName } from "./typing-names.js";

const AUGMENTED = /^(?:[-+*/%@|&^]|\*\*|\/\/|<<|>>)=$/;

/** Where an annotation stands, and what has to be imported for it. */
type AnnotationPlace = Pick<Annotation, "position" | "imported">;

class StatementParser extends PatternParser {
  private inLoop = false;
  private inStar = false;
  private suiteDepth = 0;
  private futureAllowed = true;
  private returnWithValue?: Node;

  /** What a statement that starts with this keyword goes on with. The other statements start with an expression. */
  private readonly keywords: Readonly<Record<string, (at: Node) => Statement>> = {
    def: (at) => this.definition(at),
    async: (at) => {
      if (this.accept("def")) return this.definition(at, undefined, true);
      if (!this.inAsync) invalid("'async' outside async function", at);
      if (this.accept("with")) return this.context(at, true);
      this.expect("for");
      return this.forStatement(at, true);
    },
    class: (at) => this.classDefinition(at),
    if: (at) => this.conditional(at),
    while: (at) => ({
      kind: "while",
      condition: this.named(),
      body: this.statements(true),
      otherwise: this.otherwise(),
      ...at,
    }),
    for: (at) => this.forStatement(at),
    return: (at) => {
      const value = this.endsLine() ? undefined : this.values();
      if (value) this.returnWithValue ??= at;
      return this.simple({ kind: "return", value, ...at });
    },
    raise: (at) => {
      const error = this.endsLine() ? undefined : this.expression();
      const cause = error && this.accept("from") ? this.expression() : undefined;
      return this.simple({ kind: "raise", error, ...(cause && { cause }), ...at });
    },
    try: (at) => this.guarded(at),
    global: (at) => this.outerNames("global", at),
    nonlocal: (at) => this.outerNames("nonlocal", at),
    assert: (at) => {
      const condition = this.expression();
      return this.simple({
        kind: "assert",
        condition,
        message: this.accept(",") ? this.expression() : undefined,
        ...at,
      });
    },
    with: (at) => this.context(at),
    del: (at) => {
      const value = this.values();
      const targets = value.kind === "tuple" ? value.elements : [value];
      for (const target of targets) if (target.kind === "comprehension") this.rejectComprehension(target, "delete");
      return this.simple({ kind: "delete", targets, ...at });
    },
    from: (at) => this.simple(this.importedNames(at)),
    break: (at) => this.simple({ kind: "break", ...at }),
    continue: (at) => this.simple({ kind: "continue", ...at }),
    pass: (at) => this.simple({ kind: "pass", ...at }),
  };

  program(): readonly Statement[] {
    const statements: Statement[] = [];
    while (!this.atA("end")) {
      this.appendStatement(statements);
      if (statements.at(-1)?.kind !== "future" && !(statements.length === 1 && isDocstring(statements[0])))
        this.futureAllowed = false;
    }
    if (this.needsScopeCheck && !this.ends) checkDirectives(statements);
    return statements;
  }

  private needsScopeCheck = false;
  private statement(): Statement {
    const { token } = this;
    if (
      this.at("type") &&
      this.following.kind === "name" &&
      !["is", "in", "not", "and", "or", "if", "for"].includes(this.following.text)
    ) {
      this.take();
      const binding = this.genericName();
      this.expect("=");
      return this.simple({ kind: "typeAlias", ...binding, value: this.typeExpression(), position: token.position });
    }
    if (this.at("@")) return this.decorated();
    if (this.at("match")) {
      const statement = this.matchStatement(() => this.statements());
      if (statement) return statement;
    }
    const read = token.kind === "name" && Object.hasOwn(this.keywords, token.text) && this.keywords[token.text];
    if (!read) return this.simple(this.assignment());
    if (this.inStar && (token.text === "return" || (!this.inLoop && ["break", "continue"].includes(token.text))))
      invalid("'break', 'continue' and 'return' cannot appear in an except* block", token);
    if (!this.inLoop && token.text === "break") refuse("'break' outside loop", token);
    if (!this.inLoop && token.text === "continue") refuse("'continue' not properly in loop", token);
    this.take();
    return read({ position: token.position });
  }

  private outerNames(kind: "global" | "nonlocal", at: Node): Statement {
    const names = [this.name()];
    while (this.accept(",")) names.push(this.name());
    this.needsScopeCheck = true;
    return this.simple({ kind, names, ...at });
  }

  private decorated(): Statement {
    const { position } = this.token;
    const decorators: Expression[] = [];
    while (this.accept("@")) decorators.push(this.simple(this.expression()));
    if (this.accept("class")) return { ...this.classDefinition({ position }), decorators };
    const asyncDef = this.accept("async");
    this.expect("def");
    return { ...this.definition({ position }, undefined, asyncDef), decorators };
  }

  private forStatement(at: Node, isAsync = false): Statement {
    const target = this.targets();
    this.expect("in");
    return {
      kind: "for",
      target,
      iterable: this.values(),
      body: this.statements(true),
      otherwise: this.otherwise(),
      ...(isAsync && { isAsync }),
      ...at,
    };
  }

  private context(at: Node, isAsync = false): Statement {
    const item = () => {
      const context = this.expression();
      const target = this.accept("as") ? this.arithmetic(0) : undefined;
      if (target) this.checkTarget(target);
      return { context, target };
    };
    const plain = () => {
      const items = [item()];
      while (this.accept(",")) items.push(item());
      return items;
    };
    const items = this.at("(")
      ? this.either(() => {
          this.expect("(");
          const enclosed = this.listUntil(")", item);
          if (!enclosed.length || !this.at(":")) refuse("expected a with item", this.token);
          return enclosed;
        }, plain)
      : plain();
    return { kind: "with", items, body: this.statements(), ...(isAsync && { isAsync }), ...at };
  }

  /** Each clause of an import loads a module and binds its name before the next clause runs. */
  private appendStatement(items: Statement[], className?: string): void {
    const { token } = this;
    if (
      token.kind === "name" &&
      KEYWORDS.has(token.text) &&
      this.following.kind === "operator" &&
      this.following.text === "="
    ) {
      if (["None", "False", "True"].includes(token.text)) invalid("cannot assign to " + token.text, token);
      invalid("invalid syntax", token);
    }
    const { position } = token;
    if (this.accept("import")) {
      const group = this.ends ? ([] as ReturnType<typeof this.importAlias>[]) : undefined;
      let start = position;
      for (;;) {
        const alias = this.importAlias(true);
        if (group) group.push(alias);
        else {
          const first = alias.name.split(".")[0]!;
          const root = this.mangle(first);
          const binding = alias.asname
            ? { local: alias.asname }
            : root === first
              ? {}
              : { local: root, bindRoot: true };
          items.push({ kind: "import", module: alias.name, ...binding, position: start });
        }
        if (!this.accept(",")) break;
        start = this.token.position;
      }
      if (group) {
        const statement = this.simple({ kind: "import" as const, module: group[0]!.name, position });
        this.ends!.imports.set(statement, group);
        items.push(statement);
      } else this.simple(undefined);
    } else if (className && this.accept("def")) items.push(this.definition({ position }, className));
    else items.push(this.statement());
  }

  private dottedName(): string {
    const names = [this.identifier()];
    while (this.accept(".")) names.push(this.identifier());
    return this.mangle(names.join("."));
  }

  private importAlias(dotted = false, future = false) {
    const { position } = this.token;
    const name = dotted ? this.dottedName() : this.name();
    const asname = this.accept("as") ? this.name() : undefined;
    const entry = { name, local: asname ?? name, position, asname };
    if (future || this.ends) this.recordEnd(entry);
    return entry;
  }

  private importedNames(at: Node): Statement {
    let dots = "";
    while (this.at(".") || this.at("...")) dots += this.take().text;
    const module = dots && this.at("import") ? dots : dots + this.dottedName();
    this.expect("import");
    const future = module === "__future__";
    const prefix = future && !this.suiteDepth && this.futureAllowed;
    let names;
    if (this.accept("*")) {
      const star = { name: "*", local: "*", position: this.last.position };
      this.recordEnd(star);
      if (prefix) invalidDeclaration("future feature * is not defined", star, endOf(star)!);
      if (future || this.suiteDepth) this.needsScopeCheck = true;
      names = [star];
    } else {
      const imported = () => this.importAlias(false, future);
      const enclosed = this.accept("(");
      names = enclosed ? this.listUntil(")", imported) : [imported()];
      while (!enclosed && this.accept(",")) names.push(imported());
    }
    if (future && names[0]?.name !== "*" && (!this.ends || prefix)) {
      if (!prefix) invalidDeclaration(LATE_FUTURE, at, behind(this.last.position, this.last.text));
      for (const entry of names) {
        if (entry.name === "braces") invalidDeclaration("not a chance", entry, endOf(entry)!);
        const flag = FEATURES.get(entry.name);
        if (flag === undefined) invalidDeclaration(`future feature ${entry.name} is not defined`, entry, endOf(entry)!);
        if (!this.ends) this.futureFlags |= flag;
      }
    }
    const statement: Statement = prefix ? { kind: "future", names, ...at } : { kind: "from", module, names, ...at };
    this.ends?.imports.set(statement, names);
    return statement;
  }

  private endsLine(): boolean {
    return this.atA("newline") || this.at(";");
  }

  /** `statement`, which has to be the last thing on its line or in front of a semicolon. */
  private simple<T extends Node | undefined>(statement: T): T {
    if (statement) this.recordEnd(statement);
    const { token } = this;
    if (this.accept(";")) {
      if (this.atA("newline")) this.take();
    } else if (token.kind === "newline") this.take();
    else {
      this.rejectTrailingClause();
      refuse(`'${token.text}' is not supported here`, token);
    }
    return statement;
  }

  private assignment(): Statement {
    const target = this.values();
    const { position } = target;
    const annotation = this.accept(":") ? this.annotation() : undefined;
    const { token } = this;
    if (this.accept("=")) {
      this.checkTarget(target, true);
      const values = [this.values()];
      while (this.accept("=")) {
        this.checkTarget(values.at(-1)!);
        values.push(this.values());
      }
      if (values.at(-1)!.kind === "starred") invalid("can't use starred expression here", values.at(-1)!);
      return {
        kind: "assign",
        target,
        annotation,
        value: values.pop()!,
        position,
        ...(values.length && { also: values }),
      };
    }
    if (target.kind === "starred") invalid("can't use starred expression here", target);
    if (annotation) return { kind: "declaration", target, annotation, position };
    if (token.kind !== "operator" || !AUGMENTED.test(token.text)) return evaluated(target);
    this.take();
    if (target.kind === "comprehension") this.rejectComprehension(target, "augmented");
    if (target.kind !== "name" && target.kind !== "attribute" && target.kind !== "index")
      invalid("'" + target.kind + "' is an illegal expression for augmented assignment", target);
    this.checkTarget(target);
    const operator = token.text.slice(0, -1) as ArithmeticOperator;
    return {
      kind: "augmented",
      target,
      operator,
      value: this.values(),
      position,
    };
  }

  /**
   * A suite after a colon. Direct definitions in the class `className` are methods. The else suite of a loop inherits
   * the enclosing context, as do the arms of an if.
   */
  private statements(inLoop = this.inLoop, className?: string, inStar = this.inStar): readonly Statement[] {
    this.expect(":");
    const outer = this.inLoop;
    const outerStar = this.inStar;
    this.inStar = inStar;
    this.suiteDepth++;
    this.inLoop = inLoop;
    const items: Statement[] = [];
    if (!this.atA("newline")) {
      // The statements on the line of the colon, which can go on behind a line break.
      do this.appendStatement(items, className);
      while (this.last.kind !== "newline");
    } else {
      this.take();
      const start = this.take();
      if (start.kind !== "indent") throw new PythonIndentationError("expected an indented block", start.position);
      while (!this.atA("dedent")) this.appendStatement(items, className);
      this.take();
    }
    this.inLoop = outer;
    this.inStar = outerStar;
    this.suiteDepth--;
    return items;
  }

  private otherwise(): readonly Statement[] {
    return this.accept("else") ? this.statements() : [];
  }

  private conditional(at: Node): Statement {
    const condition = this.named();
    const then = this.statements();
    const { position } = this.token;
    const otherwise = this.accept("elif") ? [this.conditional({ position })] : this.otherwise();
    return { kind: "if", condition, then, otherwise, ...at };
  }

  private guarded(at: Node): Statement {
    const body = this.statements();
    const handlers: Handler[] = [];
    for (let { position } = this.token; this.accept("except"); { position } = this.token) {
      const star = this.accept("*");
      if (handlers.length && star !== !!handlers[0]!.star)
        invalid("cannot have both 'except' and 'except*' on the same 'try'", { position });
      if (star && this.at(":")) invalid("expected one or more exception types", this.token);
      let type = this.at(":") ? undefined : this.expression();
      if (type && this.accept(",")) {
        const elements = [type];
        do elements.push(this.expression());
        while (this.accept(","));
        if (this.at("as")) invalid("multiple exception types must be parenthesized when using 'as'", type);
        type = { kind: "tuple", elements, position: type.position };
      }
      const name = this.accept("as") ? this.name() : undefined;
      const body = star ? this.statements(false, undefined, true) : this.statements();
      handlers.push({ type, name, body, position, ...(star && { star }) });
    }
    const unnamed = handlers.find(({ type }, index) => !type && index + 1 < handlers.length);
    if (unnamed) refuse("default 'except:' must be last", unnamed);
    const otherwise = handlers.length ? this.otherwise() : [];
    const last = this.accept("finally") ? this.statements() : [];
    if (!handlers.length && !last.length) invalid("expected 'except' or 'finally' block", this.token);
    return { kind: "try", body, handlers, otherwise, last, ...at };
  }

  /** A private definition keeps its own __name__ even when its binding changes. */
  private definitionName() {
    const declaredName = this.identifier();
    const name = this.mangle(declaredName);
    return { name, ...(name !== declaredName && { declaredName }) };
  }

  private typeExpression(star = false) {
    if (!star && this.at("*")) invalid("invalid syntax", this.token);
    const expr = star ? this.element() : this.expression();
    for (const kind of ["yield", "await", "named"] as const) {
      const [bad] = expressionsIn(expr, kind);
      if (bad) invalid((kind === "named" ? "named expression" : kind) + " cannot be used within an annotation", bad);
    }
    return expr;
  }

  private genericName(): { name: string; declaredName?: string; typeParameters?: readonly TypeParameter[] } {
    const binding = this.definitionName();
    if (!this.accept("[")) return binding;
    const seen = new Set<string>();
    let hasDefault = false;
    const typeParameters = this.listUntil("]", (): TypeParameter => {
      const { position } = this.token;
      const flavor = this.accept("**") ? "ParamSpec" : this.accept("*") ? "TypeVarTuple" : "TypeVar";
      const { name, declaredName } = this.definitionName();
      if (seen.has(name)) invalid("duplicate type parameter '" + name + "'", { position });
      seen.add(name);
      const bound = this.accept(":") ? this.typeExpression() : undefined;
      if (bound && flavor !== "TypeVar")
        invalid("cannot use " + (bound.kind === "tuple" ? "constraints" : "bound") + " with " + flavor, { position });
      const defaultType = this.accept("=") ? this.typeExpression(flavor === "TypeVarTuple") : undefined;
      if (hasDefault && !defaultType)
        invalid("non-default type parameter '" + name + "' follows default type parameter", { position });
      hasDefault ||= !!defaultType;
      return { name, declaredName, flavor, position, bound, defaultType };
    });
    if (!typeParameters.length) invalid("Type parameter list cannot be empty", this.last);
    return { ...binding, typeParameters };
  }

  private definition(at: Node, className?: string, isAsync = false): FunctionDefinition {
    const binding = this.genericName();
    this.expect("(");
    let instance = this.atA("name") ? className : undefined;
    const parameters = this.parameters(")", () => {
      const parameter = instance === undefined ? this.parameter(true) : typedInstance(instance, this.parameter(true));
      instance = undefined;
      return parameter;
    });
    const returns = this.accept("->") ? this.annotation() : undefined;
    const wasAsync = this.inAsync;
    this.inAsync = isAsync;
    const outside = this.yields;
    const outerReturn = this.returnWithValue;
    this.returnWithValue = undefined;
    this.yields = 0;
    const body = this.statements(false, undefined, false);
    const isGenerator = this.yields > 0;
    if (isAsync && isGenerator && this.returnWithValue)
      invalid("'return' with value in async generator", this.returnWithValue);
    this.returnWithValue = outerReturn;
    this.yields = outside;
    this.inAsync = wasAsync;
    return {
      kind: "function",
      ...binding,
      parameters,
      returns,
      body,
      ...(isGenerator && { isGenerator }),
      ...(isAsync && { isAsync }),
      ...at,
    };
  }

  private classDefinition(at: Node): ClassDefinition {
    const binding = this.genericName();
    const { args: bases, keywords: classKeywords } = this.accept("(")
      ? this.argumentList()
      : { args: [], keywords: [] };
    // Bases and decorators belong to the outer scope. Nested functions in the suite inherit its class.
    const outer = this.privateClass;
    this.privateClass = binding.declaredName ?? binding.name;
    const outerAsync = this.inAsync;
    this.inAsync = false;
    const body = this.statements(false, binding.name, false);
    this.inAsync = outerAsync;
    this.privateClass = outer;
    const fields = body.flatMap((statement): Declaration[] =>
      statement.kind === "declaration" && statement.target.kind === "name"
        ? [{ name: statement.target.name, annotation: statement.annotation, position: statement.position }]
        : [],
    );
    const methods = body.filter((statement): statement is FunctionDefinition => statement.kind === "function");
    return {
      kind: "class",
      ...binding,
      bases,
      ...(classKeywords.length && { classKeywords }),
      fields,
      methods,
      body,
      ...at,
    };
  }

  protected override annotation(variadic = false): Annotation {
    const { position } = this.token;
    if (this.at("*") && !variadic) invalid("invalid syntax", this.token);
    if (this.ends || this.at("*")) {
      const node: Annotation = { kind: "other", detail: "unevaluated annotation", position };
      const expr = variadic ? this.element() : this.expression();
      if (expr.kind === "starred" && this.at("=")) invalid("invalid syntax", this.token);
      if (this.ends) this.ends.annotations.set(node, expr);
      else deferred.set(node, () => expr);
      return node;
    }
    let load = this.deferredExpression();
    const annotation = this.either<Annotation>(
      () => {
        const type = this.typedAnnotation();
        if (![",", ")", "=", ":"].some((end) => this.at(end)) && !this.endsLine())
          refuse("this type is not supported", { position });
        return type;
      },
      (detail) => {
        const expr = this.expression();
        load = () => expr;
        return { kind: "other", detail, position };
      },
    );
    deferred.set(annotation, load);
    return annotation;
  }

  /** One that the typed translation takes. */
  private typedAnnotation(): Annotation {
    const { position } = this.token;
    const all = [this.annotatedType()];
    while (this.accept("|")) all.push(this.annotatedType());
    return all.length === 1 ? all[0]! : this.eitherOf(all, { position });
  }

  /** `X | Y`, or what `typing` writes for it. */
  private eitherOf(all: readonly Annotation[], at: AnnotationPlace): Annotation {
    const present = all.filter(({ kind }) => kind !== "none");
    const types = present.map((each) => (each.kind === "optional" ? each.type : each));
    if (!types.length) refuse("None is no type of a value", at);
    const type: Annotation = types.length === 1 ? types[0]! : { kind: "union", types, ...at };
    const isOptional = present.length < all.length || present.some(({ kind }) => kind === "optional");
    return isOptional ? { kind: "optional", type, ...at } : type;
  }

  private annotatedType(): Annotation {
    const { token } = this;
    const { position } = token;
    if (token.kind === "str") {
      this.take();
      const inside = tokenize(token.value.trim()).map((part) => ({ ...part, position }));
      return {
        kind: "quoted",
        type: new StatementParser(inside, undefined, false, undefined, this.futureFlags).wholeAnnotation(),
        position,
      };
    }
    if (this.accept("None")) return { kind: "none", position };
    const first = this.name();
    const last = this.accept(".") ? this.name() : undefined;
    if (last && !offersType(first, last)) refuse("this type is not supported", { position });
    const name = last ?? first;
    const written = last ? `${first}.${last}` : first;
    if (!this.accept("[")) return { kind: "name", name, position, ...(last && { imported: written }) };
    return this.genericType(ownName(name), { position, ...(isImported(name) && { imported: written }) });
  }

  /** `name[…]`, behind the bracket. */
  private genericType(name: string, at: AnnotationPlace): Annotation {
    if (name === "Union") {
      const types: Annotation[] = [];
      this.eachUntil("]", () => types.push(this.typedAnnotation()));
      return this.eitherOf(types, at);
    }
    if (name === "tuple") {
      const elements: Annotation[] = [];
      let isLong = false;
      this.eachUntil("]", () => {
        if (isLong) refuse("nothing can stand behind '...' here", this.token);
        isLong = elements.length === 1 && this.accept("...");
        if (!isLong) elements.push(this.typedAnnotation());
      });
      return { kind: "tuple", elements, isLong, ...at };
    }
    const element = this.typedAnnotation();
    if (name === "dict" || name === "defaultdict") {
      this.expect(",");
      const value = this.typedAnnotation();
      this.expect("]");
      return { kind: name, key: element, value, ...at };
    }
    if (ITERATORS.has(name)) {
      if (name === "Generator")
        for (const _ of ["sent", "returned"]) {
          this.expect(",");
          this.expect("None");
        }
      this.expect("]");
      return { kind: "iterator", name, element, ...at };
    }
    if (this.accept("]"))
      switch (name) {
        case "Optional":
          return this.eitherOf([element, { kind: "none", position: at.position }], at);
        case "list":
        case "deque":
          return { kind: name, element, ...at };
        case "set":
        case "frozenset":
          return { kind: "set", name, element, ...at };
        case "Counter":
          return { kind: name, key: element, value: { kind: "name", name: "int", position: at.position }, ...at };
      }
    return refuse(`the type '${name}[...]' is not supported`, at);
  }

  private wholeAnnotation(): Annotation {
    return this.simple(this.annotation());
  }
}

/** `value` as a statement. */
function evaluated(value: Expression): Statement {
  const { position } = value;
  if (value.kind !== "yield" || !value.isFrom || !value.value) return { kind: "expression", value, position };
  // The typed iterator consumes a for loop. Resumable code also forwards send and throw.
  const each: Expression = { kind: "name", name: `$each ${position.line}:${position.column}`, position };
  const given: Expression = { kind: "yield", value: each, isFrom: false, position };
  return {
    kind: "for",
    target: each,
    delegates: true,
    iterable: value.value,
    otherwise: [],
    body: [{ kind: "expression", value: given, position }],
    position,
  };
}

const isDocstring = (statement: Statement | undefined): boolean =>
  statement?.kind === "expression" && statement.value.kind === "str";

export function parsePython(source: string, ends?: AstPositions, flags = 0): readonly Statement[] {
  const parser = new StatementParser(tokenize(source), undefined, false, ends, flags);
  const body = parser.finishScopes(parser.program());
  if (source.includes(":=")) checkAssignments(body);
  return body;
}
