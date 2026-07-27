'use strict';
const { readAllUsage } = require('./dataReader.cjs');

const recs = readAllUsage();
let cost = 0, tokens = 0;
const byModel = {};
for (const r of recs) {
  cost += r.cost;
  tokens += r.totalTokens;
  byModel[r.modelName] = byModel[r.modelName] || { cost: 0, reqs: 0, tokens: 0 };
  byModel[r.modelName].cost += r.cost;
  byModel[r.modelName].reqs += 1;
  byModel[r.modelName].tokens += r.totalTokens;
}
console.log('Unique requests:', recs.length);
console.log('Total tokens   :', tokens.toLocaleString());
console.log('Total cost     : $' + cost.toFixed(2));
console.log('Range          :', recs[0]?.timestamp, '->', recs[recs.length - 1]?.timestamp);
console.log('\nBy model:');
for (const [m, v] of Object.entries(byModel).sort((a, b) => b[1].cost - a[1].cost)) {
  console.log(`  ${m.padEnd(12)} ${String(v.reqs).padStart(5)} reqs  ${(v.tokens/1e6).toFixed(1).padStart(7)}M tok  $${v.cost.toFixed(2)}`);
}
