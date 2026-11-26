// Roda os testes do DSP no Node (headless): node tools/run-tests.mjs
import { runTests } from '../js/tests.js';

const rows = runTests();
const w = (s, n) => String(s).padEnd(n);
const cols = [
  Math.max(5, ...rows.map((r) => r.name.length)),
  Math.max(8, ...rows.map((r) => r.expected.length)),
  Math.max(7, ...rows.map((r) => r.got.length)),
];
console.log(`${w('Teste', cols[0])} | ${w('Esperado', cols[1])} | ${w('Obtido', cols[2])} | Resultado`);
console.log(`${'-'.repeat(cols[0])}-+-${'-'.repeat(cols[1])}-+-${'-'.repeat(cols[2])}-+----------`);
for (const r of rows) {
  console.log(`${w(r.name, cols[0])} | ${w(r.expected, cols[1])} | ${w(r.got, cols[2])} | ${r.pass ? 'PASSOU' : 'FALHOU'}`);
}
const failed = rows.filter((r) => !r.pass).length;
console.log(`\n${rows.length - failed}/${rows.length} passaram`);
process.exit(failed ? 1 : 0);
