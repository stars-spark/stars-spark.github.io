---
title: "大模型 KV 缓存落盘 NVMe 实测笔记：并发过载、小块坍塌与 LMCache 对照"
date: 2027-01-02T11:25:00+08:00
draft: false
tags: ["kv-cache", "nvme", "io-uring", "lmcache", "mooncake", "benchmark"]
summary: "基于 kv-offload-bench v0.3.0 在 Samsung SSD 990 PRO 与 RTX 4080 上的实测，记录异步队列过载拐点、TP 与逐层卸载小块吞吐坍塌、上游 LMCache 对照、mmap 缺页断崖以及锁页异步进显存全链路数据。"
---

最近在参与几个开源 KV 缓存项目的存储层修复时，经常遇到一个麻烦。不同引擎自带的基准脚本口径各不相同，有的把多线程耗时加总当分母，有的在计时窗口里顺手算校验和，还有的没绕过页缓存直接测了内存拷贝。为了有一把统一、可复现的尺子，我写了一个轻量级的 C++20 工具 [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench)，目前更新到了 `v0.3.0`，内置六种原生内核存储通路与六大开源生态适配器，支持多盘目录分片、可选 CUDA 进显存全链路实测、Mooncake 线上轨迹回放、并发自动寻优、读盘与重算盈亏估算以及故障隔离审计。

在自己的 **Samsung SSD 990 PRO 1TB**（ext4 文件系统，Linux `7.0.0`，全程强制 `O_DIRECT` 冷读加窗口外全字节校验）上跑完几组实验后，有几个和直觉不太一样的现象值得记录下来。

## 异步并发开太大，吞吐反而往下掉

写异步落盘代码时，很多人习惯把工作线程开到四到八个，每个线程再挂十六甚至三十二的队列深度。在单块消费级 PCIe Gen4 NVMe 上，这么配置反而会同时拖垮吞吐和尾延迟。

![Samsung SSD 990 PRO 线程扩展与尾延迟曲线](/images/kv-offload-bench/throughput_scaling.png)

在 256 KiB 随机读负载下，**单线程** `io_uring` 或 `libaio` 配合 `io_depth=16`（在途数据约 4 MiB），就已经把这块盘推到了 **6.63 至 6.68 GB/s**，P99 延迟稳定在 **1.0 ms** 附近，速度是单线程 `psync`（1.91 GB/s）的 3.5 倍。

一旦把并发拉到四线程乘以十六队列深度（在途数据 16 MiB），总吞吐反而回落到 **5.04 GB/s**，和同并发参数的 `fio` 硬件上限 5.041 GB/s 几乎完全重合，同时 P99 尾延迟暴涨到 **4.09 ms**。换成 2 MiB 的 `llama3-8b` 全层块时，高并发会把 P99 延迟直接拉到 28 至 62 ms。只有在读写混合场景下异步队列的优势才完全拉开，80% 读加 20% 写时 `io_uring` 跑到 **3.79 GB/s**，是同步 `psync`（1.73 GB/s）的 2.19 倍。

也因为这样，我在 `v0.2.0` 里加了 `--advise` 自动扫描模式，指定一个可接受的 P99 延迟上限，工具会自动测出这块盘的过载拐点，直接给出最合适的线程数和在途字节数。

## 张量并行与逐层卸载带来的小块坍塌

单看论文里的数字，16 个 token 的整块 KV 缓存体量不小，Llama-3-8B 是 2048 KiB，DeepSeek-V3 MLA 也有 1100 KiB。但实际集群部署往往要开八卡张量并行，或者为了掩盖传输延迟采用逐层异步卸载，单次落盘的数据块会迅速缩水。Llama-3-8B 在八卡并行下的整块降到了 256 KiB，单卡逐层切分降到 64 KiB，DeepSeek-V3 MLA 逐层切分只有 20 KiB，而 Llama-3-8B 在八卡并行加逐层卸载时单次 I/O 只剩 8 KiB。

![TP 切分与逐层卸载的块粒度吞吐坍塌曲线](/images/kv-offload-bench/tp_granularity_collapse.png)

块大小在 256 KiB 以上时，预分配单文件 `io_uring`（6.64 GB/s）和每块一个独立文件的 `per_file` 方案（5.53 GB/s）差距还不算太大。一旦粒度落到 64 KiB 以下，频繁执行 `openat`、`pread`、`close` 带来的 VFS 路径查找与元数据开销立刻占据主导。64 KiB 下 `per_file` 跌到 **2.06 GB/s**，8 KiB 时只剩 **0.79 GB/s**，而预分配 `io_uring` 仍能维持 **5.96 GB/s** 与 **2.68 GB/s**，差距拉大到三倍以上。

## 上游 LMCache `FSConnector` 与 Mooncake 轨迹实测

为了确认这套现象在真实上游引擎里是否同样成立，我写了脚本 `scripts/bench_upstream_engines.py`，在 `/dev/shm` 临时目录里直接拉取并编译了上游 **LMCache** 的原生 C++ 磁盘连接器 `FSConnector`（`LMCache/LMCache@70319cd`，开启 `use_odirect=true`，四工作线程加四读线程，每批十六块），在完全相同的磁盘、块大小与冷读条件下做横向对照，同时回放了 **Mooncake FAST'25** 公开数据集 `conversation_trace.jsonl` 的前三百条真实线上对话请求。

![上游 LMCache FSConnector 对照与 Mooncake 线上轨迹回放](/images/kv-offload-bench/upstream_and_trace.png)

| 块大小（`O_DIRECT`） | `fio` 硬件上限 | `kvob io_uring` | `kvob per_file`（4 线程） | 上游 **LMCache `FSConnector`** |
| :---: | :---: | :---: | :---: | :---: |
| `256 KiB` | 6.47 GB/s | **6.67 GB/s** | 5.59 GB/s | **4.94 GB/s**（`fio` 的 76.4%） |
| `64 KiB` | 5.37 GB/s | **5.86 GB/s** | 2.09 GB/s | **1.81 GB/s**（`fio` 的 33.7%） |
| `16 KiB` | 2.80 GB/s | **3.69 GB/s** | 1.21 GB/s | **0.98 GB/s**（`fio` 的 35.0%） |

从这组数据能看出两个很实际的结论。

第一，零外部依赖的 `per_file` 基线（5.59 / 2.09 / 1.21 GB/s）和真实上游 `LMCache FSConnector`（4.94 / 1.81 / 0.98 GB/s）走势高度一致，多出来的百分之十来损耗主要花在键名解析与线程池派发上。如果业务确实需要做 64 KiB 及以下粒度的逐层卸载，把零碎小块合并写进预分配文件或按多层打包，不换硬盘就能拿回三倍以上的有效带宽。

第二，在 `conversation_trace.jsonl` 冷启动写多读少的阶段，异步预分配 `libaio` 跑到 **6.73 GB/s** 且读 P99 只有 **1.11 ms**，而每块独立建文件的 `per_file` 受 ext4 元数据与日志竞争拖累，跌到了 **2.52 GB/s**。

## 进显存最后一公里与 `mmap` 缺页陷阱

只测到主机内存还差最后一跳，真正推理时 KV 块必须跨过 PCIe 落进 GPU 显存。在 **Samsung SSD 990 PRO 1TB 搭配 RTX 4080 Laptop GPU** 上启用 `--sink` 端到端实测并在窗口外从显存回读逐字节核验后，两个工程细节直接决定最终有效速率。

![端到端进显存全链路与六种内核后端光谱](/images/kv-offload-bench/gpu_h2d_and_spectrum.png)

首先是锁页内存与双缓冲异步流水线。采用 `cudaHostAlloc` 分配锁页缓冲并配合多条 CUDA 流把 `io_uring` 读盘与 `cudaMemcpyAsync` 重叠后，256 KiB、DeepSeek-V3 MLA 1100 KiB 与 Llama-3-8B 2048 KiB 整块一路送进 GPU 显存的端到端带宽分别达到 **4.79 GB/s**、**5.70 GB/s** 和 **5.99 GB/s**。一旦忘了锁页改用普通分页内存做同步拷贝，端到端进显存速度直接腰斩到 **2.56 至 3.24 GB/s**，差距高达 **1.85 至 1.97 倍**。

其次是很多开发者喜欢尝试的 `mmap` 映射方案。在 256 KiB 冷读压测下，四线程 `mmap` 的总吞吐跌到了 **0.85 GB/s**，只有同盘 `io_uring`（**6.66 GB/s**）与 `io_uring_sqpoll`（**6.60 GB/s**）的八分之一左右。更隐蔽的地方在于延迟分布，重复命中的热页把 `mmap` 的 P50 中位延迟拉低到 0.05 ms，而真正触发磁盘缺页中断的冷读把 P99 尾延迟甩到了 **3.74 ms**，只盯中位数的测试很容易被蒙蔽。

## 读盘到底能不能跑赢 GPU 重算

很多部署团队最关心的一个现实问题是，把 KV 缓存塞进 SSD 后，读盘省下来的时间到底划不划算。工具内置的 `--breakeven` 会结合本机实测盘速与模型每 token 的计算量、KV 字节数直接算盈亏点。

同样是 6.6 GB/s 的本地盘，遇到 **DeepSeek-V3 MLA** 这种 KV 极度压缩（每 token 约 68 KiB）但激活参数量高达 37B 的架构，在 RTX 4090 上几乎任何上下文长度都是读盘完胜，32K 长度全命中时读盘只需 350 ms，重算要超过 40 秒。反过来，换成 **Llama-3-8B** 这种小参数大 KV（每 token 128 KiB）的模型跑在 H100 上，遇到 5 GB/s 的普通盘，1K 到 2K 短上下文下的理论加速只有 1.2 倍左右，如果换成每秒一两 GB 的慢速云盘，短上下文反而是直接重算更快，直到注意力平方项在长上下文里把算力拖慢，读盘才开始占优。

## 复现方式

项目采用 MIT 协议开源，只需 CMake 和 C++20 编译器即可在 Linux 上构建，完整代码、原始 JSON 实测数据与复现脚本都在 [stars-spark/kv-offload-bench](https://github.com/stars-spark/kv-offload-bench)。如果你手头有企业级 NVMe 或多盘 RAID0，也欢迎用 `run_suite.py --export-submission` 导出脱敏跑分一起充实硬件对照表。
