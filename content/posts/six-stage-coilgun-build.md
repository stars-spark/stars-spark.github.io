---
title: "Summer 2021 Build Log: A 6-Stage Optically Triggered Coilgun"
date: 2021-07-15T18:00:00+08:00
draft: false
tags: ["hardware", "coilgun", "high-voltage", "maker"]
cover: "/images/early-hardware/coilgun-front-detail.jpg"
summary: "Build log from July 2021 documenting a six-stage optically triggered electromagnetic coilgun: ZVS high-voltage charging, per-stage digital voltmeters, circuit-breaker protection, cable rework, and power-on test clips."
---

Right after my high school entrance exams in July 2021, I spent a little over a week building a six-stage electromagnetic coilgun at home. Back then I had not touched embedded firmware or systems programming yet—I was simply fascinated by electromagnetic acceleration and high-voltage pulse circuits, and wanted to solder one together from scratch.

> **Safety warning:** This post is a personal retrospective archive, not a how-to guide. Do not attempt to replicate this build. High-voltage capacitor banks charged to hundreds of volts carry a lethal electric-shock hazard, and high-velocity metal projectiles pose serious injury risks.

## Six-Stage Optical Trigger Architecture

The operating principle is straightforward. A ZVS high-voltage boost module charges six banks of electrolytic capacitors, each paired with an acceleration coil wound along the barrel. Infrared photo-interrupters between stages detect the ferromagnetic projectile as it passes and trigger the next stage's SCR discharge so the projectile accelerates sequentially down the barrel.

During the initial flywire stage, all six capacitor banks, charging rails, optical gates, and the boost converter were sprawled across the floor. Every stage worked cleanly in isolation, yet wiring them onto a shared bus immediately introduced cross-talk and made debugging tedious.

![Early flywire layout of the six-stage coils and capacitor bank](/images/early-hardware/coilgun-early-wiring.jpg)

## Per-Stage Voltage Monitoring and Safety

Because parallel high-voltage capacitor banks rarely charge at the exact same rate, I wired a dedicated three-digit LED voltmeter to every stage. During charging I could watch each bank climb into the 220–280 V range in real time rather than guessing.

![Per-stage digital voltmeters reading 223 V and 283 V during charging](/images/early-hardware/coilgun-voltage-meters.jpg)

High-voltage capacitors leave no room for shortcuts. I added a miniature circuit breaker on the main power input for hard cutoff and made a strict habit of verifying full discharge before touching the soldering iron.

## Cable Management and Power-On Clips

After re-routing and bundling the power and optical-trigger harnesses, the six-stage assembly finally took clean shape: six voltmeters lined up along the barrel, the ZVS boost converter and steel projectiles up front, and main power routed through the breaker.

![Top-down view of the assembled six-stage coilgun after cable management](/images/early-hardware/coilgun-assembled.jpg)

![Close-up of the six-channel voltmeter row, ZVS boost converter, and barrel front](/images/early-hardware/coilgun-front-detail.jpg)

Two short test clips survived from that summer. The first captures flipping the main circuit breaker to energize the six-stage charging bank as the voltmeters light up one by one; the second tests the ZVS booster and relay switching response.

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-poweron.mp4" type="video/mp4">
</video>

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-zvs-test.mp4" type="video/mp4">
</video>

Looking back at these snapshots, the wiring was rough around the edges, yet building out high-voltage charging, optical timing, and safety interlocks by hand was what first got me hooked on hardware and low-level engineering.
