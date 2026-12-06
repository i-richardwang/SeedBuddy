SeedBuddy Desktop 0.1.5 upgrades the hosted Worker runtime to host protocol 2 with structured live status streaming, hardened account-switching and reconnection resilience, and full compatibility with the new accelerated YOLO26 native-patch training and batched dish inference engine on Apple Silicon (MPS `bf16`) and NVIDIA GPUs (CUDA Tensor Core AMP + `channels_last`). Install this version over 0.1.4, open SeedBuddy, and let the Worker finish preparing. If you are currently training, finish or pause the run before closing the old app to upgrade.

Choose the SeedBuddy installer for your computer.

- **Windows x64 (Intel or AMD)**. Download and run `SeedBuddy-…-win-x64-setup.exe`, then open SeedBuddy from the Start menu. Windows may show an unknown-publisher prompt for this unsigned installer.
- **Mac with Apple Silicon**. Open `SeedBuddy-…-mac-arm64.dmg` and drag SeedBuddy into Applications. If macOS cannot verify the developer on first launch, choose Done, open System Settings → Privacy & Security, and choose Open Anyway beside SeedBuddy.

Enter your workbench address and sign in. See [Desktop app](https://github.com/i-richardwang/SeedBuddy/blob/main/docs/desktop.md) for details.

---

SeedBuddy 桌面端 0.1.5 升级托管计算节点至主机协议 2，带来结构化实时状态流、更稳健的账号切换与断线恢复机制，并完整支持新版高速 YOLO26 原生切片训练与批量培养皿推理引擎（原生兼容 Apple Silicon MPS `bf16` 与 NVIDIA CUDA Tensor Core 混合精度加速）。已安装 0.1.4 的用户可直接运行新版安装包覆盖升级，打开后等待计算节点就绪即可。如果正在训练，请先等本次任务结束或在工作台暂停，再退出旧版进行升级。

根据电脑选择 SeedBuddy 安装包。

- **Windows x64（Intel 或 AMD）**。下载并运行 `SeedBuddy-…-win-x64-setup.exe`，然后从开始菜单打开 SeedBuddy。安装包未签名，Windows 可能会提示发布者未知。
- **Apple 芯片 Mac**。打开 `SeedBuddy-…-mac-arm64.dmg`，把 SeedBuddy 拖入「应用程序」。如果首次打开时 macOS 提示无法验证开发者，点「完成」，再到「系统设置 → 隐私与安全性」，点 SeedBuddy 旁的「仍要打开」。

打开 SeedBuddy 后，输入工作台地址并登录。
