class P {
  constructor(public a: number | undefined) {}
}
class Q {
  x: any;
  constructor(n?: number) {
    this.x = n;
  }
}
let cap: number | undefined;
const g = () => cap;
var out =
  JSON.stringify({ a: undefined }) +
  String(new P(undefined).a) +
  String(new Q().x) +
  String(g()) +
  `${cap}` +
  typeof new Q().x;
