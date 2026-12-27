"""Classes without annotations: what the program puts into the places of the instances says of what types these are."""


class Account:
    def __init__(self, owner, balance=0):
        self.owner = owner
        self.balance = balance
        self.history = []
    def deposit(self, amount):
        self.balance += amount
        self.history.append(("deposit", amount))
    def withdraw(self, amount):
        if amount > self.balance:
            raise ValueError("not enough")
        self.balance -= amount
        self.history.append(("withdraw", amount))
    def __repr__(self):
        return f"Account({self.owner!r}, {self.balance})"
ann = Account("Ann", 100)
ann.deposit(50)
try:
    ann.withdraw(500)
except ValueError as e:
    print("error", e)
ann.withdraw(30)
print(ann, ann.history)
bob = Account("Bob")
bob.deposit(2.5)
print(bob, bob.history)


class Graph:
    def __init__(self):
        self.edges = {}
    def add(self, a, b):
        if a not in self.edges:
            self.edges[a] = []
        self.edges[a].append(b)
        if b not in self.edges:
            self.edges[b] = []
    def bfs(self, start):
        seen = {start}
        queue = [start]
        order = []
        while queue:
            node = queue.pop(0)
            order.append(node)
            for n in self.edges[node]:
                if n not in seen:
                    seen.add(n)
                    queue.append(n)
        return order
g = Graph()
for one, other in [("a", "b"), ("a", "c"), ("b", "d"), ("c", "d"), ("d", "e")]:
    g.add(one, other)
print(g.bfs("a"), g.edges)


class Fib:
    def __init__(self):
        self.memo = {}
        self.calls = 0
    def get(self, n):
        self.calls += 1
        if n < 2:
            return n
        if n in self.memo:
            return self.memo[n]
        r = self.get(n - 1) + self.get(n - 2)
        self.memo[n] = r
        return r
f = Fib()
print(f.get(100), f.calls)
print(f.get(300))


class Node:
    def __init__(self, data):
        self.data = data
        self.next = None
        self.prev = None
class DList:
    def __init__(self):
        self.first = None
        self.last = None
        self.n = 0
    def append(self, data):
        node = Node(data)
        if self.last is None:
            self.first = node
            self.last = node
        else:
            node.prev = self.last
            self.last.next = node
            self.last = node
        self.n += 1
        return node
    def remove(self, node):
        if node.prev:
            node.prev.next = node.next
        else:
            self.first = node.next
        if node.next:
            node.next.prev = node.prev
        else:
            self.last = node.prev
        self.n -= 1
    def to_list(self):
        out = []
        node = self.first
        while node is not None:
            out.append(node.data)
            node = node.next
        return out
linked = DList()
nodes = [linked.append(i) for i in range(6)]
linked.remove(nodes[0])
linked.remove(nodes[3])
linked.remove(nodes[5])
print(linked.to_list(), linked.n, linked.first.data, linked.last.data)


class Parser:
    def __init__(self, text):
        self.text = text
        self.pos = 0
    def peek(self):
        if self.pos < len(self.text):
            return self.text[self.pos]
        return ""
    def take(self):
        c = self.peek()
        self.pos += 1
        return c
    def number(self):
        s = ""
        while self.peek().isdigit():
            s += self.take()
        return int(s)
    def factor(self):
        if self.peek() == "(":
            self.take()
            v = self.expr()
            self.take()
            return v
        return self.number()
    def term(self):
        v = self.factor()
        while self.peek() in ("*", "/") and self.peek() != "":
            if self.take() == "*":
                v = v * self.factor()
            else:
                v = v // self.factor()
        return v
    def expr(self):
        v = self.term()
        while self.peek() == "+" or self.peek() == "-":
            if self.take() == "+":
                v = v + self.term()
            else:
                v = v - self.term()
        return v
print(Parser("2+3*(4-1)*10-8/2").expr())
print(Parser("99999999999*99999999999").expr())


class Config:
    def __init__(self, name, options=None, verbose=False):
        self.name = name
        self.options = options if options is not None else {}
        self.verbose = verbose
        self.level = 1 if verbose else 0
c = Config("x")
d = Config("y", {"a": 1}, True)
c.options["k"] = 5
print(c.name, c.options, c.verbose, c.level)
print(d.name, d.options, d.verbose, d.level)


class Temp:
    def __init__(self, c):
        self.c = c
    def f(self):
        return self.c * 9 / 5 + 32
def show(t):
    print(t.c, t.f())
for t in [Temp(0), Temp(100), Temp(37.5)]:
    show(t)
class Pair:
    def __init__(self, a, b):
        self.a, self.b = a, b
    def swap(self):
        self.a, self.b = self.b, self.a
p = Pair(1, "x")
p.swap()
print(p.a, p.b)


class Heap:
    def __init__(self):
        self.data = []
    def push(self, item):
        self.data.append(item)
        i = len(self.data) - 1
        while i > 0:
            p = (i - 1) // 2
            if self.data[p] <= self.data[i]:
                break
            self.data[p], self.data[i] = self.data[i], self.data[p]
            i = p
    def pop(self):
        top = self.data[0]
        last = self.data.pop()
        if self.data:
            self.data[0] = last
            i = 0
            while True:
                c = 2 * i + 1
                if c >= len(self.data):
                    break
                if c + 1 < len(self.data) and self.data[c + 1] < self.data[c]:
                    c += 1
                if self.data[i] <= self.data[c]:
                    break
                self.data[i], self.data[c] = self.data[c], self.data[i]
                i = c
        return top
h = Heap()
for x in [5, 3, 8, 1, 9, 2]:
    h.push(x)
print([h.pop() for _ in range(6)])


class Place:
    def __init__(self, value):
        self.value = value
        self.note = None
        self.count = 0


places = [Place(1), Place("text"), Place(2.5), Place([1])]
places[0].count += 0.5
places[1].note = 5
places[2].note = "n"
places[3].count += 2**60
for place in places:
    print(place.value, place.note, place.count)


class Unused:
    def __init__(self, x):
        self.x = x
        for y in x.things():
            print(y)


class Version:
    def __init__(self, major, minor):
        self.major = major
        self.minor = minor

    def __lt__(self, other):
        return self.major < other.major or (self.major == other.major and self.minor < other.minor)

    def __repr__(self):
        return "v" + str(self.major) + "." + str(self.minor)


found = [Version(3, 14), Version(2, 7), Version(3, 9)]
found.sort()
print(found, Version(1, 2) > Version(1, 1))


class Branch:
    def __init__(self, value, left=None, right=None):
        self.value = value
        self.left = left
        self.right = right


def total(branch):
    if branch is None:
        return 0
    return branch.value + total(branch.left) + total(branch.right)


print(total(Branch(1, Branch(2, Branch(4)), Branch(3))))


class Wrapped:
    def __init__(self, inside):
        self.inside = inside

    def wrap(self):
        self.inside = [self.inside]


wrapped = Wrapped(1)
wrapped.wrap()
wrapped.wrap()
print(wrapped.inside)


class Growing:
    def __init__(self):
        self.size = 1

    def grow(self):
        for _ in range(100):
            self.size *= 3


growing = Growing()
growing.grow()
print(growing.size)


class Label:
    def __init__(self, text):
        self.text = text

    def __str__(self):
        return self.text


print(Label("q"))
label = Label(1)
try:
    print(label)
except TypeError:
    print("no text")
