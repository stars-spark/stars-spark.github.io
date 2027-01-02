---
title: "Hello, World"
date: 2027-01-01T10:40:00+08:00
draft: false
tags: ["notes"]
cover: "/images/covers/hello-world.png"
summary: "Start of a technical notebook on LLM inference systems, KV cache storage, and low-level debugging."
---

This notebook collects working notes from reading systems papers, modifying inference engines, and tracking down low-level bugs.

Most posts will fall into three areas:

- **LLM inference systems**: KV cache storage, tiered offloading, data movement, and request scheduling.
- **Low-level debugging**: CUDA kernels, PTX/SASS inspection, storage I/O paths, and concurrency issues.
- **Papers and experiments**: reproductions, measurements, and ablations in computer architecture and systems.

### Formatting check

Code blocks and LaTeX math are wired up out of the box.

```cpp
// Convert a generic pointer to a 32-bit shared-memory offset
uint32_t smem_addr = static_cast<uint32_t>(__cvta_generic_to_shared(ptr));
```

Inline math like $O(N \cdot d)$, and display equations:

$$
\text{KV Footprint} = 2 \cdot L \cdot H_{\text{kv}} \cdot D \cdot S \cdot b
$$
