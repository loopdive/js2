const { Worker } = require("node:worker_threads");
const said = [];
const show = (v) => {
  try {
    return describe(v);
  } catch (e) {
    return "!" + e.message;
  }
};
function describe(v) {
  if (typeof v === "bigint") return v + "n";
  if (typeof v !== "object" || v === null) return Object.is(v, -0) ? "-0" : (JSON.stringify(v) ?? "undefined");
  if (v instanceof Date) return "Date " + v.getTime();
  if (v instanceof RegExp) return "RegExp " + v;
  if (v instanceof Error) return v.constructor.name + " " + v.name + " " + v.message + " " + show(v.cause);
  if (v instanceof Map) return "Map{" + [...v].map(([a, b]) => show(a) + "=>" + show(b)).join() + "}";
  if (v instanceof Set) return "Set{" + [...v].map(show).join() + "}";
  if (v instanceof ArrayBuffer) return "AB" + v.byteLength + "/" + v.maxByteLength + "[" + [...new Uint8Array(v)] + "]";
  if (v instanceof SharedArrayBuffer) return "SAB" + v.byteLength;
  if (v instanceof DataView) return "DV" + v.byteOffset + "," + v.byteLength;
  if (ArrayBuffer.isView(v))
    return v[Symbol.toStringTag] + v.byteOffset + "[" + [...v].map(String) + "]" + v.buffer.byteLength;
  if (v instanceof Number || v instanceof String || v instanceof Boolean) return "Object(" + show(v.valueOf()) + ")";
  if (Array.isArray(v))
    return (
      "[" +
      Object.keys(v)
        .map((k) => k + ":" + show(v[k]))
        .join() +
      "]" +
      v.length
    );
  return (
    "{" +
    Object.keys(v)
      .map((k) => k + ":" + show(v[k]))
      .join() +
    "}"
  );
}
const echo = new Worker(
  `
  const { parentPort } = require("node:worker_threads");
  parentPort.on("message", (m) => { if (m === "end") return parentPort.close(); parentPort.postMessage(m); });`,
  { eval: true },
);
const same = { k: 1 };
const nested = { a: same, b: same, u: undefined };
const holes = [1, , 3];
holes.x = "y";
const buf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
const values = [
  1,
  -0,
  NaN,
  1.5,
  "text \ud800 \u00e4",
  "",
  true,
  false,
  null,
  undefined,
  2n ** 70n,
  -5n,
  nested,
  holes,
  new Date(5),
  new Date(NaN),
  /a\/b/gi,
  new Map([
    [1, { z: 1 }],
    ["k", new Set([1, "2"])],
  ]),
  new RangeError("r", { cause: "c" }),
  Object.assign(new Error("own"), { name: "Mine" }),
  buf,
  new Uint16Array(buf, 2, 2),
  new DataView(buf, 1, 3),
  new BigInt64Array(1),
  new ArrayBuffer(3, { maxByteLength: 9 }),
  new Number(3),
  new String("s"),
  new Boolean(false),
  {
    get g() {
      return 7;
    },
    ["__proto__"]: 3,
  },
  [new Uint8Array(buf, 1), new Uint8Array(buf, 2)],
];
let i = 0;
echo.on("message", (m) => {
  console.log(
    i +
      " " +
      show(m) +
      (i === 12 ? " " + (m.a === m.b) + ("u" in m) : "") +
      (i === 29 ? " " + (m[0].buffer === m[1].buffer) : ""),
  );
  i++;
  if (i < values.length) echo.postMessage(values[i]);
  else later();
});
echo.postMessage(values[0]);
function thrown(f) {
  try {
    f();
    return "none";
  } catch (e) {
    return e.name + ": " + e.message + " " + (e.constructor === DOMException) + " " + e.code;
  }
}
function later() {
  console.log(thrown(() => echo.postMessage(() => 1)));
  console.log(thrown(() => echo.postMessage(Symbol("s"))));
  console.log(thrown(() => echo.postMessage(new WeakMap())));
  const given = new ArrayBuffer(4);
  console.log(
    thrown(() => echo.postMessage(given, [given])),
    given.byteLength,
    given.detached,
  );
  console.log(thrown(() => echo.postMessage(given)));
  echo.removeAllListeners("message");
  echo.once("message", (m) => {
    console.log("given back " + show(m));
    const shared = new Int32Array(new SharedArrayBuffer(8));
    echo.once("message", (s) => {
      s[1] = 9;
      console.log("shared " + shared[1]);
      echo.postMessage("end");
    });
    echo.postMessage(shared);
  });
}
echo.on("exit", (code) => {
  console.log("exit " + code + " " + echo.threadId);
  const bad = new Worker("throw new RangeError('oh')", { eval: true });
  bad.on("error", (e) => console.log("error " + e.name + " " + e.message + " " + (e instanceof RangeError)));
  bad.on("exit", (code) => {
    console.log("bad exit " + code);
    const long = new Worker("require('node:worker_threads').parentPort.postMessage('up'); while (true);", {
      eval: true,
    });
    long.on("message", async (up) => {
      console.log(up + " ended " + (await long.terminate()));
      nested2();
    });
    long.on("exit", (code) => console.log("long exit " + code));
  });
});
function nested2() {
  const outer = new Worker(
    `
    const { Worker, parentPort, threadId, workerData } = require("node:worker_threads");
    const inner = new Worker('const { parentPort, workerData } = require("node:worker_threads"); parentPort.postMessage(workerData + 1); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); parentPort.postMessage("late");', { eval: true, workerData: workerData * 2 });
    inner.on("message", (m) => parentPort.postMessage("inner " + m));
  `,
    { eval: true, workerData: 20 },
  );
  outer.on("message", (m) => console.log(m));
  outer.on("exit", (c) => console.log("outer " + c));
  const idle = new Worker("setInterval(() => {}, 1000)", { eval: true });
  idle.unref();
}
