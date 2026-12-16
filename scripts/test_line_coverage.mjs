import assert from 'node:assert/strict';
import {coverageByFile,lineRanges,mergeCoverage,validCoverage,formatCoverage} from '../flow-hdl/src/lib/LineCoverage.ts';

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

const files=[{name:'first.v',lines:[2,3]},{name:'second.v',lines:[7,8]}];
assert.deepEqual(coverageByFile(mergeCoverage([{...a,files},b])),[
    {name:'first.v',covered:2,total:2,missed:[]},
    {name:'second.v',covered:1,total:2,missed:[8]},
]);
assert.ok(validCoverage({...a,files}));
assert.equal(validCoverage({...a,files:files.slice(1)}),false);
assert.equal(lineRanges([2,3,4,7,9,10]),'2–4, 7, 9–10');
