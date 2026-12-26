import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const nonnegative = (value) => Number.isFinite(value) && value >= 0;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const ratio = (value) => nonnegative(value) && value <= 1;

function field(record, key) {
  if (record !== null && typeof record === 'object' && !Array.isArray(record) && Object.hasOwn(record, key)) {
    return record[key];
  }
}

export function evaluate(metrics) {
  const failures = new Set();
  function check(path, predicate) {
    const value = path.split('.').reduce(field, metrics);
    if (!predicate(value)) failures.add(path);
    return value;
  }

  check('firstResultMs', (value) => nonnegative(value) && value <= 30_000);
  for (const channel of ['voice', 'text']) {
    const samples = check(`${channel}.n`, (value) => count(value) && value >= 100);
    check(`${channel}.p95Ms`, (value) => nonnegative(value) && value <= 3_000);
    const errors = check(`${channel}.errors`, count);
    const timeouts = check(`${channel}.timeouts`, count);
    if (count(samples) && count(errors) && count(timeouts) && errors > samples - timeouts) {
      failures.add(`${channel}.errors`);
      failures.add(`${channel}.timeouts`);
    }
  }

  check('recovery.repeatsPerCase', (value) => count(value) && value >= 20);
  for (const key of ['lost', 'duplicates', 'crossAccount']) {
    check(`recovery.${key}`, (value) => value === 0);
  }
  check('recovery.traceRate', (value) => value === 1);

  const samples = check('model.samples', (value) => count(value) && value >= 120);
  check('model.holdout', (value) => count(value) && value >= 30 && (!count(samples) || value <= samples));
  check('model.actionF1', (value) => ratio(value) && value >= 0.95);
  check('model.timeAccuracy', (value) => ratio(value) && value >= 0.95);
  check('model.falseCreationRate', (value) => ratio(value) && value <= 0.02);
  const cost = check('model.costPer100', nonnegative);
  const baseline = check('model.baselineCostPer100', nonnegative);
  if (nonnegative(cost) && nonnegative(baseline) && cost > baseline) {
    failures.add('model.costPer100');
  }

  return [...failures];
}

function main(args) {
  if (args.length !== 1) {
    console.error('Usage: node scripts/check-release-metrics.mjs report.json');
    return 2;
  }
  let metrics;
  try {
    metrics = JSON.parse(readFileSync(args[0], 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    console.error('Could not read the metrics report as JSON.');
    return 2;
  }
  const failures = evaluate(metrics);
  if (failures.length) {
    for (const path of failures) console.error(`Missing, invalid, or outside the allowed threshold: ${path}`);
    return 1;
  }
  console.log('The supplied metrics meet the configured thresholds.');
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
