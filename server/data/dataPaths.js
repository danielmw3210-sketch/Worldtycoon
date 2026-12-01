import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_DATA_DIR = path.dirname(fileURLToPath(import.meta.url));

export function dataPath(filename) {
  return path.join(process.env.NUMISTA_DATA_DIR || DEFAULT_DATA_DIR, filename);
}