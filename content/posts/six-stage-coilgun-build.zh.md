---
title: "2021 中考暑假记录，在家自制六级光电触发电磁炮"
date: 2021-07-15T18:00:00+08:00
draft: false
tags: ["hardware", "coilgun", "high-voltage", "maker"]
cover: "/images/early-hardware/coilgun-front-detail.jpg"
summary: "记录 2021 年中考结束后的暑假在家里从零拼出六级光电触发电磁炮的过程，涵盖 ZVS 高压升压充电、六路数码管电压监测、空气开关保护、布线整理与上电实拍视频。"
---

2021 年中考结束后的那个七月，我花了一个多星期在家里拼出了一台六级电磁炮。那时候还没接触过嵌入式开发或系统编程，只是对电磁加速和高压充放电原理着迷，把元器件买回来一步步焊通、上电、测电压，看这套结构真正跑起来。

> [!WARNING]
> 本文仅为个人早期实验归档，不构成制作教程，切勿模仿。高压储能电容在数百伏电压下具备致命触电风险，高速发射的金属弹丸同样存在严重伤人隐患，缺乏专业高压防护条件请勿复现此类装置。

## 六级光电触发的整体思路

整台装置的结构并不复杂。前端用一块 ZVS 高压升压模块给六组高压电解电容充电，每级电容对应一段绕制在炮管上的加速线圈，级间通过红外光电门检测铁质弹丸经过的瞬间，再触发下一级可控硅导通放电，让弹丸沿着炮管逐级加速。

刚开始搭电路时走线很乱，六组电容、充放电开关、光电门和升压板全摊在地板上。每一级单独测试都正常，一并到同一条母线上就容易互相干扰，排查起来也费劲。

![早期飞线阶段的多级线圈与电容排布](/images/early-hardware/coilgun-early-wiring.jpg)

## 分级电压监测与安全保护

高压电容并联充电时，各级的电压爬升并不同步。为了避免某一级提前过充或后级电压不足，我给每一级都接了独立的三位数码管电压表，通电后能实时看到各级电容充到 220 V 至 280 V 区间。

![通电充电时数码管显示各级电容电压达到 223 V 与 283 V](/images/early-hardware/coilgun-voltage-meters.jpg)

高压电容一旦存电就不能掉以轻心。后来我在输入端串了一枚小型空气开关做总断路保护，每次调试结束都会先断电并确认电容泄放干净，再拿烙铁改线。

## 整理布线与上电实拍

把电源母线和光电信号线重新梳理捆扎后，整排六级结构终于清爽了许多。六块电压表沿着炮身排成一列，前方是 ZVS 升压模块和金属弹丸，总控电源走空气开关接入。

![重新理线后的六级电磁炮完整俯拍](/images/early-hardware/coilgun-assembled.jpg)

![六路电压表阵列、ZVS 升压模块与炮管前端特写](/images/early-hardware/coilgun-front-detail.jpg)

下面两段视频是当时留在手机里的实拍。第一段记录了合上空气开关后，各级电容开始升压充电、数码管依次点亮的过程，第二段是单独测试 ZVS 升压与继电器开关的响应。

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-poweron.mp4" type="video/mp4">
</video>

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-zvs-test.mp4" type="video/mp4">
</video>

回看这批照片，虽然当年的布线和工艺都很稚嫩，但那次亲手把高压充放电、光电门触发和断路保护一点点搭通的经历，算是后来一直喜欢折腾硬件和底层系统的起点。
