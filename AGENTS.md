# antchain

## 开工与恢复

1. 启动、恢复或核对基线时重查 [Engineering OS](https://github.com/jianchuanqi/tiangong-sscm-engineering-os) 已发布且不可移动的 `architecture-v<MAJOR>.<MINOR>.<PATCH>` 附注标签。按三段整数取最高。
2. Issue 正文唯一 `Task architecture baseline` 固定该标签、同标签 `docs/architecture-entrypoint.md` 永久链接、解引用的完整提交号。依入口顺序阅读，按最高版适用与过渡规则升级复核所有开放项。完成项留原基线。缺证、冲突或越界时停写留证，报请裁决。
3. 读本文件、Issue 全文、父项、依赖、来源、[README](README.md)、deno.json 和目录说明。改 web 另读其 AGENTS.md、package.json，从严。

每个实现 Issue 独占一个任务、工作树、`codex/issue-<编号>` 分支和 PR。交接先停写，禁止并写。跨仓改动或独验先建 OS 父项，分仓立项，限本仓写入。

从最新 main 建分支，直提 main。按模板填 `Task start record`，核任务身份、仓库顶层、origin、HEAD、`git status`、分支、PR、父项、依赖、看板及基线。记录相符、依赖满足、获授权且 `Ready to write` 才可按范围写入。恢复、换目录或分支、依赖或权限变化重核。

## 可信基础设施

- Exchange、EDL 按锁定版本调用链客户端、TCS、Myfish/WASM 合约及沙箱。接收受控摘要、参数及配置引用，返回状态、结果引用、回执及制品。业务数据、身份、授权、任务、审计和采用验收归平台。研究回执不代表标准终局。
- 不运行于 DSH，不承担 Connector 节点、插件、Sidecar、组合验收、Shared Contracts 或 TIDAS-Link 职责。保留 fork 历史，见同版仓库目录。上游更新在 Issue 核来源、许可、差异及安全。迁移先固定来源提交、文件、许可、归属及清理边界。
- 示例、测试仅用公开或合成材料。禁读、提交或披露凭据、真实参数和回执、企业数据与关系、秘密路径。不提交 `.env` 或本机制品。真实 TCS 等外联及受控验证须 Issue 明确授权、仓外凭据和最小权限，仅记脱敏摘要、保管位置及结论。

## 验证与审批

核链接、`git diff --check`、文件范围、敏感内容和制品。记录实测与缺项。留原件、必要锁和恢复依据，清理另批。

- `deno task test`
- `deno task contracts:build`、`deno task contracts:test`、`deno task contracts:evm:test`
- `deno task build`、`pnpm --dir web test:sites`

Draft PR 单列 `Closes #N`，Issue Open，看板 Review。交接记目标、负责人、下一步、复核日期。原 PR 按完整提交号独立复验，自测和 [CI](.github/sscm-pr-guard.md) 不能替代。技术项核范围、验收与授权后留证合并。架构、功能或交互变更先等维护者测试确认。手动关单、Done、发布、打标签须逐项授权。误操作停写留证，禁强推、重写历史。
