class C {
  constructor() {
    this.a = 1;
    this.b = "x";
  }
}
var c = new C();
var out = Object.values(c).join() + Object.entries(c).join() + Object.assign({}, c).b + JSON.stringify(c);
