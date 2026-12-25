async function f(x) {
  const m = await g(x);
  return m;
}
function g(x) {
  throw new TypeError("sync");
}
var out = "threw";
const p = f(1);
out = "returned";
p.catch(function (e) {
  out += " and rejected with " + e.message;
});
