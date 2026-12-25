var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function makeCounter() {
  let total = 0;
  return function* () {
    while (true) {
      total += 1;
      yield total;
    }
  };
}
const start = makeCounter();
const g1 = start();
const g2 = start();
__log(g1.next().value); // 1
__log(g1.next().value); // 2
__log(g2.next().value); // 3 (shares `total` with g1 — same closure)
__log(g1.next().value); // 4

var out = __out;
