# agent-platform

**English** · [中文](#中文)

An agent platform for internal operations teams. Its primary goal is to **centrally manage LLM quota and cost** for agents. Its secondary goal is to let teams build, release, and maintain their own agents under one shared standard. On-call engineers use agents through a web chat or a CLI; the API is open but not the main entry point.

![Three-layer architecture](assets/diagrams/en/01-architecture.gif)

The design is split into three layers plus a shared runtime:

| Layer | Document | Question it answers |
| --- | --- | --- |
| Overview | [00 Three-Layer Architecture](docs/en/00-overview.md) | What are the layers, principles, and roadmap? |
| End-user layer | [01 Chat Entry and Connections](docs/en/01-end-user.md) | How do users work with agents, and how are the credentials agents use managed? |
| Agent management layer | [02 Agent Development, Registration, and Release](docs/en/02-agent-management.md) | Where is the boundary between the platform and an agent? |
| Platform capability layer | [03-1 Model Access and Billing](docs/en/03-1-model-access-and-billing.md) | How are per-model pricing rules converted into one platform cost? |
| Platform capability layer | [03-2 Logs, Monitoring, and Events](docs/en/03-2-observability-and-events.md) | How is every model and tool call traced and audited? |
| Platform capability layer | [03-3 Quota and SSO](docs/en/03-3-quota-and-sso.md) | How is budget allocated, and who is a cost attributed to? |
| Runtime | [04 Runtime](docs/en/04-runtime.md) | How are tasks executed, recovered, approved, and rolled back? |
| Development | [05 Development Guide](docs/en/05-development.md) | Project layout, module rules, extension points, conventions |
| Development | [06 Code and Troubleshooting Index](docs/en/06-code-index.md) | Where code lives, and where to look when something breaks |

| | |
| --- | --- |
| ![User journey](assets/diagrams/en/02-user-journey.gif) | ![Credential resolution](assets/diagrams/en/03-credential-resolution.gif) |
| ![Metering and quota](assets/diagrams/en/04-metering-quota.gif) | ![Release and rollback](assets/diagrams/en/05-release-rollback.gif) |

Feedback is welcome. Open an issue or start a discussion.

---

## 中文

[English](#agent-platform) · **中文**

面向内部运维团队的 Agent 平台。首要目标是**集中管理 Agent 的大模型配额与成本**，其次是让各团队在统一规范下开发、发布和维护自定义 Agent。值班员主要通过 Web 对话界面或 CLI 使用 Agent，API 同样开放，但不作为主要入口。

![三层架构总览](assets/diagrams/zh/01-architecture.gif)

设计分为三层，外加共享的运行时：

| 层级 | 文档 | 回答的问题 |
| --- | --- | --- |
| 总览 | [00 三层架构](docs/zh/00-overview.md) | 分几层、遵循什么原则、分几个阶段落地？ |
| 终端用户层 | [01 对话入口与连接凭证](docs/zh/01-end-user.md) | 用户怎么用 Agent？Agent 使用的凭证怎么管理？ |
| Agent 管理层 | [02 Agent 开发、注册与发布](docs/zh/02-agent-management.md) | 平台和 Agent 的边界在哪里？ |
| 平台能力层 | [03-1 模型接入与计费](docs/zh/03-1-model-access-and-billing.md) | 每个模型计费规则不同，怎么换算成平台统一的费用？ |
| 平台能力层 | [03-2 日志、监控与事件](docs/zh/03-2-observability-and-events.md) | 每次模型调用和工具调用怎么追踪和审计？ |
| 平台能力层 | [03-3 配额与 SSO](docs/zh/03-3-quota-and-sso.md) | 预算怎么分配？费用记在谁头上？ |
| 运行时 | [04 运行时](docs/zh/04-runtime.md) | 任务如何可靠执行、恢复、审批和回滚？ |
| 开发 | [05 开发指南](docs/zh/05-development.md) | 项目结构、模块规则、扩展点、统一约定 |
| 开发 | [06 代码与排障索引](docs/zh/06-code-index.md) | 代码在哪里，出了问题先看哪里 |

| | |
| --- | --- |
| ![用户使用 Agent 的完整路径](assets/diagrams/zh/02-user-journey.gif) | ![凭证解析与权限交集](assets/diagrams/zh/03-credential-resolution.gif) |
| ![模型调用计量与配额结算](assets/diagrams/zh/04-metering-quota.gif) | ![Agent 发布与回滚](assets/diagrams/zh/05-release-rollback.gif) |

欢迎提 issue 或在 Discussions 中交流意见。

---

## Diagrams / 动图

The animated diagrams are rendered from HTML scenes in [`tools/diagrams`](tools/diagrams) with headless Chrome. Each scene contains both the English and the Chinese text.

动图由 [`tools/diagrams`](tools/diagrams) 中的 HTML 场景通过无头 Chrome 渲染，每个场景同时包含中英文文案。

```bash
cd tools/diagrams
npm install
npm run render                                   # all scenes, both languages
node render.mjs --scene 04-metering-quota --lang en
node render.mjs --preview --times 2,5,10         # PNG frames in .preview/
```

Set `CHROME_PATH` if Chrome is not at the default macOS location.
