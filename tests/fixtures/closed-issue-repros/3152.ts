var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): number {
  var first = 0;
  var second = 0;
  function* g() {
    first += 1;
    yield;
    second += 1; // must NOT run: [,] performs exactly ONE IteratorStep
  }
  var [,] = g(); // same failure via function/method params: f([,]) / method([,])
  return first * 10 + second; // want 10, got 11
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
