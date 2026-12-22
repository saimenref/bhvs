<div align="center">

# 🛡️ MdHygieneAudit

**Catch SEO spam and gambling ads before they poison your repository.**

[![CI](https://img.shields.io/github/actions/workflow/status/saimenref/md-hygiene-audit/ci.yml?branch=main&label=CI&logo=github&style=flat-square)](https://github.com/saimenref/md-hygiene-audit/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.6-brightgreen?logo=node.js&style=flat-square)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-00c853?style=flat-square)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-node%3Atest-3f51b5?style=flat-square)](test/)

<img src="assets/preview.svg" alt="MdHygieneAudit risk analysis preview" width="720" />

</div>

---

## Why?

Promotional spam in Markdown repositories rarely looks like plain text. It hides gambling and
SEO landing pages behind full-width characters, mathematical alphanumerics (`𝗛𝗙𝟯𝟯𝟲.𝗰𝗰`),
combining underlines (`H̲F̲3̲3̲6̲.̲C̲C̲`), zero-width fillers, remote image embeds, and repeated
keyword-stuffed lines.

`md-hygiene-audit` is a **zero-dependency** Node.js CLI + library that folds those obfuscations,
scores documents against an explicit, weighted indicator catalog, and produces deterministic
text or JSON reports. It never makes network requests and never executes document content.

## Features

- **Obfuscation-resistant normalization** — NFKC folding, mathematical/full-width glyph mapping,
  combining-mark and zero-width stripping before domain extraction.
- **Transparent weighted scoring** — five documented indicators (`obfuscated-urls`,
  `promotional-terms`, `guarantee-claims`, `external-image-links`, `duplicate-lines`) capped at 100,
  with severity bands `low` / `medium` / `high`.
- **Guarded filesystem traversal** — no symlink following, no `.git` / `node_modules` crawling,
  explicit `maxBytes`, `maxDepth`, and `maxFiles` bounds; per-file errors are isolated rather than
  aborting the scan.
- **CI-friendly exit codes** — `--strict` returns `2` when flagged files or read errors exist.
- **Zero dependencies** — pure ES modules using only Node.js built-ins; runs directly on Node 22+.

## Quick start

```bash
# Scan the current repository (text report)
node scripts/audit.mjs .

# Machine-readable output for automation
node scripts/audit.mjs fixtures --json

# Fail CI on flagged documents or read errors
node scripts/audit.mjs . --strict

# Recurse into subdirectories, tune the threshold, show only the top 5
node scripts/audit.mjs . -r --threshold 40 --top 5

# Show help
node scripts/audit.mjs --help
```

Example output:

```text
Root: /path/to/repo
Scanned: 3 file(s), flagged: 1, errors: 0
Total bytes: 1842, unique domains: 3
Severity: high=1 medium=0 low=2
  [FLAGGED] fixtures/spam-obfuscated.md score=86 severity=high domains=2
  [ok] fixtures/clean-guide.md score=0 severity=low domains=0
```

### Options

| Flag | Default | Description |
| --- | --- | --- |
| `[root]` | `.` | Directory to scan for `.md` files |
| `--json` | `text` | Emit JSON instead of the text report |
| `-r, --recursive` | off | Include subdirectories up to `--max-depth` |
| `--include-hidden` | off | Include dotfiles and dot-directories |
| `--max-bytes <n>` | `1048576` | Maximum bytes per Markdown file |
| `--max-depth <n>` | `8` | Maximum recursion depth |
| `--max-files <n>` | `10000` | Maximum collected documents |
| `--threshold <0-100>` | `60` | Score at or above which a file is flagged |
| `--top <n>` | `0` (all) | Limit text output to the N highest-risk files |
| `--strict` | off | Exit with code `2` on flagged files or errors |
| `-h, --help` | — | Print usage |

### Programmatic API

```js
import { analyzeDocument, auditDirectory, normalizeForScan } from 'md-hygiene-audit';

normalizeForScan('H̲F̲3̲3̲6̲.̲C̲C̲'); // => 'HF336.CC'

const analysis = analyzeDocument('# Release notes\nAll systems operational.', 'notes.md');
console.log(analysis.riskScore, analysis.severity, analysis.indicators);

const report = await auditDirectory('./docs', { recursive: true, threshold: 40 });
console.log(report.summary, report.errors);
```

## Architecture

```text
scripts/
  audit.mjs                Public facade, CLI argument parsing, exit codes
  lib/
    text.mjs               NFKC normalization, invisible glyph and domain patterns
    analyzer.mjs           Weighted indicator catalog and document scoring
    files.mjs              Guarded directory traversal with error isolation
    errors.mjs             AuditError type, option bounds, fs error mapping
    report.mjs             Summary aggregation and text/JSON rendering
fixtures/                  Clean, obfuscated-spam, and edge-case Markdown samples
test/                      node:test unit, integration, and CLI subprocess suites
tools/corpus-audit.mjs     Standalone corpus inspection utility (no imports)
.github/workflows/ci.yml   Continuous integration
```

The pure analysis layer (`text.mjs`, `analyzer.mjs`, `report.mjs`) performs no I/O so scoring is
deterministic and trivially unit-testable. The filesystem layer (`files.mjs`) handles disk access,
validates every path with `lstat` / `realpath`, and converts failures into structured report errors.

## Testing & development

```bash
npm test                 # node --test over all unit, fixture, and CLI tests
npm run test:coverage    # same suite with Node's built-in coverage reporter
npm run audit:fixtures   # manually audit the checked-in fixtures
```

The test suite uses only `node:test`, `node:assert/strict`, and `node:child_process`:

- `test/text.test.mjs` — normalization, domain extraction, and pattern helpers.
- `test/analyzer.test.mjs` — indicator weights, scoring, severity bands, and input validation.
- `test/files.test.mjs` — directory traversal guardrails and per-file error isolation.
- `test/cli.test.mjs` — CLI argument parsing and end-to-end subprocess scenarios against `fixtures/`.
- `test/corpus-audit.test.mjs` — standalone `tools/corpus-audit.mjs` utility.

## License

MIT — see [LICENSE](LICENSE).
