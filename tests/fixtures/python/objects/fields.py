"""What fields hold is given back when another value takes its place. Prints the same for any number of times."""

TIMES = 50


class Holder:
    def __init__(self, number, thing):
        self.number = number
        self.thing = thing

    def replace(self, number, thing):
        old = self.thing
        self.number = number
        self.thing = thing
        return old


def fill(holder, times):
    for i in range(times * 100):
        holder.replace(2**70 + i, [i] * 50)
        holder.number += 1
        holder.replace(i, "a" * 200)
        holder.thing += "b"


holder = Holder(1, None)
fill(holder, TIMES)
print(holder.number % 2, len(holder.thing))
