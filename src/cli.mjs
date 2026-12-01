/** Command-line entry point for the corpus auditor. */

import { pathToFileURL } from 'node:url';
import { AuditError, auditCorpus, DEFAULT_THRESHOLD, formatReport, VERSION } from './audit.mjs';
import { readMarkdownCorpus, writeReportFile } from './fs.mjs';

export function parseArgs(argv) {
  const options = {
    dir: '.',
    json: false,
    includeClean: false,
    maxRows: 50,
    maxDepth: 1,
    maxBytes: 1_000_000,
    threshold: 30,
    output: null,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new AuditError('INVALID_ARGUMENT', `missing value for ${arg}`);
      }
      i += 1;
      return argv[i];
    };
    const numberOption = (key, min, max) => {
      const raw = next();
      if (!/^\d+$/.test(raw)) {
        throw new AuditError('INVALID_ARGUMENT', `${arg} expects a number, got: ${raw}`);
      }
      const value = Number(raw);
      if (value < min || value > max) {
        throw new AuditError('INVALID_ARGUMENT', `${arg} must be between ${min} and ${max}`);
      }
      options[key] = value;
    };

    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--version' || arg === '-v') options.version = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--include-clean') options.includeClean = true;
    else if (arg === '--dir') options.dir = next();
    else if (arg === '--output') options.output = next();
    else if (arg === '--threshold') numberOption('threshold', 0, 100);
    else if (arg === '--max-rows') numberOption('maxRows', 1, 100_000);
    else if (arg === '--max-depth') numberOption('maxDepth', 0, 10);
    else if (arg === '--max-bytes') numberOption('maxBytes', 1, 100_000_000);
    else throw new AuditError('INVALID_ARGUMENT', `unknown option: ${arg}`);
  }

  return options;
}

export const USAGE = `Usage: node src/cli.mjs [options]

Options:
  --dir <path>          Directory to scan for .md files (default: .)
  --threshold <0-100>   Flag score threshold (default: ${DEFAULT_THRESHOLD})
  --max-depth <n>       Subdirectory depth (default: 1)
  --max-bytes <n>       Max bytes per file (default: 1000000)
  --max-rows <n>        Max rows in Markdown report (default: 50)
  --include-clean       Include documents below the threshold
  --json                Print machine-readable JSON
  --output <path>       Write the report to a file
  --version, -v         Print version
  --help, -h            Show this help`;

export async function runCli(argv = []) {
  const options = parseArgs(argv);
  if (options.help) return USAGE;
  if (options.version) return VERSION;

  const { documents, errors: readErrors } = await readMarkdownCorpus(options.dir, {
    maxDepth: options.maxDepth,
    maxBytes: options.maxBytes,
  });
  const audit = auditCorpus(documents, {
    threshold: options.threshold,
    maxBytes: options.maxBytes,
  });
  const summary = {
    ...audit,
    errors: [...audit.errors, ...readErrors],
    totals: { ...audit.totals, errors: audit.errors.length + readErrors.length },
  };

  if (options.json) {
    return `${JSON.stringify(summary, null, 2)}\n`;
  }
  return `${formatReport(summary, {
    includeClean: options.includeClean,
    maxRows: options.maxRows,
  })}\n`;
}

const isDirectRun = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  try {
    const output = await runCli(process.argv.slice(2));
    const options = parseArgs(process.argv.slice(2));
    if (options.output) {
      await writeReportFile(options.output, output);
      process.stderr.write(`Report written to ${options.output}\n`);
    } else {
      process.stdout.write(output);
    }
  } catch (error) {
    const code = error instanceof AuditError ? error.code : 'UNEXPECTED_ERROR';
    process.stderr.write(`Error [${code}]: ${error.message}\n`);
    process.exitCode = 1;
  }
}
