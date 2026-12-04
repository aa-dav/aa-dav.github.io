#!/usr/bin/env node
/**
 * Builds data/levels/index.json from the level files in data/levels.
 *
 * The browser cannot list a directory, so the main menu reads this index.
 * Run this script after adding, renaming or deleting a level:
 *
 *   node tools/generate-levels-index.mjs
 *
 * Only files that contain a non-empty "sectors" array are listed. Service
 * files (index.json), hidden files, names starting with "_" and common backup
 * suffixes such as ".previous.json" are skipped. The menu shows the file name
 * without the ".json" extension.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LEVELS_DIR = join(ROOT, 'data', 'levels');
const INDEX_FILE = 'index.json';
const INDEX_PATH = join(LEVELS_DIR, INDEX_FILE);
const SKIP_SUFFIXES = ['.previous.json', '.backup.json', '.bak.json', '.tmp.json'];
const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

const titleForFile = (file) => file.replace(/\.json$/i, '').trim();

const files = [];
const skipped = [];

for (const name of readdirSync(LEVELS_DIR)) {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.json')) continue;
  if (name === INDEX_FILE || name.startsWith('.') || name.startsWith('_')) continue;
  if (SKIP_SUFFIXES.some((suffix) => lower.endsWith(suffix))) continue;

  const path = join(LEVELS_DIR, name);
  if (!statSync(path).isFile()) continue;

  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (!data || typeof data !== 'object' || !Array.isArray(data.sectors) || data.sectors.length === 0) {
      skipped.push(`${name}: нет непустого массива sectors`);
      continue;
    }
    files.push(name);
  } catch (error) {
    skipped.push(`${name}: ${error.message}`);
  }
}

files.sort((a, b) => collator.compare(titleForFile(a), titleForFile(b)));

const index = {
  format: 'huarev-level-index',
  version: 1,
  levels: files,
};

writeFileSync(INDEX_PATH, `${JSON.stringify(index, null, 2)}\n`, 'utf8');

console.log(`Записан ${INDEX_FILE}: уровней ${files.length}.`);
for (const name of files) console.log(`  + ${name}`);
for (const item of skipped) console.log(`  - пропущен ${item}`);
