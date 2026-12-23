import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(dir, p), 'utf8');
const tpl = read('src/index.template.html');
const shaders = read('src/shaders.js');
const audio = read('src/audio.js');
const game = read('src/game.js');
const out = tpl
  .replace('/*__SHADERS__*/', () => shaders)
  .replace('/*__AUDIO__*/', () => audio)
  .replace('/*__GAME__*/', () => game);
fs.writeFileSync(path.join(dir, 'index.html'), out);
console.log('built index.html', out.length, 'bytes');
