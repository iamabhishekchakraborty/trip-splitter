import { mkdirSync } from 'node:fs';

mkdirSync('test-results', { recursive: true });

export default {
  paths: ['tests/e2e/features/*.feature'],
  import: ['tests/e2e/support.mjs', 'tests/e2e/steps/*.mjs'],
  parallel: 0,
  retry: 0,
  format: ['progress', 'html:test-results/report.html', 'junit:test-results/junit.xml']
};
