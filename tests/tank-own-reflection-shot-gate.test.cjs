const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/own-reflection-shot-gate.json')));
const input=()=>structuredClone(fixture.observation),plain=x=>JSON.parse(JSON.stringify(x));
const api=()=>new vm.Script(source+'\n({act,TankKit,skipFastOwnReturn,possibleShots:()=>ownPossibleShots})').runInNewContext({});
function apply(o=input(),commands=fixture.parent_action.commands,extra={}){
  const out={commands:structuredClone(commands),speech:[],...extra},kit=api();
  kit.TankKit.step(o,(me,rivals,game)=>kit.skipFastOwnReturn(me,game,out));
  validate(out,o.first);return plain(out);
}

test('the 07:35 legal firing window keeps aim and omits the short returning shot',()=>{
  const out=plain(api().act(input()));validate(out,false);assert.deepEqual(out,fixture.expected);
});

test('a filtered fire command does not seed a possible own launch',()=>{
  const kit=api();kit.act(input());assert.deepEqual(plain(kit.possibleShots()),[]);
});

test('the optional shot filter preserves speech and loadout',()=>{
  const o=input();o.first=true;
  assert.deepEqual(apply(o,fixture.parent_action.commands,{speech:['继续观察'],loadout:'shield'}),
    {...fixture.expected,speech:['继续观察'],loadout:'shield'});
});

test('higher health keeps the original attacking packet',()=>{
  for(const hp of [2,3]){const o=input();o.me.hp=hp;assert.deepEqual(apply(o),fixture.parent_action);}
});

test('a shield ready before the projected contact keeps the original shot',()=>{
  for(const skillCd of [0,3]){const o=input();o.me.skillCd=skillCd;assert.deepEqual(apply(o),fixture.parent_action);}
});

test('a shield whose cooldown ends after contact cannot cover that return',()=>{
  const o=input();o.me.skillCd=4;assert.deepEqual(apply(o),fixture.expected);
});

test('existing shield capacity keeps the original protected attack',()=>{
  const o=input();o.me.shieldHp=1;assert.deepEqual(apply(o),fixture.parent_action);
});

test('current spawn protection leaves the original packet intact',()=>{
  const o=input();o.me.effects.spawn_guard=1;assert.deepEqual(apply(o),fixture.parent_action);
});

test('boost motion keeps its original packet',()=>{
  const o=input();o.me.effects.boost=2;assert.deepEqual(apply(o),fixture.parent_action);
});

test('fire cooldown and empty ammunition retain their existing action handling',()=>{
  for(const update of [{fireCd:1},{ammo:0}]){const o=input();Object.assign(o.me,update);assert.deepEqual(apply(o),fixture.parent_action);}
});

test('a visible enemy shell keeps an existing interception packet',()=>{
  const o=input();o.shells=[[10.5,9.5,3,0]];assert.deepEqual(apply(o),fixture.parent_action);
});

test('a queued body action retains its original firing and movement schedule',()=>{
  const commands=[...fixture.parent_action.commands,{type:'go'}];assert.deepEqual(apply(input(),commands).commands,commands);
});

test('a skill prefix has priority over the optional shot filter',()=>{
  const commands=[{type:'skill'},{type:'fire'}];assert.deepEqual(apply(input(),commands).commands,commands);
});

test('a brick consumes the hypothetical projectile instead of reflecting it',()=>{
  const o=input(),row=o.map[8].split('');row[9]='b';o.map[8]=row.join('');
  assert.deepEqual(apply(o),fixture.parent_action);
});

test('a clear cardinal shot is retained',()=>{
  const commands=[{type:'aim',dir:6},{type:'fire'}];assert.deepEqual(apply(input(),commands).commands,commands);
});

test('an immediate short returning shot can produce a legal empty packet',()=>{
  const o=input();Object.assign(o.me,{x:11.5,y:10.5,moving:false,turret:7});
  assert.deepEqual(apply(o,[{type:'fire'}]).commands,[]);
});

test('another loadout retains its own cooldown and protection policy',()=>{
  const o=input();o.me.skill='repair';assert.deepEqual(apply(o),fixture.parent_action);
});
