import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (stat.isFile()) out.push(full);
    else throw new Error(`unexpected non-file entry: ${full}`);
  }
  return out;
}

test('package metadata and CI layout', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'dsh-coral-pet');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, './lib/index.js');
  assert.equal(pkg.scripts.test, 'node --test test/*.test.mjs');
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');

  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id:\s*coral-pet/);
  assert.match(patch, /name:\s*'dsh-coral-pet'/);
  assert.match(patch, /route:\s*'\/api\/coral-pet\/state'/);
  assert.equal(patch.includes('heartbeatFile:'), false);
  assert.equal(patch.includes('statusFile'), false);

  const ci = readFileSync(join(ROOT, 'ci', 'test.yml'), 'utf8');
  assert.match(ci, /runs-on:\s*ubuntu-latest/);
  assert.match(ci, /actions\/setup-node@v4/);
  assert.match(ci, /node-version:\s*22/);
  assert.match(ci, /npm test/);
  assert.equal(existsSync(join(ROOT, '.github')), false);
  assert.match(readFileSync(join(ROOT, 'LICENSE'), 'utf8'), /Copyright \(c\) 2027 kimfirefly/);
});

test('repository hygiene: LF, no BOM, no local coupling, no temporary artifacts', () => {
  const files = walk(ROOT);
  const forbidden = [
    'kimi' + ' work',
    'jq' + '183',
    'fox' + 'mail',
    'Moko' + 'King',
    '深海' + '群聊',
    '雪' + '团',
    '望' + '舒',
    '鱼' + '鱼',
    '泡' + '泡',
    '珊' + '瑚',
    '艾' + '玛',
    '樱' + '羽',
    '主' + '上',
    'shan' + 'hu',
    'm' + 'code',
    'connector' + '__',
  ].map((word) => word.toLowerCase());
  const drivePath = /(?<![A-Za-z0-9])[A-Za-z]:[\\/](?![\\/])/;

  for (const file of files) {
    const rel = relative(ROOT, file);
    const segments = rel.split(/[\\/]/);
    assert.equal(segments.includes('node_modules'), false, rel);
    assert.equal(segments.includes('__pycache__'), false, rel);
    assert.equal(file.endsWith('.py'), false, rel);
    assert.equal(file.endsWith('.pyc'), false, rel);
    assert.equal(file.endsWith('.log'), false, rel);
    assert.equal(file.endsWith('.tmp'), false, rel);
    assert.equal(file.endsWith('status.json'), false, rel);

    const buf = readFileSync(file);
    assert.equal(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `BOM: ${rel}`);
    assert.equal(buf.includes(13), false, `CR byte: ${rel}`);
    const text = buf.toString('utf8');
    const lower = text.toLowerCase();
    for (const word of forbidden) {
      assert.equal(lower.includes(word), false, `forbidden token in ${rel}`);
    }
    assert.equal(drivePath.test(text), false, `local drive path in ${rel}`);
  }
});
