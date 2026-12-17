import {isPreInputRedraw} from "./click-errors.mjs";
import {advanceCreationBrowserClocks,installCreationPageClock} from './creation-virtual-clock.mjs';
// Real compiled UI only. Public receipts/IDs cross the coordinator boundary;
// Only synthetic native passkeys live in private fixture memory; application
// signing keys, delegations and authentication responses remain in Chrome.
import {mkdir,readdir,readFile,stat,writeFile} from 'node:fs/promises';
import {IDL} from '../../dendrite/node_modules/@icp-sdk/core/lib/esm/candid/index.js';
import {Principal} from '../../dendrite/node_modules/@icp-sdk/core/lib/esm/principal/index.js';
import {creationArgumentTypes} from '../../dendrite/canisters/dendrite/web/src/creation-protocol.js';
import {hexBytes} from '../../dendrite/canisters/dendrite/web/src/creation-accounts.js';
import {createCreationPlan} from '../../dendrite/canisters/dendrite/web/src/creation-plan.js';
import {exportCreationReceipt,newCreationReceipt} from '../../dendrite/canisters/dendrite/web/src/creation-receipt.js';

const exactControl=(page,tag,label)=>page.locator(`::-p-xpath(//${tag}[normalize-space(.)=${JSON.stringify(label)}])`).setVisibility('visible');

export async function creationJourney({scenario,browser,authenticate,click,pause,writeEvidence,waitSignal,directory,origin,denied,reauthenticatePage}){
 const v3=scenario==='creation-production-v3',production=scenario.startsWith('creation-production'),guided=scenario==='creation-guided',user=await authenticate(0),participants=[user];
 if(production)for(let index=1;index<5;index++)participants.push(await authenticate(index));
 let page=user.page;
 page.on('response',response=>{if(response.status()>=400)console.error(JSON.stringify({phase:'creation HTTP failure',url:response.url(),status:response.status()}));});
 await writeEvidence(`${directory}/creation-principal.json`,JSON.stringify({principal:user.principal,participants:participants.map(p=>p.principal)}));
 const fixture=await waitSignal('creation-provisioned');
 const receipts=`${directory}/receipts`;await mkdir(receipts,{recursive:true});await user.context.setDownloadBehavior({policy:'allow',downloadPath:receipts});
 async function press(label){
  console.error(JSON.stringify({phase:'creation action',label}));
  await page.bringToFront();
  for(let attempt=0;attempt<5;attempt++){
   const selected=await page.waitForFunction((label,disclose)=>{
    for(const button of document.querySelectorAll('button')){
     if(button.textContent.trim()!==label||button.disabled)continue;
     // The historical lanes deliberately exercise technical recovery actions.
     if(disclose)for(let parent=button.parentElement;parent;parent=parent.parentElement){
      if(parent.tagName==='DETAILS'&&!parent.open)parent.querySelector('summary')?.click();
     }
     if(button.isConnected&&button.checkVisibility({contentVisibilityAuto:true}))return button;
    }
    return false;
   },{timeout:180000},label,!v3&&!guided);
   try{
    await selected.asElement().click();
    return;
   }catch(error){
    // Puppeteer raises this before sending mouse input. A fresh rendering must
    // be selected; an action with an uncertain effect must never be clicked twice.
    if(!isPreInputRedraw(error))throw error;
   }finally{await selected.dispose();}
  }
  throw Error(`Creation action kept moving before input: ${label}`);
 }
 async function openDisclosure(label){
  await page.waitForFunction(()=>{
   const root=document.querySelector('.creation-workflow');
   return root?.querySelector('h1')?.textContent==='My creations'&&!root.textContent.includes('Looking for saved creations');
  });
  const open=await page.$$eval('summary',(summaries,label)=>summaries.some(summary=>summary.textContent===label&&summary.parentElement.open),label);
  if(!open)await exactControl(page,'summary',label).click();
 }
 async function idle(){await page.bringToFront();try{await page.waitForFunction(()=>document.querySelector('.creation-workflow')?.getAttribute('aria-busy')==='false',{timeout:90000});}catch(error){console.error(JSON.stringify({phase:'creation idle timeout',workflows:await page.$$eval('.creation-workflow',roots=>roots.map(root=>({busy:root.getAttribute('aria-busy'),tag:root.tagName,classes:root.className,buttons:Array.from(root.querySelectorAll('button'),b=>({label:b.textContent,disabled:b.disabled}))})))}));throw error;}const error=await page.$eval('.creation-workflow',root=>root.querySelector('[role=alert]')?.textContent??root.querySelector('.transaction-review .error')?.textContent);if(error){try{const checkpoint=await save();await writeEvidence(`${directory}/creation-failure-receipt.json`,checkpoint.json);}catch(saveError){console.error(JSON.stringify({phase:"failure receipt unavailable",error:String(saveError)}));}throw Error(`Creation UI blocked: ${error}`);}}
 async function fill(name,value){
  console.error(JSON.stringify({phase:'creation field',name}));
  await page.bringToFront();
  // Receipt import can publish the field on the next render. Resolve the
  // visible input at the moment it is filled.
  await page.locator(`[name="${name}"]`).fill(value);
 }
 async function save(){const previous=new Map(await Promise.all((await readdir(receipts)).filter(n=>n.endsWith('.json')).map(async n=>[n,(await stat(`${receipts}/${n}`)).mtimeMs])));await press('Save creation receipt');
  for(let i=0;i<200;i++){for(const n of(await readdir(receipts)).filter(n=>n.endsWith('.json'))){const file=`${receipts}/${n}`;if((await stat(file)).mtimeMs!==previous.get(n)){try{const json=await readFile(file,'utf8'),value=JSON.parse(json);return {file,json,value};}catch{}}}await pause(50);}throw Error('Actual receipt download did not complete');}
 async function signPrepared({holdController=false,holdProposal=false,holdRegistration=false,loseProposal=false,losePayment=false}={}){const saved=await save();await page.click('[name=creation-intent-saved]');if(holdController||holdProposal||holdRegistration||loseProposal||losePayment)await page.evaluate(async mode=>{globalThis.fixtureMutationFault=await import('/generated/mutation-fault-probe.js');fixtureMutationFault.arm(mode);},losePayment?'losePayment':holdController?'holdController':loseProposal?'lose':'hold');if(await page.$('[name=creation-request-confirmed]')){await page.click('[name=creation-request-confirmed]');await press('Sign exact creation request');}else{await page.click('[name=confirmation]');await press('Submit exact reviewed request');}if(holdRegistration){await page.waitForFunction(()=>fixtureMutationFault.state().held,{timeout:90000});await writeEvidence(`${directory}/creation-registration-reserved.json`,JSON.stringify({canister:saved.value.canister_id,neuron:saved.value.neuron_id}));await waitSignal('creation-registration-name-conflicted');await page.evaluate(()=>fixtureMutationFault.release());}if(holdProposal){await page.waitForFunction(()=>fixtureMutationFault.state().held,{timeout:90000});await writeEvidence(`${directory}/creation-rehearsal-fee-held.json`,JSON.stringify({canister:saved.value.canister_id,neuron:saved.value.neuron_id}));await waitSignal('creation-rehearsal-fee-raised');await page.evaluate(()=>fixtureMutationFault.release());}if(holdController){await page.waitForFunction(()=>fixtureMutationFault.state().held,{timeout:90000});await writeEvidence(`${directory}/creation-controller-removal-held.json`,JSON.stringify({canister:saved.value.canister_id,neuron:saved.value.neuron_id}));await waitSignal('creation-final-dust-injected');await page.evaluate(()=>fixtureMutationFault.release());}await idle();return saved;}
 async function reauthenticate(label,participant=user){
  const profile={'Consent to funding capability':'FundProvisioning','Consent to controller management capability':'ManageBootstrap','Consent to exact bootstrap capability':'CallBootstrap',
   'Continue with Internet Identity to verify your controller':'ManageBootstrap','Continue with Internet Identity to verify creation progress':'CallBootstrap',
   'Continue with Internet Identity to fund setup':'FundProvisioning','Sign in to check the original request':'FundProvisioning','Continue with Internet Identity to install the controller':'ManageBootstrap','Continue with Internet Identity to configure the neuron':'CallBootstrap'}[label];
  await reauthenticatePage(page,participant,label,{profile,waitForAction:!v3});
 }
 async function renewParticipants(clock,saved,{all=false}={}){
  const observation=await advanceCreationBrowserClocks(participants,clock.now_ms);
  const renewed=all?participants:[user];
  for(const participant of renewed){page=participant.page;await page.reload({waitUntil:'domcontentloaded'});
   await reauthenticate('Sign in with Internet Identity',participant);}
  page=user.page;await resume(saved);await capabilities();await refresh();
  return {...observation,credentials_renewed:true,renewed_principals:renewed.map(p=>p.principal),principals:participants.map(p=>p.principal)};
 }
 async function capabilities(){
  // HttpAgent captures fetch when constructed. Install the local-only fault
  // transport before consent creates capability agents, including after reload.
  await page.evaluate(async()=>{globalThis.fixtureMutationFault=await import('/generated/mutation-fault-probe.js');});
  for(const [profile,label]of[['FundProvisioning','Consent to funding capability'],['ManageBootstrap','Consent to controller management capability'],['CallBootstrap','Consent to exact bootstrap capability']]){
   if(profile!=='FundProvisioning'&&!await page.$eval('.creation-workflow',el=>!el.innerText.includes('Controller C: not provisioned')))continue;
   const exists=await page.$$eval('button',(els,label)=>els.some(el=>el.textContent.trim()===label),label);if(exists)await reauthenticate(label);
  }}
 async function openManagement(){
  await page.waitForSelector('.control-panel',{timeout:90000});
  if(await page.$('.report-management:not([open]) > summary'))await exactControl(page,'summary','Manage this neuron').click();
 }
 async function refresh(){await press('Refresh independent chain evidence');await idle();}
 async function resume(saved){
  await page.evaluate(()=>location.hash='#/resume');
  const open=await page.waitForSelector('.creation-workflow h1');
  await page.waitForFunction(el=>el.isConnected&&el.textContent==='My creations'||!!document.querySelector('[name=creation-receipt]'),{},open);
  if(await page.$eval('.creation-workflow',el=>el.textContent.includes('Looking for saved creations')))await page.waitForFunction(()=>!document.querySelector('.creation-workflow').textContent.includes('Looking for saved creations'));
  if(await page.$$eval('button',buttons=>buttons.some(b=>b.textContent==='Open creation')))await press('Open creation');
  else {await page.waitForSelector('[name=creation-receipt]');await(await page.$('[name=creation-receipt]')).uploadFile(saved.file);}
  await idle();
 }
 if(guided){
  const actions=[];
  const prompts=['Sign in with Internet Identity'];
  async function visible(label,keyboard=false){
   if(keyboard){
    const selector=await page.waitForFunction(label=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label&&b.checkVisibility({contentVisibilityAuto:true})&&!b.disabled),{timeout:90000},label);
    await selector.asElement().focus();await page.keyboard.press('Enter');await selector.dispose();
   }else await press(label);
   actions.push(label);
  }
  async function authenticateFor(label){await reauthenticate(label);prompts.push(label);}
  async function heading(text){await page.waitForFunction(text=>[...document.querySelectorAll('.creation-card h2')].some(h=>h.textContent===text),{timeout:90000},text);}
  async function journalSnapshot(exclude){
   await idle();
   const json=await page.evaluate(exclude=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('dendrite-creation-journal',1);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
     const db=open.result,tx=db.transaction('receipts','readonly'),rows=tx.objectStore('receipts').getAll();
     tx.oncomplete=()=>{db.close();const matches=rows.result.filter(row=>JSON.parse(row.json).plan.creation_id!==exclude);if(matches.length===1)resolve(matches[0].json);else reject(Error('Expected one matching saved creation'));};
     tx.onabort=()=>{db.close();reject(tx.error);};
    };
   }),exclude);
   return {json,value:JSON.parse(json)};
  }
  await page.setViewport({width:1440,height:900});
  await page.evaluate(()=>location.hash='#/create');
  await page.waitForSelector('[name=creation-profile]');
  await page.select('[name=creation-profile]','RecoverableTest');
  await page.waitForFunction(()=>document.querySelector('[name=manager-choice]')?.value==='11',{timeout:60000});
  await visible('Continue to cost review',true);await heading('Review setup costs');await idle();
  await page.screenshot({path:`${directory}/creation-guided-desktop.png`});
  const prior=await journalSnapshot(),priorId=prior.value.plan.creation_id;
  const costAtApproval=await page.$eval('.creation-workflow',root=>{
   const approve=[...root.querySelectorAll('button')].find(button=>button.textContent==='Approve test setup');
   const text=approve?.parentElement.innerText??'';
   return ['estimated wallet debit','maximum wallet debit','funding transfer fee','locked neuron stake','non-refundable setup cost','fixed withdrawal account ending','separately grant'].every(term=>text.includes(term))
     &&[...root.querySelectorAll('details:not([open]) > summary')].some(summary=>summary.textContent==='Cost details');
  });
  if(!costAtApproval)throw Error('Approval omitted material costs or terms from the visible review');
  await visible('Edit setup');await page.waitForFunction(()=>document.querySelector('[name=manager-choice]')?.value==='11');
  await visible('Continue to cost review');await heading('Review setup costs');await idle();
  const original=await journalSnapshot(priorId),id=original.value.plan.creation_id;
  if(original.value.version!==3||original.value.plan.stake_e8s!=='100000000'||original.value.plan.return_account!==prior.value.plan.return_account
    ||(await journalSnapshot(id)).value.plan_digest!==prior.value.plan_digest)throw Error('Editing failed to keep the original receipt, fixed destination or stake minimum');
  await page.reload({waitUntil:'domcontentloaded'});await authenticateFor('Sign in with Internet Identity');
  await page.evaluate(()=>location.hash='#/resume');
  await page.waitForFunction(()=>[...document.querySelectorAll('.creation-saved')].filter(row=>row.innerText.includes('Draft — no funding recorded')).length===2);
  await page.locator(`::-p-xpath(//div[contains(@class,'creation-saved')][p[normalize-space(.)='Draft reference ${id.slice(-8)}']]/button)`).setVisibility('visible').click();
  await heading('Review setup costs');await idle();
  await writeEvidence(`${directory}/creation-draft-edit.json`,JSON.stringify({edit:true,reloaded:true,reauthenticated:true,fixedReturnAccountPreserved:true,originalReceiptPreserved:true,approvalTermsVisible:true}));
  await visible('Approve test setup');await heading('Add funds for setup');
  await page.setViewport({width:390,height:844});
  await page.screenshot({path:`${directory}/creation-guided-mobile.png`,fullPage:true});
  if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('The guided funding screen overflows at 390 pixels');
  await writeEvidence(`${directory}/creation-plan.json`,original.json);
  await waitSignal('creation-funding-ready');
  await idle();
  if(await page.$$eval('button',buttons=>buttons.some(button=>button.textContent==='Edit setup'&&button.getClientRects().length)))throw Error('A funded draft exposes setup editing');
  await authenticateFor('Continue with Internet Identity to fund setup');
  await authenticateFor('Continue with Internet Identity to install the controller');
  const installed=await journalSnapshot(priorId);await writeEvidence(`${directory}/creation-controller-installed.json`,installed.json);
  await waitSignal('creation-stake-ready');
  await authenticateFor('Continue with Internet Identity to configure the neuron');
  await heading('Your test Dendrite is ready');await idle();
  const ready=await journalSnapshot(priorId);
  if(ready.value.plan.creation_id!==original.value.plan.creation_id)throw Error('Reopening changed the original creation ID');
  await writeEvidence(`${directory}/creation-configured.json`,ready.json);
  await page.screenshot({path:`${directory}/creation-guided-ready.png`});
  await waitSignal('browser-complete');
  await writeEvidence(`${directory}/creation-guided-summary.json`,JSON.stringify({keyboard:true,resumed:true,actions,authenticationPrompts:prompts,creation:ready.value.plan.creation_id,canister:ready.value.canister_id,neuron:ready.value.neuron_id,deniedOrigins:denied}));
  return;
 }
 if(v3){
  const visible=press;
  const screen=async(stage,widths=[1280,390])=>{
   await page.$$eval('details[open] > summary',summaries=>{
    summaries.find(s=>s.textContent==='Technical details')?.click();
   });
   for(const width of widths){
    await page.setViewport({width,height:900});
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error(`Production creation overflows at ${stage} (${width}px)`);
    if(stage==='management'){
     const caption=await page.$eval('.manager-authority-table caption',element=>({
      width:element.getBoundingClientRect().width,
      tableWidth:element.parentElement.getBoundingClientRect().width,
     }));
     if(caption.width<caption.tableWidth-1)throw Error(`Manager authority caption is narrower than its table at ${width}px: ${JSON.stringify(caption)}`);
    }
    await page.screenshot({path:`${directory}/production-v3-${stage}-${width}.png`,fullPage:true});
   }
   await page.setViewport({width:1280,height:900});
  };
  const heading=async(label,{timeout=180000,requireIdle=false}={})=>{
   try{
    await page.waitForFunction(({label,requireIdle})=>{
     const root=document.querySelector('.creation-workflow');
     return [...root?.querySelectorAll('.creation-card h2')??[]].some(h=>h.textContent===label)
      ||requireIdle&&root?.getAttribute('aria-busy')==='false'&&root.querySelector('.creation-card [role="alert"]');
    },{timeout},{label,requireIdle});
    if(requireIdle)await idle();
   }catch(error){
    const observed=await page.$eval('.creation-workflow',root=>({
     busy:root.getAttribute('aria-busy'),
     headings:[...root.querySelectorAll('.creation-card h2')].map(h=>h.textContent),
     actions:[...root.querySelectorAll('.creation-card button')].filter(button=>button.checkVisibility()).map(button=>button.textContent),
    }));
    console.error(JSON.stringify({phase:'production creation heading',expected:label,observed}));
    await page.screenshot({path:`${directory}/production-v3-unexpected-stage.png`,fullPage:true});
    throw error;
   }
  };
  const current=(name)=>page.waitForSelector(`[name="${name}"]`,{visible:true});
  const owner=async()=>{
   for(const label of ['Continue with Internet Identity to verify your controller','Continue with Internet Identity to verify creation progress']){
    const ready=await page.waitForFunction(label=>{
     const root=document.querySelector('.creation-workflow');
     if(root?.getAttribute('aria-busy')!=='false'||!root.querySelector('.creation-card h2'))return false;
     const buttons=[...root.querySelectorAll('button')].filter(b=>!b.disabled&&b.checkVisibility());
     if(buttons.some(b=>b.textContent==='Check controller status'))return false;
     return {prompt:buttons.some(b=>b.textContent===label)};
    },{timeout:180000},label);
    try{if((await ready.jsonValue()).prompt)await reauthenticate(label);}
    finally{await ready.dispose();}
   }
  };
  const reopen=async(saved,{observeReadiness=false}={})=>{
   await page.reload({waitUntil:'domcontentloaded'});
   if(observeReadiness)await page.evaluate(async()=>{globalThis.fixtureMutationFault=await import('/generated/mutation-fault-probe.js');});
   await reauthenticate('Sign in with Internet Identity');await resume(saved);await owner();
  };
  const ensureManagerSession=async participant=>{
   const signIn='Sign in with Internet Identity';
   const state=await page.waitForFunction(label=>{
    const principal=document.querySelector('.dendrite-principal');
    if(principal)return {principal:principal.title};
    return [...document.querySelectorAll('button')].some(button=>button.textContent.trim()===label&&!button.disabled)
     ?{signIn:true}:false;
   },{timeout:90000},signIn);
   try{
    const account=await state.jsonValue();
    if(account.signIn)await reauthenticate(signIn,participant);
    else if(account.principal!==participant.principal)throw Error('Manager browser is signed in to the wrong account');
   }finally{await state.dispose();}
  };
  const managerVote=async(manager,receipt)=>{
   const original=page,participant=participants[fixture.managers.indexOf(manager)];page=participant.page;
   try{
    await page.bringToFront();await page.evaluate(()=>location.hash='#/resume');await ensureManagerSession(participant);
    await openDisclosure('Vote as an independent manager');
    await (await current('creation-team-receipt')).uploadFile(receipt.file);
    await idle();await page.waitForFunction(id=>[...document.querySelectorAll('p')].some(p=>p.textContent.startsWith('Vote using ')&&p.textContent.includes(id)),{timeout:90000},String(manager));
    await visible('Review exact creation Yes vote');await idle();
    if(manager===fixture.managers[1]){
     await page.waitForFunction(()=>document.body.innerText.includes('Approval requires a majority')||document.body.innerText.includes('Registration is decided by eligible NNS voters'));
     if(await page.$('input[name="creation-team-manager"]'))throw Error('Manager vote still requires manual ID entry');
     await screen('independent-vote');
    }
    await page.click('[name=creation-team-consent]');await visible('Sign exact manager creation vote');await idle();
    await page.waitForFunction(()=>document.body.innerText.includes('was accepted by Governance'));
   }finally{page=original;await page.bringToFront();}
  };
  await page.bringToFront();
  await page.waitForSelector('a[href="#/create"]',{visible:true});
  await page.click('a[href="#/create"]');
  // Manager catalogue updates can replace setup controls while they are visible.
  // Re-resolve each input before acting and verify each resulting selection.
  await fill('creation-profile','ProductionCandidate');
  await visible('Continue to cost review');
  await page.waitForFunction(()=>document.querySelector('.creation-card [role=alert]')?.textContent.includes('Enter a public registration name'));
  const issues=await page.$eval('.creation-card [role=alert]',node=>node.textContent);
  if(!issues.includes('Select 5–15 distinct managers')||!issues.includes('Select at least one distinct committed topic'))
    throw Error('Empty setup did not explain its local deficiencies');
  await screen('validation',[1280,390,320]);

  for(const manager of fixture.managers){
   const id=String(manager),selector='select[name="production-manager"]';
   await page.waitForFunction((selector,id)=>[...document.querySelectorAll(`${selector} option`)].some(option=>option.value===id),{timeout:90000},selector,id);
   await page.select(selector,id);
   await page.waitForFunction(id=>[...document.querySelectorAll('.creation-manager-list li p')].some(row=>row.textContent===id),{timeout:90000},id);
  }
  await fill('add-topic','4');
  for(const manager of fixture.managers.slice(0,3)){
   const selector=`[name="delegate-4-${manager}"]`;
   await page.locator(`${selector}:not(:checked)`).click();
   await page.waitForSelector(`${selector}:checked`);
  }
  await fill('defaultNeuronId','18422777432977120264');
  await fill('name','Local creation candidate');
  await fill('description','An independently managed Dendrite created through the ordinary production journey.');
  await page.waitForFunction(()=>!document.querySelector(".setup-errors"));
  await screen('setup',[1280,390,320]);
  await visible('Continue to cost review');await heading('Review setup costs');await idle();
  await screen('review');
  const plan=await save();
  if(plan.value.version!==3||plan.value.intents.length||plan.value.canister_id||plan.value.neuron_id)throw Error('Ordinary form did not create a fresh unfunded v3 receipt');
  await visible('Approve candidate setup');await heading('Add funds for setup');await screen('funding');
  await writeEvidence(`${directory}/creation-plan.json`,plan.json);
  await waitSignal('creation-funding-ready');
  await reauthenticate('Continue with Internet Identity to fund setup');
  await reauthenticate('Continue with Internet Identity to install the controller');
  let saved=await save();
  await writeEvidence(`${directory}/creation-controller-installed.json`,saved.json);
  await waitSignal('creation-stake-ready');
  // A fresh FundProvisioning agent must observe the fixture transport. Reload
  // before signing stake and reacquire only the capabilities the UI requests.
  await page.reload({waitUntil:'domcontentloaded'});await reauthenticate('Sign in with Internet Identity');await resume(saved);
  await page.evaluate(async()=>{globalThis.fixtureMutationFault=await import('/generated/mutation-fault-probe.js');fixtureMutationFault.arm('losePayment');});
  await reauthenticate('Continue with Internet Identity to install the controller');
  const configureConsent='Continue with Internet Identity to configure the neuron';
  try{await reauthenticate(configureConsent);}catch(error){
   if(error.message!=='Application authentication rejected: Channel was closed before a response was received')throw error;
   const canRetry=await page.evaluate(label=>{
    const workflow=document.querySelector('.creation-workflow');
    return workflow?.getAttribute('aria-busy')==='false'&&!workflow.textContent.includes('CallBootstrap: active')
      &&[...workflow.querySelectorAll('button')].some(button=>button.textContent.trim()===label&&!button.disabled&&button.checkVisibility());
   },configureConsent);
   if(!canRetry)throw error;
   console.error(JSON.stringify({phase:'creation capability authentication retry',label:configureConsent,originalChannelClosed:true}));
   await reauthenticate(configureConsent);
  }
  try{await reauthenticate('Continue with Internet Identity to fund setup');}catch(error){if(!/Application authentication rejected/.test(error.message))throw error;}
  await heading('Checking an interrupted creation');
  saved=await save();const unknown=saved.value.intents.at(-1);
  if(unknown.kind!=='PayStake'||unknown.state!=='Unknown')throw Error('The original stake payment was not retained');
  await writeEvidence(`${directory}/creation-stake-payment-unknown.json`,saved.json);
  await screen('interrupted-payment');
  await page.reload({waitUntil:'domcontentloaded'});await reauthenticate('Sign in with Internet Identity');await resume(saved);
  await reauthenticate('Sign in to check the original request');await idle();
  saved=await save();const payment=saved.value.intents.at(-1);
  if(payment.state!=='Confirmed'||payment.id!==unknown.id||payment.request_binding.request_id!==unknown.request_binding.request_id)throw Error('Stake recovery did not settle the original request');
  await reauthenticate('Continue with Internet Identity to install the controller');
  await reauthenticate('Continue with Internet Identity to configure the neuron');
  await heading('Commit the two-year lock',{timeout:360000,requireIdle:true});await screen('lock');
  await page.click('[name=creation-lock-confirmed]');await visible('Commit the two-year lock');await idle();
  saved=await save();await writeEvidence(`${directory}/creation-configured.json`,saved.json);
  await heading('Register your Dendrite');await screen('register');

  await fill('creation-proposer',String(fixture.managers[0]));
  await visible('Review registration proposal');await idle();await signPrepared();
  saved=await save();const registration=saved.value.intents.at(-1).references.proposal_id;
  for(const manager of fixture.managers.slice(1,4))await managerVote(manager,saved);
  await visible('Check proposal status');await idle();
  await visible('Verify registration and begin rehearsal');await idle();
  await screen('rehearsal');
  // Install the reply-loss transport before the fresh Governance session.
  saved=await save();await page.reload({waitUntil:'domcontentloaded'});
  await page.evaluate(async()=>{globalThis.fixtureMutationFault=await import('/generated/mutation-fault-probe.js');});
  await reauthenticate('Sign in with Internet Identity');await resume(saved);await owner();
  await fill('creation-proposer',String(fixture.managers[0]));await visible('Review voting-power rehearsal');await idle();
  let interrupted=false;
  try{await signPrepared({loseProposal:true});}catch(error){if(!/Creation UI blocked:/.test(error.message))throw error;interrupted=true;}
  saved=await save();const proposalIntent=saved.value.intents.at(-1);
  if(!interrupted||proposalIntent.kind!=='Rehearsal'||proposalIntent.state!=='Unknown')throw Error('Lost rehearsal reply did not retain the original operation');
  await writeEvidence(`${directory}/creation-rehearsal-unknown.json`,saved.json);
  await waitSignal('creation-rehearsal-unknown-verified');await reopen(saved,{observeReadiness:true});await screen('interrupted-proposal');
  await visible('Check original proposal');await idle();
  saved=await save();const rehearsalIntent=saved.value.intents.at(-1);
  if(rehearsalIntent.state!=='Confirmed'||rehearsalIntent.id!==proposalIntent.id||rehearsalIntent.request_binding.request_id!==proposalIntent.request_binding.request_id)throw Error('Rehearsal recovery replaced the original request');
  const rehearsal=rehearsalIntent.references.proposal_id;
  for(const manager of fixture.managers.slice(1,3))await managerVote(manager,saved);
  await writeEvidence(`${directory}/creation-rehearsal.json`,JSON.stringify({proposal:rehearsal,registration,receipt:saved.value}));
  await waitSignal('creation-rehearsal-verified');
  await visible('Review controller balance before finalising');await idle();
  await page.click('[name=creation-default-icp-consent]');await visible('Acknowledge controller balance');await idle();
  await page.evaluate(()=>fixtureMutationFault.arm('loseSeal'));
  let readinessInterrupted=false;
  try{await visible('Verify manager approval and final readiness');await idle();}
  catch(error){if(!/Creation UI blocked:/.test(error.message))throw error;readinessInterrupted=true;}
  const lostReadiness=await page.evaluate(()=>fixtureMutationFault.state());
  saved=await save();
  if(!readinessInterrupted||lostReadiness.lostReplies!==1||saved.value.sealed_witness)throw Error('Readiness reply was not lost after the original dispatch');
  await reopen(saved);await screen('interrupted-readiness');
  await visible('Recover verified readiness');await idle();
  saved=await save();
  if(!saved.value.sealed_witness)throw Error('The certified readiness checkpoint was not recovered');
  await writeEvidence(`${directory}/creation-sealed.json`,saved.json);
  await waitSignal('creation-sealed-dust-injected');await screen('finalise');
  await visible('Stop controller for final review');await idle();
  const c=saved.value.canister_id,t=saved.value.neuron_id;
  const exactConsent=async()=>{await fill('confirm-controller',c);await fill('confirm-neuron',t);await page.click('[name=creation-risk-confirmed]');};
  await exactConsent();await visible('Review removal of bootstrap code');await idle();await signPrepared();
  saved=await save();await writeEvidence(`${directory}/creation-code-removed.json`,saved.json);
  await waitSignal('creation-code-removal-verified');
  const restoration=await browser.createBrowserContext();
  await restoration.setDownloadBehavior({policy:'allow',downloadPath:receipts});
  page=await restoration.newPage();
  await installCreationPageClock(page);
  await page.goto(`${origin}/#/resume`,{waitUntil:'domcontentloaded'});
  await reauthenticate('Sign in with Internet Identity');
  await openDisclosure('Import a recovery file');
  await (await current('creation-receipt')).uploadFile(saved.file);
  await heading('Finalise your Dendrite');await idle();await owner();
  await page.waitForFunction(()=>document.body.innerText.includes('The bootstrap code is gone.'));
  const restored=await save();
  if(restored.value.plan.creation_id!==saved.value.plan.creation_id||restored.value.canister_id!==c||restored.value.neuron_id!==t||!restored.value.sealed_witness)throw Error('Portable receipt changed the sealed creation');
  const restoredCreator=page;
  await screen('controller-removal');
  await exactConsent();await visible('Review removal of every controller');await idle();await signPrepared();
  await heading('Your Dendrite is ready');await screen('ready');
  saved=await save();await writeEvidence(`${directory}/creation-finalised.json`,saved.json);
  await waitSignal('creation-finalisation-verified');
  await page.click(`a[href="#/neuron/${t}"]`);
  await openManagement();
  await visible('Review voting-power refresh');await page.waitForSelector('.transaction-review');await page.click('[name=confirmation]');await visible('Submit exact reviewed request');
  await page.waitForFunction(()=>/Proposal ID: \d+/.test(document.body.innerText),{timeout:90000});
  const post=await page.$eval('body',el=>/Proposal ID: (\d+)/.exec(el.innerText)[1]);
  for(const manager of fixture.managers.slice(1,3)){
   const participant=participants[fixture.managers.indexOf(manager)];page=participant.page;await page.bringToFront();await ensureManagerSession(participant);
   await page.evaluate(t=>location.hash=`#/neuron/${t}`,t);
   await openManagement();
   await page.select('.control-panel select',String(manager));await fill('management-proposal',post);await visible('Review manager vote');await page.waitForSelector('.transaction-review');await page.click('[name=confirmation]');await visible('Submit exact reviewed request');
   await page.waitForFunction(()=>!document.querySelector('.transaction-review'),{timeout:90000});
  }
  page=restoredCreator;await openManagement();await screen('management',[1280,430,390,375,320]);
  await writeEvidence(`${directory}/creation-post-final-management.json`,JSON.stringify({proposal:post,target:t,controller:c}));
  await waitSignal('creation-browser-verified');
  await writeEvidence(`${directory}/production-v3-journey.json`,JSON.stringify({entry:'landing page Create a Dendrite link',receipt_version:saved.value.version,creation:saved.value.plan.creation_id,controller:c,neuron:t,registration,rehearsal,post_final_management:post,original_payment:payment.request_binding.request_id,original_rehearsal:proposalIntent.request_binding.request_id,receipt_restored_in_fresh_context:true,readiness_recovered_after_lost_reply:lostReadiness.faultRequestIds[0]}));
  if(denied.length)throw Error('Production browser attempted non-local traffic');
  return;
 }
 await page.bringToFront();console.error(JSON.stringify({phase:'creation route and profile'}));await page.evaluate(()=>location.hash='#/create');await page.waitForSelector('[name=creation-profile]');await page.select('[name=creation-profile]',production?'ProductionCandidate':'RecoverableTest');
 if(production){
  // This lane keeps the exact-request and long-delay regression on a V2 recovery file.
  // The ordinary setup journey above uses only visible controls to create its V3 plan.
  const url=new URL(origin),canisterId=url.hostname.split('.')[0];
  const assets=await page.evaluate(()=>fetch('/asset-manifest.json').then(r=>r.json()));
  const manifest=await page.evaluate(path=>fetch(path).then(r=>r.json()),assets["bootstrap-manifest.json"]);
  const plan=createCreationPlan({profile:'ProductionCandidate',managers:fixture.managers.map(String),stakeIcp:'2',provisionIcp:'1',provisionCycles:'2000000000000',ledgerFeeE8s:10000n,committedTopics:[4],delegates:{4:fixture.managers.slice(0,3).map(String)},defaultNeuronId:'18422777432977120264',metadata:{name:'Local creation candidate',description:'Provisional per-neuron controller; creator retains recoverable authority until separate finalisation.',links:[]}},Principal.fromText(user.principal),{origin,host:`http://127.0.0.1:${url.port}`,canisterId,local:true},manifest);
  const file=`${directory}/production-legacy-plan.json`;await writeFile(file,exportCreationReceipt(newCreationReceipt(plan)));
  await resume({file});
 }else{
  await fill('managers',fixture.managers.join(','));
  await press('Review creation plan');await idle();
 }
 let saved=await save();await writeEvidence(`${directory}/creation-plan.json`,JSON.stringify(saved.value));const fundingClock=await waitSignal('creation-funding-ready');
 if(production)await renewParticipants(fundingClock,saved);await capabilities();await refresh();
 for(let i=0;i<3;i++){await press('Review next provisioning request');await idle();await signPrepared();if(production&&i===1){saved=await save();await writeEvidence(`${directory}/creation-converted-before-first-create.json`,JSON.stringify(saved.value));const clock=await waitSignal('creation-first-create-clock');await renewParticipants(clock,saved);}}
 await reauthenticate('Consent to controller management capability');await refresh();await press('Install the pinned bootstrap (install only)');await idle();
 await reauthenticate('Consent to exact bootstrap capability');await refresh();saved=await save();
 await writeEvidence(`${directory}/creation-controller-installed.json`,JSON.stringify(saved.value));const stakeClock=await waitSignal(production?'creation-stake-funded':'creation-stake-ready');await renewParticipants(stakeClock,saved);
 // Actual application heap and credentials are discarded. Only the downloaded
 // non-secret receipt is restored; this does not pretend to restart hardware.
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('button');await reauthenticate('Sign in with Internet Identity');
 await resume(saved);await capabilities();await refresh();
 if(!production){
  const before=saved.value;
  await page.$eval('[name=creation-upgrade-review]',el=>{for(let d=el.parentElement;d;d=d.parentElement)if(d.tagName==='DETAILS'&&!d.open)d.querySelector('summary')?.click();});
  await page.click('[name=creation-upgrade-review]');await press('Prepare approved bootstrap migration');await idle();await save();await page.click('[name=creation-upgrade-consent]');await press('Apply or reconcile approved bootstrap migration');await idle();
  const after=(await save()).value;
  if(after.canister_id!==before.canister_id||after.plan.nonce!==before.plan.nonce||after.plan.creation_id!==before.plan.creation_id||after.plan.bootstrap_sha256!==before.plan.bootstrap_sha256||after.bootstrap_upgrade?.state!=='Confirmed')throw Error('Historical frontend rollover replaced an original creation binding');
  await writeEvidence(`${directory}/creation-historical-frontend-migrated.json`,JSON.stringify(after));
 }
 if(!production){
  await press("Review optional payment from P's workflow balance");await idle();let interrupted=false;
  try{await signPrepared({losePayment:true});}catch(error){interrupted=/Creation UI blocked:/.test(error.message);if(!interrupted)throw error;}
  saved=await save();const original=saved.value.intents.at(-1),fault=await page.evaluate(()=>fixtureMutationFault.state());
  if(!interrupted||original.kind!=='PayStake'||original.state!=='Unknown'||fault.lostReplies!==1)throw Error('Accepted payment loss did not retain its original uncertain identity');
  await writeEvidence(`${directory}/creation-stake-payment-unknown.json`,JSON.stringify(saved.value));
  const clock=await waitSignal('creation-financial-90-day-clock');await renewParticipants(clock,saved);
  // A second genuine session can import the receipt, but cannot prepare new
  // spending while the original payment remains uncertain.
  const ownerPage=page,nextPage=new Promise(resolve=>ownerPage.once('popup',resolve));
  await ownerPage.evaluate(()=>window.open('about:blank','dendrite-creation-second-recovery'));page=await nextPage;await installCreationPageClock(page);await page.goto(origin,{waitUntil:'domcontentloaded'});await page.waitForSelector('button');await reauthenticate('Sign in with Internet Identity');
  await resume(saved);await capabilities();await refresh();
  if(await page.$$eval('button',els=>els.some(el=>/Review optional payment|Review next provisioning request|Sign exact creation request/.test(el.textContent))))throw Error('A second tab gained replacement payment authority');
  const second=(await save()).value.intents.at(-1);if(second.id!==original.id||second.request_binding.request_id!==original.request_binding.request_id||second.state!=='Unknown')throw Error('Second tab replaced the original payment identity');
  const secondaryPage=page;page=ownerPage;
  await secondaryPage.close();await page.bringToFront();
  await press('Search next bounded page for the original payment');await idle();saved=await save();const confirmed=saved.value.intents.at(-1);
  if(confirmed.id!==original.id||confirmed.created_at_time!==original.created_at_time||confirmed.request_binding.request_id!==original.request_binding.request_id||confirmed.state!=='Confirmed')throw Error('Permanent-block recovery replaced or repeated the original payment');
  await writeEvidence(`${directory}/creation-stake-payment-recovered.json`,JSON.stringify(saved.value));
 }
 await press('Verify funding and claim the one bound neuron');await idle();for(let i=0;i<20;i++){const present=await page.$$eval('button',els=>els.some(el=>el.textContent==='Advance one reviewed configuration step'));if(!present)break;await press('Advance one reviewed configuration step');await idle();}
 if(production){await page.click('[name=creation-lock-confirmed]');await press('Commit the reviewed lock');await idle();}
 saved=await save();await writeEvidence(`${directory}/creation-configured.json`,JSON.stringify(saved.value));
 if(production){const clock=await waitSignal('creation-31-day-clock');const evidence=await renewParticipants(clock,saved,{all:true});await writeEvidence(`${directory}/creation-31-day-resumed.json`,JSON.stringify(evidence));}
 // Exercise the compiled wizard at narrow width and 200% page scale while
 // signing remains real. These are visual/accessibility actions, not mocks or
 // substitutes for the independent on-chain configuration oracle.
 await page.setViewport({width:390,height:844});await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await page.evaluate(()=>document.documentElement.style.zoom='200%');
 const accessibility=await page.evaluate(()=>{const root=document.querySelector('.creation-workflow'),rect=root.getBoundingClientRect();return {viewport:innerWidth,css_zoom:getComputedStyle(document.documentElement).zoom,reduced_motion:matchMedia('(prefers-reduced-motion: reduce)').matches,root_right:rect.right,root_left:rect.left,scroll_right:rect.left+root.scrollWidth*(parseFloat(getComputedStyle(document.documentElement).zoom)||1)};});
 if(accessibility.root_right>accessibility.viewport+1||accessibility.scroll_right>accessibility.viewport+1||accessibility.root_left< -1)throw Error('Creation wizard overflows its narrow scaled viewport');
 await page.$$eval('button',buttons=>buttons.find(b=>b.textContent.trim()==='Save creation receipt').focus());await page.keyboard.press('Tab');
 accessibility.keyboard_focus=await page.evaluate(()=>({tag:document.activeElement.tagName,visible:document.activeElement.matches(':focus-visible'),outline:getComputedStyle(document.activeElement).outlineStyle}));
 if(!accessibility.keyboard_focus.visible||accessibility.keyboard_focus.outline==='none')throw Error('Keyboard focus is not visibly retained in the creation wizard');
 await page.screenshot({path:`${directory}/creation-mobile.png`});await page.evaluate(()=>document.documentElement.style.zoom='');
 const scaleSession=await page.createCDPSession();await scaleSession.send('Emulation.setPageScaleFactor',{pageScaleFactor:2});
 accessibility.actual_page_scale=await page.evaluate(()=>visualViewport.scale);if(accessibility.actual_page_scale!==2)throw Error('Actual 200% browser page scale was not established');
 await writeEvidence(`${directory}/creation-accessibility.json`,JSON.stringify(accessibility));await scaleSession.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});await scaleSession.detach();
 await page.setViewport({width:1280,height:900});await page.emulateMediaFeatures([]);
 const propose=async(kind,manager)=>{await fill('creation-proposer',String(manager));await press(kind==='registration'?'Review global known-neuron registration proposal':'Review benign manager refresh proposal');await idle();await signPrepared();return (await save()).value.intents.at(-1).references.proposal_id;};
 const vote=async(manager,id)=>{if(production&&manager!==fixture.managers[0]){const exported=await save(),participant=participants[fixture.managers.indexOf(manager)],ownerPage=page;page=participant.page;try{await page.bringToFront();await page.evaluate(()=>location.hash='#/resume');await openDisclosure('Vote as an independent manager');await page.waitForSelector('[name=creation-team-receipt]',{visible:true});await(await page.$('[name=creation-team-receipt]')).uploadFile(exported.file);await idle();await page.waitForFunction(id=>[...document.querySelectorAll('p')].some(p=>p.textContent.startsWith('Vote using ')&&p.textContent.includes(id)),{timeout:90000},String(manager));await press('Review exact creation Yes vote');await idle();await page.click('[name=creation-team-consent]');await press('Sign exact manager creation vote');await idle();}finally{page=ownerPage;}return;}await fill('creation-proposer',String(manager));await fill('creation-proposal',id);await press('Review manager Yes vote');await idle();await signPrepared();};
 const membershipProbe=async(stage,action,proposal)=>{
  const before=(await save()).value,original=before.intents.at(-1)?.id;
  await writeEvidence(`${directory}/creation-membership-${stage}-requested.json`,JSON.stringify({original_intent:original,proposal}));
  await waitSignal(`creation-membership-${stage}-changed`);
  let reason;try{await action();}catch(error){if(!/Creation UI blocked:.*following/i.test(error.message))throw error;reason=error.message;}
  if(!reason)throw Error(`Changed membership at ${stage} did not block its exact readiness check`);
  const after=(await save()).value;if(after.intents.at(-1)?.id!==original||after.sealed_witness)throw Error('Membership negative control replaced its intent or sealed the creation');
  await writeEvidence(`${directory}/creation-membership-${stage}-blocked.json`,JSON.stringify({blocked:true,original_intent:original,reason}));
  await waitSignal(`creation-membership-${stage}-restored`);await refresh();
 };
 let registration;if(production){
  // A real pinned validation refusal must clear only its original certified
  // reservation. A different real NNS proposal creates the name collision only
  // after this exact review and dispatch reservation.
  await fill('creation-proposer',String(fixture.managers[0]));await press('Review global known-neuron registration proposal');await idle();
  let refusal=false;try{await signPrepared({holdRegistration:true});}catch(error){refusal=/Creation UI blocked:/.test(error.message);if(!refusal)throw error;}
  saved=await save();const rejected=saved.value.intents.at(-1);
  if(!refusal||rejected.kind!=='Registration'||rejected.state!=='Rejected'||!rejected.reply_witness||!rejected.request_binding)throw Error('Real registration refusal was not authoritatively reconciled');
  const refusalWitness=rejected.reply_witness;
  await writeEvidence(`${directory}/creation-registration-refusal-step.bin`,IDL.encode([creationArgumentTypes.bootstrapAdvance],[{revision:BigInt(saved.value.plan.revision),step:{ResolveProposalRefusal:{intent_id:hexBytes(rejected.id),argument:hexBytes(refusalWitness.request.arg),certificate:hexBytes(refusalWitness.certificate),ingress_expiry:BigInt(refusalWitness.request.ingress_expiry),nonce:refusalWitness.request.nonce===null?[]:[hexBytes(refusalWitness.request.nonce)]}}}]));
  await writeEvidence(`${directory}/creation-registration-refused.json`,JSON.stringify(saved.value));await waitSignal('creation-refusal-upgrade-verified');
  await page.reload({waitUntil:'domcontentloaded'});await reauthenticate('Sign in with Internet Identity');await resume(saved);await capabilities();await refresh();
  registration=await propose('registration',fixture.managers[0]);for(const manager of fixture.managers.slice(1,4))await vote(manager,registration);await press('Begin registered manager rehearsal');await idle();}
 if(production){
  await fill('creation-proposer',String(fixture.managers[0]));await press('Review benign manager refresh proposal');await idle();
  let refused=false;try{await signPrepared({holdProposal:true});}catch(error){refused=/Creation UI blocked:/.test(error.message);if(!refused)throw error;}
  saved=await save();const intent=saved.value.intents.at(-1);
  if(!refused||intent.kind!=='Rehearsal'||intent.state!=='Rejected'||!intent.reply_witness)throw Error('Real insufficient-funds refusal did not settle the exact rehearsal reservation');
  await writeEvidence(`${directory}/creation-rehearsal-refused.json`,JSON.stringify(saved.value));await waitSignal('creation-rehearsal-fee-restored');await refresh();
 }
 if(production)await membershipProbe('before',async()=>{await press('Review benign manager refresh proposal');await idle();});
 let rehearsal;
 if(production){
  await fill('creation-proposer',String(fixture.managers[0]));await press('Review benign manager refresh proposal');await idle();
  let interrupted=false;try{await signPrepared({loseProposal:true});}catch(error){interrupted=/Creation UI blocked:/.test(error.message);if(!interrupted)throw error;}
  saved=await save();const original=saved.value.intents.at(-1);
  if(!interrupted||original.state!=='Unknown')throw Error('Lost accepted proposal reply acquired replacement authority');
  await writeEvidence(`${directory}/creation-rehearsal-unknown.json`,JSON.stringify(saved.value));await waitSignal('creation-rehearsal-unknown-verified');
  await page.reload({waitUntil:'domcontentloaded'});await reauthenticate('Sign in with Internet Identity');await resume(saved);await capabilities();await refresh();
  await press('Read the original certified proposal reply');await idle();saved=await save();const settled=saved.value.intents.at(-1);
  if(settled.id!==original.id||settled.request_binding.request_id!==original.request_binding.request_id||settled.state!=='Confirmed')throw Error('Lost reply reconciliation replaced its original request');
  rehearsal=settled.references.proposal_id;
 }else rehearsal=await propose('rehearsal',fixture.managers[0]);
 if(production)await membershipProbe('during',()=>vote(fixture.managers[1],rehearsal),rehearsal);
 if(production)for(const manager of fixture.managers.slice(1,3))await vote(manager,rehearsal);
 await writeEvidence(`${directory}/creation-rehearsal.json`,JSON.stringify({proposal:rehearsal,registration,receipt:(await save()).value}));const rehearsalClock=await waitSignal('creation-rehearsal-verified');
 if(!production){saved=await save();const renewed=await renewParticipants(rehearsalClock,saved);await writeEvidence(`${directory}/creation-recoverable-90-day-resumed.json`,JSON.stringify(renewed));}
 if(!production){if(await page.$$eval('button',els=>els.some(el=>/removal of every controller|Verify executed quorum and seal/.test(el.textContent))))throw Error('Test profile exposed irreversible finalisation');
  // Discard historical creation evidence deliberately. The recovery-only path
  // must prove current approved C/P/plan/T bindings through real signed calls,
  // without weakening certificate freshness or allowing finalisation.
  const recoveryValue=(await save()).value;recoveryValue.creation_witness=null;recoveryValue.sealed_witness=null;
  const recoveryFile=`${receipts}/recovery-without-history.json`;await writeEvidence(recoveryFile,exportCreationReceipt(recoveryValue));
  // An independent browser context models a backup without a newer local journal.
  const recoveryContext=await browser.createBrowserContext();
  await recoveryContext.setDownloadBehavior({policy:'allow',downloadPath:receipts});
  page=await recoveryContext.newPage();await installCreationPageClock(page);
  await page.goto(`${origin}/#/resume`,{waitUntil:'domcontentloaded'});
  await reauthenticate('Sign in with Internet Identity');
  for(const label of ['Import a recovery file','Recovery-only options'])await openDisclosure(label);
  await page.click('[name=creation-recovery-only]');await(await page.$('[name=creation-receipt]')).uploadFile(recoveryFile);
  await page.waitForFunction(canister=>{const root=document.querySelector('.creation-workflow');return root?.getAttribute('aria-busy')==='false'&&(root.querySelector('[role=alert]')||root.innerText.includes('Recover funds from an existing creation')&&root.innerText.includes(`Controller C: ${canister}`));},{timeout:90000},recoveryValue.canister_id);
  await idle();await capabilities();await refresh();
  if(!await page.$eval('.creation-workflow',el=>el.innerText.includes('Recover funds from an existing creation')))throw Error('Explicit current-binding recovery mode was not established');
  await page.click('[name=creation-dissolution-consent]');await press('Start reviewed recovery dissolution');await idle();await writeEvidence(`${directory}/creation-dissolving.json`,JSON.stringify((await save()).value));
  await press('Review return of leftover workflow ICP');await idle();await signPrepared();saved=await save();
  const returned=saved.value.intents.findLast(i=>i.kind==='ReturnIcp');if(returned?.state!=='Confirmed')throw Error('Unused workflow ICP return was not confirmed');
  await writeEvidence(`${directory}/creation-recovered.json`,JSON.stringify({return_block:returned.references.block_id,receipt:saved.value,scope:'Unused user-controlled ICP returned; seven-day locked stake remains in its neuron. Separate real-protocol test proves later disbursement.'}));
  await page.screenshot({path:`${directory}/creation-recoverable.png`});
 }else{
  await press('Review unused controller-account funds');await idle();await page.click('[name=creation-default-icp-consent]');await press('Acknowledge unused controller-account funds');await idle();
  await fill('creation-proposal',rehearsal);await membershipProbe('after',async()=>{await press('Verify executed quorum and seal finalisation');await idle();},rehearsal);
  await fill('creation-proposal',rehearsal);await press('Verify executed quorum and seal finalisation');await idle();saved=await save();await writeEvidence(`${directory}/creation-sealed.json`,JSON.stringify(saved.value));await waitSignal('creation-sealed-dust-injected');await press('Stop and verify quiescence');await idle();
  saved=await save();const c=saved.value.canister_id,t=saved.value.neuron_id;await fill('confirm-controller',c);await fill('confirm-neuron',t);await page.click('[name=creation-risk-confirmed]');await press('Review removal of bootstrap code');await idle();await signPrepared();
  await refresh();saved=await save();await writeEvidence(`${directory}/creation-code-removed.json`,JSON.stringify(saved.value));const clock=await waitSignal('creation-code-removal-verified');
  await renewParticipants(clock,saved,{all:true});await writeEvidence(`${directory}/creation-90-day-resumed.json`,JSON.stringify({now_ms:clock.now_ms,principals:participants.map(p=>p.principal)}));
  await fill('confirm-controller',c);await fill('confirm-neuron',t);await page.click('[name=creation-risk-confirmed]');await press('Review removal of every controller');await idle();await signPrepared({holdController:true});await refresh();
  if(!await page.$eval('.creation-workflow',el=>el.innerText.includes('Finalised — Compliant')))throw Error('Fresh final report was not Compliant');
  if(await page.$eval('.creation-workflow',el=>/\b(?:FundProvisioning|ManageBootstrap|CallBootstrap): active/.test(el.textContent)))throw Error('Finalisation retained a local provisioning capability');
  const deniedCreator=await page.evaluate(async()=>{
   const controller=await globalThis.creationRetainedControllerProbe(),bootstrap=await globalThis.creationRetainedBootstrapProbe();
   delete globalThis.creationRetainedControllerProbe;delete globalThis.creationRetainedBootstrapProbe;
   return {controller,bootstrap,classification:'Test-only retained genuine scoped actors in this browser realm; no keys, delegations or envelopes exported. Product credentials were independently cleared.'};
  });
  if(!deniedCreator.controller.controller_denied||!deniedCreator.bootstrap.code_unavailable)throw Error('Old real delegated creator authority was not denied after finalisation');
  await writeEvidence(`${directory}/creation-signed-creator-denied.json`,JSON.stringify(deniedCreator));
  await writeEvidence(`${directory}/creation-finalised.json`,JSON.stringify((await save()).value));await waitSignal('creation-finalisation-verified');
  await page.evaluate(t=>location.hash=`#/neuron/${t}`,t);await page.waitForSelector('.control-panel',{timeout:90000});await press('Review voting-power refresh');await page.waitForSelector('.transaction-review');await page.click('[name=confirmation]');await press('Submit exact reviewed request');
  await page.waitForFunction(()=>/Proposal ID: \d+/.test(document.body.innerText),{timeout:90000});const post=await page.$eval('body',el=>/Proposal ID: (\d+)/.exec(el.innerText)[1]);
  for(const manager of fixture.managers.slice(1,3)){page=participants[fixture.managers.indexOf(manager)].page;await page.bringToFront();await page.evaluate(t=>location.hash=`#/neuron/${t}`,t);await openManagement();await page.select('.control-panel select',String(manager));await fill('management-proposal',post);await press('Review manager vote');await page.waitForSelector('.transaction-review');await page.click('[name=confirmation]');await press('Submit exact reviewed request');await page.waitForFunction(()=>!document.querySelector('.transaction-review'),{timeout:90000});}
  page=user.page;await writeEvidence(`${directory}/creation-post-final-management.json`,JSON.stringify({proposal:post,target:t,controller:c}));
 }
 await waitSignal('creation-browser-verified');if(denied.length)throw Error('Creation browser attempted non-local traffic');
}
