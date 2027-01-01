---
title: "2022 Self-Hosting Log: Running a 24/7 QQ Chatbot Gateway on a Jetson Nano"
date: 2022-07-21T22:00:00+08:00
draft: false
tags: ["jetson-nano", "linux", "self-hosting", "mirai", "maker"]
cover: "/images/early-hardware/jetson-board.jpg"
summary: "Notes from 2022 on turning an NVIDIA Jetson Nano into an always-on home micro-server running Mirai Console Loader, mirai-api-http, and chat plugins headlessly over SSH."
---

Between my first and second years of high school in 2022, I picked up an NVIDIA Jetson Nano. With a quad-core ARM CPU, gigabit Ethernet, a chunky passive heatsink, and a power draw of only a few watts, it made a great always-on home micro-server.

![NVIDIA Jetson Nano wired up on the desk with its passive heatsink and Ethernet](/images/early-hardware/jetson-board.jpg)

## Deploying the Mirai Gateway on Ubuntu

I flashed Ubuntu onto the board and deployed a QQ chatbot gateway built around the Mirai open-source stack active in July 2022, matching the exact versions captured in the terminal logs:

- Core protocol and console: [mamoe/mirai](https://github.com/mamoe/mirai) (`v2.12.0`).
- Launcher and dependency manager: [iTXTech/mirai-console-loader](https://github.com/iTXTech/mirai-console-loader) (`mcl v2.1.0`).
- HTTP and WebSocket API bridge: [project-mirai/mirai-api-http](https://github.com/project-mirai/mirai-api-http) (`v2.5.2`).

On top of that gateway sat plugins such as `chat-command`, `meme-helper`, conversational bots, and group utilities.

This was my first hands-on introduction to real Linux operations—fixing corrupted artifact checksums, untangling plugin version mismatches, and reading Java stack traces in a terminal. That loop of reading raw logs, patching configs, and restarting services stuck with me ever since.

![Mirai Console Loader verifying and starting mirai-core, mirai-api-http, and plugins on Ubuntu](/images/early-hardware/jetson-mirai-mcl.jpg)

## Configuring Permission Trees and Commands

Once the plugins loaded cleanly, I configured fine-grained command permissions through the console's `permission` tree so group members could use chat commands without exposing admin actions.

![Configuring the Mirai plugin permission tree and group commands in the terminal](/images/early-hardware/jetson-mirai-perms.jpg)

## Going Headless 24/7

After the gateway ran stably, I perched the Jetson Nano on top of my desktop PC tower with Ethernet and dedicated power, unplugged the monitor, and maintained it headlessly over SSH. It was my first taste of keeping a quiet, always-on Linux node running at home.

![Jetson Nano running headless 24/7 on top of the desktop PC case](/images/early-hardware/jetson-home-server.jpg)
