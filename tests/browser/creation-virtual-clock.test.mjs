import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {isPreInputRedraw} from './click-errors.mjs';
import {advanceCreationBrowserClocks,installCreationClockBeforeResume,installCreationPageClock} from './creation-virtual-clock.mjs';

const authenticationControl=click=>({asElement:()=>({click}),dispose:async()=>{}});

test('actual browser click opens the creation disclosure before activating its consent control',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function click('),end=source.indexOf('\nasync function waitSignal',start);assert.ok(start>=0&&end>start);
 let clicked=0;
 const parent={tagName:'DETAILS',open:false,querySelector:()=>({click:()=>parent.open=true})};
 const element={textContent:'Consent to funding capability',parentElement:parent};
 const button={evaluate:async fn=>fn(element),click:async()=>{assert.equal(parent.open,true);clicked++;}};
 const click=vm.runInNewContext(`(${source.slice(start,end)})`,{isPreInputRedraw});
 assert.equal(await click({bringToFront:async()=>{},$$:async()=>[button]},element.textContent),true);assert.equal(clicked,1);
});

test('actual capability driver observes normal popup closure without repeating authentication and propagates unknown failures',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function reauthenticatePage('),end=source.indexOf('\ntry{',start);assert.ok(start>=0&&end>start);
 for(const message of ['Protocol error (Runtime.callFunctionOn): Target closed','unclassified browser failure']){
  let closed=false,published=false,closing=false,attempts=0,completed=0;
  const popup={isClosed:()=>closed,evaluate:async()=>{if(message.includes('Target closed'))closing=true;throw Error(message);}};
  const page={on(_,listener){this.opened=listener;},off(){},waitForFunction:async()=>authenticationControl(async()=>{attempts++;page.opened(popup);}),bringToFront:async()=>{},evaluate:async()=>({ready:published,principal:'public-P'})};
  const keys={begin:async()=>({generation:1}),finish:async(_,value)=>{assert.equal(value.principal,'public-P');completed++;},isActive:()=>completed===0,abort:async()=>{}};
  const authenticate=vm.runInNewContext(`(${source.slice(start,end)})`,{passkeys:keys,pause:async()=>{if(closing){closed=true;published=true;}},console:{error(){}},directory:'public-evidence'});
  const call=()=>authenticate(page,{label:'participant0',index:0,principal:'public-P'},'Governance',{profile:'Governance',probe:true});
  if(message.includes('Target closed')){await call();assert.equal(completed,1);}else{await assert.rejects(call,error=>error.message===message);assert.equal(completed,0);}
  assert.equal(attempts,1,'no authentication restart or replacement identity');
 }
});

test('capability authentication reacquires a control only before mouse input',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function reauthenticatePage('),end=source.indexOf('\ntry{',start);
 for(const known of [true,false]){
  let observed=0,opened=0;
  const popup={isClosed:()=>true},page={
   on(_,fn){this.opened=fn;},off(){},bringToFront:async()=>{},
   evaluate:async()=>({ready:true,principal:'public-p'}),
   waitForFunction:async()=>{observed++;return authenticationControl(async()=>{
    if(observed===1){
     const error=Error(known?'Node is detached from document':'uncertain mouse input');
     if(known)error.stack+=' assertConnectedElement';
     throw error;
    }
    opened++;page.opened(popup);
   });}
  };
  const keys={begin:async()=>({generation:1}),finish:async()=>{},abort:async()=>{},isActive:()=>true};
  const authenticate=vm.runInNewContext(`(${source.slice(start,end)})`,{passkeys:keys,isPreInputRedraw});
  const run=()=>authenticate(page,{label:'participant0',principal:'public-p'},'Continue',{probe:true});
  if(known){await run();assert.equal(observed,2);assert.equal(opened,1);}
  else{await assert.rejects(run,/uncertain mouse input/);assert.equal(observed,1);assert.equal(opened,0);}
 }
});

test('actual capability driver reads validated status after the creation UI rerenders its disclosure closed',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function reauthenticatePage('),end=source.indexOf('\ntry{',start);let completed=0;
 const root={textContent:'ManageBootstrap: active, short-lived, memory only.',getAttribute:()=> 'false',querySelector:()=>null};
 const document={body:{innerText:'Dendrite principal: public-p'},querySelector:()=>root};
 const popup={isClosed:()=>true};
 const page={on(_,fn){this.opened=fn;},off(){},waitForFunction:async()=>authenticationControl(async()=>page.opened(popup)),bringToFront:async()=>{},evaluate:async(fn,arg)=>vm.runInNewContext(`(${fn})(${JSON.stringify(arg)})`,{document})};
 const authenticate=vm.runInNewContext(`(${source.slice(start,end)})`,{passkeys:{begin:async()=>({generation:1}),finish:async(_,v)=>{assert.equal(v.principal,'public-p');completed++;},isActive:()=>completed===0,abort:async()=>{}},pause:async()=>assert.fail('validated active status should complete immediately'),console:{error(){}}});
 await authenticate(page,{label:'participant0',principal:'public-p'},'Consent to controller management capability',{profile:'ManageBootstrap'});assert.equal(completed,1);
});

test('actual II authentication attempt re-observes a detached control and classifies the current failure without creating a new context',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function authenticateAttempt(index){'),end=source.indexOf('\n// Each authentication',start);
 assert.ok(start>=0&&end>start);
 for(const clickError of ['Node is detached from document','unclassified click failure']){
  let snapshots=0,contexts=0,popupClicks=0;
  const evidence=[],pauses=[],applicationPages=[];
  const popup={waitForFunction:async()=>{},createCDPSession:async()=>({send:async()=>({authenticatorId:'opaque-test-device'})}),bringToFront:async()=>{},on(){},isClosed:()=>false,screenshot:async()=>{},$$eval:async()=>[],evaluate:async()=>{snapshots++;return snapshots===1?{labels:['Continue'],headings:[]}:{labels:[],headings:['Connection closed']};}};
  const page={goto:async()=>{},waitForSelector:async()=>{},once:(_,receive)=>receive(popup),on(){},$eval:async()=>false,$$eval:async()=>true};
  const attempt=vm.runInNewContext(`(${source.slice(start,end)})`,{
   browser:{createBrowserContext:async()=>{contexts++;return {newPage:async()=>page};}},applicationPages,
   guard:async()=>{},scopeProbeMode:false,origin:'http://app.localhost:4944',scenario:'creation-production',directory:'public-evidence',
   passkeys:{registered:()=>false,begin:async()=>({}),isActive:()=>true,abort:async()=>{}},console:{error(){}},pause:async milliseconds=>pauses.push(milliseconds),writeEvidence:async(_,bytes)=>evidence.push(JSON.parse(bytes)),
   click:async target=>{if(target===popup){popupClicks++;throw Error(clickError);}return true;},
  });
  await assert.rejects(()=>attempt(2),error=>{
   assert.equal(contexts,1,'DOM re-observation never replaces an identity or context');assert.equal(popupClicks,1);
   if(clickError==='Node is detached from document'){
    assert.equal(snapshots,2);assert.deepEqual(pauses,[200]);assert.equal(error.iiChannelFailure,'Connection closed');
    assert.equal(evidence.length,1);assert.equal(evidence[0].heading,'Connection closed');
   }else{
    assert.equal(snapshots,1);assert.deepEqual(pauses,[]);assert.equal(error.message,clickError);assert.equal(error.iiChannelFailure,undefined);assert.equal(evidence.length,0);
   }
   return true;
  });
 }
});

test('initial creation setup retries one closed channel in a discarded unbound context and propagates other failures',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function authenticate(index){'),end=source.indexOf('\nasync function authenticateAttempt(',start);
 assert.ok(start>=0&&end>start);
 for(const mode of ['closed-once','closed-twice','unknown']){
  const applicationPages=[],authenticationRetries=[],evidence=[];let attempts=0,closed=0;
  const authenticate=vm.runInNewContext(`(${source.slice(start,end)})`,{
   scenario:'creation-production',applicationPages,authenticationRetries,directory:'public-evidence',console:{error(){}},
   writeEvidence:async(_,bytes)=>evidence.push(JSON.parse(bytes)),
   authenticateAttempt:async index=>{
    assert.equal(index,0);assert.equal(closed,attempts,'failed context discarded before replacement setup');attempts++;
    applicationPages.push({browserContext:()=>({close:async()=>closed++})});
    if(mode==='closed-once'&&attempts===2)return {principal:'new-unbound-setup'};
    const error=Error(mode);if(mode!=='unknown')error.iiChannelFailure='Connection closed';throw error;
   },
  });
  if(mode==='closed-once')assert.equal((await authenticate(0)).principal,'new-unbound-setup');
  else await assert.rejects(()=>authenticate(0),error=>error.message===mode);
  assert.equal(attempts,mode==='unknown'?1:2);assert.equal(closed,mode==='unknown'?0:1);
  assert.equal(evidence.length,mode==='unknown'?0:1);
  if(evidence.length){assert.equal(evidence[0][0].freshContext,true);assert.equal(evidence[0][0].failedAttempt,1);}
 }
});

test('coordinated local time changes Date construction and now while preserving explicit timestamps and future popup clocks',async()=>{
 const realm=vm.createContext({}),scripts=[];
 const page={evaluateOnNewDocument:async(fn,offset)=>scripts.push(`(${fn})(${offset})`),evaluate:async(fn,offset)=>vm.runInContext(`(${fn})(${offset})`,realm)};
 const participants=[{context:{pages:async()=>[page]}}];
 for(const days of [31,90]){
  const target=Date.now()+days*86400000;
  await advanceCreationBrowserClocks(participants,target);
  const values=vm.runInContext('[Date.now(),new Date().getTime(),new Date(123).getTime(),Date.parse("2000-01-01T00:00:00Z"),Date.UTC(2000,0,1)]',realm);
  assert.ok(Math.abs(values[0]-target)<1000);assert.ok(Math.abs(values[1]-target)<1000);
  assert.equal(values[2],123);assert.equal(values[3],946684800000);assert.equal(values[4],946684800000);
 }
 const commands=[];await installCreationClockBeforeResume({send:async(name,args)=>commands.push({name,args})},{type:'page'});
 assert.equal(commands[0].name,'Page.addScriptToEvaluateOnNewDocument');
 const popup=vm.createContext({});vm.runInContext(commands[0].args.source,popup);
 assert.ok(Math.abs(vm.runInContext('Date.now()',popup)-(Date.now()+90*86400000))<1000);
 const lateRealm=vm.createContext({}),lateScripts=[];
 await installCreationPageClock({evaluateOnNewDocument:async(fn,offset)=>lateScripts.push(`(${fn})(${offset})`),evaluate:async(fn,offset)=>vm.runInContext(`(${fn})(${offset})`,lateRealm)});
 assert.ok(Math.abs(vm.runInContext('Date.now()',lateRealm)-(Date.now()+90*86400000))<1000);
 const navigated=vm.createContext({});for(const script of lateScripts)vm.runInContext(script,navigated);
 assert.ok(Math.abs(vm.runInContext('new Date().getTime()',navigated)-(Date.now()+90*86400000))<1000);
 assert.equal(vm.runInContext('new Date(123).getTime()',navigated),123,'old explicit operation timestamps are never renewed');
 assert.equal(scripts.length,2);
 await assert.rejects(()=>advanceCreationBrowserClocks(participants,Date.now()-1000));
 await assert.rejects(()=>advanceCreationBrowserClocks(participants,Date.now()+121*86400000));
});

test('actual browser network guard continues ordinary local II scripts once and keeps nonlocal scripts denied',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function guard(page){'),end=source.indexOf('\nasync function routeToTarget(',start);assert.ok(start>=0&&end>start);
 const listeners=new Map(),page={on:(name,fn)=>listeners.set(name,fn),setRequestInterception:async enabled=>assert.equal(enabled,true)};
 const denied=[],events=[];
 const guard=vm.runInNewContext(`(${source.slice(start,end)})`,{URL,denied,events,preflightHolds:new Map(),origin:'http://app.localhost:4944'});await guard(page);
 const request=(url,type)=>({continued:0,aborted:0,url:()=>url,resourceType:()=>type,continue(){assert.equal(++this.continued,1);},abort(){this.aborted++;}});
 const script=request('http://id.ai.localhost:4944/entry.js','script');listeners.get('request')(script);assert.equal(script.continued,1);
 const fetch=request('http://id.ai.localhost:4944/api/status','fetch');listeners.get('request')(fetch);assert.equal(fetch.continued,1);
 const remote=request('https://outside.invalid/entry.js','script');listeners.get('request')(remote);assert.equal(remote.aborted,1);assert.equal(remote.continued,0);assert.deepEqual(denied,['https://outside.invalid']);
});


test('II failure diagnostics expose only public HTTP status and path, never response bodies or URL queries',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function guard(page){'),end=source.indexOf('\nasync function routeToTarget(',start);
 const listeners=new Map(),logs=[];
 const guard=vm.runInNewContext(`(${source.slice(start,end)})`,{URL,console:{error:value=>logs.push(JSON.parse(value))}});
 await guard({on:(name,fn)=>listeners.set(name,fn),setRequestInterception:async()=>{}});
 listeners.get('response')({status:()=>503,url:()=> 'http://id.ai.localhost:4944/authorize?private-test-value',text:()=>assert.fail('response body must stay unread')});
 assert.equal(logs.length,1);assert.equal(logs[0].status,503);assert.equal(logs[0].path,'/authorize');assert.equal(logs[0].origin,'http://id.ai.localhost:4944');assert.ok(!JSON.stringify(logs).includes('private-test-value'));
 listeners.get('response')({status:()=>200,url:()=>assert.fail('healthy responses need no diagnostics')});
 assert.equal(logs.length,1);
});

test('actual renewal selects the remembered identity when visible Continue is disabled without restarting authentication',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function reauthenticatePage('),end=source.indexOf('\ntry{',start);
 let selected=false,completed=0,begins=0;const actions=[];
 const popup={isClosed:()=>selected,evaluate:async()=>({labels:['Synthetic manager 3','Continue'],headings:['Internet Identity']})};
 const page={on(_,fn){this.opened=fn;},off(){},waitForFunction:async()=>authenticationControl(async()=>{actions.push('Sign in with Internet Identity');page.opened(popup);}),bringToFront:async()=>{},evaluate:async()=>({ready:selected,principal:'same-P'})};
 const authenticate=vm.runInNewContext(`(${source.slice(start,end)})`,{passkeys:{begin:async()=>{begins++;return {generation:3};},finish:async(_,v)=>{assert.equal(v.principal,'same-P');completed++;},isActive:()=>completed===0,abort:async()=>{}},click:async(target,label)=>{assert.equal(target,popup);actions.push(label);if(label==='Continue')return false;if(label==='Synthetic manager 3'){selected=true;return true;}throw Error('unexpected action');},pause:async()=>{},console:{error(){}}});
 await authenticate(page,{label:'participant3',index:3,principal:'same-P'},'Sign in with Internet Identity');
 assert.deepEqual(actions,['Sign in with Internet Identity','Continue','Synthetic manager 3']);assert.equal(begins,1);assert.equal(completed,1);
});

test('actual click ignores a disabled duplicate and activates only its enabled matching control',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');const start=source.indexOf('async function click('),end=source.indexOf('\nasync function waitSignal',start);
 const actions=[];const button=disabled=>({evaluate:async fn=>fn({textContent:'Continue',disabled,parentElement:null}),click:async()=>{assert.equal(disabled,false);actions.push('enabled');}});
 const click=vm.runInNewContext(`(${source.slice(start,end)})`,{isPreInputRedraw});
 assert.equal(await click({bringToFront:async()=>{},$$:async()=>[button(true),button(false)]},'Continue'),true);assert.deepEqual(actions,['enabled']);
 assert.equal(await click({bringToFront:async()=>{},$$:async()=>[button(true)]},'Continue'),false);
});

test('browser click reacquires a redrawn action only before input',async()=>{
 const source=await readFile(new URL('./team-management.mjs',import.meta.url),'utf8');
 const start=source.indexOf('async function click('),end=source.indexOf('\nasync function waitSignal',start);
 const click=vm.runInNewContext(`(${source.slice(start,end)})`,{isPreInputRedraw});
 const button=action=>({evaluate:async fn=>fn({textContent:'Continue',disabled:false,parentElement:null}),click:action});
 let lookups=0,dispatches=0;
 const page={bringToFront:async()=>{},$$:async()=>++lookups===1
  ?[button(async()=>{throw Object.assign(Error('Node is detached from document'),{stack:'at CdpElementHandle.assertConnectedElement'});})]
  :[button(async()=>{dispatches++;})]};
 assert.equal(await click(page,'Continue'),true);
 assert.equal(lookups,2);
 assert.equal(dispatches,1);
 page.$$=async()=>{lookups++;return [button(async()=>{throw Error('Uncertain browser input outcome');})];};
 await assert.rejects(click(page,'Continue'),/Uncertain browser input outcome/);
 assert.equal(lookups,3);
 assert.equal(dispatches,1);
 assert.equal(isPreInputRedraw({message:'Node is either not clickable or not an Element',stack:'at CdpElementHandle.clickablePoint'}),true);
 assert.equal(isPreInputRedraw({message:'Node is detached from document',stack:'at async webSocketSend'}),false);
});
