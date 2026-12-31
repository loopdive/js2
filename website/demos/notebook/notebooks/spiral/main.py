# %% [markdown]
# ## The data
#
# Three arms of a spiral, 80 points each. No straight line separates them, so the model has to bend.

# %%
import torch
import torch.nn as nn
from torch.nn import functional as F
from chart import plot_points, plot_model, learning_rate

torch.manual_seed(7)
arms, n = 3, 80
t = torch.linspace(0.05, 1.0, n)
points, labels = [], []
for arm in range(arms):
    angle = 5.0 * t + 2.1 * arm + 0.15 * torch.randn(n)
    points.append(torch.stack([t * torch.sin(angle), t * torch.cos(angle)], dim=1))
    labels.append(torch.full((n,), arm))
x, y = torch.cat(points), torch.cat(labels)

plot_points(x[:, 0].tolist(), x[:, 1].tolist(), y.tolist())
print(x.shape, y.shape)

# %% [markdown]
# ## The model
#
# An ordinary PyTorch module. It moves to the graphics processor if there is one.

# %%
class Classifier(nn.Module):
    def __init__(self, hidden):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Linear(2, hidden), nn.Tanh(),
            nn.Linear(hidden, hidden), nn.Tanh(),
            nn.Linear(hidden, arms),
        )

    def forward(self, x):
        return self.layers(x)

device = "webgpu" if torch.accelerator.is_available() else "cpu"
model = Classifier(32).to(device)
optimizer = torch.optim.AdamW(model.parameters(), lr=0.01)
print(model)
print(sum(p.numel() for p in model.parameters()), "parameters on", device)

# %% [markdown]
# ## The training
#
# In every step Python asks TypeScript for the learning rate, so the slider works while the model learns. Every ten
# steps it hands over what the model thinks of each place.

# %%
side = 40
line = torch.linspace(-1.1, 1.1, side)
grid = torch.stack([line.repeat(side), line.repeat_interleave(side)], dim=1).to(device)
x, y = x.to(device), y.to(device)

for step in range(601):
    for group in optimizer.param_groups:
        group["lr"] = learning_rate()
    loss = F.cross_entropy(model(x), y)
    optimizer.zero_grad()
    loss.backward()
    optimizer.step()
    if step % 10 == 0:
        with torch.no_grad():
            guess = model(grid).softmax(1).flatten().tolist()
        plot_model(step, loss.item(), guess)
    if step % 100 == 0:
        print(f"step {step:3d}  loss {loss.item():.4f}")

right = (model(x).argmax(1) == y).float().mean()
print(f"{100 * right.item():.1f} % of the points are on the right side")

# %% [markdown]
# ## The chart
#
# This cell is TypeScript with the page's own `document`. Python imports its functions like those of any module.

# %% [typescript] chart.ts
