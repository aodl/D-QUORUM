import {creationProposalBeforeTitleRewrite} from "./creation-rehearsal.js";
import {HttpAgent} from '@icp-sdk/core/agent';
import {Principal} from '@icp-sdk/core/principal';
import {IDL} from '@icp-sdk/core/candid';
import {importCreationReceipt} from './creation-receipt.js';
import {creationArtifact} from './creation-compatibility.js';
import {verifyCreationWitness,creationArgumentTypes} from './creation-protocol.js';
import {bytesHex,hexBytes,fundingSubaccount,stakingSubaccount,sha256Hex} from './creation-accounts.js';
import {creationPlanDigest} from './creation-plan.js';
import {buildDirectManagerOperation} from './transaction.js';
import {CYCLES_LEDGER_CANISTER_ID,NNS_GOVERNANCE_CANISTER_ID} from './auth.js';
const eq=(a,b)=>bytesHex(a??[])===bytesHex(b??[]);
const list=ids=>({neuron_ids:ids,include_neurons_readable_by_caller:false,include_empty_neurons_readable_by_caller:[false],include_public_neurons_in_full_neurons:[true],page_number:[0n],page_size:[BigInt(ids.length)],neuron_subaccounts:[]});
// This object has no provisioning actor, owner credential, bootstrap mutation,
// transfer, proposal-creation or ordinary-management preflight override.
export function createCreationTeamVote({bindings,getSession,getNnsActor,readSystem,currentManifest,getGeneration,ensureActive}){
 let imported,review,prepared;
 function session(){ensureActive();const s=getSession();if(!s)throw Error('Sign in with your own Internet Identity.');s.validate();return s;}
 async function evidence(){
  const s=session(),generation=getGeneration();
  const check=()=>{session();if(generation!==getGeneration()||s.principal.toText()!==getSession().principal.toText())throw Error('Creation vote cancelled by route or identity change.');};
  const actor=await getNnsActor();check();
  if(!imported)throw Error('Import a proposal receipt first.');
  const {receipt:r,plan:p}=imported;
  if(!r.canister_id||!r.neuron_id||!r.creation_witness||!r.bootstrap_witness)throw Error('Exact creation and proposal provenance is required.');
  creationArtifact(bytesHex(p.bootstrap_sha256),currentManifest);
  if(r.bootstrap_upgrade&&r.bootstrap_upgrade.state!=="Confirmed")throw Error("Original module migration is unresolved.");
  const activeHash=r.bootstrap_upgrade?hexBytes(creationArtifact(r.bootstrap_upgrade.to_sha256,currentManifest).sha256):p.bootstrap_sha256;
  const agent=await HttpAgent.create({host:bindings.host,shouldFetchRootKey:bindings.local,verifyQuerySignatures:true,retryTimes:0});
  const created=await verifyCreationWitness(r.creation_witness,{agent,canisterId:CYCLES_LEDGER_CANISTER_ID,owner:p.owner,methodName:'create_canister',includeSystemState:false});
  const c=created.value.Ok?.canister_id??created.value.Err?.Duplicate?.canister_id?.[0],a=created.args[0];
  if(c?.toText()!==r.canister_id||a.amount!==p.provision_cycles||!eq(a.from_subaccount[0],fundingSubaccount(p.owner,p.creation_id))||a.creation_args[0]?.settings[0]?.controllers[0]?.map(x=>x.toText()).join(',')!==p.owner.toText()||!r.intents.some(i=>i.kind==='CreateCanister'&&i.argument===r.creation_witness.request.arg))throw Error('Certified creation differs from the exact route.');
  const proof=await verifyCreationWitness(r.bootstrap_witness,{agent,canisterId:c,owner:p.owner,methodName:'status',includeSystemState:true}),state=proof.value.Ok,reservation=state?.external_proposal?.[0];
  if(!eq(proof.system.moduleHash,activeHash)||proof.system.controllers.map(x=>x.toText()).join(",")!==p.owner.toText()||!eq(state?.module_binding?.[0]??p.bootstrap_sha256,activeHash)||!state||creationPlanDigest(state.plan)!==r.plan_digest||!eq(state.plan_digest,new Uint8Array(r.plan_digest.match(/../g).map(x=>parseInt(x,16))))||state.controller.toText()!==r.canister_id||state.neuron_id[0]?.toString()!==r.neuron_id||!eq(state.staking_subaccount,stakingSubaccount(c,p.nonce))||!reservation?.dispatched||!reservation.proposal_id.length)throw Error('Certified proposal reservation is missing or belongs to another creation.');
  const intent=r.intents.find(i=>i.id===bytesHex(reservation.intent_id)&&i.argument_digest===bytesHex(reservation.request_digest)&&['Registration','Rehearsal'].includes(i.kind));
  if(!intent)throw Error('Original proposal request is unavailable.');
  const system=await readSystem(c);
  if(!eq(system.moduleHash,activeHash)||system.controllers.map(x=>x.toText()).join(',')!==p.owner.toText())throw Error('Fresh approved bootstrap module/controller evidence changed.');
  const n=(await actor.list_neurons(list([BigInt(r.neuron_id)]))).full_neurons?.[0];
  if(n?.id[0]?.id!==BigInt(r.neuron_id)||n.controller?.[0]?.toText()!==r.canister_id||!eq(n.account,stakingSubaccount(c,p.nonce))||n.hot_keys.length||n.visibility[0]!==2)throw Error('Fresh target identity or authority changed.');
  for(const f of p.following){const actual=n.followees.find(([t])=>t===f.topic)?.[1]?.followees.map(x=>x.id)??[];if(actual.join(',')!==f.followees.join(','))throw Error('Fresh target following differs from the reviewed managers/delegates.');}
  const id=reservation.proposal_id[0],proposal=(await actor.get_proposal_info(id))[0],original=IDL.decode([creationArgumentTypes.nns],new Uint8Array(intent.argument.match(/../g).map(x=>parseInt(x,16))))[0];
  const payload=creationProposalBeforeTitleRewrite(proposal?.proposal?.[0],original.command?.[0]?.MakeProposal,intent.kind,r.neuron_id),reconstructed=buildDirectManagerOperation(reservation.proposer,{MakeProposal:payload});
  if(proposal?.id?.[0]?.id!==id||proposal.proposer?.[0]?.id!==reservation.proposer||sha256Hex(IDL.encode([creationArgumentTypes.nns],[reconstructed]))!==intent.argument_digest)throw Error('Governance did not return the exact certified proposal.');
  const action=proposal.proposal[0].action[0],target=action.RegisterKnownNeuron?.id?.[0]?.id??action.ManageNeuron?.neuron_id_or_subaccount?.[0]?.NeuronId?.id;
  if(target!==BigInt(r.neuron_id)||!(intent.kind==='Registration'?!!action.RegisterKnownNeuron:Object.keys(action.ManageNeuron?.command?.[0]??{}).join(',')==='RefreshVotingPower'))throw Error('Only exact creation registration or benign rehearsal votes are supported.');
  const ids=[...new Set([...p.managers,reservation.proposer])];
  const {full_neurons:neurons}=await actor.list_neurons(list(ids));
  const byId=new Map(neurons.map(neuron=>[neuron.id?.[0]?.id,neuron]));
  if(byId.size!==neurons.length||[...byId.keys()].some(id=>!ids.includes(id)))throw Error('Invalid manager evidence.');
  // Governance returns the actual proposal ballots visible to this authenticated caller.
  // A ballot is separate from current authority and from inclusion in the creation plan.
  const ballots=new Map(proposal.ballots);
  const principal=s.principal.toText(),choices=[];
  for(const manager of p.managers){
   const neuron=byId.get(manager);
   if(!neuron||!(neuron.controller?.[0]?.toText()===principal||neuron.hot_keys.some(key=>key.toText()===principal)))continue;
   const ballot=ballots.get(manager);
   const status=!ballot?"No ballot for this proposal":ballot.vote!==0?"Already voted":proposal.status!==1?"Voting closed":"Can vote";
   choices.push({manager,name:neuron.known_neuron_data?.[0]?.name,status});
  }
  // Batch neuron reads can omit known names. The individual observation supplies
  // labels only and never substitutes for authority or an actual proposal ballot.
  const names=await Promise.allSettled([reservation.proposer,...choices.map(choice=>choice.manager)]
   .map(async id=>{
    const {Ok:info}=await actor.get_neuron_info(id);
    if(info?.id?.[0]?.id===id)return info.known_neuron_data?.[0]?.name;
   }));
  check();
  const display={id,principal,target:r.neuron_id,name:p.metadata[0]?.name,kind:intent.kind,
   proposer:reservation.proposer,proposerName:names[0].value,
   status:proposal.status,tally:proposal.latest_tally?.[0],
   choices:choices.map((choice,index)=>({...choice,name:names[index+1].value??choice.name}))};
  return {actor,check,display};
 }
 function exactVote(display,manager){
  if(display.status!==1)throw Error('Voting is closed for this proposal.');
  if(!display.choices.some(choice=>choice.manager===manager&&choice.status==="Can vote")){
   throw Error('This manager has no uncast ballot that your Internet Identity can sign.');
  }
  return {...display,manager,request:buildDirectManagerOperation(manager,{RegisterVote:{proposal:[{id:display.id}],vote:1}})};
 }
 return {
  get review(){return review;},get prepared(){return prepared;},
  async import(json){
   session();imported=undefined;review=undefined;prepared=undefined;
   imported=importCreationReceipt(json,bindings);
   review=(await evidence()).display;
  },
  async prepare(manager){
   prepared=undefined;
   review=(await evidence()).display;
   prepared=exactVote(review,BigInt(manager));
   return prepared;
  },
  async submit({confirmed=false}={}){
   if(!confirmed||!prepared)throw Error('Explicitly review the exact manager Yes vote.');
   const previous=prepared;prepared=undefined;
   const fresh=await evidence();review=fresh.display;
   const vote=exactVote(review,previous.manager);
   if(vote.id!==previous.id||vote.principal!==previous.principal)throw Error('Reviewed vote changed.');
   fresh.check();
   const response=await fresh.actor.manage_neuron(vote.request);
   fresh.check();
   if(!response.command?.[0]?.RegisterVote)throw Error('Vote outcome is unknown or refused; inspect the original proposal before another vote.');
   review={...review,choices:review.choices.map(choice=>choice.manager===vote.manager?{...choice,status:"Already voted"}:choice)};
   return vote.id;
  },
  clear(){imported=undefined;review=undefined;prepared=undefined;},
 };
}
