//// yield-star-sent
function* inner() {
  const got = yield "in";
  const z = got;
}
function* g() {
  yield* inner();
}
const it = g();
it.next();
it.next(5);
//// derived-promise-err
const f = new Map();
f.set("k", {
  run(x) {
    const z = x;
    return z;
  },
});
for (const [, h] of f) {
  h.run(1);
}
//// object-callback-out
const { Transform } = require("stream");
const o = {
  objectMode: true,
  transform(c, e, cb) {
    const z = c;
    cb(null, z);
  },
};
const t = new Transform(o);
t.write({ a: 1 });
//// ctor-return-super
class A {
  constructor() {
    return { y: 1 };
  }
}
class B extends A {
  constructor() {
    super();
    this.w = 1;
  }
}
const b = new B();
const r = b.y;
const w = b.w;
const q = [r, w];
