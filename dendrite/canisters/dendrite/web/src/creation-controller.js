import {provesHistoricalGovernanceRefusal} from "./creation-protocol-compatibility.js";
import {dispatchSpender,dispatchReservation,validateDispatchReservation,financialAttemptKinds,financialRefusal,reservationRefusal} from "./creation-financial-attempt.js";
import {createCreationTeamVote} from "./creation-team-vote.js";
import {creationArtifact} from "./creation-compatibility.js";
import {acknowledgedDefaultIcp,defaultIcpAcknowledgement} from "./creation-default-icp.js";
import {verifyExecutedCreationRehearsal,creationProposalBeforeTitleRewrite} from "./creation-rehearsal.js";
import {Actor,HttpAgent} from "@icp-sdk/core/agent";
import {IDL} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {createBrowserProvisioningSession,ICP_LEDGER_CANISTER_ID,CMC_CANISTER_ID,CYCLES_LEDGER_CANISTER_ID,NNS_GOVERNANCE_CANISTER_ID} from "./auth.js";
import {createProvisioningActors,createProvisioningReader,creationArgumentTypes,creationRegistrationMetadata,verifyCreationRegistrationMetadata,encodeBootstrapPlan,encodeCreationRegistrationProposal,createCanisterWithWitness,bootstrapStatusWithWitness,verifyCreationWitness,readCreationLedgerBlock,verifyOriginalCreationBurn,readCreationStakeBalance,readCreationControllerIcpBalance,creationProposalWithWitness,creationFinancialWithWitness,creationRequestBinding,readCreationRequestWitness} from "./creation-protocol.js";
import {listNeuronsRequest,validateListNeuronsBatch} from "./preliminary-evidence.js";
import {conversionCost} from "./creation-cost.js";
import {createCreationPlan,verifySealedControllerChanges,creationVotingMinimum,validateCreationSetup,createCreationRevision,parseCreationPlan,planJson,creationPreflight,creationPlanDigest} from "./creation-plan.js";
import {newCreationReceipt,importCreationReceipt,exportCreationReceipt,addCreationIntent,settleCreationIntent,checkpointCreation,receiptContentDigest,validateCreationReceipt,applyCreationRevision} from "./creation-receipt.js";
import {bytesHex,hexBytes,sha256Hex,fundingSubaccount,stakingSubaccount,legacyAccount,principalSubaccount} from "./creation-accounts.js";
import {createCertifiedCanisterStateReader} from "./certified-canister-state.js";
import {checkLive} from "./live-check.js";
import {buildManageNeuronProposal,buildDirectManagerOperation,encodeManageNeuronRequest} from "./transaction.js";

const governance=Principal.fromText(NNS_GOVERNANCE_CANISTER_ID),cmcId=Principal.fromText(CMC_CANISTER_ID);
const variant=v=>Object.keys(v??{})[0];
const same=(a,b)=>bytesHex(a)===bytesHex(b);
const auditedProposalRefusal=code=>Number.isInteger(code)&&((code>=3&&code<=8)||code===11||code===14);
function originalRefusalAudit(state,intent,code){
  const id=intent.request_binding?.request_id;if(!id)return undefined;
  return state.proposal_refusals?.[0]?.find(a=>auditedProposalRefusal(a.error_type)&&(code===undefined||a.error_type===code)
    &&a.request_id&&a.reservation?.request_id?.[0]&&same(a.request_id,hexBytes(id))&&same(a.reservation.request_id[0],hexBytes(id))
    &&same(a.reservation.intent_id,hexBytes(intent.id))&&same(a.reservation.request_digest,hexBytes(intent.argument_digest)));
}
const nanos=()=>BigInt(Date.now())*1_000_000n;
const asPrincipal=Principal.from;
const sole=(state,owner)=>state.controllers.length===1&&state.controllers[0].toText()===owner.toText();
const unwrap=result=>{if(!result||!("Ok"in result))throw Error(String(result?.Err??"Replicated operation rejected."));return result.Ok;};
const listRequest=id=>({neuron_ids:[id],include_neurons_readable_by_caller:false,include_empty_neurons_readable_by_caller:[false],include_public_neurons_in_full_neurons:[true],page_number:[0n],page_size:[1n],neuron_subaccounts:[]});

export function createCreationController({bindings,getSession,getNnsActor,getService,onChange=()=>{},transport={},journal}){
  let plan,receipt,observed={},prepared,savedDigest,epoch=0,busy=false,active=true,recoveryOnly=false;
  let journalRevision,journalError,reader,backupDispatch=false,backupController;
  const capabilities=new Map();
  const currentManifest=transport.bootstrapManifest??(typeof __DENDRITE_BOOTSTRAP_MANIFEST__!=="undefined"?__DENDRITE_BOOTSTRAP_MANIFEST__:globalThis.__DENDRITE_BOOTSTRAP_MANIFEST__);
  let manifest=currentManifest;
  const teamVote=createCreationTeamVote({bindings,getSession,getNnsActor,readSystem:(id)=>readSystem(id),currentManifest,getGeneration:()=>epoch,ensureActive:()=>ensureActive()});
  const notify=()=>onChange();
  const ensureActive=()=>{if(!active)throw Error("Creation route changed. Resume with fresh authority.");};
  const identity=({bound=true}={})=>{ensureActive();const session=getSession();if(!session)throw Error("Sign in with Internet Identity first.");session.validate();if(bound&&plan&&session.principal.toText()!==plan.owner.toText())throw Error("Wrong II identity: authenticate as the receipt's creator P.");return session;};
  const actorFor=profile=>{identity();const capability=capabilities.get(profile);if(capability&&profile!=="FundProvisioning"&&capability.session.bootstrapCanisterId!==receipt?.canister_id)throw Error("Capability belongs to another creation canister. Consent to this exact controller again.");if(!capability)throw Error(`Consent to ${profile} first.`);capability.session.validate();return capability.actors;};
  const readSystem=transport.readSystem??(async id=>createCertifiedCanisterStateReader({host:bindings.host,fetchRootKey:bindings.local}).read(id));
  const readLedgerBlock=transport.readLedgerBlock??readCreationLedgerBlock;
  const readControllerIcp=transport.readControllerIcpBalance??readCreationControllerIcpBalance;
  const authFactory=transport.authFactory??createBrowserProvisioningSession;
  const actorsFactory=transport.actorsFactory??createProvisioningActors;
  const financialWithWitness=transport.financialWithWitness??creationFinancialWithWitness;
  const readStakeBalance=transport.readStakeBalance??readCreationStakeBalance;
  const fetchBootstrap=transport.fetchBootstrap??(path=>fetch(path,{credentials:"omit",cache:"no-store"}));
  async function discardCapabilities(){const unused=[...capabilities.values()];capabilities.clear();let failed=false;for(const c of unused){try{await c.auth.signOut();}catch{failed=true;}}observed.capabilityCleanupFailed=failed;}
  const settled=(ignore,{returnIcp=false}={})=>{if(receipt?.intents.some(i=>i.id!==ignore&&["Prepared","Unknown"].includes(i.state)&&!(returnIcp&&i.kind==="CreateCanister"&&i.state==="Unknown")))throw Error("Original request remains unresolved. Reconcile its exact identity before another write.");};
  const boundModule=()=>hexBytes(receipt?.bootstrap_upgrade?.state==="Confirmed"?receipt.bootstrap_upgrade.to_sha256:bytesHex(plan.bootstrap_sha256));
  const fullWorkflow=()=>{if(recoveryOnly)throw Error("Recovery-only resume cannot provision, edit, configure, register or finalise a creation. Original historical provenance is still required for those actions.");};
  const guard=(ignore,options)=>{identity();if(!options?.recovery)fullWorkflow();if(receipt?.bootstrap_upgrade&&receipt.bootstrap_upgrade.state!=="Confirmed")throw Error("Reconcile the exact approved historical module migration before another write.");settled(ignore,options);if(!plan)throw Error("Review a creation plan first.");if(receipt.proposed_plan)throw Error("Reconcile or cancel the reviewed plan revision before another write.");if(creationPlanDigest(plan)!==receipt.plan_digest)throw Error("The reviewed plan changed. No write is authorised.");};
  async function persist(required=false,backedUp=false){
    if(!journal||!receipt)return;
    try{
      journalRevision=await journal.save(receipt.plan.owner,receipt.plan.creation_id,exportCreationReceipt(receipt),journalRevision,recoveryOnly);
      journalError=undefined;
    }catch(error){
      journalError=error;
      if(error.staleJournal||required&&!backupDispatch&&!backedUp)throw Error(error.staleJournal?error.message:"Browser storage is unavailable. Download the recovery file before continuing.");
    }
  }
  async function run(operation,options){ensureActive();if(busy)throw Error("Another creation operation is in progress.");busy=true;const generation=epoch;notify();
    const check=()=>{if(epoch!==generation||!active)throw Error("Operation interrupted by sign-out or route change. Preserve its original recovery intent.");identity(options);};
    try{return await operation(check);}finally{try{await persist();}finally{busy=false;notify();}}}
  const recoverableHeadless=forPlan=>transport.recoverableHeadless===true&&variant(forPlan.profile)==="RecoverableTest";
  async function preflight(forPlan=plan){const session=identity();const result=await creationPreflight(forPlan,{actor:await getNnsActor(),targetId:receipt?.neuron_id?BigInt(receipt.neuron_id):undefined});session.validate();return result;}
  function registrationEligible(n,economics){const dissolve=n.dissolve_state?.[0],remaining=dissolve?.DissolveDelaySeconds??(dissolve?.WhenDissolvedTimestampSeconds===undefined?undefined:dissolve.WhenDissolvedTimestampSeconds-nanos()/1_000_000_000n);
    return typeof remaining==="bigint"&&remaining>=creationVotingMinimum(economics)&&n.deciding_voting_power?.[0]>0n;}
  const publicReader=()=>reader??=(transport.provisioningReader?.()??createProvisioningReader(bindings));
  async function quote({publicOnly=false}={}){
    const a=publicOnly?await publicReader():actorFor("FundProvisioning");
    const cyclesFee=await (publicOnly?a.cyclesFee():a.cycles.icrc1_fee());
    if(!publicOnly&&receipt&&confirmed("ConvertCycles")){const converted=confirmed("ConvertCycles");return {cyclesOnly:true,fee:null,cyclesFee,rate:converted.reviewed_conversion_rate===null?null:{timestamp_seconds:BigInt(converted.reviewed_quote_timestamp),xdr_permyriad_per_icp:BigInt(converted.reviewed_conversion_rate)},observedAt:BigInt(Math.floor(Date.now()/1000))};}
    const rate=transport.readConversionRate??(publicOnly?()=>a.quote():()=>a.cmc.get_icp_xdr_conversion_rate());
    const [fee,response]=await Promise.all([publicOnly?a.icpFee():a.ledger.icrc1_fee(),rate()]);
    const now=BigInt(Math.floor(Date.now()/1000)),data=response?.data;
    if(typeof data?.timestamp_seconds!=="bigint"||typeof data?.xdr_permyriad_per_icp!=="bigint")throw Error("No valid conversion quote was returned. Try the cost check again.");
    if(data.xdr_permyriad_per_icp<=0n)throw Error("The conversion rate is invalid. Try the cost check again.");
    if(data.timestamp_seconds>now+300n)throw Error("The conversion quote is dated in the future. Check your device clock and try the cost check again.");
    if(data.timestamp_seconds<now-300n)throw Error("The conversion quote is stale. Try the cost check again.");
    const price={fee,cyclesFee,rate:response.data,observedAt:now};
    if(publicOnly||receipt?.version===3)return price;
    const gross=(plan.funding_budget_e8s-2n*plan.icp_fee_e8s)*response.data.xdr_permyriad_per_icp;return {...price,estimatedGrossCycles:gross,estimatedDepositCredit:gross-cyclesFee,estimatedRemainingCycles:gross-3n*cyclesFee-plan.provision_cycles};}
  const account=()=>({owner:plan.owner,subaccount:[fundingSubaccount(plan.owner,plan.creation_id)]});
  const unboundDraft=r=>r?.version===3&&!r.canister_id&&!r.neuron_id&&!r.intents.length&&!r.proposed_plan&&!r.bootstrap_upgrade;
  const canEditDraft=()=>Boolean(journal&&unboundDraft(receipt)&&!recoveryOnly&&!prepared&&!capabilities.size&&!observed.fundingBalance);
  const confirmed=kind=>receipt.intents.find(i=>i.kind===kind&&i.state==="Confirmed");
  function requoteUnsent(request){
    settleCreationIntent(receipt,request.intent.id,"Rejected");
    prepared=undefined;
    return {requote:true};
  }
  async function knownManagerNames(actor){
    const catalogue=(await actor.list_known_neurons()).known_neurons;
    if(!Array.isArray(catalogue)||catalogue.length>5000)throw Error("The known neuron list is unavailable.");
    const names=new Map();
    for(const n of catalogue){
      const id=n.id?.[0]?.id,name=n.known_neuron_data?.[0]?.name;
      if(typeof id!=="bigint"||id===0n||typeof name!=="string"||!name||names.has(String(id)))throw Error("The known neuron list is incomplete.");
      names.set(String(id),name);
    }
    return names;
  }

  function ownCanister(){if(!receipt?.canister_id)throw Error("The exact creation canister has not been established.");return Principal.fromText(receipt.canister_id);}
  async function verifyC({empty=false,installed=false}={}){const c=ownCanister(),system=await readSystem(c);if(!sole(system,plan.owner))throw Error("Creation canister no longer has exactly [P] as controllers.");
    if(empty&&system.moduleHash)throw Error("Creation canister has code. Never reinstall or substitute another canister.");
    if(installed&&(!system.moduleHash||!same(system.moduleHash,boundModule())))throw Error("Creation module differs from the checksum-bound bootstrap.");
    if(capabilities.has("ManageBootstrap")){const status=await actorFor("ManageBootstrap").management.canister_status({canister_id:c});if(status.settings.controllers.map(p=>p.toText()).join(",")!==plan.owner.toText()||status.settings.compute_allocation!==0n||status.settings.memory_allocation!==0n||status.settings.freezing_threshold!==2_592_000n)throw Error("Controller resource settings differ from the economical reviewed configuration.");if(status.cycles<plan.cycle_reserve)throw Error("Creation controller has insufficient cycle reserve. Preserve its binding and authority.");}
    return system;}
  function bindState(s){
    if(!same(s.module_binding?.[0]??s.plan.bootstrap_sha256,boundModule())||s.controller.toText()!==receipt.canister_id||creationPlanDigest(s.plan)!==receipt.plan_digest||!same(s.plan_digest,hexBytes(receipt.plan_digest))||!same(s.staking_subaccount,stakingSubaccount(ownCanister(),plan.nonce)))throw Error("Replicated bootstrap plan/neuron binding mismatch.");
    if(receipt.neuron_id&&s.neuron_id[0]?.toString()!==receipt.neuron_id)throw Error("Bootstrap neuron binding changed.");
    if(s.neuron_id.length)receipt.neuron_id=s.neuron_id[0].toString();observed.state=s;observed.awaitingPublicVisibility=!!s.neuron_id.length&&!s.public_visibility_confirmed;return s;
  }
  async function state(){if(recoveryOnly)observed.recoveryBound=false;else await verifyCreationProvenance();await verifyC({installed:true});const s=bindState(unwrap(await actorFor("CallBootstrap").bootstrap.status(plan.revision)));if(recoveryOnly){await target();observed.recoveryBound=true;}return s;}

  async function target(){if(!receipt.neuron_id)throw Error("The claimed neuron is not yet bound.");const t=BigInt(receipt.neuron_id),response=await(await getNnsActor()).list_neurons(listRequest(t));
    const n=response.full_neurons?.[0];if(response.full_neurons?.length!==1||response.total_pages_available?.[0]!==1n||n.id?.[0]?.id!==t||n.controller?.[0]?.toText()!==receipt.canister_id||!same(n.account,stakingSubaccount(ownCanister(),plan.nonce)))throw Error("Fresh Governance target/account/controller binding is unavailable or changed.");return n;}
  async function controllerHistory(){
    const h=unwrap(await(await getService()).controller_observation(BigInt(receipt.neuron_id))),now=nanos()/1_000_000_000n;
    if(h.neuron_id!==BigInt(receipt.neuron_id)||h.controller.toText()!==receipt.canister_id||typeof h.total_num_changes!=="bigint"||h.checked_at_timestamp_seconds<now-300n||h.checked_at_timestamp_seconds>now+300n)throw Error("Replicated controller history is unavailable, stale or belongs to another creation.");
    observed.controllerHistory=h;return h;
  }
  async function makeIntent(kind,destination,args,type,send,details,id,financial){
    const operationId=id??bytesHex(crypto.getRandomValues(new Uint8Array(32))),argument=IDL.encode([type],[args]),createdAt=financialAttemptKinds.has(kind)?args.created_at_time[0]:nanos();
    const nonce=label=>hexBytes(sha256Hex(new TextEncoder().encode(`${label}/${operationId}`))),method=kind==="CreateCanister"?"create_canister":["Registration","Rehearsal"].includes(kind)?"manage_neuron":"icrc1_transfer";
    const prepareBinding=transport.prepareBinding??creationRequestBinding;
    const requestBinding=financial||["Registration","Rehearsal"].includes(kind)?await prepareBinding({owner:plan.owner,destination,methodName:method,argument,nonce:nonce("operation")}):null;
    const reservation=financial?dispatchReservation(plan,kind,argument,financial.fee,financial.generation,createdAt,requestBinding.request_id):null;
    const reservationBinding=reservation?await prepareBinding({owner:plan.owner,destination,methodName:"icrc2_approve",argument:hexBytes(reservation.argument),nonce:nonce("reservation"),ingressExpiry:BigInt(requestBinding.request.ingress_expiry)}):null;
    const pricing=["PayConversion","ConvertCycles","CreateCanister"].includes(kind)?observed.quote:undefined;
    const intent=addCreationIntent(receipt,{kind,destination,argument,createdAtTime:createdAt,reservation,requestBinding,reservationBinding,reviewedFee:financial&&kind!=="CreateCanister"?args.fee[0]:null,reviewedCyclesFee:pricing?.cyclesFee??null,conversionRate:pricing?.rate?.xdr_permyriad_per_icp??null,quoteTimestamp:pricing?.rate?.timestamp_seconds??null,priorDispatchFees:financial?.spentFees??null,id:operationId});
    if(["PayConversion","PayStake"].includes(kind)){intent.reviewed_amount_e8s=String(args.amount);intent.reviewed_fee_e8s=String(args.fee[0]);}
    if(kind==="ReturnIcp"){intent.reviewed_amount_e8s=String(args.amount.e8s);intent.reviewed_fee_e8s=String(args.fee.e8s);}
    if(kind==="DisburseStake"){intent.reviewed_amount_e8s=String(observed.disbursementReview.amount);intent.reviewed_fee_e8s=String(observed.disbursementReview.fee);}
    prepared={intent,args,type,send,details,...(reservation?{reservationArgs:validateDispatchReservation(reservation,intent,plan)}:{}),...(["PayConversion","ConvertCycles","CreateCanister"].includes(kind)?{reviewedQuote:{rate:observed.quote.rate?.xdr_permyriad_per_icp??null,cyclesFee:observed.quote.cyclesFee}}:{})};savedDigest=undefined;notify();return prepared;
  }
  async function financialGeneration(kind,ledger){
    const allowance=await ledger.icrc2_allowance({account:account(),spender:dispatchSpender(plan,kind)}),current=allowance.allowance;
    if(allowance.expires_at.length||current<0n||current>=16n)throw Error("Financial reservation is outside its bounded reviewed contract.");
    if(current===0n)return {generation:1n,spentFees:0n};
    const destination=kind==="CreateCanister"?CYCLES_LEDGER_CANISTER_ID:ICP_LEDGER_CANISTER_ID,agent=await HttpAgent.create({host:bindings.host,shouldFetchRootKey:bindings.local,verifyQuerySignatures:true,retryTimes:0});
    let spentFees=0n;
    for(let generation=1n;generation<=current;generation++){
      const original=receipt.intents.findLast(i=>i.kind===kind&&i.state==="Rejected"&&i.dispatch_reservation&&i.dispatch_reservation.block_id!==null&&validateDispatchReservation(i.dispatch_reservation,i,plan).amount===generation);
      if(!original?.request_binding||!original?.reservation_binding||!original?.reply_witness||!original.dispatch_reservation.reply_witness)throw Error("An existing on-chain dispatch reservation has no authoritative no-execution proof. Import and reconcile its original receipt; no fresh attempt is authorised.");
      for(const [w,arg,method] of [[original.dispatch_reservation.reply_witness,original.dispatch_reservation.argument,"icrc2_approve"],[original.reply_witness,original.argument,kind==="CreateCanister"?"create_canister":"icrc1_transfer"]]){
        if(w.request.arg!==arg||w.request_id!==(method==="icrc2_approve"?original.reservation_binding.request_id:original.request_binding.request_id))throw Error("Refusal evidence differs from its original financial attempt.");
        const v=await verifyCreationWitness(w,{agent,canisterId:destination,owner:plan.owner,methodName:method,includeSystemState:false});
        if(method==="icrc2_approve"?v.value.Ok===undefined:!financialRefusal(v.value,kind))throw Error("Financial evidence does not prove the first reserved dispatch was conclusively refused.");
      }
      spentFees+=validateDispatchReservation(original.dispatch_reservation,original,plan).fee[0];
    }
    return {generation:current+1n,spentFees};
  }
  async function dispatchFinancial(kind,ledger,args,method,check){
    const type=kind==="CreateCanister"?creationArgumentTypes.create:creationArgumentTypes.transfer,argument=bytesHex(IDL.encode([type],[args])),intent=receipt.intents.findLast(i=>i.kind===kind&&i.argument===argument&&i.state==="Unknown");
    if(!intent?.dispatch_reservation)throw Error("This financial attempt has no exact durable reservation.");
    const approval=validateDispatchReservation(intent.dispatch_reservation,intent,plan),reserved=await financialWithWitness(ledger,"icrc2_approve",approval,intent.reservation_binding);
    intent.dispatch_reservation.reply_witness=reserved.witness;
    if(reserved.value.Ok===undefined){const refused=reservationRefusal(reserved.value,kind,approval),code=Object.keys(reserved.value.Err??{})[0]??"malformed";const e=Error(`Dispatch reservation was not newly granted (${refused??code}). Duplicate, lost or competing reservations never authorise another financial request; retain the original identity.`);if(refused)e.knownRejected=true;throw e;}
    intent.dispatch_reservation.block_id=String(reserved.value.Ok);await persist(true);check();
    const proof=await financialWithWitness(ledger,method,args,intent.request_binding);
    intent.reply_witness=proof.witness;await persist(true);
    const refusal=financialRefusal(proof.value,kind);if(refusal){const e=Error(`Ledger conclusively refused the first reserved ${kind} request: ${refusal}. Review repaired conditions and a new bounded attempt.`);e.knownRejected=true;throw e;}
    return proof;
  }
  async function paymentIntent(...parameters){const generation=epoch,head=await actorFor("FundProvisioning").ledger.query_blocks({start:0n,length:0n});
    if(generation!==epoch)throw Error("Payment preparation was cancelled before dispatch.");identity();
    const pending=await makeIntent(...parameters);pending.intent.references.history_start=String(head.chain_length);pending.intent.references.history_cursor=String(head.chain_length);return pending;}
  function matchesPayment(b,args){const t=b.transaction,transfer=t.operation?.[0]?.Transfer;
    return !!transfer&&same(transfer.from,legacyAccount(plan.owner,args.from_subaccount[0]))&&same(transfer.to,legacyAccount(args.to.owner,args.to.subaccount[0]))
      &&transfer.amount.e8s===args.amount&&transfer.fee.e8s===args.fee[0]&&t.created_at_time.timestamp_nanos===args.created_at_time[0]&&same(t.icrc1_memo[0]??new Uint8Array(),args.memo[0]);}
  async function verifyPayment(blockIndex,args){const b=await readLedgerBlock(blockIndex);if(!matchesPayment(b,args))throw Error("Original ledger block does not match the exact recovery intent.");return b;}
  function matchesReturn(b,args){const t=b.transaction,op=t.operation?.[0]?.Transfer;return !!op&&same(op.from,legacyAccount(plan.owner,args.from_subaccount[0]))&&same(op.to,plan.return_account)&&op.amount.e8s===args.amount.e8s&&op.fee.e8s===args.fee.e8s&&t.memo===args.memo&&t.created_at_time.timestamp_nanos===args.created_at_time[0].timestamp_nanos;}
  function originalPayment(intent){const returning=intent.kind==="ReturnIcp",args=IDL.decode([returning?creationArgumentTypes.legacyTransfer:creationArgumentTypes.transfer],hexBytes(intent.argument))[0];return {args,matches:b=>returning?matchesReturn(b,args):matchesPayment(b,args)};}
  async function verifyCmcRefund(block,original){const returned=await readLedgerBlock(block),op=returned.transaction.operation?.[0]?.Transfer,sub=fundingSubaccount(plan.owner,plan.creation_id);
    if(!op||!same(op.from,legacyAccount(cmcId,principalSubaccount(plan.owner)))||!same(op.to,legacyAccount(plan.owner,sub))||op.amount.e8s<=0n||op.amount.e8s>=original.amount||op.fee.e8s===0n)throw Error("CMC refund block/account/amount could not be independently established.");}
  async function verifyCreationProvenanceFor(receipt,plan){
    if(!receipt.creation_witness)throw Error("Certified creation provenance is missing. Another user-owned canister cannot be substituted.");
    const config={host:bindings.host,shouldFetchRootKey:bindings.local,verifyQuerySignatures:true,retryTimes:0};const agent=await HttpAgent.create(config);
    const created=await verifyCreationWitness(receipt.creation_witness,{agent,canisterId:CYCLES_LEDGER_CANISTER_ID,owner:plan.owner,methodName:"create_canister",includeSystemState:false});
    const c=created.value.Ok?.canister_id??created.value.Err?.Duplicate?.canister_id?.[0];
    const intent=receipt.intents.find(i=>i.kind==="CreateCanister"&&i.argument===receipt.creation_witness.request.arg);
    const create=created.args[0];if(!intent||c?.toText()!==receipt.canister_id||create.amount!==plan.provision_cycles||create.created_at_time[0]!==((intent.attempt_version??1)===1?plan.nonce:BigInt(intent.created_at_time))||create.creation_args?.[0]?.settings?.[0]?.controllers?.[0]?.map(p=>p.toText()).join(",")!==plan.owner.toText()
      ||!same(create.from_subaccount?.[0]??new Uint8Array(),fundingSubaccount(plan.owner,plan.creation_id)))throw Error("Creation witness does not prove the reviewed provisioning route.");
    return agent;
  }
  const verifyCreationProvenance=()=>verifyCreationProvenanceFor(receipt,plan);
  async function verifyHistoricalProvenance(){
    const agent=await verifyCreationProvenance();if(!receipt.sealed_witness)throw Error("Historical sealed provenance is missing. Automatic finalisation is blocked.");
    const sealed=await verifyCreationWitness(receipt.sealed_witness,{agent,canisterId:ownCanister(),owner:plan.owner,methodName:"status",includeSystemState:true});
    const s=unwrap(sealed.value);if(variant(s.phase)!=="Sealed"||s.pending.length||s.external_proposal?.[0]?.proposal_id.length===0||creationPlanDigest(s.plan)!==receipt.plan_digest||s.controller.toText()!==receipt.canister_id||s.neuron_id[0]?.toString()!==receipt.neuron_id
      ||!sealed.system.moduleHash||!same(sealed.system.moduleHash,boundModule())||!sole(sealed.system,plan.owner)||s.sealed_controller_changes?.length!==1)throw Error("Historical sealed state/module/controller proof mismatch.");
    return s;
  }
  function verifyTargetFollowing(n){
    const map=new Map(n.followees);for(const f of plan.following){if(map.get(f.topic)?.followees.map(id=>id.id).join(",")!==f.followees.join(","))throw Error("Following changed after review.");}
    if(n.followees.some(([topic,row])=>row.followees.length&&!plan.following.some(f=>f.topic===topic)))throw Error("Unexpected target following.");
  }
  async function readiness({codeRemoved=false,quiescent=false,intentId}={}){
    fullWorkflow();if(variant(plan.profile)!=="ProductionCandidate")throw Error("Recoverable test neurons cannot finalise.");guard(intentId);await preflight();
    const s=codeRemoved||quiescent?await verifyHistoricalProvenance():await state();if(s.pending.length||s.external_proposal?.[0]?.proposal_id.length===0)throw Error("An outgoing bootstrap or external proposal operation remains unresolved.");
    await verifyC({empty:codeRemoved,installed:!codeRemoved});const management=actorFor("ManageBootstrap").management;verifySealedControllerChanges(s,await controllerHistory(),{codeRemoved});const n=await target();
    observed.controllerIcpBalance=await readControllerIcp(ownCanister());if(!acknowledgedDefaultIcp(receipt))throw Error("Explicitly acknowledge abandonment of C's unused default ICP balance and any later deposits before teardown. No stake or workflow funds are covered by this acknowledgement.");
    if(n.hot_keys.length||n.not_for_profit||n.visibility?.[0]!==2)throw Error("Target authority/visibility changed.");
    verifyTargetFollowing(n);
    const metadata=unwrap(await(await getNnsActor()).get_neuron_info(BigInt(receipt.neuron_id))).known_neuron_data?.[0];
    verifyCreationRegistrationMetadata(plan,metadata);
    if(!s.rehearsal_proposal[0])throw Error("An executed management rehearsal has not been established.");
    await verifyRehearsal(s.rehearsal_proposal[0],s.rehearsal_started_at[0],s);
    const report=await checkLive(await getService(),receipt.neuron_id),allowed=new Set(codeRemoved?["DENDRITE-CONTROL-003"]:["DENDRITE-CONTROL-002","DENDRITE-CONTROL-003"]);
    const unresolved=report.rules.filter(rule=>variant(rule.status)!=="Pass");
    if(unresolved.some(rule=>!allowed.has(rule.rule_id)||variant(rule.status)!=="Fail")||unresolved.length!==allowed.size)throw Error("The real evaluator has failures beyond the exact bootstrap conditions.");
    const status=await management.canister_status({canister_id:ownCanister()});verifySealedControllerChanges(s,await controllerHistory(),{codeRemoved});if(status.cycles<plan.cycle_reserve)throw Error("Insufficient cycle reserve for teardown.");
    observed.report=report;return {s,n,report};
  }
  async function verifyRehearsal(proposalId,startedAt,s=observed.state){
    const r=s?.external_proposal?.[0],intent=r&&receipt.intents.find(i=>i.id===bytesHex(r.intent_id)&&i.kind==="Rehearsal"&&i.argument_digest===bytesHex(r.request_digest));
    if(!r?.dispatched||r.revision!==plan.revision||r.proposal_id[0]!==proposalId||!intent)throw Error("Rehearsal lacks this creation's exact replicated proposal reservation.");
    const p=(await(await getNnsActor()).get_proposal_info(proposalId))[0];
    const request=IDL.decode([creationArgumentTypes.nns],hexBytes(intent.argument))[0],actual=buildDirectManagerOperation(r.proposer,{MakeProposal:creationProposalBeforeTitleRewrite(p?.proposal?.[0],request.command?.[0]?.MakeProposal,"Rehearsal",receipt.neuron_id)});
    if(request.neuron_id_or_subaccount[0]?.NeuronId?.id!==r.proposer||p?.proposer?.[0]?.id!==r.proposer||sha256Hex(IDL.encode([creationArgumentTypes.nns],[actual]))!==intent.argument_digest)throw Error("Executed proposal differs from the original exact rehearsal request.");
    return verifyExecutedCreationRehearsal(p,{proposalId,neuronId:BigInt(receipt.neuron_id),startedAt,managers:plan.managers});
  }
  return {
    teamVote:{
      get imported(){return teamVote.imported;},get prepared(){return teamVote.prepared;},
      async import(json){return run(async check=>{teamVote.import(json);check();});},
      async prepare(manager){return run(async check=>{const result=await teamVote.prepare(manager);check();return result;});},
      async submit(options){return run(async check=>{const result=await teamVote.submit(options);check();return result;});},
    },
    get plan(){return plan;},get receipt(){return receipt;},get observed(){return observed;},get prepared(){return prepared;},get busy(){return busy;},get manifest(){return manifest;},get recoveryOnly(){return recoveryOnly;},get journalError(){return journalError;},get canUpgradeBootstrap(){return !!plan&&bytesHex(plan.bootstrap_sha256)!==currentManifest.sha256&&!receipt.bootstrap_upgrade;},
    get canEditDraft(){return canEditDraft();},
    async discoverManagers(){
      const session=identity(),owner=session.principal.toText(),actor=await getNnsActor(),eligible=new Map();
      let complete=false;
      for(let page=0n;page<5n;page++){
        const response=await actor.list_neurons({...listRequest(0n),neuron_ids:[],include_neurons_readable_by_caller:true,page_number:[page],page_size:[100n]});
        if(!Array.isArray(response.full_neurons)||response.full_neurons.length>100)throw Error("Manager discovery is unavailable. Enter an existing manager ID.");
        for(const n of response.full_neurons){
          const id=n.id?.[0]?.id;
          if(typeof id!=="bigint"||id===0n||n.visibility?.[0]!==2||!(n.controller?.[0]?.toText()===owner||n.hot_keys?.some(p=>p.toText()===owner)))continue;
          eligible.set(String(id),n.controller?.[0]?.toText()===owner?"Signed-in account is the controller.":"Signed-in account is a hotkey.");
        }
        session.validate();
        if(typeof response.total_pages_available?.[0]==="bigint"&&response.total_pages_available[0]<=page+1n){complete=true;break;}
      }
      // The public list_neurons response deliberately omits known-neuron
      // metadata. Join the signed-in caller's authority with the catalogue.
      const names=eligible.size?await knownManagerNames(actor):new Map();
      session.validate();
      return {managers:[...eligible].filter(([id])=>names.has(id)).map(([id,role])=>({id,name:names.get(id),role})),complete};
    },
    async managerEvidence(ids){
      const session=identity(),actor=await getNnsActor(),requested=ids.map(BigInt);
      const evidence=validateListNeuronsBatch(requested,await actor.list_neurons(listNeuronsRequest(requested)));
      session.validate();
      if(identity().principal.toText()!==session.principal.toText())throw Error("The account changed while checking manager evidence.");
      const owner=session.principal.toText();
      return new Map([...evidence.neurons].filter(([,neuron])=>neuron.visibility===2).map(([id,neuron])=>[id,{
        followees:neuron.followees,
        authority:neuron.controller?.toText()===owner?"Signed-in account is the controller."
          :neuron.hotKeys?.some(key=>key.toText()===owner)?"Signed-in account is a hotkey."
          :"No controller or hotkey authority observed for this account.",
      }]));
    },
    async knownManagers(){
      const session=identity(),names=await knownManagerNames(await getNnsActor());
      session.validate();
      return [...names].map(([id,name])=>({id,name}));
    },
    async savedCreations(){
      const session=identity({bound:false}),owner=session.principal.toText(),rows=await journal?.list(owner)??[];
      session.validate();
      return rows.flatMap(row=>{try{
        const {plan:p,receipt:r}=importCreationReceipt(row.json,bindings);
        return p.owner.toText()===owner&&r.plan.creation_id===row.id?[{...row,plan:r.plan,canister:r.canister_id,neuron:r.neuron_id,draft:unboundDraft(r)}]:[];
      }catch{return [];}});
    },
    hasCapability(profile){try{return !!actorFor(profile);}catch{return false;}},
    async connect(profile){return run(async check=>{identity();const existing=capabilities.get(profile);if(existing)await existing.auth.signOut();
      const auth=authFactory(profile,profile==="FundProvisioning"?undefined:receipt?.canister_id);let published=false;try{const session=await auth.signIn();check();
        if(session.principal.toText()!==getSession().principal.toText())throw Error("Provisioning authenticated a different P. No controller or financial operation was made.");
        const actors=await actorsFactory(session);check();capabilities.set(profile,{auth,session,actors});published=true;
      }finally{if(!published)await auth.signOut();}});},
    async review(draftInput,{replaceDraft=false}={}){return run(async check=>{identity();
      if(replaceDraft&&!canEditDraft())throw Error("Only an unfunded draft with no bound operations can be edited here.");
      if(receipt&&!replaceDraft)throw Error("Preserve the existing creation before starting a separate plan.");
      const input=structuredClone(draftInput);
      if(replaceDraft)input.returnAccount=receipt.plan.return_account;
      validateCreationSetup(input);
      if(!manifest?.sha256)throw Error("Certified bootstrap artifact manifest is unavailable.");
      const economics=await(await getNnsActor()).get_network_economics_parameters();
      const capped=input.stakeIcp===undefined,q=capped?await quote({publicOnly:true}):undefined;
      const allocation=capped?2_000_000_000_000n:input.provisionCycles;
      const cost=q?conversionCost(allocation,q):undefined;
      const terms=q?{stakeE8s:economics.neuron_minimum_stake_e8s,provisionCycles:allocation,provisionE8s:cost.current+(cost.current+19n)/20n}:input;
      check();const next=createCreationPlan({...input,...terms,ledgerFeeE8s:q?.fee??economics.transaction_fee_e8s},getSession().principal,bindings,manifest);if(!recoverableHeadless(next)){const capability=await(await getService()).controller_observation(0n);if(typeof capability?.Err?.InvalidNeuronId!=="string")throw Error("The paired stateless verifier lacks the required controller-history API. Creation is blocked before funding.");}
      const evidence=await preflight(next);check();
      if(replaceDraft){
        // Keep the original receipt and account recoverable, including any later deposit.
        const balance=await (await publicReader()).fundingBalance(account());check();
        if(balance!==0n){
          observed.fundingBalance=balance;
          throw Error("The original setup account has funds. Reopen that creation to manage them.");
        }
        await persist(true);check();
      }
      plan=next;receipt=newCreationReceipt(plan,{capped});journalRevision=undefined;observed={preflight:evidence,quote:q,governanceCosts:economics};prepared=undefined;
      savedDigest=undefined;backupController=undefined;backupDispatch=false;
      checkpointCreation(receipt,"Plan",{digest:receipt.plan_digest});});},
    async reviewUpdatedCosts(){return run(async check=>{
      identity();
      if(receipt?.version!==3||receipt.canister_id||receipt.intents.length)throw Error("The original spending terms are already bound to an operation. Keep this creation and use its recovery controls.");
      const q=await quote({publicOnly:true}),cost=conversionCost(plan.provision_cycles,q);
      const economics=await(await getNnsActor()).get_network_economics_parameters();
      const next=parseCreationPlan({...planJson(plan),stake_e8s:String(economics.neuron_minimum_stake_e8s),
        icp_fee_e8s:String(q.fee),funding_budget_e8s:String(cost.current+(cost.current+19n)/20n)},bindings);
      const evidence=await preflight(next);check();
      const previous=receipt.plan_digest,checkpoints=receipt.checkpoints;
      plan=next;receipt=newCreationReceipt(plan,{capped:true});receipt.checkpoints=checkpoints;
      checkpointCreation(receipt,"Plan",{previous,digest:receipt.plan_digest});
      observed={...observed,preflight:evidence,quote:q,minimumChanged:false,governanceCosts:economics};
    });},
    async import(json,{recoveryOnly:limited=false,confirmed:approved=false,stored}={}){return run(async check=>{identity({bound:false});if(receipt&&receipt.plan.creation_id!==stored?.id&&receipt.intents.some(i=>["Prepared","Unknown"].includes(i.state)))throw Error("Retain and reconcile the current unresolved creation before importing another.");
      const imported=importCreationReceipt(json,bindings);const originalArtifact=creationArtifact(bytesHex(imported.plan.bootstrap_sha256),currentManifest),upgrade=imported.receipt.bootstrap_upgrade;
      if(upgrade){creationArtifact(upgrade.to_sha256,currentManifest);if(upgrade.from_sha256!==originalArtifact.sha256)throw Error("Migration does not bind the original reviewed artifact.");}
      const selectedArtifact=upgrade?.state==="Confirmed"?creationArtifact(upgrade.to_sha256,currentManifest):originalArtifact;if(imported.plan.owner.toText()!==getSession().principal.toText())throw Error("Wrong II identity: authenticate as the receipt's creator P.");
      const existing=await journal?.list(imported.receipt.plan.owner).then(rows=>rows.find(row=>row.id===imported.receipt.plan.creation_id),()=>undefined);
      if(stored&&(!existing||existing.revision!==stored.revision||existing.json!==json))throw Error("This creation changed in another tab. Reload your saved creations.");
      if(!stored&&existing&&existing.json!==json)throw Error("This creation already has a local journal. Open it from My creations.");
      if(limited){if(!approved||!imported.receipt.canister_id||!imported.receipt.neuron_id||imported.receipt.proposed_plan)throw Error("Explicitly approve recovery-only resume of an existing claimed neuron and its installed controller, with no pending plan revision.");const system=await readSystem(Principal.fromText(imported.receipt.canister_id));if(!sole(system,imported.plan.owner)||!system.moduleHash||!same(system.moduleHash,hexBytes(upgrade?.state==="Confirmed"?upgrade.to_sha256:bytesHex(imported.plan.bootstrap_sha256))))throw Error("Recovery-only resume requires fresh certified approved code and exactly [P]; absent or unknown code cannot use this path.");}
      else if(imported.receipt.canister_id)await verifyCreationProvenanceFor(imported.receipt,imported.plan);
      check();await discardCapabilities();check();manifest=selectedArtifact;plan=imported.plan;receipt=imported.receipt;journalRevision=existing?.revision;recoveryOnly=limited;observed={recoveryOnly:limited};prepared=undefined;savedDigest=undefined;backupController=undefined;},{bound:false});},
    export(){if(!receipt)throw Error("No creation receipt yet.");const json=exportCreationReceipt(receipt);savedDigest=receiptContentDigest(receipt);backupController=receipt.canister_id;return json;},
    async newPlan({confirmed:approved=false}={}){return run(async check=>{identity();settled();if(!approved||!receipt||savedDigest!==receiptContentDigest(receipt))throw Error("Save this creation's current recovery receipt and explicitly confirm preserving its canister, funds and authority before starting another plan.");
      for(const capability of capabilities.values())await capability.auth.signOut();check();capabilities.clear();plan=undefined;receipt=undefined;prepared=undefined;savedDigest=undefined;backupController=undefined;recoveryOnly=false;journalRevision=undefined;manifest=currentManifest;observed={};});},
    async reviewRevision(input){return run(async check=>{guard();await state();const next=createCreationRevision(plan,input,bindings,manifest);if(receipt.neuron_id&&next.managers.includes(BigInt(receipt.neuron_id)))throw Error("The target cannot manage itself.");await preflight(next);check();receipt.proposed_plan=planJson(next);savedDigest=undefined;});},
    async commitRevision({confirmed:approved=false}={}){return run(async check=>{fullWorkflow();identity();settled();if(!approved||!receipt.proposed_plan||savedDigest!==receiptContentDigest(receipt))throw Error("Save and explicitly approve the exact proposed plan revision first.");const next=parseCreationPlan(receipt.proposed_plan,bindings);await state();await preflight(next);check();
      const s=unwrap(await actorFor("CallBootstrap").bootstrap.replace_plan(plan.revision,next));if(creationPlanDigest(s.plan)!==creationPlanDigest(next)||s.controller.toText()!==receipt.canister_id||s.neuron_id[0]?.toString()!==(receipt.neuron_id??undefined))throw Error("Replacement readback does not match the exact reviewed creation.");check();applyCreationRevision(receipt,next);plan=next;observed.state=s;prepared=undefined;savedDigest=undefined;checkpointCreation(receipt,"Plan",{revision:String(plan.revision),digest:receipt.plan_digest});});},
    async reconcileRevision(){return run(async check=>{fullWorkflow();identity();settled();if(!receipt.proposed_plan)throw Error("No reviewed revision awaits readback.");await verifyCreationProvenance();await verifyC({installed:true});const next=parseCreationPlan(receipt.proposed_plan,bindings),s=unwrap(await actorFor("CallBootstrap").bootstrap.status(next.revision));
      if(creationPlanDigest(s.plan)!==creationPlanDigest(next)||s.controller.toText()!==receipt.canister_id||s.neuron_id[0]?.toString()!==(receipt.neuron_id??undefined))throw Error("The proposed revision is not independently established; retain both reviewed plans.");check();applyCreationRevision(receipt,next);plan=next;observed.state=s;savedDigest=undefined;checkpointCreation(receipt,"Plan",{revision:String(plan.revision),reconciled:true});});},
    async cancelRevision(){return run(async check=>{fullWorkflow();identity();settled();if(!receipt.proposed_plan)throw Error("No plan revision is pending.");await state();check();receipt.proposed_plan=null;savedDigest=undefined;});},
    async refresh(){return run(async check=>{identity();if(!plan)return;
      if(receipt.version===3&&!observed.preflight&&!observed.managerNames){
        try{
          const names=await knownManagerNames(await getNnsActor());
          observed.managerNames=plan.managers.map(id=>names.get(String(id))??String(id));
        }catch{observed.managerNames=plan.managers.map(String);}
      }
      if(receipt.version===3&&!capabilities.has("FundProvisioning")){
        const a=await publicReader();observed.fundingBalance=await a.fundingBalance(account());
        if(!receipt.canister_id&&!confirmed("PayConversion"))observed.quote=await quote({publicOnly:true});
      }
      if(receipt.version===3&&!receipt.canister_id&&!receipt.intents.length){
        const economics=await(await getNnsActor()).get_network_economics_parameters();
        observed.minimumChanged=economics.neuron_minimum_stake_e8s!==plan.stake_e8s;
        observed.governanceCosts=economics;
      }
      if(capabilities.has("FundProvisioning")){const a=actorFor("FundProvisioning");observed.fundingBalance=await a.ledger.icrc1_balance_of(account());observed.cyclesBalance=await a.cycles.icrc1_balance_of(account());
        if(receipt.version===3&&receipt.canister_id)observed.fee=await a.ledger.icrc1_fee();
        if(!receipt.canister_id){try{observed.quote=await quote();observed.quoteError=undefined;}catch(error){observed.quote=undefined;observed.quoteError=String(error?.message??error).slice(0,300);}}}
      if(receipt.canister_id){if(!recoveryOnly)await verifyCreationProvenance();observed.system=await readSystem(ownCanister());if(recoveryOnly){observed.recoveryBound=false;await verifyC({installed:true});}if(capabilities.has("ManageBootstrap")&&sole(observed.system,plan.owner)){const status=await actorFor("ManageBootstrap").management.canister_status({canister_id:ownCanister()});observed.management=status;observed.stopped=variant(status.status)==="stopped";observed.running=variant(status.status)==="running";}
        if(observed.system.moduleHash&&same(observed.system.moduleHash,boundModule())&&capabilities.has("CallBootstrap")&&observed.running){await state();if(!recoveryOnly)observed.stakeBalance=await readStakeBalance(ownCanister(),plan.nonce);}
        if(receipt.neuron_id&&(observed.state?.public_visibility_confirmed||(!observed.system.moduleHash&&receipt.sealed_witness))&&variant(observed.state?.phase)!=="Recovered"){
          observed.target=await target();
          if(!recoveryOnly){
            try{observed.report=await checkLive(await getService(),receipt.neuron_id);observed.verifierError=undefined;}
            catch(error){
              if(!recoverableHeadless(plan))throw error;
              observed.report=undefined;
              observed.verifierError=String(error?.message??error).slice(0,300);
            }
          }
        }
      }
      check();});},
    async prepareProvisioning(){return run(async check=>{guard();if(receipt.canister_id)throw Error("Controller already exists; reconcile/install that exact canister.");if(receipt.intents.some(i=>i.kind==="ConvertCycles"&&i.references.refund_block))throw Error("CMC refunded this original conversion. Reconcile/return its remaining ICP; do not fund or create a replacement under an ambiguous identity.");const payment=confirmed("PayConversion"),originalNotification=receipt.version===3&&recoverableHeadless(plan)&&payment&&!confirmed("ConvertCycles");
      const currentPreflight=originalNotification?undefined:await preflight();
      const q=originalNotification?{
        cyclesFee:BigInt(payment.reviewed_cycles_fee),
        rate:{xdr_permyriad_per_icp:BigInt(payment.reviewed_conversion_rate),timestamp_seconds:BigInt(payment.reviewed_quote_timestamp)},
      }:await quote();
      observed.quote=q;observed.quoteError=undefined;check();const a=actorFor("FundProvisioning"),sub=fundingSubaccount(plan.owner,plan.creation_id);
      if(!payment){
        if(recoverableHeadless(plan)&&(q.fee!==plan.icp_fee_e8s||q.fee!==currentPreflight.economics.transaction_fee_e8s)){
          throw Error("Ledger or Governance fee changed from the reviewed funding terms; no new conversion payment is authorised.");
        }
        const {generation,spentFees}=await financialGeneration("PayConversion",a.ledger);observed.conversionFeesSpent=spentFees;const cost=conversionCost(plan.provision_cycles,q,spentFees),capped=receipt.version===3,amount=capped?cost.amount:plan.funding_budget_e8s-spentFees-2n*q.fee;
        if(cost.cumulative>plan.funding_budget_e8s)throw Error("The current quote exceeds your approved provisioning ceiling.");
        const balance=await a.ledger.icrc1_balance_of(account());
        if(balance<amount+2n*q.fee+(capped?plan.stake_e8s+2n*q.fee:0n))throw Error("Waiting for the full setup deposit at the current quote.");check();
        const args={from_subaccount:[sub],to:{owner:cmcId,subaccount:[principalSubaccount(plan.owner)]},fee:[q.fee],amount,memo:[Uint8Array.from([77,73,78,84,0,0,0,0])],created_at_time:[nanos()]};
        return paymentIntent("PayConversion",ICP_LEDGER_CANISTER_ID,args,creationArgumentTypes.transfer,async(check)=>{const result=(await dispatchFinancial("PayConversion",a.ledger,args,"icrc1_transfer",check)).value;const block=result.Ok??result.Err?.Duplicate?.duplicate_of;if(block===undefined)throw Error(JSON.stringify(result,(_,v)=>typeof v==="bigint"?String(v):v));await verifyPayment(block,args);return {block_id:String(block)};},`ICP source P/${bytesHex(sub)} → CMC/${bytesHex(principalSubaccount(plan.owner))}; amount ${amount} e8s; fee ${q.fee} e8s; reservation fee ${q.fee} e8s, prior attempt fees ${spentFees} e8s, generation ${generation}; maximum cumulative total ${plan.funding_budget_e8s} e8s.`,undefined,{fee:q.fee,generation,spentFees});}
      if(!confirmed("ConvertCycles")){const original=IDL.decode([creationArgumentTypes.transfer],hexBytes(payment.argument))[0];await verifyPayment(BigInt(payment.references.block_id),original);check();
        const args={block_index:BigInt(payment.references.block_id),to_subaccount:[sub],deposit_memo:[plan.creation_id]};return makeIntent("ConvertCycles",CMC_CANISTER_ID,args,creationArgumentTypes.mint,async()=>{const r=await a.cmc.notify_mint_cycles(args);if(r.Err?.Refunded){const block=r.Err.Refunded.block_index[0];if(block===undefined)throw Error("CMC reports a refund without a recoverable block; keep the original notification unresolved.");
          await verifyCmcRefund(block,original);
          const error=Error("CMC refunded the original payment less its protocol charges. Conversion did not succeed; converted/spent costs are not an ICP refund.");error.knownRejected=true;error.references={refund_block:String(block)};throw error;}const minted=unwrap(r);observed.minted=minted;return {block_id:String(minted.block_index)};},`Convert original ICP block ${args.block_index}; credit only P/${bytesHex(sub)} on the Cycles Ledger. Spent/converted cycles are not an ICP refund.`);}
      const balance=await a.cycles.icrc1_balance_of(account());if(balance<plan.provision_cycles+2n*q.cyclesFee)throw Error("Cycles account is underfunded; reconcile conversion rather than replacing its payment.");check();
      const {generation,spentFees}=await financialGeneration("CreateCanister",a.cycles);check();const args={from_subaccount:[sub],created_at_time:[nanos()],amount:plan.provision_cycles,creation_args:[{settings:[{controllers:[[plan.owner]],compute_allocation:[0n],memory_allocation:[0n],freezing_threshold:[2_592_000n]}],subnet_selection:[{Filter:{subnet_type:[]}}]}]};
      return makeIntent("CreateCanister",CYCLES_LEDGER_CANISTER_ID,args,creationArgumentTypes.create,async(check)=>{const proof=await dispatchFinancial("CreateCanister",a.cycles,args,"create_canister",check),r=proof.value,c=r.Ok?.canister_id??r.Err?.Duplicate?.canister_id?.[0];
        if(r.Err?.FailedToCreate){const current=receipt.intents.find(i=>i.kind==="CreateCanister"&&i.state==="Unknown"),failure=r.Err.FailedToCreate;if(failure.fee_block?.length)current.references.fee_block=String(failure.fee_block[0]);if(failure.refund_block?.length)current.references.refund_block=String(failure.refund_block[0]);}
        if(!c)throw Error("Creation has no recoverable canister ID. Retain the original identity, fee/refund references and unresolved outcome; do not create again.");
        receipt.canister_id=c.toText();receipt.creation_witness=proof.witness;await persist(true);check();await verifyC({empty:true});checkpointCreation(receipt,"ControllerCreated",{canister:c.toText(),witness:proof.witness.request_id});return {canister_id:c.toText(),block_id:String(r.Ok?.block_id??r.Err.Duplicate.duplicate_of)};},`Burn ${plan.provision_cycles} cycles plus current ledger fee ${q.cyclesFee}; create C with controllers exactly [${plan.owner}], zero compute/memory allocation and a 2,592,000 second freezing threshold. Additional atomic reservation fee ${q.cyclesFee}; reservation generation ${generation}; prior reservation fees ${spentFees} cycles.`,undefined,{fee:q.cyclesFee,generation,spentFees});
    });},
    async dispatch({saved=false,confirmed:approved=false,setup=false}={}){return run(async check=>{identity();const request=prepared;
      const guided=setup&&receipt?.version===3&&["PayConversion","ConvertCycles","CreateCanister","PayStake"].includes(request?.intent.kind);
      const exported=saved&&savedDigest===receiptContentDigest(receipt);
      if(!request||request.intent.state!=="Prepared"||!approved||!guided&&!exported)throw Error("Save this exact recovery intent and explicitly confirm its request before signing.");
      guard(request.intent.id,{returnIcp:request.intent.kind==="ReturnIcp",recovery:["ReturnIcp","DisburseStake"].includes(request.intent.kind)});if(recoveryOnly)await state();
      validateCreationReceipt(JSON.parse(exportCreationReceipt(receipt)),bindings);
      if(!["ReturnIcp","DisburseStake"].includes(request.intent.kind)&&!(receipt.version===3&&request.intent.kind==="ConvertCycles"&&recoverableHeadless(plan)))await preflight();check();if(request.intent.kind==="DisburseStake"){await state();await target();}if(request.intent.kind==="Uninstall")await readiness({quiescent:true,intentId:request.intent.id});if(request.intent.kind==="ClearControllers")await readiness({codeRemoved:true,intentId:request.intent.id});
      if(["Registration","Rehearsal"].includes(request.intent.kind)){const actor=await getNnsActor(),economics=await actor.get_network_economics_parameters(),fee=request.intent.kind==="Registration"?economics.reject_cost_e8s:economics.neuron_management_fee_per_proposal_e8s;
        if(fee!==request.nnsReview.reviewedFeeE8s)throw Error("Proposal fee changed; no submission occurred. Cancel the unsent request and review again.");
        const m=(await actor.list_neurons(listRequest(request.nnsReview.proposerManagerNeuronId))).full_neurons?.[0];
        if(!m||!(m.controller?.[0]?.toText()===plan.owner.toText()||m.hot_keys?.some(p=>p.toText()===plan.owner.toText()))||m.cached_neuron_stake_e8s-m.neuron_fees_e8s<fee||(request.intent.kind==="Registration"&&!registrationEligible(m,economics)))throw Error("Proposer authority or available stake changed before submission.");await state();await target();}
      check();if(request.intent.kind==="PayConversion"||receipt.version!==3&&request.intent.kind==="ConvertCycles"){
        const current=await quote();
        if(guided&&request.intent.kind==="PayConversion"){
          const cost=conversionCost(plan.provision_cycles,current,BigInt(request.intent.reviewed_prior_dispatch_fees));
          if(cost.amount!==request.args.amount||cost.cumulative>plan.funding_budget_e8s||current.fee!==request.args.fee[0]){
            observed.quote=current;
            return requoteUnsent(request);
          }
        }else if(current.rate.xdr_permyriad_per_icp!==request.reviewedQuote.rate||current.cyclesFee!==request.reviewedQuote.cyclesFee)throw Error("Conversion rate or cycles fee changed after review. No dispatch occurred; cancel the unsent review and review the original route again.");
      }
      if(request.intent.kind==="CreateCanister"&&await actorFor("FundProvisioning").cycles.icrc1_fee()!==BigInt(request.intent.reviewed_cycles_fee)){
        if(guided){check();return requoteUnsent(request);}
        throw Error("Cycles creation fee changed after review. No dispatch occurred.");
      }
      check();if(["PayConversion","PayStake","ReturnIcp"].includes(request.intent.kind)){const fee=await actorFor("FundProvisioning").ledger.icrc1_fee();if(fee!==(request.intent.kind==="ReturnIcp"?request.args.fee.e8s:request.args.fee[0])){
        if(guided){check();return requoteUnsent(request);}
        throw Error("Ledger fee changed. No dispatch occurred; retain the intent until explicitly cancelled before dispatch.");
      }}
      if(guided&&request.intent.kind==="PayStake"){
        const ledger=actorFor("FundProvisioning").ledger,balance=await ledger.icrc1_balance_of(request.args.to);
        if(balance+request.args.amount!==plan.stake_e8s){
          check();observed.stakeBalance=balance;
          return requoteUnsent(request);
        }
      }
      check();if(bytesHex(IDL.encode([request.type],[request.args]))!==request.intent.argument)throw Error("Exact reviewed arguments changed before dispatch. No write was sent.");
      if(request.intent.request_binding&&BigInt(request.intent.request_binding.request.ingress_expiry)<=nanos())throw Error("The reviewed request expired before signing; cancel this proven-unsent review and prepare a fresh attempt.");
      backupDispatch=exported;
      try{
        await persist(true);check();
        request.intent.state="Unknown";
        try{await persist(true);}catch(error){request.intent.state="Prepared";throw error;}
        prepared=undefined;notify();check();
        try{const references=await request.send(check);settleCreationIntent(receipt,request.intent.id,"Confirmed",references);await persist(true);check();return references;}
        catch(error){if(error.knownRejected)settleCreationIntent(receipt,request.intent.id,"Rejected",error.references??{});throw Error(`${String(error?.message??error).slice(0,800)} Original intent ${request.intent.id} is retained for protocol reconciliation.`);}
      }finally{backupDispatch=false;}
    });},
    discardPrepared(){identity();if(!prepared||prepared.intent.state!=="Prepared")throw Error("Only a request proven unsent in this browser can be cancelled locally.");settleCreationIntent(receipt,prepared.intent.id,"Rejected");prepared=undefined;notify();},
    async install(){return run(async check=>{guard();if(receipt.neuron_id||receipt.sealed_witness||receipt.checkpoints.some(c=>["Installed","CodeRemoved","Finalised"].includes(c.kind)))throw Error("This creation has already been installed or funded. Resume from current on-chain evidence; never reinstall removed code.");await preflight();await verifyCreationProvenance();await verifyC({empty:true});
      const management=actorFor("ManageBootstrap").management,initial=await management.canister_status({canister_id:ownCanister()});if(initial.version!==0n||initial.module_hash.length)throw Error("The empty canister is not an untouched, never-installed creation (version 0). An old receipt cannot authorise installation after code removal.");check();const response=await fetchBootstrap(manifest.wasm_path);if(!response.ok)throw Error("Certified bootstrap asset is unavailable.");const wasm=new Uint8Array(await response.arrayBuffer());if(sha256Hex(wasm)!==bytesHex(boundModule())||wasm.length!==manifest.bytes)throw Error("Bootstrap asset checksum/size mismatch.");check();
      await persist(true,backupController===receipt.canister_id);check();await actorFor("ManageBootstrap").management.install_code({canister_id:ownCanister(),mode:{install:null},wasm_module:wasm,arg:encodeBootstrapPlan(plan),sender_canister_version:[]});check();const installedSystem=await verifyC({installed:true});check();observed.system=installedSystem;checkpointCreation(receipt,"Installed",{module:manifest.sha256});});},
    async prepareStakePayment(){return run(async check=>{guard();await verifyC({installed:true});const s=await state();if(variant(s.phase)!=="AwaitingStake"||s.neuron_id.length||confirmed("PayStake"))throw Error("An existing neuron or stake payment is already bound; no full replacement payment is permitted.");await preflight();const a=actorFor("FundProvisioning"),fee=await a.ledger.icrc1_fee(),sub=stakingSubaccount(ownCanister(),plan.nonce);
      const existing=await a.ledger.icrc1_balance_of({owner:governance,subaccount:[sub]});
      const capped=receipt.version===3,amount=plan.stake_e8s-(capped?existing:0n);
      if(amount<=0n||!capped&&existing!==0n)throw Error("Read the existing staking balance before sending another payment.");check();
      if(capped&&await a.ledger.icrc1_balance_of(account())<amount+2n*fee)throw Error("The setup account needs more ICP before the stake can be sent.");
      const {generation,spentFees}=await financialGeneration("PayStake",a.ledger);check();const args={from_subaccount:[fundingSubaccount(plan.owner,plan.creation_id)],to:{owner:governance,subaccount:[sub]},fee:[fee],amount,memo:[plan.creation_id],created_at_time:[nanos()]};
      if(capped&&spentFees+2n*fee>2n*plan.icp_fee_e8s)throw Error("Stake transfer fees exceed the reviewed total. Confirm updated costs before funding.");
      return paymentIntent("PayStake",ICP_LEDGER_CANISTER_ID,args,creationArgumentTypes.transfer,async(check)=>{const r=(await dispatchFinancial("PayStake",a.ledger,args,"icrc1_transfer",check)).value,block=r.Ok??r.Err?.Duplicate?.duplicate_of;if(block===undefined)throw Error("Stake transfer outcome is not confirmed.");await verifyPayment(block,args);return {block_id:String(block)};},`Transfer exactly ${amount} e8s stake plus ${fee} e8s ledger fee from P's workflow account to Governance/${bytesHex(sub)}. Additional atomic reservation fee ${fee}; generation ${generation}; prior reservation fees ${spentFees} e8s.`,undefined,{fee,generation,spentFees});});},
    async prepareReturnIcp(){return run(async check=>{guard(undefined,{returnIcp:true,recovery:true});if(recoveryOnly)await state();const ledger=actorFor("FundProvisioning").ledger,balance=await ledger.icrc1_balance_of(account()),fee=await ledger.icrc1_fee();if(balance<=fee)throw Error("No spendable workflow ICP remains above its actual ledger fee.");check();
      const args={from_subaccount:[fundingSubaccount(plan.owner,plan.creation_id)],to:plan.return_account,fee:{e8s:fee},amount:{e8s:balance-fee},memo:plan.nonce,created_at_time:[{timestamp_nanos:nanos()}]};
      return paymentIntent("ReturnIcp",ICP_LEDGER_CANISTER_ID,args,creationArgumentTypes.legacyTransfer,async()=>{const result=await ledger.transfer(args),block=result.Ok??result.Err?.TxDuplicate?.duplicate_of;if(block===undefined)throw Error("Workflow ICP return is unconfirmed; preserve the original identity.");
        if(!matchesReturn(await readLedgerBlock(block),args))throw Error("Return block does not match its exact source/destination/amount/fee/identity.");return {block_id:String(block)};},`Return only ${balance-fee} e8s unused ICP from P's workflow account to fixed ${bytesHex(plan.return_account)}; fee ${fee} e8s. This returns no converted/spent cycles or locked stake.`);});},
    async prepareStakeDisbursement(){return run(async check=>{guard(undefined,{recovery:true});if(!recoveryOnly)await verifyCreationProvenance();const s=await state(),n=await target(),economics=await(await getNnsActor()).get_network_economics_parameters();
      const dissolved=n.dissolve_state[0]?.DissolveDelaySeconds===0n||(typeof n.dissolve_state[0]?.WhenDissolvedTimestampSeconds==="bigint"&&n.dissolve_state[0].WhenDissolvedTimestampSeconds<=nanos()/1_000_000_000n);
      if(!dissolved||s.pending.length||variant(s.phase)!=="Recovering")throw Error("Stake is still locked or an original recovery effect remains unresolved.");const amount=n.cached_neuron_stake_e8s-n.neuron_fees_e8s-economics.transaction_fee_e8s;if(amount<=0n)throw Error("No returnable stake remains above actual Governance fees.");check();
      observed.disbursementReview={amount,fee:economics.transaction_fee_e8s};const args={revision:plan.revision,step:{Disburse:{expected_amount_e8s:amount,expected_fee_e8s:economics.transaction_fee_e8s}}};return makeIntent("DisburseStake",receipt.canister_id,args,creationArgumentTypes.bootstrapAdvance,async()=>{const result=unwrap(await actorFor("CallBootstrap").bootstrap.advance(args));
        const block=result.disbursement_block[0];if(variant(result.phase)!=="Recovered"||block===undefined)throw Error("Disbursement is unresolved; never resend it.");const b=await readLedgerBlock(block),op=b.transaction.operation[0]?.Transfer;
        if(!op||!same(op.from,legacyAccount(governance,stakingSubaccount(ownCanister(),plan.nonce)))||!same(op.to,plan.return_account)||op.amount.e8s!==amount||op.fee.e8s!==economics.transaction_fee_e8s)throw Error("Return amount/fee differs from the exact review; retain the original ledger block and investigate.");observed.state=result;checkpointCreation(receipt,"Recovery",{block:String(block),amount:String(amount)});return {block_id:String(block)};},`Disburse only dissolved neuron T=${receipt.neuron_id}, Governance staking account ${bytesHex(legacyAccount(governance,stakingSubaccount(ownCanister(),plan.nonce)))} to fixed ${bytesHex(plan.return_account)}. Reviewed return ${amount} e8s, Governance fee ${economics.transaction_fee_e8s} e8s. This returns no provisioning costs.`);});},
    async advance(step,{confirmed:approved=false}={}){return run(async check=>{guard(undefined,{recovery:variant(step)==="StartDissolving"});if(recoveryOnly)await state();if(variant(step)==="Disburse")throw Error("Prepare, export and confirm the exact disbursement recovery intent first.");if(["CommitLock","StartDissolving"].includes(variant(step))&&!approved)throw Error("This lock/recovery action needs separate explicit consent.");await verifyC({installed:true});if(!["StartDissolving","ReconcileDisbursement"].includes(variant(step))&&!(variant(step)==="Claim"&&receipt.version===3&&receipt.neuron_id))await preflight();check();
      const backedUp=backupController===receipt.canister_id;
      await persist(true,backedUp);check();
      const s=unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step}));bindState(s);await persist(true,backedUp);check();
      if(s.neuron_id.length&&s.public_visibility_confirmed)observed.target=await target();
      checkpointCreation(receipt,variant(step)==="Claim"?"Claimed":variant(step)==="Seal"?"Sealed":variant(step)==="Disburse"?"Recovery":"Configured",{sequence:String(s.sequence),phase:variant(s.phase)});return s;});},
    async prepareNnsProposal(kind,proposerId){return run(async check=>{guard();if(!["Registration","Rehearsal"].includes(kind))throw Error("Unsupported creation proposal.");await preflight();const s=await state(),t=await target(),actor=await getNnsActor(),manager=BigInt(proposerId);
      if(s.version<2)throw Error("Upgrade this reviewed V1 bootstrap before reserving a new proposal with its original ingress request identity.");
      if(s.external_proposal?.length)throw Error("Reconcile the original reserved proposal and begin a fresh reviewed phase before another proposal fee.");
      if(kind==="Registration"&&(variant(plan.profile)!=="ProductionCandidate"||!plan.metadata.length||variant(s.phase)!=="AwaitingRegistration"))throw Error("Registration requires a configured production candidate and reviewed metadata.");
      if(kind==="Rehearsal"&&(!plan.managers.includes(manager)||(variant(plan.profile)==="ProductionCandidate"&&variant(s.phase)!=="Rehearsing")))throw Error("Begin the registered candidate's rehearsal checkpoint and select an existing target manager.");
      if(kind==="Rehearsal")verifyTargetFollowing(t);
      const full=(await actor.list_neurons(listRequest(manager))).full_neurons?.[0],owner=plan.owner.toText();
      if(full?.id?.[0]?.id!==manager||!(full.controller?.[0]?.toText()===owner||full.hot_keys?.some(p=>p.toText()===owner)))throw Error("This II principal has no observed proposer controller/hotkey authority.");
      const economics=await actor.get_network_economics_parameters(),fee=kind==="Registration"?economics.reject_cost_e8s:economics.neuron_management_fee_per_proposal_e8s;
      const stake=full.cached_neuron_stake_e8s-full.neuron_fees_e8s;if(stake<fee||stake===0n)throw Error("Proposer cannot cover the current proposal fee.");
      if(kind==="Registration"&&!registrationEligible(full,economics))throw Error("Registration proposer lacks current public voting eligibility.");
      check();const operationId=bytesHex(crypto.getRandomValues(new Uint8Array(32))),marker=`Dendrite creation ${bytesHex(plan.creation_id)} operation ${operationId}`;
      let request;if(kind==="Rehearsal")request=buildManageNeuronProposal(manager,BigInt(receipt.neuron_id),{RefreshVotingPower:{}},marker);
      else {const metadata=plan.metadata[0];request=buildDirectManagerOperation(manager,{MakeProposal:{title:[`Register ${metadata.name}`],url:"",summary:`${marker}. T=${receipt.neuron_id}; controller C=${receipt.canister_id}; creator P=${owner} retains replaceable bootstrap code and sole recoverable canister control. Registration is not proof of immutability, Standard compliance, or independent human consent.\n${metadata.description}`,
        action:[{RegisterKnownNeuron:{id:[{id:BigInt(receipt.neuron_id)}],known_neuron_data:[creationRegistrationMetadata(plan)]}}]}});}
      const type=Actor.interfaceOf(actor)._fields.find(([name])=>name==="manage_neuron")[1].argTypes[0];
      const pending=await makeIntent(kind,NNS_GOVERNANCE_CANISTER_ID,request,type,async(check)=>{
        const bootstrap=actorFor("CallBootstrap").bootstrap,intent=receipt.intents.find(i=>i.id===operationId);
        const reserved=await bootstrap.advance({revision:plan.revision,step:{ReserveProposal:{request_id:[hexBytes(intent.request_binding.request_id)],kind:{[kind]:null},intent_id:hexBytes(operationId),request_digest:hexBytes(intent.argument_digest),proposer:manager,revision:plan.revision,created_at:0n,proposal_id:[],dispatched:false}}});
        if(reserved.Err){const e=Error(reserved.Err);e.knownRejected=true;throw e;}
        check();unwrap(await bootstrap.advance({revision:plan.revision,step:{MarkProposalDispatched:hexBytes(operationId)}}));check();
        const proof=await creationProposalWithWitness(actor,request,intent.request_binding),response=proof.value,command=response.command?.[0];intent.reply_witness=proof.witness;check();
        if(command?.Error){
          const code=command.Error.error_type;
          if(auditedProposalRefusal(code)&&provesHistoricalGovernanceRefusal(bytesHex(proof.system?.moduleHash??[]))){
            const w=proof.witness.request;
            const result=unwrap(await bootstrap.advance({revision:plan.revision,step:{ResolveProposalRefusal:{intent_id:hexBytes(operationId),argument:hexBytes(w.arg),ingress_expiry:BigInt(w.ingress_expiry),nonce:w.nonce===null?[]:[hexBytes(w.nonce)],certificate:hexBytes(proof.witness.certificate)}}}));
            check();if(!originalRefusalAudit(result,intent,code))throw Error("Replicated refusal audit is unavailable; retain original reservation.");
            observed.state=result;const e=Error(command.Error.error_message);e.knownRejected=true;throw e;
          }
          throw Error("Governance returned an unaudited or ambiguous refusal; retain the original proposal reservation.");
        }
        const id=command?.MakeProposal?.proposal_id?.[0]?.id;if(!id)throw Error("Proposal reply omitted its ID; retain this original request and inspect Governance history.");
        intent.references.proposal_id=String(id);check();unwrap(await bootstrap.advance({revision:plan.revision,step:{ResolveProposal:id}}));check();receipt.bootstrap_witness=(await bootstrapStatusWithWitness(bootstrap,plan.revision)).witness;check();return {proposal_id:String(id)};
      },`${kind} proposal by existing neuron ${manager}; current fee ${fee} e8s. Global registration requires actual NNS adoption/execution; manager rehearsal requires the current target electorate's quorum.`,operationId);
      pending.intent.reviewed_fee_e8s=String(fee);pending.nnsReview={kind:kind==="Rehearsal"?"SubmitManageNeuronProposal":"DirectCreationRegistration",principal:owner,operation:kind==="Rehearsal"?"Refresh target voting power":"Submit global RegisterKnownNeuron proposal",managedNeuronId:BigInt(receipt.neuron_id),dendriteContextNeuronId:BigInt(receipt.neuron_id),mutationNeuronId:manager,proposerManagerNeuronId:manager,targetName:plan.metadata[0]?.name??"Provisional test neuron",managerName:full.known_neuron_data?.[0]?.name??String(manager),details:[pending.details,`Operation reference: ${marker}. No existing manager is changed by this request.`],requestDigest:sha256Hex(hexBytes(encodeManageNeuronRequest(request))),request,reviewedFeeE8s:fee,mintedStakeE8s:stake,managerCount:plan.managers.length,quorum:Math.floor(plan.managers.length/2)+1,highRisk:false};return pending;
    });},
    async exportRegistration(){return run(async check=>{identity();if(variant(plan.profile)!=="ProductionCandidate"||!plan.metadata.length)throw Error("Reviewed production metadata is required for registration assistance.");await preflight();await state();await target();const m=plan.metadata[0],economics=await(await getNnsActor()).get_network_economics_parameters();check();
      const payload={title:[`Register ${m.name}`],url:"",summary:`T=${receipt.neuron_id}; controller C=${receipt.canister_id}; creator P=${plan.owner} still has sole recoverable canister control and can replace the bootstrap. This candidate is provisional; registration is not proof of immutability, full Standard compliance or independent human consent.\n${m.description}`,action:[{RegisterKnownNeuron:{id:[{id:BigInt(receipt.neuron_id)}],known_neuron_data:[creationRegistrationMetadata(plan)]}}]};
      const argument=encodeCreationRegistrationProposal(payload);return JSON.stringify({version:1,network:variant(plan.network),governance:NNS_GOVERNANCE_CANISTER_ID,target:receipt.neuron_id,controller:receipt.canister_id,plan_digest:receipt.plan_digest,proposal:payload,proposal_candid_hex:bytesHex(argument),proposal_candid_sha256:sha256Hex(argument),current_reject_cost_e8s:String(economics.reject_cost_e8s),encoding:"Exact pinned MakeProposal payload Candid, excluding proposer selection. JSON retains optional/variant wrappers; nat64 values are decimal strings. An external authorised proposer must independently review current eligibility/fees. Export submits no request."},(_,v)=>typeof v==="bigint"?String(v):v,2);});},
    async prepareCreationVote(managerId,proposalId){return run(async check=>{guard();await preflight();await state();await target();const manager=BigInt(managerId),proposal=BigInt(proposalId),actor=await getNnsActor();
      if(!plan.managers.includes(manager))throw Error("Select an existing reviewed manager.");const info=(await actor.get_proposal_info(proposal))[0],action=info?.proposal?.[0]?.action?.[0];
      const targetId=action?.RegisterKnownNeuron?.id?.[0]?.id??action?.ManageNeuron?.neuron_id_or_subaccount?.[0]?.NeuronId?.id;
      if(targetId!==BigInt(receipt.neuron_id)||(!action.RegisterKnownNeuron&&variant(action?.ManageNeuron?.command?.[0])!=="RefreshVotingPower")||info.status!==1)throw Error("Only an open registration or benign rehearsal for this exact new T can be voted here.");
      check();const request=buildDirectManagerOperation(manager,{RegisterVote:{proposal:[{id:proposal}],vote:1}}),type=Actor.interfaceOf(actor)._fields.find(([name])=>name==="manage_neuron")[1].argTypes[0];
      return makeIntent("CreationVote",NNS_GOVERNANCE_CANISTER_ID,request,type,async()=>{const r=await actor.manage_neuron(request);if(!r.command?.[0]?.RegisterVote)throw Error("Vote was not confirmed by Governance.");return {proposal_id:String(proposal)};},`Existing manager ${manager} votes Yes on proposal ${proposal} for the exact new neuron ${receipt.neuron_id}. Governance determines eligibility and execution.`);});},
    async inspectProposal(proposalId){return run(async check=>{identity();const p=(await(await getNnsActor()).get_proposal_info(BigInt(proposalId)))[0];if(!p)throw Error("Proposal is unavailable to this principal.");check();observed.proposal=p;return p;});},
    async searchOriginalProposal({restart=false}={}){return run(async check=>{identity();const intent=receipt?.intents.find(i=>["Registration","Rehearsal"].includes(i.kind)&&["Unknown","Prepared","Rejected"].includes(i.state));
      if(!intent)throw Error("No original creation proposal awaits history inspection.");const original=IDL.decode([creationArgumentTypes.nns],hexBytes(intent.argument))[0],expected=original.command[0].MakeProposal,proposer=original.neuron_id_or_subaccount[0].NeuronId.id;
      const cursor=restart?undefined:intent.references.history_cursor,result=await(await getNnsActor()).list_proposals({include_reward_status:[],omit_large_fields:[false],before_proposal:cursor===undefined?[]:[{id:BigInt(cursor)}],limit:32,exclude_topic:[],include_all_manage_neuron_proposals:[true],include_status:[],return_self_describing_action:[false]});
      const rows=result?.proposal_info;if(!Array.isArray(rows)||rows.length>32)throw Error("Governance history exceeds the bounded search contract.");let previous=cursor===undefined?0x10000000000000000n:BigInt(cursor);const matches=[];
      for(const p of rows){const id=p.id?.[0]?.id;if(typeof id!=="bigint"||id===0n||id>=previous)throw Error("Governance history is duplicated, out of order or outside its original cursor.");previous=id;if(p.proposer?.[0]?.id===proposer&&p.proposal?.[0]?.summary===expected.summary)matches.push(String(id));}
      check();if(rows.length)intent.references.history_cursor=String(previous);observed.proposalSearch={inspected:rows.length,through_id:rows.length?String(previous):cursor??null,possible_matches:matches,warning:"Readable history is filtered and may be pruned. No match does not prove non-execution. Inspect and explicitly reconcile an exact proposal ID; this search submits or resolves nothing."};return observed.proposalSearch;
    });},
    async reconcileNnsProposal(proposalId){return run(async check=>{fullWorkflow();identity();const intent=receipt.intents.find(i=>["Unknown","Prepared","Rejected"].includes(i.state)&&["Registration","Rehearsal"].includes(i.kind));
      if(!intent)throw Error("No original creation proposal awaits reconciliation.");await state();const reservation=observed.state.external_proposal?.[0];
      if(!reservation||bytesHex(reservation.intent_id)!==intent.id||bytesHex(reservation.request_digest)!==intent.argument_digest)throw Error("Original proposal reservation and receipt do not match.");
      const actor=await getNnsActor(),id=BigInt(proposalId),p=(await actor.get_proposal_info(id))[0],original=IDL.decode([creationArgumentTypes.nns],hexBytes(intent.argument))[0],expected=original.command[0].MakeProposal,actual=p?.proposal?.[0];
      if(!actual||p.proposer?.[0]?.id!==original.neuron_id_or_subaccount[0]?.NeuronId?.id||actual.summary!==expected.summary||actual.url!==expected.url||JSON.stringify(actual.title)!==JSON.stringify(expected.title))throw Error("Governance proposal differs from the original exact request.");
      check();unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{ResolveProposal:id}}));check();
      if(intent.state==="Rejected")intent.state="Unknown";settleCreationIntent(receipt,intent.id,"Confirmed",{proposal_id:String(id)});observed.proposal=p;});},
    async readOriginalProposalReply(){return run(async check=>{fullWorkflow();identity();const intent=receipt.intents.find(i=>["Registration","Rehearsal"].includes(i.kind)&&["Unknown","Prepared"].includes(i.state));
      if(!intent?.request_binding)throw Error("The original ingress binding is unavailable; preserve the reservation and inspect exact proposal history.");await state();
      const proof=await readCreationRequestWitness(await getNnsActor(),intent.request_binding);check();intent.reply_witness=proof.witness;
      const command=proof.value.command?.[0],id=command?.MakeProposal?.proposal_id?.[0]?.id;
      if(id){unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{ResolveProposal:id}}));check();settleCreationIntent(receipt,intent.id,"Confirmed",{proposal_id:String(id)});receipt.bootstrap_witness=(await bootstrapStatusWithWitness(actorFor("CallBootstrap").bootstrap,plan.revision)).witness;}
      else if(command?.Error&&auditedProposalRefusal(command.Error.error_type)&&provesHistoricalGovernanceRefusal(bytesHex(proof.system?.moduleHash??[]))){const w=proof.witness.request,result=unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{ResolveProposalRefusal:{intent_id:hexBytes(intent.id),argument:hexBytes(w.arg),ingress_expiry:BigInt(w.ingress_expiry),nonce:w.nonce===null?[]:[hexBytes(w.nonce)],certificate:hexBytes(proof.witness.certificate)}}}));
        if(!originalRefusalAudit(result,intent,command.Error.error_type))throw Error("Original refusal audit was not replicated.");check();observed.state=result;settleCreationIntent(receipt,intent.id,"Rejected");}
      else throw Error("Original outcome is not an audited successful creation or no-creation refusal; retain its identity.");
    });},
    async reconcileProposalRefusal(){return run(async check=>{fullWorkflow();identity();const intent=receipt.intents.find(i=>["Registration","Rehearsal"].includes(i.kind)&&["Unknown","Prepared"].includes(i.state));
      if(!intent)throw Error("No original proposal refusal awaits reconciliation.");const s=await state(),audit=originalRefusalAudit(s,intent);
      if(audit){check();settleCreationIntent(receipt,intent.id,"Rejected");return;}
      const proof=intent.reply_witness;if(!proof)throw Error("No certified refusal reply was saved. Retain the dispatched reservation and inspect its original proposal history.");
      if(proof.request.arg!==intent.argument||proof.request_id!==intent.request_binding?.request_id)throw Error("Refusal proof differs from the original request.");
      const agent=await HttpAgent.create({host:bindings.host,shouldFetchRootKey:bindings.local,verifyQuerySignatures:true,retryTimes:0});
      const verified=await verifyCreationWitness(proof,{agent,canisterId:NNS_GOVERNANCE_CANISTER_ID,owner:plan.owner,methodName:"manage_neuron",includeSystemState:true}),code=verified.value.command?.[0]?.Error?.error_type;
      if(!Number.isInteger(code)||code<3||code>8||!provesHistoricalGovernanceRefusal(bytesHex(verified.system?.moduleHash??[])))throw Error("Original response is not a pinned, audited no-creation refusal.");check();const w=proof.request;
      const result=unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{ResolveProposalRefusal:{intent_id:hexBytes(intent.id),argument:hexBytes(w.arg),ingress_expiry:BigInt(w.ingress_expiry),nonce:w.nonce===null?[]:[hexBytes(w.nonce)],certificate:hexBytes(proof.certificate)}}}));
      if(!originalRefusalAudit(result,intent,code))throw Error("Replicated refusal audit is unavailable; original reservation remains unresolved.");check();observed.state=result;settleCreationIntent(receipt,intent.id,"Rejected");});},
    async cancelUnsentProposalReservation({confirmed:approved=false}={}){return run(async check=>{fullWorkflow();identity();if(!approved)throw Error("Explicitly review cancellation of the undispatched reservation.");const s=await state(),r=s.external_proposal?.[0];
      if(!r||r.dispatched||r.proposal_id.length)throw Error("Only a reservation proven undispatched can be released; an NNS proposal is not cancelled by this action.");check();
      unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{CancelReservedProposal:r.intent_id}}));check();const intent=receipt.intents.find(i=>i.id===bytesHex(r.intent_id));if(intent&&["Prepared","Unknown"].includes(intent.state))settleCreationIntent(receipt,intent.id,"Rejected");observed.state=await state();});},
    async reviewDefaultIcp(){return run(async check=>{guard();await verifyC();await target();observed.controllerIcpBalance=await readControllerIcp(ownCanister());check();});},
    async acknowledgeDefaultIcp({confirmed:approved=false}={}){return run(async check=>{guard();if(!approved||observed.controllerIcpBalance===undefined||!receipt.canister_id||!receipt.neuron_id||variant(plan.profile)!=="ProductionCandidate")throw Error("Explicitly acknowledge the unused default-account balance and future arrivals for exact C/T.");await verifyC();await target();observed.controllerIcpBalance=await readControllerIcp(ownCanister());check();if(!acknowledgedDefaultIcp(receipt))checkpointCreation(receipt,"DefaultIcpAcknowledged",defaultIcpAcknowledgement(receipt));savedDigest=undefined;});},
    async readiness(){return run(async check=>{const result=await readiness();check();return result;});},
    async seal(proposalId){return run(async check=>{
      guard();
      const current=await state();
      verifyTargetFollowing(await target());
      await verifyRehearsal(proposalId,current.rehearsal_started_at[0]);
      check();
      const bootstrap=actorFor("CallBootstrap").bootstrap;
      if(variant(current.phase)!=="Sealed")unwrap(await bootstrap.advance({revision:plan.revision,step:{Seal:proposalId}}));
      check();
      const proof=await bootstrapStatusWithWitness(bootstrap,plan.revision),sealed=bindState(unwrap(proof.value));
      if(variant(sealed.phase)!=="Sealed"||sealed.rehearsal_proposal[0]!==proposalId)throw Error("The certified readiness checkpoint does not match the reviewed rehearsal.");
      receipt.sealed_witness=proof.witness;
      await readiness();
      checkpointCreation(receipt,"Sealed",{witness:proof.witness.request_id});savedDigest=undefined;
    });},
    async stop(){return run(async check=>{const ready=await readiness();if(savedDigest!==receiptContentDigest(receipt))throw Error("Export the final sealed receipt before stopping/uninstalling.");check();const m=actorFor("ManageBootstrap").management;await m.stop_canister({canister_id:ownCanister()});check();const status=await m.canister_status({canister_id:ownCanister()});verifySealedControllerChanges(ready.s,await controllerHistory());if(variant(status.status)!=="stopped")throw Error("Canister is not confirmed quiescent.");observed.stopped=true;});},
    async prepareUninstall({typedCanister,typedNeuron,confirmed:approved=false}={}){return run(async check=>{guard();if(!approved||typedCanister!==receipt.canister_id||typedNeuron!==receipt.neuron_id)throw Error("Confirm the complete exact C and T identities separately for code removal.");
      const ready=await readiness({quiescent:true});
      const m=actorFor("ManageBootstrap").management,status=await m.canister_status({canister_id:ownCanister()});if(variant(status.status)!=="stopped"||savedDigest!==receiptContentDigest(receipt))throw Error("Stop and verify quiescence, then save the sealed recovery receipt first.");check();
      const args={canister_id:ownCanister(),sender_canister_version:[]};return makeIntent("Uninstall","aaaaa-aa",args,creationArgumentTypes.uninstall,async()=>{const status=await m.canister_status({canister_id:ownCanister()});verifySealedControllerChanges(ready.s,await controllerHistory());if(variant(status.status)!=="stopped")throw Error("Controller was restarted after review; code removal was not sent.");await m.uninstall_code(args);observed.system=await verifyC({empty:true});checkpointCreation(receipt,"CodeRemoved",{canister:receipt.canister_id,controllers:[plan.owner.toText()]});return {};},`Remove the module and application state from C=${receipt.canister_id}; T=${receipt.neuron_id} stays controlled by C. P still controls C after this step.`);});},
    async prepareControllerRemoval({typedCanister,typedNeuron,confirmed:approved=false}={}){return run(async check=>{guard();if(!approved||typedCanister!==receipt.canister_id||typedNeuron!==receipt.neuron_id)throw Error("Confirm the complete exact C and T identities separately for irreversible controller removal.");const ready=await readiness({codeRemoved:true});check();const m=actorFor("ManageBootstrap").management;
      const args={canister_id:ownCanister(),settings:{controllers:[[]],compute_allocation:[],memory_allocation:[],freezing_threshold:[]},sender_canister_version:[]};
      return makeIntent("ClearControllers","aaaaa-aa",args,creationArgumentTypes.updateSettings,async()=>{await verifyC({empty:true});verifySealedControllerChanges(ready.s,await controllerHistory(),{codeRemoved:true});await m.update_settings(args);const system=await readSystem(ownCanister());if(system.moduleHash||system.controllers.length)throw Error("Final certified module/controller state does not match the reviewed request.");observed.system=system;observed.report=undefined;observed.finalised=true;await discardCapabilities();observed.report=await checkLive(await getService(),receipt.neuron_id);checkpointCreation(receipt,"Finalised",{canister:receipt.canister_id,report_status:variant(observed.report.overall_status)});return {};},`P permanently removes every controller from empty C=${receipt.canister_id}, neuron T=${receipt.neuron_id}. No routine rollback exists. Managers retain only Governance-permitted authority.`);});},
    async readOriginalFinancialReply(){return run(async check=>{identity();const intent=receipt.intents.find(i=>financialAttemptKinds.has(i.kind)&&["Unknown","Prepared"].includes(i.state));
      if(!intent?.request_binding||!intent.reservation_binding)throw Error("Original ingress bindings are unavailable; preserve legacy timestamps and reconcile their exact permanent Ledger/Cycles Ledger references.");
      const actors=actorFor("FundProvisioning"),ledger=intent.kind==="CreateCanister"?actors.cycles:actors.ledger;
      const reserved=await readCreationRequestWitness(ledger,intent.reservation_binding);check();intent.dispatch_reservation.reply_witness=reserved.witness;
      if(reserved.value.Ok===undefined){if(!reservationRefusal(reserved.value,intent.kind,validateDispatchReservation(intent.dispatch_reservation,intent,plan)))throw Error("Original reservation outcome is ambiguous; no fresh dispatch is authorised.");settleCreationIntent(receipt,intent.id,"Rejected");return;}
      intent.dispatch_reservation.block_id=String(reserved.value.Ok);
      const proof=await readCreationRequestWitness(ledger,intent.request_binding);check();intent.reply_witness=proof.witness;
      if(financialRefusal(proof.value,intent.kind)){settleCreationIntent(receipt,intent.id,"Rejected");return;}
      if(intent.kind==="CreateCanister"){
        const result=proof.value,c=result.Ok?.canister_id??result.Err?.Duplicate?.canister_id?.[0],block=result.Ok?.block_id??result.Err?.Duplicate?.duplicate_of;
        if(!c||block===undefined)throw Error("Original creation has no recoverable canister identity; keep its exact request unresolved.");if(receipt.canister_id&&receipt.canister_id!==c.toText())throw Error("Original creation reply conflicts with its already bound canister.");receipt.canister_id=c.toText();receipt.creation_witness=proof.witness;await verifyC();check();settleCreationIntent(receipt,intent.id,"Confirmed",{canister_id:c.toText(),block_id:String(block)});checkpointCreation(receipt,"ControllerCreated",{original_ingress:intent.request_binding.request_id});
      }else{const block=proof.value.Ok??proof.value.Err?.Duplicate?.duplicate_of;if(block===undefined)throw Error("Original transfer outcome remains unresolved.");const args=IDL.decode([creationArgumentTypes.transfer],hexBytes(intent.argument))[0];await verifyPayment(block,args);check();settleCreationIntent(receipt,intent.id,"Confirmed",{block_id:String(block)});}
    });},
    async reconcileLedger(blockIndex){return run(async check=>{identity();const intent=receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state)&&["PayConversion","PayStake","ReturnIcp"].includes(i.kind));if(!intent)throw Error("No original ICP transfer is awaiting ledger reconciliation.");if(!originalPayment(intent).matches(await readLedgerBlock(blockIndex)))throw Error("Original ledger block does not match the exact recovery intent.");check();settleCreationIntent(receipt,intent.id,"Confirmed",{block_id:String(blockIndex)});});},
    async reconcileDisbursement(blockIndex){return run(async check=>{identity();const intent=receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state));if(intent?.kind!=="DisburseStake")throw Error("No original dissolved-stake return awaits reconciliation.");let s=await state();const args=IDL.decode([creationArgumentTypes.bootstrapAdvance],hexBytes(intent.argument))[0],review=args.step.Disburse;
      if(args.revision!==plan.revision||!review)throw Error("The original disbursement revision is unavailable.");
      if(variant(s.phase)!=="Recovered"){const pending=s.pending[0];if(!pending?.step?.Disburse||pending.expected_return_e8s[0]!==review.expected_amount_e8s||pending.expected_return_fee_e8s[0]!==review.expected_fee_e8s)throw Error("Original bootstrap disbursement intent is not established. Never resend the financial command.");
        check();s=unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{ReconcileDisbursement:BigInt(blockIndex)}}));}
      const block=s.disbursement_block[0];if(block===undefined||block!==BigInt(blockIndex))throw Error("Original disbursement block binding differs.");const b=await readLedgerBlock(block),op=b.transaction.operation?.[0]?.Transfer;
      if(!op||!same(op.from,legacyAccount(governance,stakingSubaccount(ownCanister(),plan.nonce)))||!same(op.to,plan.return_account)||op.amount.e8s!==review.expected_amount_e8s||op.fee.e8s!==review.expected_fee_e8s||b.timestamp.timestamp_nanos<BigInt(intent.created_at_time))throw Error("Original stake return source, destination, amount, fee or time does not match.");check();observed.state=s;settleCreationIntent(receipt,intent.id,"Confirmed",{block_id:String(block)});checkpointCreation(receipt,"Recovery",{original_block:String(block)});});},
    async searchOriginalPayment(){return run(async check=>{identity();const intent=receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state)&&["PayConversion","PayStake","ReturnIcp"].includes(i.kind));
      if(!intent||!["PayConversion","PayStake","ReturnIcp"].includes(intent.kind)||intent.references.history_start===undefined)throw Error("No original payment history anchor is available; verify its exact ledger block manually.");
      const head=await actorFor("FundProvisioning").ledger.query_blocks({start:0n,length:0n}),start=BigInt(intent.references.history_cursor??intent.references.history_start),end=start+25n<head.chain_length?start+25n:head.chain_length,original=originalPayment(intent);
      if(start>head.chain_length)throw Error("Imported history cursor exceeds the actual ledger. Retain the unresolved intent.");
      let matched;for(let index=start;index<end;index++){const block=await readLedgerBlock(index);check();if(original.matches(block)){if(matched!==undefined)throw Error("Multiple original payment matches; execution is unresolved.");matched=index;}}
      if(matched!==undefined)settleCreationIntent(receipt,intent.id,"Confirmed",{block_id:String(matched)});else intent.references.history_cursor=String(end);
      observed.recoveryScan={from:String(start),through:String(end),currentHead:String(head.chain_length),match:matched===undefined?null:String(matched)};return observed.recoveryScan;});},
    async reconcileConversion(){return run(async check=>{fullWorkflow();identity();const intent=receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state));if(intent?.kind!=="ConvertCycles")throw Error("No original CMC notification awaits reconciliation.");
      check();
      const args=IDL.decode([creationArgumentTypes.mint],hexBytes(intent.argument))[0],payment=confirmed("PayConversion");
      if(!payment||args.block_index!==BigInt(payment.references.block_id)||!same(args.to_subaccount[0]??[],fundingSubaccount(plan.owner,plan.creation_id))||!same(args.deposit_memo[0]??[],plan.creation_id))throw Error("Original conversion intent/account binding mismatch.");
      await verifyPayment(args.block_index,IDL.decode([creationArgumentTypes.transfer],hexBytes(payment.argument))[0]);check();const r=await actorFor("FundProvisioning").cmc.notify_mint_cycles(args);
      if(r.Ok)settleCreationIntent(receipt,intent.id,"Confirmed",{block_id:String(r.Ok.block_index)});
      else if(r.Err?.Refunded?.block_index.length){await verifyCmcRefund(r.Err.Refunded.block_index[0],IDL.decode([creationArgumentTypes.transfer],hexBytes(payment.argument))[0]);check();settleCreationIntent(receipt,intent.id,"Rejected",{refund_block:String(r.Err.Refunded.block_index[0])});}
      else throw Error("Original CMC outcome remains unresolved or its notification history expired. Do not replace its ICP payment.");});},
    async reconcileCreation(burnBlock){return run(async check=>{fullWorkflow();identity();const intent=receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state));if(intent?.kind!=="CreateCanister")throw Error("No original canister creation awaits reconciliation.");
      check();
      const args=IDL.decode([creationArgumentTypes.create],hexBytes(intent.argument))[0],settings=args.creation_args[0]?.settings[0];
      if(args.amount!==plan.provision_cycles||!same(args.from_subaccount[0]??[],fundingSubaccount(plan.owner,plan.creation_id))||settings?.controllers?.[0]?.map(p=>p.toText()).join(",")!==plan.owner.toText()||settings.compute_allocation[0]!==0n||settings.memory_allocation[0]!==0n||settings.freezing_threshold[0]!==2_592_000n)throw Error("Original provisioning intent differs from the reviewed plan.");
      const cycles=actorFor("FundProvisioning").cycles;await verifyOriginalCreationBurn(cycles,burnBlock,args,plan.owner);check();const proof=await createCanisterWithWitness(cycles,args),r=proof.value,c=r.Err?.Duplicate?.canister_id?.[0];
      if(!c)throw Error("Duplicate has no recoverable C, or its deduplication window expired. The original burn is proven; creating another canister is blocked.");
      receipt.canister_id=c.toText();receipt.creation_witness=proof.witness;await verifyC();settleCreationIntent(receipt,intent.id,"Confirmed",{canister_id:c.toText(),block_id:String(r.Err.Duplicate.duplicate_of)});checkpointCreation(receipt,"ControllerCreated",{original_burn:String(burnBlock),duplicate:r.Err.Duplicate.duplicate_of.toString()});});},
    async reconcileTeardown(){return run(async check=>{fullWorkflow();identity();const intent=receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state));if(!intent||!["Uninstall","ClearControllers"].includes(intent.kind))throw Error("No original teardown operation awaits reconciliation.");
      await verifyHistoricalProvenance();const system=await readSystem(ownCanister());check();if(system.moduleHash)throw Error("Module absence is not proven. Retain the original teardown intent.");
      if(intent.kind==="Uninstall"){if(!sole(system,plan.owner))throw Error("Expected retained sole controller P is not proven.");settleCreationIntent(receipt,intent.id,"Confirmed");checkpointCreation(receipt,"CodeRemoved",{canister:receipt.canister_id});}
      else {if(system.controllers.length)throw Error("Empty controllers are not proven; no altered request is authorised.");settleCreationIntent(receipt,intent.id,"Confirmed");observed.system=system;observed.report=undefined;observed.finalised=true;await discardCapabilities();observed.report=await checkLive(await getService(),receipt.neuron_id);checkpointCreation(receipt,"Finalised",{canister:receipt.canister_id,report:variant(observed.report.overall_status)});}
      observed.system=system;});},
    async unseal({confirmed:approved=false}={}){return run(async check=>{guard(undefined,{recovery:true});if(!approved)throw Error("Explicitly confirm restoration of the recoverable configuration path.");if(savedDigest!==receiptContentDigest(receipt))throw Error("Save the sealed recovery receipt before the reviewed same-code unseal upgrade.");await verifyC({installed:true});const m=actorFor("ManageBootstrap").management,status=await m.canister_status({canister_id:ownCanister()});check();
      if(variant(status.status)==="stopped")await m.start_canister({canister_id:ownCanister()});check();const before=await state();if(variant(before.phase)!=="Sealed"||before.sealed_controller_changes.length!==1)throw Error("The original sealed checkpoint is unavailable.");
      if((await controllerHistory()).total_num_changes===before.sealed_controller_changes[0]){const response=await fetchBootstrap(manifest.wasm_path);if(!response.ok)throw Error("Certified bootstrap asset is unavailable.");const wasm=new Uint8Array(await response.arrayBuffer());if(sha256Hex(wasm)!==bytesHex(boundModule())||wasm.length!==manifest.bytes)throw Error("Unseal upgrade artifact differs from the original approved module.");check();await m.install_code({canister_id:ownCanister(),mode:{upgrade:[]},wasm_module:wasm,arg:IDL.encode([],[]),sender_canister_version:[]});check();await verifyC({installed:true});const after=await state(),types=Actor.interfaceOf(actorFor("CallBootstrap").bootstrap)._fields.find(([name])=>name==="status")[1].retTypes;if(bytesHex(IDL.encode(types,[{Ok:before}]))!==bytesHex(IDL.encode(types,[{Ok:after}])))throw Error("Unseal upgrade changed the original stable checkpoint. Read back the original operation before proceeding.");}
      const s=unwrap(await actorFor("CallBootstrap").bootstrap.advance({revision:plan.revision,step:{Unseal:null}}));check();receipt.sealed_witness=null;observed.state=s;observed.stopped=false;observed.running=true;savedDigest=undefined;checkpointCreation(receipt,"Recovery",{unsealed:true,sequence:String(s.sequence)});});},
    async startInstalled(){return run(async check=>{identity();if(receipt.sealed_witness)throw Error("Use the explicit sealed recovery/unseal path instead.");if(!recoveryOnly)await verifyCreationProvenance();await verifyC({installed:true});const management=actorFor("ManageBootstrap").management,status=await management.canister_status({canister_id:ownCanister()});if(variant(status.status)!=="stopped")throw Error("The exact installed controller is not stopped.");check();await management.start_canister({canister_id:ownCanister()});check();await state();observed.running=true;observed.stopped=false;});},
    async prepareBootstrapUpgrade({confirmed:approved=false}={}){return run(async check=>{identity();if(!approved||!receipt?.canister_id||receipt.sealed_witness||receipt.bootstrap_upgrade)throw Error("Explicitly review an unsealed historical creation and preserve its receipt before migration.");
      const original=creationArtifact(bytesHex(plan.bootstrap_sha256),currentManifest);if(original.sha256===currentManifest.sha256)throw Error("This creation already uses the current artifact.");
      await verifyCreationProvenance();await verifyC({installed:true});const bootstrap=actorFor("CallBootstrap").bootstrap,proof=await bootstrapStatusWithWitness(bootstrap,plan.revision),s=bindState(unwrap(proof.value));if(variant(s.phase)==="Sealed"||s.version!==1)throw Error("Only the reviewed unsealed V1 checkpoint has this migration path.");check();receipt.bootstrap_witness=proof.witness;receipt.bootstrap_upgrade={from_sha256:original.sha256,to_sha256:currentManifest.sha256,state:"Prepared"};savedDigest=undefined;});},
    async applyBootstrapUpgrade({confirmed:approved=false}={}){return run(async check=>{identity();const u=receipt?.bootstrap_upgrade;if(!approved||!u||u.state==="Confirmed"||savedDigest!==receiptContentDigest(receipt)||u.to_sha256!==currentManifest.sha256)throw Error("Export and explicitly confirm this exact supported bootstrap migration first.");
      await verifyCreationProvenance();const system=await readSystem(ownCanister());if(!sole(system,plan.owner))throw Error("Original sole P controller is no longer proven.");
      const bootstrap=actorFor("CallBootstrap").bootstrap,m=actorFor("ManageBootstrap").management;
      if(system.moduleHash&&bytesHex(system.moduleHash)===u.to_sha256){const after=unwrap(await bootstrap.status(plan.revision));if(!same(after.module_binding?.[0]??[],hexBytes(u.to_sha256)))throw Error("Installed migration has no matching stable module binding.");u.state="Confirmed";manifest=currentManifest;bindState(after);checkpointCreation(receipt,"Recovery",{approved_module_upgrade:u.to_sha256});return;}
      if(!system.moduleHash||bytesHex(system.moduleHash)!==u.from_sha256)throw Error("Unknown or removed code cannot use module migration.");
      const response=await fetch(currentManifest.wasm_path,{credentials:"omit",cache:"no-store"}),wasm=new Uint8Array(await response.arrayBuffer());if(!response.ok||sha256Hex(wasm)!==u.to_sha256||wasm.length!==currentManifest.bytes)throw Error("Certified migration artifact checksum/size mismatch.");check();
      await m.stop_canister({canister_id:ownCanister()});check();const stopped=await m.canister_status({canister_id:ownCanister()});if(variant(stopped.status)!=="stopped")throw Error("Historical bootstrap is not quiescent.");
      await m.start_canister({canister_id:ownCanister()});check();const before=unwrap(await bootstrap.status(plan.revision));bindState(before);if(variant(before.phase)==="Sealed")throw Error("Explicitly unseal using the original approved module before migration.");
      await m.stop_canister({canister_id:ownCanister()});check();if(variant((await m.canister_status({canister_id:ownCanister()})).status)!=="stopped")throw Error("Historical bootstrap restarted during migration.");
      const bindingType=IDL.Record({previous_module_sha256:IDL.Vec(IDL.Nat8),module_sha256:IDL.Vec(IDL.Nat8)});u.state="Unknown";savedDigest=undefined;
      await m.install_code({canister_id:ownCanister(),mode:{upgrade:[]},wasm_module:wasm,arg:IDL.encode([bindingType],[{previous_module_sha256:hexBytes(u.from_sha256),module_sha256:hexBytes(u.to_sha256)}]),sender_canister_version:[]});check();
      const installed=await readSystem(ownCanister());if(!sole(installed,plan.owner)||bytesHex(installed.moduleHash??[])!==u.to_sha256)throw Error("Approved module migration is not independently proven.");await m.start_canister({canister_id:ownCanister()});check();const after=unwrap(await bootstrap.status(plan.revision));
      const types=Actor.interfaceOf(bootstrap)._fields.find(([n])=>n==="status")[1].retTypes,expected={...before,version:2,module_binding:[hexBytes(u.to_sha256)]};
      if(bytesHex(IDL.encode(types,[{Ok:after}]))!==bytesHex(IDL.encode(types,[{Ok:expected}])))throw Error("Migration changed the original checkpoint; retain all original financial identities.");u.state="Confirmed";manifest=currentManifest;bindState(after);checkpointCreation(receipt,"Recovery",{approved_module_upgrade:u.to_sha256});});},
    async recoverUpgrade({confirmed:approved=false}={}){return run(async check=>{identity();if(!receipt||!approved||savedDigest!==receiptContentDigest(receipt))throw Error("Save the current recovery receipt and explicitly review this same-code recovery upgrade first.");if(receipt.sealed_witness)throw Error("A sealed creation must use the explicit unseal path before any upgrade.");
      if(!recoveryOnly)await verifyCreationProvenance();await verifyC({installed:true});const initial=await state();if(!initial.pending.length||variant(initial.phase)==="Sealed")throw Error("Same-code recovery requires an original interrupted bootstrap operation and retained stable checkpoint.");
      const management=actorFor("ManageBootstrap").management,response=await fetchBootstrap(manifest.wasm_path);if(!response.ok)throw Error("Certified bootstrap asset is unavailable.");const wasm=new Uint8Array(await response.arrayBuffer());if(sha256Hex(wasm)!==bytesHex(boundModule())||wasm.length!==manifest.bytes)throw Error("Recovery upgrade artifact differs from the original approved module.");check();
      // Drain original unbounded remote calls before replacing callback memory.
      await management.stop_canister({canister_id:ownCanister()});check();if(variant((await management.canister_status({canister_id:ownCanister()})).status)!=="stopped")throw Error("Original outgoing calls have not quiesced; recovery upgrade is blocked.");check();
      await management.start_canister({canister_id:ownCanister()});check();const before=await state();check();
      if(!before.pending.length){observed.running=true;observed.stopped=false;checkpointCreation(receipt,"Recovery",{quiesced:true,upgrade_needed:false,sequence:String(before.sequence)});return;}
      await management.stop_canister({canister_id:ownCanister()});check();const prior=await management.canister_status({canister_id:ownCanister()});if(variant(prior.status)!=="stopped")throw Error("Controller restarted during recovery review; no upgrade was sent.");await verifyC({installed:true});check();
      await management.install_code({canister_id:ownCanister(),mode:{upgrade:[]},wasm_module:wasm,arg:IDL.encode([],[]),sender_canister_version:[]});check();await verifyC({installed:true});await management.start_canister({canister_id:ownCanister()});check();const after=await state(),current=await management.canister_status({canister_id:ownCanister()});
      const types=Actor.interfaceOf(actorFor("CallBootstrap").bootstrap)._fields.find(([name])=>name==="status")[1].retTypes;
      if(current.version<=prior.version||bytesHex(IDL.encode(types,[{Ok:before}]))!==bytesHex(IDL.encode(types,[{Ok:after}])))throw Error("Recovery upgrade checkpoint/readback differs. Preserve the original operation; no financial retry was made.");
      observed.running=true;observed.stopped=false;checkpointCreation(receipt,"Recovery",{quiesced:true,same_code_upgrade:true,version:String(current.version),sequence:String(after.sequence)});});},
    async cancelCapabilities(){teamVote.clear();epoch++;if(prepared?.intent.state==="Prepared")settleCreationIntent(receipt,prepared.intent.id,"Rejected");prepared=undefined;await discardCapabilities();notify();},
    async deactivate(){teamVote.clear();active=false;epoch++;if(prepared?.intent.state==="Prepared")settleCreationIntent(receipt,prepared.intent.id,"Rejected");prepared=undefined;await discardCapabilities();},
    activate(){active=true;epoch++;},
    fundingAccount(){if(!plan)return;const sub=fundingSubaccount(plan.owner,plan.creation_id);return {owner:plan.owner.toText(),subaccount:bytesHex(sub),legacy:bytesHex(legacyAccount(plan.owner,sub))};},
    stakingAccount(){if(!plan||!observed.state||!observed.system?.moduleHash)return;const sub=stakingSubaccount(ownCanister(),plan.nonce);return {owner:governance.toText(),subaccount:bytesHex(sub),legacy:bytesHex(legacyAccount(governance,sub))};},
  };
}
