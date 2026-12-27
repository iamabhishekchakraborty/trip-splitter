import { mkdirSync } from 'node:fs';

mkdirSync('test-results', { recursive: true });

const common = {
  paths: ['tests/e2e/features/*.feature'],
  import: ['tests/e2e/support.mjs', 'tests/e2e/steps/*.mjs'],
  parallel: 0,
  retry: 0
};

export default {
  ...common, tags: 'not @known',
  format: ['progress', 'html:test-results/report.html', 'junit:test-results/junit.xml']
};

export const known = {
  ...common, tags: '@known',
  format: ['progress', 'html:test-results/known.html', 'junit:test-results/known.xml']
};
