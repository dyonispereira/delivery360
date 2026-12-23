import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Toda ação gravada na auditoria precisa de nome em português na tela do admin. */
describe('nomes da auditoria', () => {
  const src = join(__dirname, '..');
  const labels = readFileSync(join(__dirname, '../../../web/src/app/admin/auditoria/labels.ts'), 'utf8');

  it('nenhuma ação aparece na tela em código', () => {
    const missing = new Set<string>();
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
      for (const line of readFileSync(join(src, file), 'utf8').split('\n')) {
        if (!/\baction:/.test(line)) continue;
        for (const [, code] of line.slice(line.indexOf('action:')).matchAll(/'([a-zA-Z_]+(?:\.[a-zA-Z_]+)+)'/g)) {
          if (!labels.includes(`'${code}':`)) missing.add(code);
        }
      }
    }
    expect([...missing]).toEqual([]);
  });
});
