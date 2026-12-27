import torch
from model import GPT, GPTConfig

torch.manual_seed(1337)
model = GPT(GPTConfig(block_size=16, vocab_size=27, n_layer=2, n_head=4, n_embd=32, bias=True))
model.eval()
letters = [chr(97 + index) for index in range(26)] + ["\n"]
start = torch.tensor([[7, 4, 11, 11, 14]], dtype=torch.long)
out = model.generate(start, 40, temperature=0.8, top_k=5)
print("".join([letters[index] for index in out[0].tolist()]))
