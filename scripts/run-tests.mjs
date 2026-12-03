import { globSync } from 'node:fs';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const suite = process.argv[2];
if (!['unit', 'integration', 'concurrency', 'e2e', 'load'].includes(suite)) {
  throw new Error('Specify a supported test suite');
}

const paths = process.argv.slice(3);
const files = paths.length > 0 ? paths : globSync('tests/' + suite + '/**/*.{test,spec}.{mjs,ts}');
if (files.length === 0) {
  console.error('No tests have been added to the ' + suite + ' suite.');
  process.exitCode = 1;
} else {
  run({ files, isolation: 'none' })
    .on('test:fail', () => { process.exitCode = 1; })
    .compose(spec)
    .pipe(process.stdout);
}
