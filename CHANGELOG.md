# Changelog

All notable changes to this project are documented here. Dates follow the local Asia/Shanghai timezone.

## [Unreleased] — 2026-12-12

### Added (Iteration 2)
- `tools/corpus-audit.mjs`: 零依赖 Markdown 语料审计模块与 CLI，提供文本归一化、混淆域名/URL 提取、结构统计、问题诊断、风险评分与目录扫描。
- `test/corpus-audit.test.mjs`: 使用 `node --test` 的单元测试，覆盖归一化、输入边界校验、链接提取、风险信号、选项开关、错误隔离、报告渲染及目录扫描。
- `README.md` / `CHANGELOG.md`: 补齐模块说明、CLI/API 用法、配置项与版本记录。

### Improved
- 将审计逻辑拆分为纯函数（`normalizeText`、`validateEntry`、`extractLinks`、`auditDocument`、`auditCorpus`、`formatReport`）与 I/O 层（`scanDirectory`），提升模块内聚性与可测试性。
- 对文件名长度、内容字节数、关键词列表、文件数与错误预算等参数进行显式校验，单条文档失败不会中断整体扫描。
- 去重域名/URL 结果并按字典序稳定排序，过滤图片扩展名以减少误报。
