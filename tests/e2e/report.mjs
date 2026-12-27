import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const report = process.argv[2] === 'known' ? 'test-results/known.html' : 'test-results/report.html';
createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end();
  let html;
  try { html = readFileSync(report); }
  catch { return res.writeHead(503).end('Report unavailable. Run the suite and refresh.'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}).listen(4174, '127.0.0.1', () => console.log('Open http://127.0.0.1:4174/ (Ctrl+C to stop)'));
