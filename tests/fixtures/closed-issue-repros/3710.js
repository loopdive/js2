var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function* echo() {
  let received = [];
  let x = yield "ready";
  while (x !== "stop") {
    received.push(x);
    x = yield received.length;
  }
  return received;
}
const g = echo();
__log(g.next().value); // "ready"
__log(g.next("a").value); // 1
__log(g.next("b").value); // 2
const last = g.next("stop");
__log(last.value.join(",")); // "a,b"
__log(last.done, 0, 0); // true

var out = __out;
