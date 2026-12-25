var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function Bag(seed) {
  this.always = seed;
}
function main() {
  var score = 0;
  for (var seed = 0; seed < 2; seed++) {
    var bag = new Bag(seed);
    if (seed > 0) bag.cond = 7;
    for (var k in bag) {
      if (k === "cond") score = score + 1;
    } // cell 1
  }
  return score; // standalone 0, host 1, correct 1
}

try {
  __log(main(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
