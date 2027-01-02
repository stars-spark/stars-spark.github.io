---
title: "修复 Mooncake 存储基准测试的多线程吞吐统计错误"
date: 2026-12-11T16:05:00+08:00
draft: false
tags: ["mooncake", "open-source", "storage", "benchmark", "cpp"]
cover: "/images/covers/mooncake-pr-6119.png"
summary: "记录 kvcache-ai/Mooncake#6119 的排查与修复过程，包括多线程吞吐分母错误、计时窗口内的校验干扰、latch 隔离方案以及与 fio 的对照实测。"
---

本文记录我合入 [kvcache-ai/Mooncake](https://github.com/kvcache-ai/Mooncake) 的 [PR #6119](https://github.com/kvcache-ai/Mooncake/pull/6119)，改动集中在单文件 `mooncake-store/benchmarks/storage_backend_bench.cpp`。

问题来自一组冷读压测数据。在单块 Samsung 990 PRO NVMe 上运行 `concurrent_load`，16 个线程在 2.9 秒内共读取 12.5 GiB 数据，按墙钟时间折算约为 4.4 GB/s，与同机 `fio` 测得的随机冷读带宽接近。但压测程序上报的吞吐仅为 315 MB/s。随着线程数从 1 增至 16，上报值反而由 569 MB/s 降至 315 MB/s。

## 吞吐随线程数上升而下降的原因

查看 `BenchmarkStats` 的实现，原代码将吞吐定义为总字节数除以所有操作耗时之和。

$$
\text{Throughput}_{\text{old}} = \frac{\text{total\_bytes}}{\sum_{i} \text{latency}_i}
$$

单线程顺序执行时，各次操作不重叠，耗时之和近似于墙钟时间。但在 $N$ 线程并发场景下，各线程的 I/O 耗时在时间轴上重叠，分母被放大至约 $N \times T_{\text{wall}}$，计算结果退化为单线程平均速率。线程数增加后，队列与锁竞争抬高单次操作的平均延迟，导致上报数值随并发度升高而下降。

## 同一调用路径下的三处连带缺陷

排查 `load` 与 `concurrent_load` 的完整执行路径时，发现三处与计时及校验相关的并发问题。

其一，`concurrent_load` 将 `VerifyBuffer` 置于起止 latch 之间，`load` 也在计时器启动后内联执行校验。若仅将分母替换为墙钟时间，CPU 校验开销仍会混入 I/O 耗时。

其二，`concurrent_load` 未调用 `ShouldVerify()`，忽略了 `--verify` 与 `--verify_rate` 参数，对每个 batch 均执行校验。

其三，`concurrent_load` 未调用 `CheckVerification()`。发生校验失败时，仅在单次统计中输出日志，不会累加至全局失败计数，进程仍返回退出码 0，`--fail_fast` 不生效。

## 修复实现

修改限定在 `mooncake-store/benchmarks/storage_backend_bench.cpp` 内部，分为指标拆分、校验后移与参数接线三部分。

指标层面，`GetThroughputMBps()` 改为按实测阶段墙钟时间 `GetElapsedSeconds()` 计算，汇总表列头调整为 `MB/s (wall)`。原有的延迟累加口径保留为 `GetBusyRateMBps()`，标明为单线程视角的后端繁忙速率，用于辅助观察框架自身开销。

```cpp
double GetThroughputMBps() const {
    double wall_clock_sec = GetElapsedSeconds();
    return (wall_clock_sec > 0)
               ? (static_cast<double>(total_bytes_) / MB) / wall_clock_sec
               : 0;
}

double GetBusyRateMBps() const {
    double backend_time_sec = total_backend_time_ms_ / 1000.0;
    return (backend_time_sec > 0)
               ? (static_cast<double>(total_bytes_) / MB) / backend_time_sec
               : 0;
}
```

校验层面，新增 `VerifyReadback()` 函数，在计时器停止后按 `ShouldVerify()` 抽样重读已测 batch，并通过 load map 中保留的 `slice.ptr` 读取数据，以兼容会重定向缓冲指针的后端实现。针对 `concurrent_load` 中各线程结束时刻不一致的问题，增设 `timer_stopped` latch，确保先结束的工作线程等待主线程停表后再开始重读校验，避免校验流量与仍在计时的读线程争抢磁盘带宽。

参数层面，`concurrent_load` 接入 `ShouldVerify()` 与 `CheckVerification()`，使 `--verify`、`--verify_rate` 和 `--fail_fast` 恢复预期行为。

## 修改前后实测与 fio 对照

对比测试在同一台主机上交替运行修改前后的构建版本，每档运行 3 次取中位数。测试硬件为 Samsung 990 PRO 1 TB、ext4、Linux 7.0.0-44、20 核 CPU 与 30 GiB 内存，使用 Bucket 后端、128 KiB 值大小、batch 32、每线程 200 个 batch，并在预热与计时读之间通过 `--cache_mode=drop_cache_external` 清理页缓存。对照组采用 `fio` 的 128k 随机冷读，`ioengine=psync`、`direct=0`，每次运行前同样清空页缓存。

| 线程数 | 修复前上报 MB/s | 修复前实测字节/墙钟 | 修复后上报 MB/s | fio 128k 冷读 MB/s |
| --- | --- | --- | --- | --- |
| 1 | 569 | 457 | 510 | 529 |
| 2 | 594 | 964 | 1054 | 1069 |
| 4 | 629 | 2105 | 2221 | 2756 |
| 8 | 575 | 3951 | 4005 | 3816 |
| 16 | 315 | 4429 | 4404 | 4330 |

修复后，上报吞吐与墙钟实测带宽一致，从 1 线程的 510 MB/s 扩展至 16 线程的 4404 MB/s，与 `fio` 的 529 至 4330 MB/s 趋势吻合。单线程冷读 `load` 因校验移出计时区，墙钟耗时由 4.16 秒降至 3.59 秒。

## 行为变更边界

本次修改在语义上带来三处变化，已在 PR 说明中明确列出。

- 校验核对的对象改为计时结束后二次重读的数据，与 `offload` 现有逻辑一致。该方式可检出持久化写入错误，但无法捕获仅在单次读取中偶发的瞬态错误。
- `load` 配合 `--fail_fast` 原先在首个错误 key 处中止，现改为在 readback 校验结束后返回相同的错误信息与非零退出码。
- 单线程 `offload` 的墙钟吞吐会包含操作间隔中的 `FillBuffer` 与请求构造耗时，在本机约占墙钟时间的 15%。原有的框架开销提示会据此触发，纯后端速率仍可通过 `Busy rate` 查看。
