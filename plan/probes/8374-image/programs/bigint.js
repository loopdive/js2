var caught = "none";
try {
  new Temporal.PlainTime(BigInt(5));
} catch (e) {
  caught = e instanceof TypeError;
}
if (caught !== true) throw new Error("caught " + caught);
var b = BigInt(5);
if (typeof b !== "bigint") throw new Error("typeof " + typeof b);
if (String(b) !== "5") throw new Error("text " + String(b));
