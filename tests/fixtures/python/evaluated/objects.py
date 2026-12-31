class A:
    kind = "a"
    def __init__(self):
        super().__setattr__("log", [])
        self.x = 1
    def __setattr__(self, name, value):
        self.log.append(name)
        super().__setattr__(name, value)
    def __delattr__(self, name):
        self.log.append("del " + name)
        super().__delattr__(name)
    def __getattr__(self, name):
        if name in self.__dict__["log"]:
            return "gone " + name
        raise AttributeError(f"'{type(self).__name__}' object has no attribute '{name}'")

a = A()
a.y = 2
del a.y
print(a.log, a.y, "y" in a.__dict__, a.__dict__["x"], a.__dict__.get("z"))
try:
    a.z
except AttributeError as e:
    print(e)
try:
    del a.q
except AttributeError as e:
    print(e)
a.__dict__["direct"] = 5
print(a.direct, a.log, sorted(a.__dict__.keys()), isinstance(a.__dict__, dict))
setattr(a, "n", 3); delattr(a, "n"); print(hasattr(a, "n"), hasattr(a, "nn"))
object.__setattr__(a, "o", 1)
print(a.o, a.log[-1])


class Meta(type):
    def __instancecheck__(self, value):
        if value == 7:
            return True
        return super().__instancecheck__(value)
    def describe(self):
        return "class " + self.__name__

class B(A, metaclass=Meta):
    def __new__(cls, value=0, *, wrap=True):
        if not wrap:
            return value
        made = super().__new__(cls)
        object.__setattr__(made, "early", value)
        return made
    def __init__(self, value=0, wrap=True):
        super().__init__()
        self.late = value

class C(B): pass
print(isinstance(7, B), isinstance(8, B), isinstance(B(1), B), isinstance(A(), B), isinstance(7, C), isinstance(C(), A))
b = B(4)
print(b.early, b.late, B(3, wrap=False), type(b) is B, B.describe(), C.describe(), type(C()).__name__)
print(b.__init__.__func__ is B.__init__, b.__init__.__self__ is b, b.__init__.__name__)

class Temp:
    def __init__(self): self._c = 1.5
    @property
    def c(self):
        "doc"
        return self._c
    @c.setter
    def c(self, value): self._c = value * 2
    def __delitem__(self, key): print("delete", key)
t = Temp(); t.c = 4; print(t.c); t.c += 1; print(t.c); del t["k"]
try:
    t.nothing
except AttributeError as e: print(e)

def f(): return 1
f.mark = 3
print(f.mark, hasattr(f, "other"), f.__name__)
d = {"a": 1, 1: "one", None: 3, (1, "b"): 4, "1": 5}
d.update({"z": 0}, k=9); d.update([("p", 1)])
e = d.copy(); e.setdefault("a", 7); e.setdefault("new"); del e[1]
print(d, e, d == e, d.pop("nope", 1))
s = {"a", "b"}; s.discard("a"); s.discard("c"); s.remove("b"); print(len(s))
l = [1, 2, 3, 4]; print(l.pop(), l.pop(0), l.pop(-1), l)
print("a.b.c".rpartition("."), "a.b.c".partition("."), "abc".rpartition("."), "abc".partition("."), "12".isdigit(), "".isdigit(), "1a".isdigit())
class P:
    @property
    def r(self): return 1
p = P()
try:
    p.r = 2
except AttributeError as e: print(e)
class K: pass
k = K()
try:
    del k.zz
except AttributeError as e: print(e)
try:
    {"a":1}.copy()["b"]
except KeyError as e: print(e)
for x in ([],):
    try: x.pop()
    except IndexError as e: print(e)
    try: [1].pop(3)
    except IndexError as e: print(e)
class X(object):
    def __init__(self, a): self.a = a
    def __eq__(self, o): return self.__dict__ == o.__dict__
print(X(1) == X(1), X(1) == X(2), isinstance(3, object), isinstance(X(1), object))
