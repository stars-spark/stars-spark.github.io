---
title: "大模型 KV 缓存 NVMe 落盘实测分析"
date: 2027-01-02T11:25:00+08:00
draft: false
tags: ["kv-cache", "nvme", "io-uring", "lmcache", "mooncake", "benchmark"]
cover: "/images/kv-offload-bench/gpu_h2d_and_spectrum.png"
summary: "使用 kv-offload-bench v0.3.0 在 Samsung SSD 990 PRO 与 RTX 4080 上开展 O_DIRECT 冷读与进显存端到端测试，分析异步队列过载、块粒度坍塌、LMCache FSConnector、mmap 缺页以及锁页传输开销。"
---

在参与开源 KV 缓存存储层排障时，常能看到不同项目附带的微基准测试难以横向比较。有的实现将多线程耗时加总作为分母，有的在计时窗口内混入数据校验，也有的未绕过操作系统页缓存，测得的实际是内存拷贝速率。为此，我编写了 C++20 基准与审计工具 [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench)。当前 `v0.3.0` 版本包含六种原生内核后端、六套外部引擎适配器、多目录分片支持以及可选的 CUDA 显存端到端传输测试，统一采用 `std::barrier` 墙钟计时、`O_DIRECT` 冷读隔离与窗口外全字节校验。

本文记录在单块 Samsung SSD 990 PRO 1TB 固态硬盘与 NVIDIA RTX 4080 Laptop GPU 上的实测数据。系统环境为 Linux `7.0.0` 内核、ext4 文件系统、GCC `15.2` 与 CUDA `13.1`，所有测试均通过窗口外字节校验且无错位。

> [!SUMMARY]
> 单块 PCIe Gen4 NVMe 上 `1T × io_depth=16` 即可打满 `6.68 GB/s`（P99 `1.0 ms`），扩至 4 线程反降至 `5.04 GB/s`；当 TP 切分或逐层卸载把块粒度压到 `64 KiB` 及以下，单块独立文件模式（含上游 LMCache `FSConnector`）因元数据锁降至预分配 `io_uring` 的约三分之一（`1.81` vs `5.86 GB/s`），主机端合并块至 `≥ 1 MiB` 可挽回三倍以上带宽。

## 异步队列深度与线程数过载

配置异步存储引擎时，工程上常倾向于增加工作线程并拉高队列深度。在单块消费级 PCIe Gen4 NVMe 硬盘上，这种做法会同时降低总带宽并拉长尾延迟。

![Samsung SSD 990 PRO 256 KiB 随机读吞吐与 P99 延迟随线程数变化](/images/kv-offload-bench/throughput_scaling.png)

在 256 KiB 随机冷读下，单线程 `io_uring` 或 `libaio` 配合 `io_depth=16` 时在途数据量为 4 MiB，吞吐即可达到 6.63 至 6.68 GB/s，P99 延迟保持在 1.0 ms 左右，达到单线程 `psync` 速率 1.91 GB/s 的 3.5 倍。

将并发增至四线程且队列深度维持 16 时，在途数据量扩大至 16 MiB，总吞吐反而回落至 5.04 GB/s，与同参数 `fio` 测得的硬件上限 5.041 GB/s 基本一致，同时 P99 延迟升至 4.09 ms。当单块尺寸增至 2 MiB 的 `llama3-8b` 全层块时，高并发会把 P99 延迟推高至 28 至 62 ms。只有在 80% 读与 20% 写的混合负载下，异步队列的并行调度优势才会充分显现，此时 `io_uring` 维持 3.79 GB/s，为同步 `psync` 1.73 GB/s 的 2.19 倍。

针对这类随盘型变化的过载拐点，`kv-offload-bench` 提供了 `--advise` 自动扫描模式，在给定的 P99 延迟约束下搜索吞吐最高的线程数与在途字节上限。

## 张量并行与逐层卸载的块粒度坍塌

按全层 16 token 计算，Llama-3-8B 的单个 KV 块为 2048 KiB，DeepSeek-V3 MLA 为 1100 KiB。在八卡张量并行或逐层异步卸载场景下，单次 I/O 传输粒度会大幅缩小。Llama-3-8B 在八卡张量并行下的整块降至 256 KiB，单卡逐层切分为 64 KiB，DeepSeek-V3 MLA 逐层切分为 20 KiB，Llama-3-8B 八卡逐层切分则降至 8 KiB。

![张量并行与逐层切分下的块粒度吞吐变化](/images/kv-offload-bench/tp_granularity_collapse.png)

传输粒度不低于 256 KiB 时，预分配单文件 `io_uring` 的 6.64 GB/s 与单块独立文件 `per_file` 的 5.53 GB/s 差距有限。粒度降至 64 KiB 及以下后，频繁执行 `openat`、`pread` 与 `close` 带来的文件系统路径查找和元数据锁开销成为主导。64 KiB 下 `per_file` 降至 2.06 GB/s，8 KiB 下仅余 0.79 GB/s；同条件下预分配 `io_uring` 仍分别维持 5.96 GB/s 与 2.68 GB/s，高出约 2.9 至 3.4 倍。

## 上游 LMCache FSConnector 与 Mooncake 轨迹实测

为检验上述现象在真实开源存储连接器中的表现，通过 `scripts/bench_upstream_engines.py` 在 `/dev/shm` 隔离目录拉取并编译了上游 LMCache 的原生 C++ `FSConnector`，对应提交号为 `70319cd`，开启 `use_odirect=true`，配置四工作线程、四读线程及批量大小 16，与内置后端在同盘同条件下对照。同时使用 `--trace` 回放了 Mooncake FAST'25 公开数据集 `conversation_trace.jsonl` 的前 300 条请求。

![上游 LMCache FSConnector 对照与 Mooncake 线上轨迹回放](/images/kv-offload-bench/upstream_and_trace.png)

| 块大小 (`O_DIRECT`) | `fio` 上限 | `kvob io_uring` | `kvob per_file` (4T) | 上游 LMCache `FSConnector` | LMCache 占 `fio` 比例 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| `256 KiB` | 6.47 GB/s | 6.67 GB/s | 5.59 GB/s | 4.94 GB/s | 76.4% |
| `64 KiB` | 5.37 GB/s | 5.86 GB/s | 2.09 GB/s | 1.81 GB/s | 33.7% |
| `16 KiB` | 2.80 GB/s | 3.69 GB/s | 1.21 GB/s | 0.98 GB/s | 35.0% |

零外部依赖的 `per_file` 基线与上游 LMCache `FSConnector` 在三档粒度下走势一致，后者的额外约 12% 至 19% 损耗主要来自键名编码解析与线程池派发开销。对于单次传输不超过 64 KiB 的逐层卸载方案，将小块合并写入预分配区段或多层打包通常能带来三倍以上的带宽恢复。

在 `conversation_trace.jsonl` 冷启动写多读少的回放区间内，异步预分配 `libaio` 录得 6.73 GB/s，读 P99 延迟为 1.11 ms；采用单块独立文件的 `per_file` 受 ext4 文件创建与日志元数据竞争影响，吞吐降至 2.52 GB/s。

## 端到端进显存链路与 mmap 冷读对比

仅测至主机内存会遗漏经由 PCIe 写入 GPU 显存的开销。启用 `--sink` 在 RTX 4080 Laptop GPU 上开展端到端测试，并在计时窗口外从显存回读逐字节核验，可以观察到主机缓冲分配方式与内核访存通路的显著差异。

![端到端进显存全链路与六种内核存储通路对比](/images/kv-offload-bench/gpu_h2d_and_spectrum.png)

采用 `cudaHostAlloc` 分配锁页双缓冲并配合多条 CUDA 流将 `io_uring` 读盘与 `cudaMemcpyAsync` 重叠时，256 KiB、DeepSeek-V3 MLA 1100 KiB 与 Llama-3-8B 2048 KiB 整块写至 GPU 显存的端到端吞吐分别达到 4.79 GB/s、5.70 GB/s 与 5.99 GB/s。若改用普通分页内存执行同步 `cudaMemcpy`，驱动需要经内部锁页缓冲中转并阻塞流水线，端到端速率降至 2.56 至 3.24 GB/s，仅为锁页异步方案的一半左右。

在同一块硬盘的 256 KiB 冷随机读对比中，`io_uring` 达到 6.66 GB/s，`io_uring_sqpoll` 为 6.60 GB/s，`libaio` 为 6.60 GB/s，三者 P99 延迟均在 1.01 至 1.02 ms 之间。采用内存映射的四线程 `mmap` 在冷页缓存下总吞吐跌至 0.85 GB/s，较 `io_uring` 慢 7.8 倍。其延迟分布呈明显双峰特征，重复命中已驻留页使 P50 降至 0.05 ms，而触发主缺页中断的冷读使 P99 升至 3.74 ms，仅观察中位数容易误判其冷读性能。

## 读盘恢复与 GPU 重算的盈亏边界

从 NVMe 恢复 KV 缓存是否优于 GPU 重新计算 Prefill，取决于模型单 token 计算量与单 token KV 字节数的比值。通过 `kv-offload-bench --breakeven` 按实测盘速与因果注意力计算量估算，不同模型呈现出截然不同的边界。

对于 DeepSeek-V3 MLA，单 token 压缩潜变量约 68 KiB，而激活参数量达 37B。在 RTX 4090 与 6.6 GB/s 本地盘组合下，短上下文即可体现读盘优势，32K 上下文全命中时读盘恢复约 350 ms，重算耗时则超过 40 s。对于 Llama-3-8B 这类参数较小而单 token KV 达 128 KiB 的稠密模型，在 H100 SXM 与 5.0 GB/s 盘速下，1K 至 2K 短上下文的全命中理论加速比仅为 1.20 至 1.25 倍；若换成 1 至 2 GB/s 的慢速云盘，短序列阶段直接重算反而更快，直至长序列下注意力平方项推高计算耗时，读盘恢复才具备收益。

## 复现方式

工具以 MIT 协议开源，仅需 Linux、CMake 与 C++20 编译器即可构建，安装 `liburing-dev` 或 CUDA Toolkit 时会自动启用对应后端。完整源码、原始 JSON 数据与出图脚本均位于 [stars-spark/kv-offload-bench](https://github.com/stars-spark/kv-offload-bench)。

```bash
git clone https://github.com/stars-spark/kv-offload-bench.git
cd kv-offload-bench && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j
./build/kv-offload-bench --advise --block-kb 256 --slo-p99-ms 2.0 --dir /path/on/nvme/tmp
```
