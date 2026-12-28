export function visualFiles(width) {
  const engine = process.env.E2E_BROWSER || 'chromium';
  if (!['chromium', 'firefox', 'webkit'].includes(engine)) throw Error('Unsupported browser');
  const stem = 'test-results/' + process.platform + '-' + engine + '-' + width;
  return { actual: stem + '.png', baseline: stem + '-approved.png' };
}
