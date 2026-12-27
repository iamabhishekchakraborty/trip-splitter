import { readFile, writeFile } from 'node:fs/promises';
import { visualFiles } from './visual.mjs';

const paths = [390, 1280].map(visualFiles);
const images = await Promise.all(paths.map(file => readFile(file.actual)));
for (const [i, file] of paths.entries()) {
  await writeFile(file.baseline, images[i]);
  console.log('Approved local baseline', file.baseline);
}
