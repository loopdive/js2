// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates a function of LLVM's IR into ours. */
import type { MemorySpace } from "../../ir/core/memory-access.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import { writeFlow } from "../rust/flow.js";
import { accessOf, type Numbers } from "../rust/numbers.js";
import { calculatedNumber, castNumber, comparedNumbers, negated } from "./calculate.js";
import { type Layout, type Leaf, UnsupportedLlvmError } from "./layout.js";
import type { Block, Instruction, LlvmFunction, LlvmType, Statement, Value } from "./syntax.js";
import { type Ids, knownInteger, Values } from "./values.js";

type Of<K extends Instruction["kind"]> = Extract<Instruction, { kind: K }>;

/** What a function needs of the module it is in, and of the machine it runs on. */
export interface FunctionHome {
  readonly layout: Layout;
  addressOf(global: string, numbers: Numbers): IrValueId;
  /** `body` gives the values of the arguments. */
  call(body: FunctionBody, call: Of<"call">): Ids;
  allocate(body: FunctionBody, allocation: Of<"allocate">): IrValueId;
  leave(body: FunctionBody, result: Ids): void;
  /** Whoever comes here has done what the program must not do. */
  trap(body: FunctionBody): void;
}

const INDEX: LlvmType = { kind: "integer", bits: 32 };

export class FunctionBody {
  readonly values: Values;

  constructor(
    readonly home: FunctionHome,
    readonly definition: LlvmFunction,
    readonly blocks: readonly Block[],
    readonly numbers: Numbers,
  ) {
    this.values = new Values(
      numbers,
      home.layout,
      blocks,
      (name) => home.addressOf(name, numbers),
      (instruction, type) => this.calculate(instruction, type),
    );
  }

  leaf(type: LlvmType): Leaf {
    return this.home.layout.leavesOf(type)[0]!;
  }

  /** Writes all blocks. The parameters already have their values. */
  write(): void {
    const { blocks, values } = this;
    const places = new Map(blocks.map(({ name }, index) => [name, index]));
    const target = (name: string): number => places.get(name)!;
    writeFlow(this.numbers.builder, {
      successors: (index) => [...new Set(waysFrom(blocks[index]!).map(target))],
      write: (index, go) => {
        const block = blocks[index]!;
        values.enterBlock();
        for (const statement of block.statements.slice(0, -1)) this.statement(statement);
        this.end(block.statements.at(-1)!, (name) => {
          values.passTo(blocks[target(name)]!, block.name);
          go(target(name));
        });
      },
    });
  }

  private statement(statement: Statement): void {
    const { instruction, result, line } = statement;
    if (instruction.kind === "phi") return;
    try {
      const type = typeOf(instruction);
      const ids = this.calculate(instruction, type);
      if (result !== undefined) this.values.define(result, type, ids);
    } catch (error) {
      if (!(error instanceof UnsupportedLlvmError) || error.message.includes(" in line ")) throw error;
      throw new UnsupportedLlvmError(`${this.definition.name}: ${error.message} in line ${line}`);
    }
  }

  /** `type` is that of the result. */
  private calculate(instruction: Instruction, type: LlvmType): Ids {
    const { numbers, values, home } = this;
    switch (instruction.kind) {
      case "binary":
        return this.each(instruction.left, instruction.right, (leaf, a, b) =>
          calculatedNumber(numbers, instruction.operator, leaf, a, b),
        );
      case "compare":
        return this.each(instruction.left, instruction.right, (leaf, a, b) =>
          comparedNumbers(numbers, instruction.predicate, leaf, a, b),
        );
      case "negate":
        return values.read(instruction.value).map((id) => negated(numbers, this.leaf(type), id));
      case "freeze":
        return values.read(instruction.value);
      case "cast":
        return this.cast(instruction);
      case "select":
        return this.select(instruction);
      case "load":
        return this.load(type, values.one(instruction.address), memoryOf(spaceOf(instruction.address)));
      case "store":
        this.store(
          instruction.value.type,
          values.one(instruction.address),
          values.read(instruction.value),
          0,
          memoryOf(spaceOf(instruction.address)),
        );
        return [];
      case "address":
        return [this.address(instruction)];
      case "allocate":
        return [home.allocate(this, instruction)];
      case "call":
        return home.call(this, instruction);
      case "extract": {
        const { first, type: part } = home.layout.leavesAt(instruction.from.type, pathOf(instruction.path));
        return values.read(instruction.from).slice(first, first + home.layout.leavesOf(part).length);
      }
      case "insert": {
        const { first } = home.layout.leavesAt(type, pathOf(instruction.path));
        const [whole, part] = [values.read(instruction.into), values.read(instruction.value)];
        return [...whole.slice(0, first), ...part, ...whole.slice(first + part.length)];
      }
      default:
        throw new UnsupportedLlvmError(`the instruction ${instruction.kind}`);
    }
  }

  /** On the numbers of two values of one type, one pair after the other. */
  private each(left: Value, right: Value, calculate: (leaf: Leaf, a: IrValueId, b: IrValueId) => IrValueId): Ids {
    const [a, b] = [this.values.read(left), this.values.read(right)];
    return this.home.layout.leavesOf(left.type).map((leaf, index) => calculate(leaf, a[index]!, b[index]!));
  }

  private cast({ operator, value, to }: Of<"cast">): Ids {
    if (operator === "addrspacecast") throw new UnsupportedLlvmError("a pointer to another kind of memory");
    const { layout } = this.home;
    const [from, target] = [layout.leavesOf(value.type), layout.leavesOf(to)];
    if (from.length !== target.length) throw new UnsupportedLlvmError("a cast between vectors of other lengths");
    return this.values
      .read(value)
      .map((id, index) => castNumber(this.numbers, operator, from[index]!, target[index]!, id));
  }

  private select({ condition, then, else: otherwise }: Of<"select">): Ids {
    const conditions = this.values.read(condition);
    const [a, b] = [this.values.read(then), this.values.read(otherwise)];
    const { layout } = this.home;
    return layout
      .leavesOf(then.type)
      .map(({ kind }, index) => this.numbers.pick(conditions[index] ?? conditions[0]!, a[index]!, b[index]!, kind));
  }

  private load(type: LlvmType, address: IrValueId, space: MemorySpace | undefined): Ids {
    return this.home.layout
      .leavesOf(type)
      .map(({ kind, offset }) => this.numbers.builder.emitMemoryLoad(accessOf(kind), address, offset, "any", space));
  }

  store(type: LlvmType, address: IrValueId, ids: Ids, behind = 0, space?: MemorySpace): void {
    this.home.layout
      .leavesOf(type)
      .forEach(({ kind, offset }, index) =>
        this.numbers.builder.emitMemoryStore(accessOf(kind), address, ids[index]!, behind + offset, "any", space),
      );
  }

  private address({ of, base, indexes }: Of<"address">): IrValueId {
    const { numbers, values, home } = this;
    const { layout } = home;
    let address = values.one(base);
    let known = 0;
    const move = (index: Value, size: number): void => {
      const constant = knownInteger(index);
      if (constant !== undefined) known += constant * size;
      else {
        const [count] = castIndex(this, index);
        address = numbers.add(address, numbers.scaled(count!, size));
      }
    };
    const [first, ...others] = indexes;
    move(first!, layout.sizeOf(of));
    let type = of;
    for (const index of others) {
      if (type.kind === "struct") {
        const part = layout.part(type, knownInteger(index)!);
        known += part.offset;
        type = part.type;
      } else {
        const { type: element } = layout.part(type, 0);
        move(index, layout.sizeOf(element));
        type = element;
      }
    }
    return numbers.moved(address, known);
  }

  private end({ instruction }: Statement, go: (target: string) => void): void {
    const { values, numbers, home } = this;
    switch (instruction.kind) {
      case "jump":
        go(instruction.to);
        return;
      case "return":
        home.leave(this, instruction.value ? values.read(instruction.value) : []);
        return;
      case "branch": {
        const cond = values.one(instruction.condition);
        const then = values.inside(() => go(instruction.then));
        numbers.builder.emitIfStmt({ cond, then, else: values.inside(() => go(instruction.else)) });
        return;
      }
      case "switch":
        this.switch(instruction, go);
        return;
      case "unreachable":
        home.trap(this);
        return;
      default:
        throw new UnsupportedLlvmError(`${instruction.kind} at the end of a block`);
    }
  }

  private switch(instruction: Of<"switch">, go: (target: string) => void): void {
    const { values, numbers } = this;
    const { kind } = this.leaf(instruction.value.type);
    const disc = values.one(instruction.value);
    const ways = casesOf(instruction);
    const other = () => go(instruction.otherwise);
    if (kind === "i64") {
      const choose = ([way, ...others]: typeof ways): void => {
        if (!way) {
          other();
          return;
        }
        const matches = way.values.map((value) => numbers.binary("eq", kind, disc, numbers.constant(kind, value)));
        const cond = matches.reduce((a, b) => numbers.binary("or", "i32", a, b));
        const then = values.inside(() => go(way.to));
        numbers.builder.emitIfStmt({ cond, then, else: values.inside(() => choose(others)) });
      };
      choose(ways);
      return;
    }
    numbers.builder.emitSwitch({
      disc,
      discSlot: numbers.builder.declareSlot("switch", { kind: "i32" }),
      tests: [...ways.flatMap((way) => way.values.map((value) => numbers.numberOf(kind, value))), null],
      // Several values of one way: all but its last one have nothing of their own, and go on into the next.
      bodies: [
        ...ways.flatMap(({ values: found, to }) => [...found.slice(1).map(() => []), values.inside(() => go(to))]),
        values.inside(other),
      ],
      breakLabel: numbers.builder.freshLoopLabel(),
    });
  }
}

/** The values that lead to each block, without those that lead where all others do. */
function casesOf({ cases, otherwise }: Of<"switch">): { values: bigint[]; to: string }[] {
  const ways = new Map<string, bigint[]>();
  for (const { value, to } of cases) if (to !== otherwise) ways.set(to, [...(ways.get(to) ?? []), value]);
  return Array.from(ways, ([to, values]) => ({ values, to }));
}

export function waysFrom({ statements }: Block): readonly string[] {
  const { instruction } = statements.at(-1)!;
  if (instruction.kind === "jump") return [instruction.to];
  if (instruction.kind === "branch") return [instruction.then, instruction.else];
  if (instruction.kind === "switch") return [...casesOf(instruction).map(({ to }) => to), instruction.otherwise];
  return [];
}

/** An index as one of 32 bits, as wide as the addresses. */
const castIndex = (body: FunctionBody, index: Value): Ids => {
  const id = body.values.one(index);
  const from = body.leaf(index.type);
  if (from.bits === 32) return [id];
  return [castNumber(body.numbers, from.bits > 32 ? "trunc" : "sext", from, body.leaf(INDEX), id)];
};

const pathOf = (path: readonly Value[]): number[] =>
  path.map((index) => {
    const known = knownInteger(index);
    if (known === undefined) throw new UnsupportedLlvmError("an element of a vector whose index is not known");
    return known;
  });

export const spaceOf = ({ type }: Value): number => (type.kind === "pointer" ? type.space : 0);
/** On a GPU, 3 is the memory that the threads of a group share. */
export const memoryOf = (space: number): MemorySpace | undefined => (space === 3 ? "group" : undefined);

const TRUTH: LlvmType = { kind: "integer", bits: 1 };
const NOTHING: LlvmType = { kind: "void" };

function partOf(type: LlvmType, path: readonly Value[]): LlvmType {
  return pathOf(path).reduce<LlvmType>(
    (whole, index) => (whole.kind === "struct" ? whole.fields[index]! : "of" in whole ? whole.of : whole),
    type,
  );
}

/** The type of the result. */
export function typeOf(instruction: Instruction): LlvmType {
  switch (instruction.kind) {
    case "binary":
      return instruction.left.type;
    case "compare": {
      const { type } = instruction.left;
      return type.kind === "vector" ? { ...type, of: TRUTH } : TRUTH;
    }
    case "negate":
    case "freeze":
      return instruction.value.type;
    case "cast":
      return instruction.to;
    case "select":
      return instruction.then.type;
    case "load":
    case "phi":
    case "landing":
      return instruction.type;
    case "address":
      return instruction.base.type;
    case "allocate":
      return { kind: "pointer", space: 0 };
    case "call":
      return instruction.returns;
    case "extract":
      return partOf(instruction.from.type, instruction.path);
    case "insert":
      return instruction.into.type;
    case "shuffle":
      return instruction.left.type;
    default:
      return NOTHING;
  }
}
