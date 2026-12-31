import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));

test('the live config differs from wrangler.jsonc only in the Worker name and hosts',()=>{
  const live=read('wrangler.live.jsonc'),next=read('wrangler.jsonc');
  assert.equal(live.name,'jev-dots-and-boxes');assert.deepEqual(live.routes,[{pattern:'dots-and-boxes.jevplay.games',custom_domain:true}]);
  assert.equal(live.vars.APP_ORIGIN,'https://dots-and-boxes.jevplay.games');assert.equal('LEGACY_APP_ORIGINS' in live.vars,false);
  const shared=({name,routes,workers_dev,preview_urls,vars:{APP_ORIGIN,LEGACY_APP_ORIGINS,...vars},...rest})=>({...rest,vars});
  assert.deepEqual(shared(live),shared(next));
});
