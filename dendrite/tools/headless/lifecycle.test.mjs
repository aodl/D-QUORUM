import assert from "node:assert/strict";
import {spawn,execFile} from "node:child_process";
import {once} from "node:events";
import {promisify} from "node:util";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {IDL} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {ICP_LEDGER_CANISTER_ID,NNS_GOVERNANCE_CANISTER_ID} from "../../canisters/dendrite/web/src/auth.js";
import {bytesHex,fundingSubaccount,legacyAccount,sha256Hex,hexBytes,stakingSubaccount} from "../../canisters/dendrite/web/src/creation-accounts.js";
import {createCreationPlan,creationPlanDigest} from "../../canisters/dendrite/web/src/creation-plan.js";
import {creationArgumentTypes,creationRequestBinding} from "../../canisters/dendrite/web/src/creation-protocol.js";
import {assertLifecycleSettled,bootstrapLifecycle,transferLifecycle,verifyLifecycleTransfer} from "./lifecycle.mjs";
import {bootstrapSha256,mainnet} from "./setup.mjs";

const owner = Principal.selfAuthenticating(Uint8Array.from([10,20]));
const plan = createCreationPlan({profile:"RecoverableTest",managers:[11n],stakeE8s:100_000_000n,
  ledgerFeeE8s:10_000n,provisionE8s:150_000_000n,provisionCycles:2_000_000_000_000n,
  returnAccount:bytesHex(legacyAccount(owner))},owner,mainnet,{sha256:bootstrapSha256});
const source = {owner,subaccount:[]};
const workflow = {owner,subaccount:[fundingSubaccount(owner,plan.creation_id)]};
const destination = ICP_LEDGER_CANISTER_ID;
const terms = {amount:"250020000",fee:"10000",sourceBalance:"482006030",destinationBalance:"0",timestamp:"1796753700000000000"};
const planDigest = creationPlanDigest(plan);
const args = {amount:BigInt(terms.amount),fee:[BigInt(terms.fee)],to:workflow,from_subaccount:[],
  memo:[hexBytes(sha256Hex(new TextEncoder().encode("dendrite/lifecycle/v1/fund/"+planDigest)))],
  created_at_time:[BigInt(terms.timestamp)]};
const argument = a => IDL.encode([creationArgumentTypes.transfer],[a]);
const ledgerBlock = a => ({
  transaction:{operation:[{Transfer:{from:legacyAccount(owner),to:legacyAccount(a.to.owner,a.to.subaccount[0]),
    amount:{e8s:a.amount},fee:{e8s:a.fee[0]}}}],icrc1_memo:a.memo,created_at_time:{timestamp_nanos:a.created_at_time[0]}},
});
const record = {version:1,kind:"fund",owner:owner.toText(),network:mainnet.origin,local:false,
  creation:bytesHex(plan.creation_id),planDigest,canister:null,neuron:null,state:"Unknown",review:terms,
  binding:creationRequestBinding({owner,destination,methodName:"icrc1_transfer",argument:argument(args),nonce:new Uint8Array(16)})};

test("an original transfer block binds source, recipient, fee, amount, memo and timestamp",() => {
  verifyLifecycleTransfer(ledgerBlock(args),args,source);
  for (const alteration of [
    {to:source},{fee:[args.fee[0]+1n]},{amount:args.amount+1n},
    {created_at_time:[args.created_at_time[0]+1n]},{memo:[new Uint8Array(32)]},
  ]) assert.throws(()=>verifyLifecycleTransfer(ledgerBlock({...args,...alteration}),args,source),/original lifecycle/);
  assert.throws(()=>verifyLifecycleTransfer(ledgerBlock(args),args,workflow),/original lifecycle/);
});

test("a block can reconcile an old original request without signing any new update",async t => {
  const dir = await mkdtemp(join(tmpdir(),"dendrite-lifecycle-"));
  t.after(()=>rm(dir,{recursive:true}));
  const file = join(dir,"lifecycle-fund.json");
  const save = value => writeFile(file,JSON.stringify(value),{mode:0o600});
  const ctx = {dir,kind:"fund",plan,bindings:mainnet,block:"42",
    ledger:{icrc1_balance_of:async account => account.subaccount.length ? args.amount : 123n},
    readLedgerBlock:async index => {assert.equal(index,"42");return ledgerBlock(args);}};
  for (const row of [
    {...record,owner:"2vxsx-fae"},{...record,creation:"00".repeat(32)},
    {...record,planDigest:"00".repeat(32)},{...record,local:true},
  ]) {
    await save(row);
    await assert.rejects(transferLifecycle(ctx),/different operation or creation/);
  }
  await save({...record,state:"Prepared"});
  await assert.rejects(transferLifecycle(ctx),/prepared without dispatch/);
  await save(record);
  const result = await transferLifecycle(ctx);
  assert.equal(result.block,"42");
  assert.equal(result.requestId,record.binding.request_id);
  assert.equal(result.destinationAccount,bytesHex(legacyAccount(owner,workflow.subaccount[0])));
  assert.deepEqual(await transferLifecycle(ctx),result);
  await assert.rejects(transferLifecycle({...ctx,block:"43"}),/settled original/);
});

test("an unsettled original provisioning intent blocks return before touching a Ledger",async () => {
  const intents = ["PayConversion","ConvertCycles","CreateCanister","PayStake"].map((kind,index) =>
    ({kind,state:index===1?"Unknown":"Confirmed",references:{block_id:String(index)}}));
  await assert.rejects(assertLifecycleSettled({controller:{receipt:{intents},plan}}),/conclusively settled/);
});

test("disbursement recovery requires the original Ledger block and independent final Governance stake",async t => {
  const dir = await mkdtemp(join(tmpdir(),"dendrite-disbursement-"));
  t.after(()=>rm(dir,{recursive:true}));
  const canister = Principal.selfAuthenticating(Uint8Array.of(21));
  const neuron = "42";
  const sub = stakingSubaccount(canister,plan.nonce);
  const review = {amount:"99990000",fee:"10000",unlock:"1797371499"};
  const args = {revision:plan.revision,step:{Disburse:{expected_amount_e8s:BigInt(review.amount),
    expected_fee_e8s:BigInt(review.fee)}}};
  const binding = creationRequestBinding({owner,destination:canister.toText(),methodName:"advance",
    argument:IDL.encode([creationArgumentTypes.bootstrapAdvance],[args]),nonce:new Uint8Array(16)});
  const file = join(dir,"lifecycle-disburse.json");
  await writeFile(file,JSON.stringify({...record,kind:"disburse",canister:canister.toText(),neuron,review,binding}),{mode:0o600});
  const info = {Ok:{id:[{id:42n}],state:3,retrieved_at_timestamp_seconds:1797371500n}};
  const target = {id:[{id:42n}],controller:[canister],account:sub,cached_neuron_stake_e8s:0n};
  const governance = {get_neuron_info:async () => info,list_neurons:async () => ({full_neurons:[target]})};
  const transfer = {from:legacyAccount(Principal.fromText(NNS_GOVERNANCE_CANISTER_ID),sub),
    to:legacyAccount(owner),amount:{e8s:BigInt(review.amount)},fee:{e8s:BigInt(review.fee)}};
  const ctx = {dir,kind:"disburse",plan,bindings:mainnet,canister:canister.toText(),neuron,governance,
    controller:{refresh:async () => {},observed:{running:true,state:{phase:{Recovered:null},pending:[],disbursement_block:[17n]}}},
    ledger:{icrc1_balance_of:async account => account.subaccount.length ? 0n : BigInt(review.amount)},
    readLedgerBlock:async index => {assert.equal(index,17n);return {transaction:{operation:[{Transfer:transfer}]}};}};
  transfer.to = legacyAccount(canister);
  await assert.rejects(bootstrapLifecycle(ctx),/differs from the reviewed staking/);
  transfer.to = legacyAccount(owner);
  target.cached_neuron_stake_e8s = 1n;
  await assert.rejects(bootstrapLifecycle(ctx),/Governance has not confirmed/);
  target.cached_neuron_stake_e8s = 0n;
  const recovered = await bootstrapLifecycle(ctx);
  assert.equal(recovered.block,"17");
  assert.equal(recovered.requestId,binding.request_id);
  assert.equal(recovered.governanceStake,"0");
  assert.deepEqual(await bootstrapLifecycle(ctx),recovered);
  governance.get_neuron_info = async () => ({Err:{error_type:4}});
  assert.equal((await bootstrapLifecycle(ctx)).governanceStake,"neuron absent");
});

test("a second CLI process cannot use a locked receipt directory",async t => {
  const dir = await mkdtemp(join(tmpdir(),"dendrite-lifecycle-lock-"));
  t.after(()=>rm(dir,{recursive:true}));
  const lock = join(dir,".lock");
  await writeFile(lock,"",{mode:0o600});
  const holder = spawn("flock",["--exclusive",lock,"sh","-c","printf ready; read hold"],{stdio:["pipe","pipe","ignore"]});
  const stopped = once(holder,"exit");
  try {
    await once(holder.stdout,"data");
    const run = promisify(execFile);
    await assert.rejects(run(process.execPath,[join(import.meta.dirname,"create.mjs"),"fund-local",
      "--state",dir,"--bootstrap",join(dir,"unopened.wasm"),"--creation",record.creation]),/already in use/);
  } finally {
    holder.stdin.end("\n");
    await stopped;
  }
});
