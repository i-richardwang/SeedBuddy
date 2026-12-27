# SeedBuddy

[English](README.md) · 简体中文

SeedBuddy 是一个种子萌发试验工作台。通过目标检测对培养皿照片中的种子计数，支持人工标注修正并沉淀训练数据，按处理与观测日汇总萌发统计。

## 核心功能

- **实验记录**：管理处理、重复培养皿（观测单元）和观测日，每张照片与计数均精确关联到对应培养皿与日期。
- **引导拍照**：在实验台用手机逐皿拍照，照片直接归入对应的培养皿，并显示该培养皿上一次的照片以便核对。
- **自动计数**：内置种子检测模型，区分已萌发（`germinated`）、未萌发（`ungerminated`）、空胚（`empty`）与死亡（`dead`）四类状态。
- **图片标注**：基于模型检测结果或 AI Agent 标注建议进行框选修正；已复核结果直接作为实验计数并用于训练。
- **模型训练**：使用样本库中已审阅的样本训练新的 YOLO26 版本，在验证集上对比，并在切换前预览对进行中实验的影响。实验可将已确认的照片自动加入样本库。
- **手工录入与统计排除**：支持实验台手工计数，可将模糊照片或污染/淘汰的培养皿排除出统计。
- **统计与导出**：按处理与观测日计算萌发率、均值、标准差与标准误，支持导出 Excel（`.xlsx`），以及可直接用于 R、Prism 的长表 CSV。
- **桌面客户端**：macOS（Apple Silicon）和 Windows x64 客户端，运行期间自动作为当前账户的个人计算节点。[下载](https://github.com/i-richardwang/SeedBuddy/releases)。
- **照片初筛**：独立命令行工具 [`seedbuddy`](packages/seedbuddy/README.md) 在上传前按培养皿分组并挑选最清晰的可计数照片，生成的 `plates.json` 可连同照片一起添加到工作台。
- **AI Agent 接入**：通过 HTTP 与 MCP 管理实验记录、标注图片并发起训练。

## 架构概览

```mermaid
flowchart LR
  subgraph lab["实验台"]
    direction TB
    photos["培养皿照片"] --> prep["seedbuddy<br/>挑选最清晰照片"]
  end

  subgraph wb["工作台"]
    direction TB
    exp["实验<br/>处理 · 培养皿 · 观测日"]
    ann["图片标注"]
    stats["统计与导出"]
    ds["模型样本库"]
    mv["模型版本"]
    exp -->|"模型计数"| ann
    ann -->|"已复核计数"| stats
    ann -->|"标注数据"| ds
    ds -->|"训练任务"| mv
    mv -.->|"当前版本"| exp
  end

  subgraph workers["seedctl 计算节点"]
    inf["推理<br/>YOLO26"]
    train["训练<br/>CPU · CUDA · Apple Silicon"]
  end

  agents["AI Agent<br/>Claude Code、Codex 等"]

  lab -->|"上传"| wb
  wb -->|"照片"| inf
  inf -->|"检测框"| wb
  wb -->|"训练快照"| train
  train -->|"模型包"| wb
  agents <-->|"MCP / HTTP"| wb
```

- **工作台**：TypeScript、React 19、[TanStack Start](https://tanstack.com/start)、[Bun](https://bun.sh)；PostgreSQL + Drizzle ORM；S3 兼容对象存储；[Better Auth](https://better-auth.com)。
- **目标检测**：[Ultralytics](https://docs.ultralytics.com) YOLO26。OpenCV 定位培养皿以裁剪训练和推理视野。新工作台预置种子萌发类别和标注说明，选择训练或导入的模型版本后即可检测。
- **计算节点**：[`seedctl`](docs/seedctl.md) 支持在 CPU、CUDA 或 Apple Silicon 上运行推理与训练。
- **Agent 接口**：统一的 [HTTP 与 MCP 操作集](docs/agent-api.md) 负责实验与模型管理，并通过同一入口 `/api/mcp` 提供[图像标注](docs/ai-annotation.md)。工具按授权范围开放，标注结果需人工确认。

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| `web/` | 工作台前端、服务端、数据库 Schema、Agent API 与 MCP 服务 |
| `src/seedctl/` | `seedctl` CLI、计算节点运行时、样本库传输、检测与训练 |
| `desktop/` | Electron 桌面端（内嵌工作台并托管个人计算节点） |
| `packages/seedbuddy/` | 独立照片分组与清晰度筛选 CLI |
| `docs/` | 架构、领域规则、API 与运维文档（英文） |

本地搭建、部署与验证命令（`make check`）见 [Development](docs/development.md)。

## 文档索引

以下文档为英文：

- [实验记录、模型与样本库](docs/domain.md)：实验设计、模型生命周期与样本库传输。
- [Readings](docs/readings.md)：计数优先级、统计排除规则、萌发率、汇总统计与 Excel / CSV 导出。
- [Images](docs/images.md)：图片标准化、培养皿检测与后台维护循环。
- [seedctl](docs/seedctl.md)：计算节点、本地训练、切块策略与模型交付。
- [Desktop app](docs/desktop.md)：macOS / Windows 安装、托管节点机制与发布流程。
- [seedbuddy](packages/seedbuddy/README.md)：照片分组、清晰度排序与人工复核 CLI。
- [Agent API](docs/agent-api.md)：HTTP 与 MCP 操作契约、OAuth 2.1 及传输接口。
- [AI annotation](docs/ai-annotation.md)：标注 MCP 服务，以及 [coordinator](docs/ai-annotation-prompts/coordinator.md)、[annotator](docs/ai-annotation-prompts/annotator.md)、[calibrator](docs/ai-annotation-prompts/calibrator.md) 提示词。
- [Accounts](docs/accounts.md)：登录、权限角色与 API Key。
- [Architecture](docs/architecture.md) 与 [Backend architecture](docs/backend-architecture.md)：模块边界、契约生成、计算节点控制面与持久化机制。
- [Interface](docs/interface.md)：设计 Token、页面结构与组件组合约束。
- [Development](docs/development.md)：开发环境、Docker/Zeabur 部署与验证套件。

## 许可协议

采用 [GNU Affero General Public License v3.0 or later](LICENSE)（AGPL-3.0-or-later）。
