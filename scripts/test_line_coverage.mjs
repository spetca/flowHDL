import assert from 'node:assert/strict';
import {mergeCoverage,validCoverage,formatCoverage} from '../flow-hdl/src/lib/LineCoverage.ts';

const a={id:'a'.repeat(64),total:4,hits:[0,1]};
const b={...a,hits:[1,2]};
assert.ok(validCoverage(a));
assert.deepEqual(mergeCoverage([a,b]),{...a,hits:[0,1,2]});
assert.equal(mergeCoverage([a,{...b,id:'b'.repeat(64)}]),undefined);
assert.equal(mergeCoverage([]),undefined);
assert.equal(validCoverage({...a,hits:[1,1]}),false);
assert.equal(validCoverage({...a,hits:[4]}),false);
assert.equal(formatCoverage({...a,total:0,hits:[]}), 'No instrumented lines');
assert.equal(formatCoverage(mergeCoverage([a,b])), '75.0% (3/4)');
