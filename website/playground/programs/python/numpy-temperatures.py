# NumPy's own Python files and C loops, compiled together with this program.
# Change a number or add a line and run it again.
import numpy as np

cities = ["Berlin", "Cairo", "Oslo", "Sydney"]

# Roughly the average temperature of each month, in degrees Celsius.
celsius = np.array([
    [1, 2, 5, 10, 15, 18, 20, 20, 15, 10, 5, 2],
    [14, 15, 18, 22, 25, 28, 28, 28, 27, 24, 19, 15],
    [-4, -3, 0, 5, 11, 15, 17, 16, 11, 6, 1, -3],
    [23, 23, 22, 19, 16, 14, 13, 14, 17, 19, 20, 22],
])
print("rows and columns:", celsius.shape)

# Arithmetic works on all elements at once.
print("Berlin in Fahrenheit:", celsius[0] * 1.8 + 32)

# axis=1 goes along the months, so one number for each city is left.
yearly = celsius.mean(axis=1)
for city, mean, low, high in zip(cities, yearly, celsius.min(axis=1), celsius.max(axis=1)):
    print(f"{city:8}{mean:6.1f} on average, {low} to {high}")

# A slice is a view of the same elements, not a copy: June to August.
print("June to August:", celsius[:, 5:8].mean(axis=1).round(1))

# A comparison gives a mask, which counts or picks elements.
is_warm = celsius >= 20
print("warm months:", is_warm.sum(axis=1))
print("average of all warm months:", celsius[is_warm].mean().round(2))

# Broadcasting: the column of averages is subtracted from each month.
difference = celsius - yearly[:, np.newaxis]

# A wave over the year for each city, fitted with matrix products.
angle = 2 * np.pi * np.arange(12) / 12
waves = np.stack([np.cos(angle), np.sin(angle)])
strength = difference @ waves.T / 6
fitted = strength @ waves
print("the wave of each city:")
print(strength.round(2))
print("largest error of the waves:", np.abs(difference - fitted).max().round(2))

# One line for each city, from the coldest month of all to the warmest.
steps = " .:-=+*#%@"
share = (celsius - celsius.min()) / (celsius.max() - celsius.min())
for city, levels in zip(cities, np.rint(share * (len(steps) - 1)).astype(int)):
    print(f"{city:8}", " ".join([steps[level] for level in levels]))
