# Calculated integers behind everything that asks for an `int`.


def tested(n):
    x = n + 1
    if x in (1, 2, 4):
        print("found", x, type(x).__name__)
    print(x in (3, 5), (x, 2) == (4, 2), (x, 1) < (4, 2), isinstance(x, int), isinstance(x, (str, float)))
    if not isinstance(x, int):
        raise TypeError("no int")
    return x


def optional(n: int | None, k):
    return n == k + 1


def filled(n):
    pair = [n, 2]
    pair[0] = pair[0] * n
    row = [0] * (n % 90 + 100)
    row[0] = row[1] = 1
    for i in range(2, len(row)):
        row[i] = row[i - 1] + row[i - 2]
    table = [[0] * 3 for _ in range(3)]
    for i in range(3):
        for j in range(3):
            table[i][j] = i * j * n
    return pair, row[-1], table


def summed(n):
    print(sum([n, n, n]), sum(i * n for i in range(5)), sum([0.5, n]), sum([True, False]), sum([n, -n], 5), sum([], n))


def masked(a, b):
    return a & b, a ^ b, a | b, (a * a) & 255, (a * a) % 7


def cut(items, n):
    return items[: n * 2**60], items[-n * 2**60 :], items[n * 2**70 :], items[n - 1 : n]


def nested(x, n):
    return str(x) if n == 0 else nested([x], n - 1)


def paired(x, n):
    return 0 if n == 0 else paired((x, x), n - 1)


def scaled(n):
    return n * 1000


class Account:
    def __init__(self, start: int) -> None:
        self.total = scaled(start)

    def add(self, amount):
        self.total = self.total + amount
        return self.total


print(tested(3), tested(2**60), optional(4, 3), optional(None, 3))
print(filled(3), filled(2**52), filled(-(2**40)))
summed(3)
summed(2**52)
print(masked(9007199254740990, -2), masked(-9007199254740991, -2), masked(2**70, -(2**60)), masked(12, 10))
print(cut("abc", 1), cut([1, 2, 3], 2))
print(nested(1, 3), nested("a", 12), paired(1, 2), paired(1.5, 3))
accounts = [Account(1), Account(5)]
print(accounts[0].add(3), accounts[1].total, accounts[0].total)
