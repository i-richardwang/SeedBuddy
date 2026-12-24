# SeedBuddy

English · [简体中文](README.zh-CN.md)

SeedBuddy is a workbench for seed germination experiments. It counts seeds in culture-dish photographs with object detection, lets researchers review and correct annotations to build model corpora, and computes per-treatment germination statistics over time.

## Features

- **Experiment records**: Treatments, replicate units (dishes), and observation days with photos and counts tracked per unit and day.
- **Guided photos**: Photograph dishes one after another on a phone at the bench. Each photo goes straight to its unit, with the dish’s last photo beside it for checking.
- **Automatic counting**: Built-in seed model classifies seeds as `germinated`, `ungerminated`, `empty`, or `dead`.
- **Image annotation**: Review and edit boxes starting from detector outputs or AI agent proposals; confirmed reviews supply experiment counts and training data.
- **Model training**: Train new YOLO26 versions from reviewed samples from the model corpus, compare validation accuracy, and preview how a switch would change running experiments. Experiments can add their confirmed photos to the corpus on their own.
- **Manual counts & exclusions**: Record bench counts and exclude unclear photos or contaminated/discarded units from statistics.
- **Statistics & export**: Per-treatment, per-day germination rate, mean, SD, and SE exported to `.xlsx`, plus a long-format `.csv` for R and Prism.
- **Desktop app**: macOS (Apple Silicon) and Windows x64 Electron app that automatically hosts a personal Worker while running. [Releases](https://github.com/i-richardwang/SeedBuddy/releases).
- **Photo preparation**: [`seedbuddy`](packages/seedbuddy/README.md) CLI groups shots by dish and picks the sharpest countable photo before upload. The workbench takes its `plates.json` with the photos.
- **AI agents**: Manage experiments, train models, and annotate images via HTTP and MCP.

## Architecture

```mermaid
flowchart LR
  subgraph lab["At the bench"]
    direction TB
    photos["Dish photographs"] --> prep["seedbuddy<br/>pick the sharpest shot"]
  end

  subgraph wb["Workbench"]
    direction TB
    exp["Experiments<br/>treatments · dishes · days"]
    ann["Image annotation"]
    stats["Statistics & export"]
    ds["Model corpora"]
    mv["Model versions"]
    exp -->|"model counts"| ann
    ann -->|"confirmed counts"| stats
    ann -->|"annotated images"| ds
    ds -->|"training runs"| mv
    mv -.->|"selected version"| exp
  end

  subgraph workers["seedctl Workers"]
    inf["Inference<br/>YOLO26"]
    train["Training<br/>CPU · CUDA · Apple Silicon"]
  end

  agents["AI agents<br/>Claude Code, Codex…"]

  lab -->|"upload"| wb
  wb -->|"photographs"| inf
  inf -->|"seed boxes"| wb
  wb -->|"training snapshot"| train
  train -->|"model bundle"| wb
  agents <-->|"MCP / HTTP"| wb
```

- **Workbench**: TypeScript, React 19, [TanStack Start](https://tanstack.com/start), [Bun](https://bun.sh), PostgreSQL + Drizzle ORM, S3-compatible storage, [Better Auth](https://better-auth.com).
- **Detection**: [Ultralytics](https://docs.ultralytics.com) YOLO26. OpenCV locates the dish for training and inference. New workbenches include the seed germination classes and annotation instructions. Select a trained or imported version to enable detection.
- **Workers**: [`seedctl`](docs/seedctl.md) runs inference and training on CPU, CUDA, or Apple Silicon.
- **Agent access**: Unified [HTTP & MCP API](docs/agent-api.md) for experiment/model operations, and [AI annotation](docs/ai-annotation.md) at `/api/mcp`. Granted scopes determine which tools are available. Annotation proposals require human confirmation.

## Repository

| Path | Contents |
| --- | --- |
| `web/` | Workbench UI, server, DB schema, Agent API, and the MCP server |
| `src/seedctl/` | `seedctl` CLI, Workers, corpus transfer, detection, and training |
| `desktop/` | Electron desktop app hosting the workbench and a personal Worker |
| `packages/seedbuddy/` | Standalone photo sorting and review CLI |
| `docs/` | Architecture, domain, API, and operator documentation |

See [Development](docs/development.md) for setup, deployment, and verification (`make check`).

## Documentation

- [Records, models and sample corpora](docs/domain.md) — experimental design, model lifecycle, and corpus transfer.
- [Readings](docs/readings.md) — count precedence, exclusions, germination rates, summaries, and Excel and CSV export.
- [Images](docs/images.md) — canonicalization, dish analysis, and maintenance loops.
- [seedctl](docs/seedctl.md) — Workers, local training, tiling, and model delivery.
- [Desktop app](docs/desktop.md) — macOS/Windows installation, hosted Worker lifecycle, and releases.
- [seedbuddy](packages/seedbuddy/README.md) — photo sorting and review CLI.
- [Agent API](docs/agent-api.md) — HTTP and MCP operations, OAuth 2.1, and transfer endpoints.
- [AI annotation](docs/ai-annotation.md) — annotation MCP server, plus [coordinator](docs/ai-annotation-prompts/coordinator.md), [annotator](docs/ai-annotation-prompts/annotator.md), and [calibrator](docs/ai-annotation-prompts/calibrator.md) prompts.
- [Accounts](docs/accounts.md) — authentication, roles, and API keys.
- [Architecture](docs/architecture.md) & [Backend architecture](docs/backend-architecture.md) — module boundaries, contracts, Worker control planes, and persistence.
- [Interface](docs/interface.md) — design tokens, layout primitives, and UI composition rules.
- [Development](docs/development.md) — local setup, Docker/Zeabur deployment, and verification.

## License

GNU Affero General Public License v3.0 or later ([LICENSE](LICENSE)).
