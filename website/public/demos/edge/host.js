// src/runtime/native-microtask-checkpoint.ts
function scheduleNativeMicrotaskCheckpoint(exports) {
  const pending = exports?.__microtasks_pending;
  const drain = exports?.__drain_microtasks;
  if (typeof pending !== "function" || typeof drain !== "function") return;
  if (pending() === 0) return;
  queueMicrotask(() => {
    if (pending() !== 0) drain();
  });
}

// src/runtime/contracts/realm-error-family.ts
var ES5_ERROR_CONSTRUCTORS = [
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
];
var NATIVE_ERROR_CONSTRUCTORS = Object.freeze([...ES5_ERROR_CONSTRUCTORS, "AggregateError", "SuppressedError"]);
var ERROR_STACK = "stack";
var ERROR_STACK_GETTER_ID = `%get Error.prototype.${ERROR_STACK}%`;
var ERROR_STACK_SETTER_ID = `%set Error.prototype.${ERROR_STACK}%`;
var ERROR_CAPTURE_STACK_TRACE = "captureStackTrace";
var ERROR_CAPTURE_STACK_TRACE_ID = `%Error.${ERROR_CAPTURE_STACK_TRACE}%`;
var NATIVE_ERROR_TAGS = Object.freeze({ TypeError: -11, RangeError: -12, SyntaxError: -13 });

// src/runtime/thrown-value.ts
function hostError(name, message) {
  let error;
  if (name === "AggregateError" && typeof AggregateError === "function") error = new AggregateError([], message);
  else {
    const isBuiltIn = ES5_ERROR_CONSTRUCTORS.includes(name);
    error = new (isBuiltIn ? globalThis[name] : Error)(message);
  }
  if (error.name !== name) Object.defineProperty(error, "name", { value: name, configurable: true, writable: true });
  return error;
}

// src/shared/contracts/value-bridge-abi.ts
var VALUE_BRIDGE_PREFIX = "__js2b_";
var VALUES_BEGIN = `${VALUE_BRIDGE_PREFIX}begin`;
var VALUES_END = `${VALUE_BRIDGE_PREFIX}release`;
var PLAIN_NUMBERS_PREFIX = `${VALUE_BRIDGE_PREFIX}plain_`;
var RUN_REALM_JOBS = `${VALUE_BRIDGE_PREFIX}run_realm_jobs`;
var RUN_JOBS = `${VALUE_BRIDGE_PREFIX}run_jobs`;
var RESUME_REALM = `${VALUE_BRIDGE_PREFIX}resume_realm`;
var RESUME = `${VALUE_BRIDGE_PREFIX}resume`;
var TEXT_CALLS = {
  /** `(length) -> string`: a string that is still to be filled. */
  create: `${VALUE_BRIDGE_PREFIX}new_text`,
  /** `(string, index, number)`: stores the number's low 16 bits. */
  put: `${VALUE_BRIDGE_PREFIX}put_unit`,
  /** `(string, index) -> number`: NaN past the end. */
  unitAt: `${VALUE_BRIDGE_PREFIX}unit_at`,
};
var TEXT_CALL_TYPES = `function ${TEXT_CALLS.create}(n) { return ""; }
function ${TEXT_CALLS.put}(t, i, c) {}
function ${TEXT_CALLS.unitAt}(t, i) { return 0; }
`;
var TEXT_PACK = 3;
function isValueBridgeName(name) {
  return name.startsWith(VALUE_BRIDGE_PREFIX);
}
var VALUE_KIND = {
  undefined: 0,
  null: 1,
  boolean: 2,
  number: 3,
  string: 4,
  bigint: 5,
  function: 6,
  symbol: 7,
  array: 8,
  object: 9,
  error: 10,
  map: 11,
  set: 12,
  date: 13,
  promise: 14,
  bytes: 15,
  regexp: 16,
};
var VALUE_BRIDGE_WRAPPER = new RegExp(`^${VALUE_BRIDGE_PREFIX}(call|rest|scalar)_([A-Za-z0-9]+)_(.*)$`);
var TYPED_ARRAY_NAMES = [
  "Uint8Array",
  "Uint8ClampedArray",
  "Int8Array",
  "Uint16Array",
  "Int16Array",
  "Uint32Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
];

// src/shared/contracts/text-copy-abi.ts
var ADDRESS_CALL = `${VALUE_BRIDGE_PREFIX}address_of_text`;
var TEXT_MEMORY = "memory";
var MAILBOX_CALLS = {
  receive: `${VALUE_BRIDGE_PREFIX}receive_text`,
  send: `${VALUE_BRIDGE_PREFIX}send_text`,
};
var MAILBOX = "mailbox";

// src/runtime/value-bridge-text.ts
var TEXT_CHUNK = 1024 * TEXT_PACK;
function joined(length, units) {
  let text = "";
  for (let start = 0; start < length; start += TEXT_CHUNK) {
    text += String.fromCharCode.apply(null, units(start, Math.min(length - start, TEXT_CHUNK)));
  }
  return text;
}
function byUnit(helper) {
  const [start, push, open, unitAt] = ["text_start", "text_push", "text_open", "text_unit"].map(helper);
  return {
    write(text) {
      start();
      for (let index = 0; index < text.length; index++) push(text.charCodeAt(index));
    },
    read: (handle) =>
      joined(open(handle), (from, count) => Array.from({ length: count }, (_, index) => unitAt(from + index))),
  };
}
function byPack(helper) {
  const [start, put, putPack] = ["text_start", "text_put", "text_put_pack"].map(helper);
  const [open, unitAt, packAt] = ["text_open", "text_unit", "text_pack"].map(helper);
  const unitsAt = (from, count) => {
    const units = new Array(count);
    let index = 0;
    for (; index + TEXT_PACK <= count; index += TEXT_PACK) {
      const pack = packAt(from + index);
      const rest = pack / 65536;
      units[index] = pack & 65535;
      units[index + 1] = rest & 65535;
      units[index + 2] = (rest / 65536) | 0;
    }
    for (; index < count; index++) units[index] = unitAt(from + index);
    return units;
  };
  return {
    write(text) {
      start(text.length);
      let index = 0;
      for (; index + TEXT_PACK <= text.length; index += TEXT_PACK) {
        const second = text.charCodeAt(index + 1) + text.charCodeAt(index + 2) * 65536;
        putPack(index, text.charCodeAt(index) + second * 65536);
      }
      for (; index < text.length; index++) put(index, text.charCodeAt(index));
    },
    read: (handle) => joined(open(handle), unitsAt),
  };
}
function byMailbox(helper, mailbox) {
  const [receive, send] = ["text_receive", "text_send"].map(helper);
  return {
    write(text) {
      mailbox.value = text;
      receive(text.length);
    },
    read(handle) {
      send(handle);
      const text = mailbox.value;
      mailbox.value = null;
      return text;
    },
  };
}
function utf16Decoder() {
  try {
    return new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true });
  } catch {
    return void 0;
  }
}
function byMemory(helper, memory) {
  const [create, open, address] = ["text_create", "text_open", "text_address"].map(helper);
  const decoder = utf16Decoder();
  const textOf = (own) => {
    try {
      if (decoder) return decoder.decode(own);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    return joined(own.length, (from, count) => own.subarray(from, from + count));
  };
  let units = new Uint16Array();
  const locate = (at) => {
    if (units.buffer !== memory.buffer) units = new Uint16Array(memory.buffer);
    return at / 2;
  };
  return {
    write(text) {
      const first = locate(create(text.length));
      for (let index = 0; index < text.length; index++) units[first + index] = text.charCodeAt(index);
    },
    read(handle) {
      const length = open(handle);
      const first = locate(address());
      return textOf(units.subarray(first, first + length));
    },
  };
}
function textTransfer(exports) {
  const helper = (name) => exports[VALUE_BRIDGE_PREFIX + name];
  const [memory, mailbox] = [TEXT_MEMORY, MAILBOX].map(helper);
  if (memory) return byMemory(helper, memory);
  if (mailbox) return byMailbox(helper, mailbox);
  return helper("text_pack") ? byPack(helper) : byUnit(helper);
}

// src/runtime/value-bridge.ts
function typeName(value) {
  return typeof value === "object" ? Object.prototype.toString.call(value).slice(8, -1) : typeof value;
}
function asTypedArray(value, name) {
  if (value instanceof Promise) return value.then((settled) => asTypedArray(settled, name));
  return Array.isArray(value) ? globalThis[name].from(value) : value;
}
function passedCount(args) {
  let count = args.length;
  while (count > 0 && args[count - 1] === void 0) count--;
  return count;
}
var bridges = /* @__PURE__ */ new WeakMap();
var ValueBridge = class {
  constructor(exports) {
    this.exports = exports;
    bridges.set(exports, this);
    this.texts = textTransfer(exports);
  }
  pending = [];
  depth = 0;
  texts;
  /** An export of the bridge; the module has only those that its source needs. */
  helper(name) {
    return this.exports[VALUE_BRIDGE_PREFIX + name];
  }
  invoke(name, ...args) {
    return this.helper(name)(...args);
  }
  /** A value of a built-in the module's source never names has no builder there. */
  build(name, value, ...args) {
    if (!this.helper(name)) {
      throw new TypeError(`This Wasm module cannot take a ${typeName(value)}: its source does not use that type`);
    }
    return this.invoke(name, ...args);
  }
  call(wrapper, hasRest, result, args) {
    return this.withValues(() => {
      const value = this.callWithValues(wrapper, hasRest, args);
      return result === "any" ? value : asTypedArray(value, result);
    });
  }
  /** The values that `carry` names stay until the outermost of such calls ends: JavaScript may call from within one. */
  withValues(carry) {
    if (this.depth === 0) this.exports[VALUES_BEGIN]?.();
    this.depth++;
    try {
      return carry();
    } finally {
      if (--this.depth === 0) this.release();
    }
  }
  callWithValues(wrapper, hasRest, args) {
    const count = passedCount(args);
    const seen = /* @__PURE__ */ new Map();
    const params = [];
    const slots = wrapper.length - 1;
    const restAt = hasRest ? slots - 1 : slots;
    for (let index = 0; index < slots; index++) {
      params.push(this.toModule(index < restAt ? args[index] : args.slice(index), seen));
    }
    const handle = this.run(wrapper, count, ...params);
    const threw = this.invoke("take_threw") === 1;
    const value = this.toHost(handle, /* @__PURE__ */ new Map());
    this.checkpoint();
    if (threw) throw value;
    return value;
  }
  /** Says so when a program on the IR path reaches a gap in that path's own runtime: it traps there. */
  run(code, ...args) {
    try {
      return code(...args);
    } catch (error) {
      const onIrPath = VALUES_END in this.exports;
      if (!onIrPath || !(error instanceof WebAssembly.RuntimeError) || !/unreachable/i.test(error.message)) throw error;
      throw new Error("The program reached something that the IR path cannot compile yet", { cause: error });
    }
  }
  /** The typed form: only strings need carrying, every other argument crosses as it is. */
  callScalar(wrapper, types, args) {
    const count = passedCount(args);
    const params = Array.from(types.slice(0, -1), (type, index) => {
      const omitted = index >= count && type === type.toUpperCase();
      if (type.toLowerCase() !== "s") return omitted ? 0 : args[index];
      const text = omitted ? "" : args[index];
      if (typeof text !== "string") throw new TypeError(`Argument ${index + 1} must be a string, got ${typeof text}`);
      this.texts.write(text);
      return this.invoke("text_end");
    });
    const result = wrapper(count, ...params);
    this.checkpoint();
    if (types.endsWith("s")) return this.texts.read(result);
    return types.endsWith("b") ? result !== 0 : result;
  }
  toModule(value, seen) {
    switch (typeof value) {
      case "undefined":
        return this.invoke("from_undefined");
      case "number":
        return this.invoke("from_number", value);
      case "boolean":
        return this.invoke("from_boolean", value ? 1 : 0);
      case "string":
        this.texts.write(value);
        return this.invoke("text_end");
      case "bigint":
        this.texts.write(String(value));
        return this.build("bigint", value);
      case "object":
        return value === null ? this.invoke("from_null") : (seen.get(value) ?? this.objectToModule(value, seen));
      default:
        throw new TypeError(`This Wasm module cannot take a ${typeof value} from JavaScript`);
    }
  }
  objectToModule(value, seen) {
    const remember = (handle) => {
      seen.set(value, handle);
      return handle;
    };
    if (Array.isArray(value)) {
      const array = remember(this.invoke("array"));
      for (let index = 0; index < value.length; index++) this.invoke("push", array, this.toModule(value[index], seen));
      return array;
    }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      const name = TYPED_ARRAY_NAMES.find((candidate) => value instanceof globalThis[candidate]);
      const elements = value;
      const array = remember(this.build(`new_${name}`, value, elements.length));
      for (let index = 0; index < elements.length; index++) {
        const element = elements[index];
        this.invoke(`put_${name}`, array, index, typeof element === "bigint" ? this.toModule(element, seen) : element);
      }
      return array;
    }
    if (value instanceof Date) return remember(this.build("date", value, value.getTime()));
    if (value instanceof RegExp) {
      const [source, flags] = [this.toModule(value.source, seen), this.toModule(value.flags, seen)];
      return remember(this.build("regexp", value, source, flags));
    }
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
    if (!["Object", "Arguments"].includes(typeName(value))) {
      throw new TypeError(`This Wasm module cannot take a ${typeName(value)} from JavaScript`);
    }
    const object = remember(this.invoke("object"));
    for (const key of Object.keys(value)) {
      this.invoke("set", object, this.toModule(key, seen), this.toModule(value[key], seen));
    }
    return object;
  }
  elements(handle, seen, into = []) {
    const length = this.invoke("count", handle);
    for (let index = 0; index < length; index++) into.push(this.toHost(this.invoke("at", handle, index), seen));
    return into;
  }
  toHost(handle, seen) {
    const kind = this.invoke("kind", handle);
    switch (kind) {
      case VALUE_KIND.undefined:
        return void 0;
      case VALUE_KIND.null:
        return null;
      case VALUE_KIND.boolean:
        return this.invoke("number", handle) === 1;
      case VALUE_KIND.number:
        return this.invoke("number", handle);
      case VALUE_KIND.string:
        return this.texts.read(handle);
      case VALUE_KIND.bigint:
        return BigInt(this.texts.read(handle));
      case VALUE_KIND.symbol:
      case VALUE_KIND.function:
        throw new TypeError(
          `This Wasm module cannot hand a ${kind === VALUE_KIND.symbol ? "symbol" : "function"} to JavaScript`,
        );
      default:
        return seen.has(handle) ? seen.get(handle) : this.objectToHost(kind, handle, seen);
    }
  }
  objectToHost(kind, handle, seen) {
    const remember = (value) => {
      seen.set(handle, value);
      return value;
    };
    switch (kind) {
      case VALUE_KIND.array:
        return this.elements(this.invoke("list", handle), seen, remember([]));
      case VALUE_KIND.bytes:
        return remember(this.typedArray(handle, seen));
      case VALUE_KIND.map: {
        const map = remember(/* @__PURE__ */ new Map());
        const entries = this.elements(this.invoke("map_entries", handle), seen);
        for (let index = 0; index < entries.length; index += 2) map.set(entries[index], entries[index + 1]);
        return map;
      }
      case VALUE_KIND.set: {
        const set = remember(/* @__PURE__ */ new Set());
        for (const item of this.elements(this.invoke("set_values", handle), seen)) set.add(item);
        return set;
      }
      case VALUE_KIND.date:
        return remember(new Date(this.invoke("date_time", handle)));
      case VALUE_KIND.regexp:
        return remember(new RegExp(this.read(handle, "source", seen), this.read(handle, "flags", seen)));
      case VALUE_KIND.promise:
        return remember(this.promise(handle));
      case VALUE_KIND.error:
        return this.error(handle, remember, seen);
      default:
        return this.properties(handle, remember({}), seen);
    }
  }
  typedArray(handle, seen) {
    const name = this.helper("view_name")?.(handle);
    return asTypedArray(this.elements(handle, seen), name === void 0 ? "Uint8Array" : this.texts.read(name));
  }
  read(handle, key, seen) {
    return this.toHost(this.invoke("get", handle, this.toModule(key, /* @__PURE__ */ new Map())), seen);
  }
  properties(handle, target, seen) {
    const keys = this.invoke("keys", handle);
    const count = this.invoke("count", keys);
    for (let index = 0; index < count; index++) {
      const key = this.invoke("at", keys, index);
      Object.defineProperty(target, this.texts.read(key), {
        value: this.toHost(this.invoke("get", handle, key), seen),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return target;
  }
  error(handle, remember, seen) {
    const name = String(this.read(handle, "name", seen));
    const error = remember(hostError(name, this.read(handle, "message", seen)));
    return this.properties(handle, error, seen);
  }
  /** The module settles its promises itself; look again after each of its microtask checkpoints. */
  promise(handle) {
    const state = this.invoke("watch", handle);
    return new Promise((resolve, reject) => {
      this.pending.push({ state, resolve, reject });
    });
  }
  /** A module that names its values by number forgets them after a call, up to the last one a promise waits for. */
  release() {
    const release = this.exports[VALUES_END];
    if (!release) return;
    const kept = this.pending.map(({ state }) => state + 1);
    release(Math.max(0, ...kept));
  }
  /** Runs the promise jobs that a call left and looks at the promises JavaScript waits for. */
  checkpoint() {
    scheduleNativeMicrotaskCheckpoint(this.exports);
    const jobs = this.exports[RUN_JOBS];
    if (jobs) this.run(jobs);
    if (this.pending.length > 0) queueMicrotask(() => this.withValues(() => this.settle()));
  }
  settle() {
    const waiting = this.pending;
    this.pending = [];
    for (const entry of waiting) {
      const done = this.invoke("watch_done", entry.state);
      if (done === 0) {
        this.pending.push(entry);
        continue;
      }
      try {
        const value = this.toHost(this.invoke("watch_value", entry.state), /* @__PURE__ */ new Map());
        (done === 1 ? entry.resolve : entry.reject)(value);
      } catch (error) {
        entry.reject(error);
      }
    }
    if (this.pending.some((entry) => !waiting.includes(entry))) this.checkpoint();
  }
};
function splitValueBridge(exports, copies) {
  const wrapped = /* @__PURE__ */ Object.create(null);
  const names = Object.keys(exports);
  const bridge = new ValueBridge(exports);
  for (const key of copies ? names : []) {
    const [, form, types, name] = VALUE_BRIDGE_WRAPPER.exec(key) ?? [];
    if (name === void 0) continue;
    wrapped[name] = (...args) =>
      form === "scalar"
        ? bridge.callScalar(exports[key], types, args)
        : bridge.call(exports[key], form === "rest", types, args);
  }
  return {
    wrapped,
    remaining: names.filter((name) => !(name in wrapped) && !isValueBridgeName(name)),
    afterCall: () => bridge.checkpoint(),
  };
}

// src/runtime/wake-host.ts
var LONGEST_DELAY = 2 ** 31 - 1;
function createWakeHost({ exports: exportsNow, afterCall, toHostError }) {
  let timer;
  const wakeAfter = (ms) => {
    clearTimeout(timer);
    if (ms !== Infinity) timer = setTimeout(wake, Math.min(Math.ceil(ms), LONGEST_DELAY));
  };
  const wake = () => {
    const exports = exportsNow();
    if (!exports) throw new Error("A timer is due in a program whose imports got no setInstance");
    try {
      exports[RESUME]();
      afterCall(exports);
    } catch (error) {
      wakeAfter(0);
      throw toHostError(error, exports);
    }
  };
  return wakeAfter;
}

// scripts/edge-demo/host.ts
async function startModule(bytes, onWake = () => {}) {
  const wakeAfter = createWakeHost({
    exports: () => instance.exports,
    afterCall: onWake,
    toHostError: (error) => error,
  });
  const { instance } = await WebAssembly.instantiate(bytes, {
    env: { __date_now: Date.now, __monotonic_now: () => performance.now(), __wake_after: wakeAfter },
  });
  return splitValueBridge(instance.exports, true).wrapped;
}
export { startModule };
