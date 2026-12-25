let n = 0;
var out = "pending";
async function* g1() {
  yield 4;
}
async function* g2() {
  yield 5;
}
function go() {
  var ia = g1();
  var ib = g2();
  async function fn() {
    for await (const v of ia) {
      n += v;
    }
    for await (const v of ib) {
      n += 10 * v;
    }
    out = "sum " + n;
  }
  fn();
}
go();
