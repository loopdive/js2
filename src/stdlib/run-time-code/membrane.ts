// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) How the objects of the program and those of QuickJS get to each other. Each side keeps its own objects and has a
// proxy for every object of the other side that it got, one per object, so that identity survives both ways. This module
// runs on both sides: compiled in the program, interpreted in the engine.
import {
  ARRAY,
  BIGINT,
  CALL,
  CALLABLE,
  CONSTRUCT,
  DEFINE,
  DELETE,
  DESCRIPTOR,
  FALSE,
  GET,
  HAS,
  IS_EXTENSIBLE,
  KEYS,
  type Line,
  LIST,
  MINE,
  NULL,
  NUMBER,
  PLAIN,
  PREVENT_EXTENSIONS,
  PROTOTYPE,
  REGISTERED_SYMBOL,
  RELEASE,
  SET,
  SET_PROTOTYPE,
  SHARED_SYMBOL,
  SYMBOL,
  TEXT,
  TRUE,
  UNDEFINED,
  YOURS,
} from "./wire.js";

export const { apply, getOwnPropertyDescriptor, ownKeys } = Reflect;
const { construct, defineProperty, deleteProperty, get, getPrototypeOf } = Reflect;
const { has, isExtensible, preventExtensions, set, setPrototypeOf } = Reflect;
const isArray = Array.isArray;
const ProxyClass = Proxy;
const BigIntOf = BigInt;
const textOf = String;
const symbolOf = Symbol;
const registeredSymbol = Symbol.for;
const keyOfSymbol = Symbol.keyFor;
const bind = Function.prototype.bind;
const mapGet = Map.prototype.get;
const mapSet = Map.prototype.set;
const mapDelete = Map.prototype.delete;
export const mapForEach = Map.prototype.forEach;
export const MapClass = Map;
const weakGet = WeakMap.prototype.get;
const weakSet = WeakMap.prototype.set;

export const lookUp = <Value>(map: Map<unknown, Value>, key: unknown): Value | undefined => apply(mapGet, map, [key]);
export const store = (map: Map<unknown, unknown>, key: unknown, value: unknown): void => {
  apply(mapSet, map, [key, value]);
};

const SYMBOLS: readonly symbol[] = [
  Symbol.iterator,
  Symbol.asyncIterator,
  Symbol.hasInstance,
  Symbol.isConcatSpreadable,
  Symbol.match,
  Symbol.matchAll,
  Symbol.replace,
  Symbol.search,
  Symbol.species,
  Symbol.split,
  Symbol.toPrimitive,
  Symbol.toStringTag,
  Symbol.unscopables,
];

/** The objects that both sides have, in one order: each side takes its own for the other's. */
export const SHARED_OBJECTS: readonly object[] = [
  Object,
  Object.prototype,
  Function,
  Function.prototype,
  Array,
  Array.prototype,
  Error,
  Error.prototype,
  EvalError,
  EvalError.prototype,
  RangeError,
  RangeError.prototype,
  ReferenceError,
  ReferenceError.prototype,
  SyntaxError,
  SyntaxError.prototype,
  TypeError,
  TypeError.prototype,
  URIError,
  URIError.prototype,
];

/** Their methods that work on any object: a text calls the engine's `map` on an array of the program, and so without the program's. */
const SHARED_METHODS: readonly (readonly [prototype: any, names: string])[] = [
  [Function.prototype, "apply bind call"],
  [Object.prototype, "hasOwnProperty isPrototypeOf propertyIsEnumerable valueOf"],
  [
    Array.prototype,
    "at concat copyWithin entries every fill filter find findIndex findLast findLastIndex flat flatMap forEach includes " +
      "indexOf join keys lastIndexOf map pop push reduce reduceRight reverse shift slice some sort splice toReversed " +
      "toSorted toSpliced toString unshift values with",
  ],
];

/** An own object that the other side has, and how many times it got that. */
interface Sent {
  readonly value: object | symbol;
  times: number;
}

/** The stand-in of an object of the other side. A side may keep that weakly. */
export interface Received {
  readonly id: number;
  times: number;
  standIn(): object | undefined;
}
export type Keep = (id: number, standIn: object) => Received;

const DESCRIPTOR_FIELDS = ["value", "writable", "get", "set", "enumerable", "configurable"] as const;

/** The fields that the descriptor has, each name before its value. */
function fieldsOf(descriptor: PropertyDescriptor): unknown[] {
  const fields: unknown[] = [];
  for (let i = 0; i < DESCRIPTOR_FIELDS.length; i++) {
    const name = DESCRIPTOR_FIELDS[i]!;
    // The program may have added one of these names to `Object.prototype`.
    const field = getOwnPropertyDescriptor(descriptor, name);
    if (!field) continue;
    fields[fields.length] = name;
    fields[fields.length] = field.value;
  }
  return fields;
}

function descriptorOf(fields: readonly unknown[]): PropertyDescriptor {
  const descriptor: Record<string, unknown> = { __proto__: null };
  for (let i = 0; i < fields.length; i += 2) descriptor[fields[i] as string] = fields[i + 1];
  return descriptor;
}

function kindOf(value: object): number {
  if (typeof value === "function") return CALLABLE;
  try {
    return isArray(value) ? ARRAY : PLAIN;
  } catch {
    // It is a revoked proxy.
    return PLAIN;
  }
}

/** A value that is sent as the list of its elements. */
class Elements {
  readonly #list: readonly unknown[];
  constructor(list: readonly unknown[]) {
    this.#list = list;
  }
  /** Those of `value`, which may be a proxy: nothing of it runs. */
  static of(value: object): readonly unknown[] | undefined {
    return #list in value ? value.#list : undefined;
  }
}

/** So many stand-ins are not worth a search for unused ones. */
const SWEEP_FROM = 1000;

/** Where a request names no object. */
export const NO_OBJECT = -1;

/** What one side adds to shared objects, by name, for the other side's counterparts. */
export interface Additions {
  /** Brings a name that is known to be one up to date. */
  refresh(key: PropertyKey): void;
  /** Whether it is one that the other side has not got yet. */
  isNew(key: PropertyKey): boolean;
  add(key: PropertyKey): void;
}

export class Membrane {
  readonly #line: Line;
  readonly #keep: Keep;
  /** Answers the requests that are not about an object. */
  readonly #answer: (operation: number, values: readonly unknown[]) => unknown;
  /** By their ids. */
  readonly #sent = new MapClass<number, Sent>();
  readonly #received = new MapClass<number, Received>();
  /** The ids of own objects, and of what stands for one of the other side. */
  readonly #ids = new MapClass<unknown, number>();
  readonly #otherIds = new WeakMap<WeakKey, number>();
  #nextId = 0;
  #sweepAt = SWEEP_FROM;
  #sharedId = NO_OBJECT;

  constructor(
    line: Line,
    keep: Keep,
    answer: (operation: number, values: readonly unknown[]) => unknown,
    /** What a stand-in asks for. Undefined where the program itself looks up what its objects inherit. */
    readonly additions?: Additions,
  ) {
    this.#line = line;
    this.#keep = keep;
    this.#answer = answer;
    for (let i = 0; i < SHARED_OBJECTS.length; i++) this.share(SHARED_OBJECTS[i]!);
    for (const [prototype, names] of SHARED_METHODS) for (const name of names.split(" ")) this.share(prototype[name]);
  }

  /** Lets `own` stand for its counterpart on the other side, which shares the same objects in the same order. */
  share(own: object): void {
    const id = --this.#sharedId;
    store(this.#sent, id, { value: own, times: Infinity });
    store(this.#received, id, { id, times: Infinity, standIn: () => own });
    apply(weakSet, this.#otherIds, [own, id]);
  }

  /** Works on what `object` is on the other side: what it stands for, or the counterpart of a shared one. */
  handlerOf(object: object): StandIn {
    return new StandIn(this, apply(weakGet, this.#otherIds, [object])!);
  }

  /** Lets what `make` gives stand for what `proxy` stands for. */
  replaceStandIn(proxy: object, make: (handler: StandIn) => object): object {
    const id = apply(weakGet, this.#otherIds, [proxy])!;
    const standIn = make(this.handlerOf(proxy));
    store(this.#received, id, { id, times: Infinity, standIn: () => standIn });
    apply(weakSet, this.#otherIds, [standIn, id]);
    return standIn;
  }

  request(operation: number, id: number, values: readonly unknown[]): unknown {
    this.#sweep();
    const line = this.#line;
    line.begin();
    line.put(operation);
    line.put(id);
    this.#sendList(values);
    line.run();
    const isThrown = line.take() === 1;
    const hasJobs = line.take() === 1;
    const value = this.#receive();
    if (hasJobs) line.noteJobs();
    if (isThrown) throw value;
    return value;
  }

  /** Answers the request in the line, whose operation is taken. */
  serve(operation: number): void {
    const line = this.#line;
    const id = line.take();
    const values = this.#receive() as readonly unknown[];
    this.#sweep();
    let isThrown = 0;
    let value: unknown;
    try {
      value = id === NO_OBJECT ? this.#answer(operation, values) : this.#perform(operation, id, values);
    } catch (error) {
      isThrown = 1;
      value = error;
    }
    line.begin();
    line.put(isThrown);
    line.put(line.hasJobs() ? 1 : 0);
    this.#send(value);
  }

  #perform(operation: number, id: number, values: readonly any[]): unknown {
    const sent = lookUp(this.#sent, id)!;
    const target = sent.value as any;
    switch (operation) {
      case GET:
        return get(target, values[0], values[1]);
      case SET:
        return set(target, values[0], values[1], values[2]);
      case HAS:
        return has(target, values[0]);
      case DELETE:
        return deleteProperty(target, values[0]);
      case KEYS:
        return new Elements(ownKeys(target));
      case DESCRIPTOR: {
        const descriptor = getOwnPropertyDescriptor(target, values[0]);
        return descriptor && new Elements(fieldsOf(descriptor));
      }
      case DEFINE:
        return defineProperty(target, values[0], descriptorOf(values[1]));
      case PROTOTYPE:
        return getPrototypeOf(target);
      case SET_PROTOTYPE:
        return setPrototypeOf(target, values[0]);
      case IS_EXTENSIBLE:
        return isExtensible(target);
      case PREVENT_EXTENSIONS:
        return preventExtensions(target);
      case CALL:
        return apply(target, values[0], values[1]);
      case CONSTRUCT:
        return construct(target, values[1], values[0]);
      case RELEASE:
        sent.times -= values[0];
        if (sent.times === 0) {
          apply(mapDelete, this.#sent, [id]);
          apply(mapDelete, this.#ids, [target]);
        }
    }
    return undefined;
  }

  #sendList(values: readonly unknown[]): void {
    this.#line.put(LIST);
    this.#line.put(values.length);
    for (let i = 0; i < values.length; i++) this.#send(values[i]);
  }

  #send(value: any): void {
    const line = this.#line;
    switch (typeof value) {
      case "undefined":
        line.put(UNDEFINED);
        break;
      case "boolean":
        line.put(value ? TRUE : FALSE);
        break;
      case "number":
        line.put(NUMBER);
        line.put(value);
        break;
      case "string":
        line.put(TEXT);
        line.putText(value);
        break;
      case "bigint":
        line.put(BIGINT);
        line.putText(textOf(value));
        break;
      case "symbol":
        this.#sendSymbol(value);
        break;
      default:
        this.#sendObject(value);
    }
  }

  #sendObject(value: object | null): void {
    if (value === null) {
      this.#line.put(NULL);
      return;
    }
    const elements = Elements.of(value);
    if (elements) this.#sendList(elements);
    else this.#sendReference(value);
  }

  #sendSymbol(symbol: symbol): void {
    const line = this.#line;
    const key = keyOfSymbol(symbol);
    let place = 0;
    while (place < SYMBOLS.length && SYMBOLS[place] !== symbol) place++;
    if (place < SYMBOLS.length) {
      line.put(SHARED_SYMBOL);
      line.put(place);
    } else if (key === undefined) this.#sendReference(symbol);
    else {
      line.put(REGISTERED_SYMBOL);
      line.putText(key);
    }
  }

  #sendReference(value: object | symbol): void {
    const line = this.#line;
    const other = apply(weakGet, this.#otherIds, [value]);
    if (other !== undefined) {
      line.put(YOURS);
      line.put(other);
      return;
    }
    let id = lookUp(this.#ids, value);
    if (id === undefined) {
      id = this.#nextId++;
      store(this.#ids, value, id);
      store(this.#sent, id, { value, times: 0 });
    }
    lookUp(this.#sent, id)!.times++;
    if (typeof value === "symbol") {
      line.put(SYMBOL);
      line.put(id);
      this.#send(value.description);
      return;
    }
    line.put(MINE);
    line.put(id);
    line.put(kindOf(value));
  }

  #receive(): unknown {
    const line = this.#line;
    switch (line.take()) {
      case NULL:
        return null;
      case FALSE:
        return false;
      case TRUE:
        return true;
      case NUMBER:
        return line.take();
      case TEXT:
        return line.takeText();
      case BIGINT:
        return BigIntOf(line.takeText());
      case SHARED_SYMBOL:
        return SYMBOLS[line.take()];
      case REGISTERED_SYMBOL:
        return registeredSymbol(line.takeText());
      case SYMBOL:
        return this.#receiveSymbol(line.take());
      case MINE:
        return this.#standInOf(line.take(), line.take());
      case YOURS:
        return lookUp(this.#sent, line.take())!.value;
      case LIST: {
        const count = line.take();
        const values: unknown[] = [];
        for (let i = 0; i < count; i++) values[i] = this.#receive();
        return values;
      }
    }
    return undefined;
  }

  /** Symbols have no stand-ins that something could find unused, so they stay. */
  #receiveSymbol(id: number): symbol {
    const description = this.#receive() as string | undefined;
    const known = lookUp(this.#received, id);
    if (known) return known.standIn() as unknown as symbol;
    const symbol = symbolOf(description);
    store(this.#received, id, { id, times: 1, standIn: () => symbol });
    apply(weakSet, this.#otherIds, [symbol, id]);
    return symbol;
  }

  #standInOf(id: number, kind: number): object {
    const known = lookUp(this.#received, id);
    const standIn = known?.standIn();
    if (standIn) {
      known!.times++;
      return standIn;
    }
    // A bound function can be called and constructed, and it has no property that a proxy would have to keep.
    const shadow = kind === CALLABLE ? apply(bind, shadowed, [undefined]) : kind === ARRAY ? [] : {};
    const proxy = new ProxyClass(shadow, new StandIn(this, id));
    const received = this.#keep(id, proxy);
    // The other side also counts how often it sent the object while there was another stand-in.
    if (known) received.times += known.times;
    store(this.#received, id, received);
    apply(weakSet, this.#otherIds, [proxy, id]);
    return proxy;
  }

  /** Forgets the stand-ins that nothing uses, once there are twice as many as the last time left. */
  #sweep(): void {
    const received = this.#received;
    if (received.size < this.#sweepAt) return;
    this.#sweepAt = Infinity;
    apply(mapForEach, received, [
      ({ id, times, standIn }: Received) => {
        if (standIn()) return;
        apply(mapDelete, received, [id]);
        this.request(RELEASE, id, [times]);
      },
    ]);
    this.#sweepAt = 2 * received.size + SWEEP_FROM;
  }
}

function shadowed(): void {}

/**
 * The handler of the proxy for the object `id` of the other side. The proxy's own target is a shadow, of which a proxy
 * must tell the truth: so it gets each property that cannot change any more, and all of them where none can be added.
 */
export class StandIn implements ProxyHandler<any> {
  readonly #membrane: Membrane;
  readonly #id: number;
  constructor(membrane: Membrane, id: number) {
    this.#membrane = membrane;
    this.#id = id;
  }
  #request(operation: number, values: readonly unknown[]): any {
    return this.#membrane.request(operation, this.#id, values);
  }
  /** Whether the lookup of `key` found nothing because the other side has not got it yet. It has it then. */
  #getsAddition(key: PropertyKey): boolean {
    const additions = this.#membrane.additions;
    if (!additions?.isNew(key) || this.#request(HAS, [key])) return false;
    additions.add(key);
    return true;
  }
  get(_: object, key: PropertyKey, receiver: unknown): unknown {
    this.#membrane.additions?.refresh(key);
    const value = this.#request(GET, [key, receiver]);
    return value === undefined && this.#getsAddition(key) ? this.#request(GET, [key, receiver]) : value;
  }
  set(_: object, key: PropertyKey, value: unknown, receiver: unknown): boolean {
    this.#membrane.additions?.refresh(key);
    this.#getsAddition(key);
    return this.#request(SET, [key, value, receiver]);
  }
  has(_: object, key: PropertyKey): boolean {
    this.#membrane.additions?.refresh(key);
    return this.#request(HAS, [key]) || (this.#getsAddition(key) && this.#request(HAS, [key]));
  }
  deleteProperty(_: object, key: PropertyKey): boolean {
    return this.#request(DELETE, [key]);
  }
  ownKeys(_: object): (string | symbol)[] {
    return this.#request(KEYS, []);
  }
  getOwnPropertyDescriptor(shadow: object, key: PropertyKey): PropertyDescriptor | undefined {
    const fields = this.#request(DESCRIPTOR, [key]);
    if (fields === undefined) return undefined;
    const descriptor = descriptorOf(fields);
    if (!descriptor.configurable) defineProperty(shadow, key, descriptor);
    return descriptor;
  }
  defineProperty(shadow: object, key: PropertyKey, descriptor: PropertyDescriptor): boolean {
    const isDefined = this.#request(DEFINE, [key, new Elements(fieldsOf(descriptor))]);
    if (isDefined && descriptor.configurable === false) this.getOwnPropertyDescriptor(shadow, key);
    return isDefined;
  }
  getPrototypeOf(_: object): object | null {
    return this.#request(PROTOTYPE, []);
  }
  setPrototypeOf(_: object, prototype: object | null): boolean {
    return this.#request(SET_PROTOTYPE, [prototype]);
  }
  isExtensible(shadow: object): boolean {
    const answer = this.#request(IS_EXTENSIBLE, []);
    if (!answer) this.#close(shadow);
    return answer;
  }
  preventExtensions(shadow: object): boolean {
    const answer = this.#request(PREVENT_EXTENSIONS, []);
    if (answer) this.#close(shadow);
    return answer;
  }
  apply(_: object, self: unknown, values: readonly unknown[]): unknown {
    return this.#request(CALL, [self, new Elements(values)]);
  }
  construct(_: object, values: readonly unknown[], newTarget: Function): object {
    return this.#request(CONSTRUCT, [newTarget, new Elements(values)]);
  }
  #close(shadow: object): void {
    if (!isExtensible(shadow)) return;
    const keys = this.ownKeys(shadow);
    for (let i = 0; i < keys.length; i++)
      defineProperty(shadow, keys[i]!, this.getOwnPropertyDescriptor(shadow, keys[i]!)!);
    setPrototypeOf(shadow, this.getPrototypeOf(shadow));
    preventExtensions(shadow);
  }
}
