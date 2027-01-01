---
title: "Hello, World"
date: 2027-01-01T10:40:00+08:00
draft: false
tags: ["notes"]
summary: "Start of a technical notebook on LLM inference systems, KV cache storage, and low-level debugging."
---

把这个小站搭起来，用来记录平时读论文、改代码和排错时沉淀下来的笔记。

后面主要会写这几类内容：

- **LLM 推理系统**：KV cache 存储、分层卸载、数据搬运与调度。
- **底层排查记录**：CUDA kernel、PTX/SASS、I/O 栈和并发问题的定位过程。
- **论文与实验笔记**：体系结构与系统方向论文的拆解、复现和思考。

### 排版测试

代码块和数学公式都已经开箱即用。

```cpp
// Example: converting a generic pointer to a 32-bit shared-memory offset
uint32_t smem_addr = static_cast<uint32_t>(__cvta_generic_to_shared(ptr));
```

行内公式如 $O(N \cdot d)$，以及独立公式块：

$$
\text{KV Footprint} = 2 \cdot L \cdot H_{\text{kv}} \cdot D \cdot S \cdot b
$$

这篇可以随时在 iPad 上直接删掉，或者改成你的第一篇正式技术文章。
