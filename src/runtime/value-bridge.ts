// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8932) The JavaScript half of the value bridge: `wrapExports` hands a call
 * to an export that `src/value-bridge-prelude.ts` wrapped over to this driver,
 * which copies the arguments into the module and the result out of it.
 */
import { scheduleNativeMicrotaskCheckpoint } from "./native-microtask-checkpoint.js";
import { hostError } from "./thrown-value.js";
import { MAILBOX } from "../shared/contracts/text-copy-abi.js";
import {
  isValueBridgeName,
  TEXT_PACK,
  TYPED_ARRAY_NAMES,
  VALUE_BRIDGE_PREFIX,
  VALUE_BRIDGE_WRAPPER,
  VALUE_KIND as K,
} from "../shared/contracts/value-bridge-abi.js";

type Exports = Record<string, any>;
type Handle = unknown;

interface PendingPromise {
  readonly state: Handle;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

function typeName(value: unknown): string {
  return typeof value === "object" ? Object.prototype.toString.call(value).slice(8, -1) : typeof value;
}

/** Gives a result, or what a promise resolves to, the typed array type its export declares. */
function asTypedArray(value: unknown, name: string): unknown {
  if (value instanceof Promise) return value.then((settled) => asTypedArray(settled, name));
  return Array.isArray(value) ? (globalThis as Exports)[name].from(value) : value;
}

/** Without trailing `undefined`s, which ask for the same as leaving the arguments out. */
function passedCount(args: readonly unknown[]): number {
  let count = args.length;
  while (count > 0 && args[count - 1] === undefined) count--;
  return count;
}

/** How many code units become a string at once: a multiple of `TEXT_PACK` that fits into one call's arguments. */
const TEXT_CHUNK = 1024 * TEXT_PACK;
/** The bridge of each module that is in use, by its exports. */
const bridges = new WeakMap<Exports, ValueBridge>();

/** To call after a call of the module that did not go through its bridge: it may have settled a promise. */
export const settleAfterCall = (exports: Exports): void => bridges.get(exports)?.checkpoint();

class ValueBridge {
  private pending: PendingPromise[] = [];

  /** Whether a call carries `TEXT_PACK` code units of a string, as on the IR path. */
  private readonly packsText: boolean;

  constructor(private readonly exports: Exports) {
    bridges.set(exports, this);
    this.packsText = this.helper("text_pack") !== undefined;
  }

  /** An export of the bridge; the module has only those that its source needs. */
  private helper(name: string): Function | undefined {
    return this.exports[VALUE_BRIDGE_PREFIX + name];
  }

  private invoke(name: string, ...args: unknown[]): any {
    return this.helper(name)!(...args);
  }

  /** A value of a built-in the module's source never names has no builder there. */
  private build(name: string, value: unknown, ...args: unknown[]): any {
    if (!this.helper(name)) {
      throw new TypeError(`This Wasm module cannot take a ${typeName(value)}: its source does not use that type`);
    }
    return this.invoke(name, ...args);
  }

  call(wrapper: Function, hasRest: boolean, result: string, args: readonly unknown[]): unknown {
    try {
      const value = this.callWithValues(wrapper, hasRest, args);
      return result === "any" ? value : asTypedArray(value, result);
    } finally {
      this.release();
    }
  }

  private callWithValues(wrapper: Function, hasRest: boolean, args: readonly unknown[]): unknown {
    const count = passedCount(args);
    const seen = new Map<object, Handle>();
    const params: Handle[] = [];
    const slots = wrapper.length - 1;
    const restAt = hasRest ? slots - 1 : slots;
    for (let index = 0; index < slots; index++) {
      params.push(this.toModule(index < restAt ? args[index] : args.slice(index), seen));
    }
    const handle = this.run(wrapper, count, ...params);
    const threw = this.invoke("take_threw") === 1;
    const value = this.toHost(handle, new Map());
    this.checkpoint();
    if (threw) throw value;
    return value;
  }

  /** Says so when a program on the IR path reaches a gap in that path's own runtime: it traps there. */
  private run(code: Function, ...args: unknown[]): Handle {
    try {
      return code(...args);
    } catch (error) {
      // Only that path's bridge runs the module's jobs.
      const onIrPath = this.helper("run_jobs") !== undefined;
      if (!onIrPath || !(error instanceof WebAssembly.RuntimeError) || !/unreachable/i.test(error.message)) throw error;
      throw new Error("The program reached something that the IR path cannot compile yet", { cause: error });
    }
  }

  /** The typed form: only strings need carrying, every other argument crosses as it is. */
  callScalar(wrapper: Function, types: string, args: readonly unknown[]): unknown {
    const count = passedCount(args);
    const params = Array.from(types.slice(0, -1), (type, index) => {
      const omitted = index >= count && type === type.toUpperCase();
      if (type.toLowerCase() !== "s") return omitted ? 0 : args[index];
      const text = omitted ? "" : args[index];
      if (typeof text !== "string") throw new TypeError(`Argument ${index + 1} must be a string, got ${typeof text}`);
      this.openText(text);
      return this.invoke("text_end");
    });
    const result = wrapper(count, ...params);
    this.checkpoint();
    if (types.endsWith("s")) return this.text(result);
    return types.endsWith("b") ? result !== 0 : result;
  }

  /** Where a whole string crosses in one call (#9314). */
  private get mailbox(): WebAssembly.Global | undefined {
    return this.exports[VALUE_BRIDGE_PREFIX + MAILBOX];
  }

  private openText(text: string): void {
    const { mailbox } = this;
    if (mailbox) {
      mailbox.value = text;
      this.invoke("text_receive", text.length);
      return;
    }
    this.invoke("text_start", text.length);
    if (!this.packsText) {
      for (let index = 0; index < text.length; index++) this.invoke("text_push", text.charCodeAt(index));
      return;
    }
    const put = this.helper("text_put")!;
    const putPack = this.helper("text_put_pack")!;
    let index = 0;
    for (; index + TEXT_PACK <= text.length; index += TEXT_PACK) {
      const second = text.charCodeAt(index + 1) + text.charCodeAt(index + 2) * 65536;
      putPack(index, text.charCodeAt(index) + second * 65536);
    }
    for (; index < text.length; index++) put(index, text.charCodeAt(index));
  }

  private toModule(value: unknown, seen: Map<object, Handle>): Handle {
    switch (typeof value) {
      case "undefined":
        return this.invoke("from_undefined");
      case "number":
        return this.invoke("from_number", value);
      case "boolean":
        return this.invoke("from_boolean", value ? 1 : 0);
      case "string":
        this.openText(value);
        return this.invoke("text_end");
      case "bigint":
        this.openText(String(value));
        return this.build("bigint", value);
      case "object":
        return value === null ? this.invoke("from_null") : (seen.get(value) ?? this.objectToModule(value, seen));
      default:
        throw new TypeError(`This Wasm module cannot take a ${typeof value} from JavaScript`);
    }
  }

  private objectToModule(value: object, seen: Map<object, Handle>): Handle {
    const remember = (handle: Handle): Handle => {
      seen.set(value, handle);
      return handle;
    };
    if (Array.isArray(value)) {
      const array = remember(this.invoke("array"));
      for (let index = 0; index < value.length; index++) this.invoke("push", array, this.toModule(value[index], seen));
      return array;
    }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      const name = TYPED_ARRAY_NAMES.find((candidate) => value instanceof globalThis[candidate])!;
      const elements = value as unknown as ArrayLike<number | bigint>;
      const array = remember(this.build(`new_${name}`, value, elements.length));
      for (let index = 0; index < elements.length; index++) {
        const element = elements[index]!;
        this.invoke(`put_${name}`, array, index, typeof element === "bigint" ? this.toModule(element, seen) : element);
      }
      return array;
    }
    if (value instanceof Date) return remember(this.build("date", value, value.getTime()));
    if (value instanceof Map) {
      const map = remember(this.build("map", value));
      for (const [key, item] of value) this.invoke("map_set", map, this.toModule(key, seen), this.toModule(item, seen));
      return map;
    }
    if (value instanceof Set) {
      const set = remember(this.build("new_set", value));
      for (const item of value) this.invoke("set_add", set, this.toModule(item, seen));
      return set;
    }
    // An `arguments` object and a class instance cross as their own properties; another built-in would lose its value.
    if (!["Object", "Arguments"].includes(typeName(value))) {
      throw new TypeError(`This Wasm module cannot take a ${typeName(value)} from JavaScript`);
    }
    const object = remember(this.invoke("object"));
    for (const key of Object.keys(value)) {
      this.invoke("set", object, this.toModule(key, seen), this.toModule((value as Exports)[key], seen));
    }
    return object;
  }

  private text(handle: Handle): string {
    const { mailbox } = this;
    if (mailbox) {
      this.invoke("text_send", handle);
      const text = mailbox.value;
      mailbox.value = null;
      return text;
    }
    const length = this.invoke("text_open", handle) as number;
    let text = "";
    for (let start = 0; start < length; start += TEXT_CHUNK) {
      text += String.fromCharCode(...this.units(start, Math.min(length - start, TEXT_CHUNK)));
    }
    return text;
  }

  /** `count` code units of the open text from `start` on. */
  private units(start: number, count: number): number[] {
    const units = new Array<number>(count);
    let index = 0;
    if (this.packsText) {
      const packAt = this.helper("text_pack")!;
      for (; index + TEXT_PACK <= count; index += TEXT_PACK) {
        const pack = packAt(start + index) as number;
        const rest = pack / 65536;
        units[index] = pack & 0xffff;
        units[index + 1] = rest & 0xffff;
        // `| 0` keeps the array one of small integers, which becomes a string twice as fast.
        units[index + 2] = (rest / 65536) | 0;
      }
    }
    const unitAt = this.helper("text_unit")!;
    for (; index < count; index++) units[index] = unitAt(start + index);
    return units;
  }

  private elements(handle: Handle, seen: Map<Handle, unknown>, into: unknown[] = []): unknown[] {
    const length = this.invoke("count", handle) as number;
    for (let index = 0; index < length; index++) into.push(this.toHost(this.invoke("at", handle, index), seen));
    return into;
  }

  private toHost(handle: Handle, seen: Map<Handle, unknown>): unknown {
    const kind = this.invoke("kind", handle) as number;
    switch (kind) {
      case K.undefined:
        return undefined;
      case K.null:
        return null;
      case K.boolean:
        return this.invoke("number", handle) === 1;
      case K.number:
        return this.invoke("number", handle);
      case K.string:
        return this.text(handle);
      case K.bigint:
        return BigInt(this.text(handle));
      case K.symbol:
      case K.function:
        throw new TypeError(
          `This Wasm module cannot hand a ${kind === K.symbol ? "symbol" : "function"} to JavaScript`,
        );
      default:
        return seen.has(handle) ? seen.get(handle) : this.objectToHost(kind, handle, seen);
    }
  }

  private objectToHost(kind: number, handle: Handle, seen: Map<Handle, unknown>): unknown {
    const remember = <T>(value: T): T => {
      seen.set(handle, value);
      return value;
    };
    switch (kind) {
      case K.array:
        return this.elements(this.invoke("list", handle), seen, remember([]));
      case K.bytes:
        return remember(this.typedArray(handle, seen));
      case K.map: {
        const map = remember(new Map());
        const entries = this.elements(this.invoke("map_entries", handle), seen);
        for (let index = 0; index < entries.length; index += 2) map.set(entries[index], entries[index + 1]);
        return map;
      }
      case K.set: {
        const set = remember(new Set());
        for (const item of this.elements(this.invoke("set_values", handle), seen)) set.add(item);
        return set;
      }
      case K.date:
        return remember(new Date(this.invoke("date_time", handle)));
      case K.promise:
        return remember(this.promise(handle));
      case K.error:
        return this.error(handle, remember, seen);
      default:
        return this.properties(handle, remember({}), seen);
    }
  }

  private typedArray(handle: Handle, seen: Map<Handle, unknown>): unknown {
    const name = this.helper("view_name")?.(handle);
    return asTypedArray(this.elements(handle, seen), name === undefined ? "Uint8Array" : this.text(name));
  }

  private read(handle: Handle, key: string, seen: Map<Handle, unknown>): unknown {
    return this.toHost(this.invoke("get", handle, this.toModule(key, new Map())), seen);
  }

  private properties<T extends object>(handle: Handle, target: T, seen: Map<Handle, unknown>): T {
    const keys = this.invoke("keys", handle);
    const count = this.invoke("count", keys) as number;
    for (let index = 0; index < count; index++) {
      const key = this.invoke("at", keys, index);
      Object.defineProperty(target, this.text(key), {
        value: this.toHost(this.invoke("get", handle, key), seen),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return target;
  }

  private error(handle: Handle, remember: (value: Error) => Error, seen: Map<Handle, unknown>): Error {
    const name = String(this.read(handle, "name", seen));
    const error = remember(hostError(name, this.read(handle, "message", seen) as string));
    return this.properties(handle, error, seen);
  }

  /** The module settles its promises itself; look again after each of its microtask checkpoints. */
  private promise(handle: Handle): Promise<unknown> {
    const state = this.invoke("watch", handle);
    return new Promise((resolve, reject) => {
      this.pending.push({ state, resolve, reject });
    });
  }

  /** A module that names its values by number forgets them after a call, up to the last one a promise waits for. */
  private release(): void {
    const release = this.helper("release");
    if (!release) return;
    const kept = this.pending.map(({ state }) => (state as number) + 1);
    release(Math.max(0, ...kept));
  }

  /** Runs the promise jobs that a call left and looks at the promises JavaScript waits for. */
  checkpoint(): void {
    scheduleNativeMicrotaskCheckpoint(this.exports);
    const jobs = this.helper("run_jobs");
    if (jobs) this.run(jobs);
    if (this.pending.length > 0) queueMicrotask(() => this.settle());
  }

  private settle(): void {
    const waiting = this.pending;
    this.pending = [];
    for (const entry of waiting) {
      const done = this.invoke("watch_done", entry.state) as number;
      if (done === 0) {
        this.pending.push(entry);
        continue;
      }
      try {
        const value = this.toHost(this.invoke("watch_value", entry.state), new Map());
        (done === 1 ? entry.resolve : entry.reject)(value);
      } catch (error) {
        entry.reject(error);
      }
    }
    // A settled promise can hold another one, which nothing has looked at yet.
    if (this.pending.some((entry) => !waiting.includes(entry))) this.checkpoint();
    this.release();
  }
}

/**
 * Splits a module's exports: `wrapped` holds the bridged ones by their public names, `remaining` the names that
 * `wrapExports` treats as before. The bridge copies values, so a caller that asked for handles or live views gets
 * the module's own exports. A call of a remaining export has to be followed by `afterCall`: it may have settled a
 * promise that an earlier call answered.
 */
export function splitValueBridge(
  exports: Exports,
  copies: boolean,
): { wrapped: Record<string, any>; remaining: string[]; afterCall: () => void } {
  const wrapped: Record<string, any> = Object.create(null);
  const names = Object.keys(exports);
  const bridge = new ValueBridge(exports);
  for (const key of copies ? names : []) {
    const [, form, types, name] = VALUE_BRIDGE_WRAPPER.exec(key) ?? [];
    if (name === undefined) continue;
    wrapped[name] = (...args: unknown[]) =>
      form === "scalar"
        ? bridge.callScalar(exports[key], types!, args)
        : bridge.call(exports[key], form === "rest", types!, args);
  }
  return {
    wrapped,
    remaining: names.filter((name) => !(name in wrapped) && !isValueBridgeName(name)),
    afterCall: () => bridge.checkpoint(),
  };
}
