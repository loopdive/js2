"""The part of PyTorch that evaluated programs can use, with random numbers and with sizes known only at run time."""
import torch
import torch.nn as nn
from torch.nn import functional as F


def show(name, tensor):
    values = tensor.reshape(-1).tolist()
    print(name, tuple(tensor.shape), [int(value * 1000) for value in values])


torch.manual_seed(7)
a = nn.init.normal_(torch.empty(2, 3, 4))
b = nn.init.uniform_(torch.empty(3, 4), -1.0, 1.0)
c = nn.init.normal_(torch.empty(5), mean=2.0, std=0.5)
show("normal", a)
show("uniform", b)
show("few", c)
show("sum", a + b)
show("difference", 1.5 - a[1])
show("product", a[:, 1:] * b[1:, :])
show("quotient", b / 3)
show("transposed", a.transpose(0, 2))
show("viewed", a.transpose(1, 2).contiguous().view(4, -1))
show("rows", b[-1])
show("column", b[:, -1])
show("new axis", b[None, :, 2:])
show("matmul", b @ b.t())
show("batches", a @ a.transpose(1, 2))
show("less", (b < 0).long())
show("masked", b.masked_fill(b < 0, 9.0))
show("tril", torch.tril(torch.ones(3, 3)))
show("cat", torch.cat((b, b[:1]), dim=0))
show("columns", torch.cat((b, b[:, :1]), dim=1))
for part in a.split(2, dim=2):
    show("part", part)
values, indices = torch.topk(b, 2)
show("topk", values)
show("indices", indices)
show("argmax", torch.argmax(b, dim=-1))
show("softmax", F.softmax(a, dim=-1))
show("gelu", F.gelu(a))
show("gelu tanh", F.gelu(a, approximate="tanh"))
show("relu", F.relu(b))
show("norm", F.layer_norm(b, (4,), eps=1e-5))
show("attention", F.scaled_dot_product_attention(a, a, a))
show("causal", F.scaled_dot_product_attention(a, a, a, is_causal=True))
show("loss", F.cross_entropy(b, torch.tensor([1, -1, 3]), ignore_index=-1))
show("table", torch.tensor([[1, 2], [3, 4]]) + torch.arange(2))
show("filled", torch.zeros(2, 2).fill_(0.25))


class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.Sequential(nn.Linear(4, 6), nn.ReLU(), nn.Linear(6, 2, bias=False))
        self.norm = nn.LayerNorm(2)

    def forward(self, x):
        return self.norm(self.layers(x))


net = Net()
print([name for name, _ in net.named_parameters()], sum(p.numel() for p in net.parameters()))
show("net", net(b))
picked = torch.multinomial(F.softmax(b, dim=-1), num_samples=1)
show("sample", picked)
first = picked[0, 0].item()
if first > 1:
    print("a large one")
else:
    print("a small one")

# From here on a size is known only at run time.
grown = seen = b[:, :1]
for step in range(4):
    grown = torch.cat((grown, grown[:, -1:] * 0.5), dim=1)
    seen = grown if grown.size(1) <= 3 else grown[:, -3:]
show("grown", grown)
show("seen", seen)
print("size", seen.size(0), grown.numel())
