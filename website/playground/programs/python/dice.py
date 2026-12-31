"""Games of chance. random is CPython's own random.py, compiled with the program."""
import random


class Player:
    def __init__(self, name):
        self.name = name
        self.points = 0

    def play(self, goal):
        """Roll until the turn has enough points; a one loses them."""
        turn = 0
        while turn < goal:
            roll = random.randint(1, 6)
            if roll == 1:
                return 0
            turn += roll
        self.points += turn
        return turn


# Without a seed each run is another one.
random.seed(2026)

careful, bold = Player("careful"), Player("bold")
for _ in range(1000):
    careful.play(8)
    bold.play(20)
for player in [careful, bold]:
    print(f"{player.name}: {player.points / 1000:.2f} points in a turn")

rolls = [random.randint(1, 6) + random.randint(1, 6) for _ in range(500)]
for total in range(2, 13):
    print(f"{total:2} {'#' * (rolls.count(total) // 2)}")

names = ["Ada", "Grace", "Guido", "Linus"]
random.shuffle(names)
print(" > ".join(names))
print("Lottery:", sorted(random.sample(range(1, 50), 6)))

inside = sum(1 for _ in range(100_000) if random.random() ** 2 + random.random() ** 2 < 1)
print("Pi is about", inside / 25_000)
