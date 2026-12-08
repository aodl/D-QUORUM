import {join} from "node:path";
import {IDL} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {bytesHex,fundingSubaccount,hexBytes,legacyAccount,stakingSubaccount,sha256Hex} from "../../canisters/dendrite/web/src/creation-accounts.js";
import {ICP_LEDGER_CANISTER_ID,CYCLES_LEDGER_CANISTER_ID,NNS_GOVERNANCE_CANISTER_ID} from "../../canisters/dendrite/web/src/auth.js";
import {creationPlanDigest} from "../../canisters/dendrite/web/src/creation-plan.js";
import {validateDispatchReservation} from "../../canisters/dendrite/web/src/creation-financial-attempt.js";
import {creationArgumentTypes,creationFinancialWithWitness,creationRequestBinding,
  readCreationRequestWitness,validateCreationRequestBinding,verifyCreationWitness} from "../../canisters/dendrite/web/src/creation-protocol.js";
import {atomicWrite,readPrivate} from "./journal.mjs";
import {stringify} from "./setup.mjs";

const now = () => BigInt(Date.now()) * 1_000_000n;
const governance = Principal.fromText(NNS_GOVERNANCE_CANISTER_ID);
const contribution = 1_000_000n;
const dissolvedNeuronState = 3;
const governanceNotFound = 4;
const outcome = value => Object.keys(value ?? {})[0];
const same = (a,b) => bytesHex(a) === bytesHex(b);
const plain = account => bytesHex(legacyAccount(account.owner,account.subaccount[0]));
const maxDeposit = plan => plan.stake_e8s + plan.funding_budget_e8s + 2n * plan.icp_fee_e8s;
export const defaultAccount = owner => ({owner,subaccount:[]});
const workflow = plan => ({owner:plan.owner,subaccount:[fundingSubaccount(plan.owner,plan.creation_id)]});
const stakeAccount = (plan,canister) => ({owner:governance,subaccount:[stakingSubaccount(Principal.fromText(canister),plan.nonce)]});

function transferAccounts(kind,plan,canister) {
  const owner = defaultAccount(plan.owner);
  if (kind === "fund") return [owner,workflow(plan)];
  if (kind === "return") return [workflow(plan),owner];
  return [owner,stakeAccount(plan,canister)];
}

export function verifyLifecycleTransfer(block,args,source) {
  const transaction = block.transaction;
  const transfer = transaction.operation[0]?.Transfer;
  if (!transfer || !same(transfer.from,legacyAccount(source.owner,source.subaccount[0])) ||
      !same(transfer.to,legacyAccount(args.to.owner,args.to.subaccount[0])) ||
      transfer.fee.e8s !== args.fee[0] || transfer.amount.e8s !== args.amount ||
      transaction.created_at_time.timestamp_nanos !== args.created_at_time[0] ||
      !same(transaction.icrc1_memo[0] ?? [],args.memo[0])) {
    throw Error("Ledger block differs from the original lifecycle payment.");
  }
}

// Completed provisioning markers are below the fee and are not payment
// approvals. Require both the exact reservation and the original execution.
export async function assertLifecycleSettled(ctx) {
  const {receipt,plan} = ctx.controller;
  const kinds = ["PayConversion","ConvertCycles","CreateCanister","PayStake"];
  if (receipt.intents.length !== kinds.length ||
      kinds.some((kind,i) => receipt.intents[i].kind !== kind || receipt.intents[i].state !== "Confirmed" ||
        !/^(0|[1-9][0-9]*)$/.test(receipt.intents[i].references.block_id ?? ""))) {
    throw Error("All four original financial intents must be conclusively settled.");
  }
  for (const intent of receipt.intents.filter(i => i.kind !== "ConvertCycles")) {
    const creation = intent.kind === "CreateCanister";
    const ledger = creation ? ctx.cycles : ctx.ledger;
    const canisterId = creation ? CYCLES_LEDGER_CANISTER_ID : ICP_LEDGER_CANISTER_ID;
    const methodName = creation ? "create_canister" : "icrc1_transfer";
    const reservation = intent.dispatch_reservation;
    const args = validateDispatchReservation(reservation,intent,plan);
    const [allowance,fee,original,approved] = await Promise.all([
      ledger.icrc2_allowance({account:workflow(plan),spender:args.spender}),
      ledger.icrc1_fee(),
      verifyCreationWitness(intent.reply_witness,{agent:ctx.agent,canisterId,owner:plan.owner,methodName,includeSystemState:false}),
      verifyCreationWitness(reservation.reply_witness,{agent:ctx.agent,canisterId,owner:plan.owner,methodName:"icrc2_approve",includeSystemState:false}),
    ]);
    const block = creation ? original.value.Ok?.block_id : original.value.Ok;
    if (allowance.allowance !== args.amount || allowance.expires_at.length || args.amount >= fee ||
        block !== BigInt(intent.references.block_id) || approved.value.Ok !== BigInt(reservation.block_id) ||
        reservation.reply_witness.request_id !== intent.reservation_binding.request_id ||
        intent.reply_witness.request_id !== intent.request_binding.request_id ||
        (creation && original.value.Ok.canister_id.toText() !== receipt.canister_id)) {
      throw Error("Provisioning reservation or original execution differs from the receipt.");
    }
  }
}

const fileFor = (dir,kind) => join(dir,`lifecycle-${kind}.json`);
export async function readLifecycle(dir,kind) {
  const raw = await readPrivate(fileFor(dir,kind));
  return raw === undefined ? undefined : JSON.parse(raw);
}

async function originalCall(ctx,{method,destination,args,type,actor,review,settle,checkFresh}) {
  const {dir,kind,plan,bindings,canister,neuron} = ctx;
  const identity = {kind,owner:plan.owner.toText(),network:bindings.origin,local:bindings.local,
    creation:bytesHex(plan.creation_id),planDigest:creationPlanDigest(plan),canister:canister ?? null,neuron:neuron ?? null};
  const file = fileFor(dir,kind);
  let entry = await readLifecycle(dir,kind);
  if (entry) {
    if (entry.version !== 1 || Object.keys(identity).some(key => entry[key] !== identity[key]) ||
        !["Prepared","Unknown","Confirmed"].includes(entry.state)) throw Error("Lifecycle receipt has a different operation or creation binding.");
    const argument = IDL.encode([type],[args(entry.review)]);
    validateCreationRequestBinding(entry.binding,{owner:plan.owner,destination,methodName:method,argument});
    if (entry.state === "Prepared" && ctx.block !== undefined) throw Error("The original intent was prepared without dispatch.");
    if (entry.state !== "Prepared") {
      const result = await settle(entry,actor);
      if (entry.state !== "Confirmed") await atomicWrite(file,stringify({...entry,state:"Confirmed",...result}));
      return result;
    }
  } else if (ctx.block !== undefined) {
    throw Error("An original lifecycle intent is required before verifying a supplied block.");
  }
  const terms = entry?.review ?? await review();
  const exact = args(terms);
  const argument = IDL.encode([type],[exact]);
  ctx.authorize({destination,method,argument:bytesHex(argument),dispatch:false});
  const envelope = await ctx.signer.stage({destination,methodName:method,argument});
  const binding = creationRequestBinding({owner:plan.owner,destination,methodName:method,argument,
    nonce:envelope.nonce,ingressExpiry:envelope.ingress_expiry});
  entry = {version:1,...identity,state:"Prepared",review:terms,binding};
  await atomicWrite(file,stringify(entry));
  await checkFresh(terms);
  entry.state = "Unknown";
  await atomicWrite(file,stringify(entry));
  ctx.authorize({destination,method,argument:bytesHex(argument),dispatch:true});
  const proof = await creationFinancialWithWitness(actor,method,exact,binding);
  if (ctx.interrupt) process.kill(process.pid,"SIGKILL");
  const result = await settle(entry,actor,proof);
  await atomicWrite(file,stringify({...entry,state:"Confirmed",...result}));
  return result;
}

export async function transferLifecycle(ctx) {
  const {kind,plan,ledger,canister} = ctx;
  if (!["fund","return","contribute"].includes(kind)) throw Error("Unsupported lifecycle transfer.");
  const [source,to] = transferAccounts(kind,plan,canister);
  const fee = () => ledger.icrc1_fee();
  const balances = () => Promise.all([ledger.icrc1_balance_of(source),ledger.icrc1_balance_of(to)]);
  const args = review => {
    const amount = BigInt(review.amount),charge = BigInt(review.fee),sourceBalance = BigInt(review.sourceBalance);
    const expected = kind === "fund" ? maxDeposit(plan) : kind === "return" ? sourceBalance-charge : contribution;
    if (amount <= 0n || amount !== expected || charge <= 0n || charge > plan.icp_fee_e8s || amount+charge > sourceBalance ||
        (kind === "fund" && (charge !== plan.icp_fee_e8s || BigInt(review.destinationBalance) !== 0n ||
          sourceBalance < amount + contribution + 2n*charge)) ||
        (kind === "contribute" && BigInt(review.destinationBalance) !== plan.stake_e8s)) {
      throw Error("Lifecycle transfer amount, fee or reviewed balance is outside this plan.");
    }
    const memo = hexBytes(sha256Hex(new TextEncoder().encode(`dendrite/lifecycle/v1/${kind}/${creationPlanDigest(plan)}`)));
    return {from_subaccount:source.subaccount,to,fee:[charge],amount,memo:[memo],created_at_time:[BigInt(review.timestamp)]};
  };

  return originalCall(ctx,{method:"icrc1_transfer",destination:ICP_LEDGER_CANISTER_ID,actor:ledger,
    type:creationArgumentTypes.transfer,args,
    async review() {
      if (kind === "fund") await ctx.checkFunding();
      const [[sourceBalance,destinationBalance],charge] = await Promise.all([balances(),fee()]);
      const amount = kind === "fund" ? maxDeposit(plan) : kind === "return" ? sourceBalance-charge : contribution;
      if (kind === "return" && amount <= 0n) throw Error("No unused ICP remains above the actual fee.");
      return {amount:String(amount),fee:String(charge),sourceBalance:String(sourceBalance),
        destinationBalance:String(destinationBalance),timestamp:String(now())};
    },
    async checkFresh(review) {
      if (kind === "fund") await ctx.checkFunding();
      const [[from,destinationBalance],charge] = await Promise.all([balances(),fee()]);
      if (charge !== BigInt(review.fee) || from !== BigInt(review.sourceBalance) ||
          destinationBalance !== BigInt(review.destinationBalance)) throw Error("Balances or fee changed before dispatch. Original intent is still prepared.");
    },
    async settle(entry,actor,proof) {
      let witness = entry.witness;
      let index = entry.block ?? ctx.block;
      if (entry.block !== undefined && ctx.block !== undefined && entry.block !== ctx.block) throw Error("Block differs from the settled original.");
      if (index === undefined) {
        const certified = proof ?? await readCreationRequestWitness(actor,entry.binding);
        const block = certified.value.Ok;
        if (block === undefined) throw Error("Original lifecycle transfer has no certified success. Preserve its original identity.");
        index = String(block);
        witness = certified.witness;
      }
      const exact = args(entry.review);
      verifyLifecycleTransfer(await ctx.readLedgerBlock(index),exact,source);
      const [sourceAfter,destinationAfter] = await balances();
      return {block:index,witness,sourceAccount:plain(source),destinationAccount:plain(to),
        amount:String(exact.amount),fee:String(exact.fee[0]),sourceAfter:String(sourceAfter),destinationAfter:String(destinationAfter),
        requestId:entry.binding.request_id};
    },
  });
}

async function recoveryRead(ctx) {
  await ctx.controller.refresh();
  const {observed} = ctx.controller;
  const phase = outcome(observed.state?.phase);
  if (!["RecoverableTestReady","Recovering","Recovered"].includes(phase) || !observed.running) {
    throw Error("Exact installed bootstrap and recoverable checkpoint are required.");
  }
  return {phase,observed};
}

export async function bootstrapLifecycle(ctx) {
  const {kind,plan,canister,neuron,ledger,governance:nns,bootstrap} = ctx;
  const read = () => recoveryRead(ctx);
  if (kind === "dissolve" && !await readLifecycle(ctx.dir,kind)) {
    const {phase,observed} = await read();
    const timestamp = observed.target?.dissolve_state?.[0]?.WhenDissolvedTimestampSeconds;
    if (phase === "Recovering" && typeof timestamp === "bigint" && !observed.state.pending.length) {
      return {unlock:String(timestamp),unlockUtc:new Date(Number(timestamp)*1000).toISOString(),reconciledExisting:true};
    }
  }
  const collect = async () => {
    const {phase,observed} = await read();
    if (observed.state.pending.length) throw Error("Bootstrap has an unresolved original operation.");
    const target = observed.target;
    if (target?.cached_neuron_stake_e8s !== observed.stakeBalance || observed.stakeBalance < plan.stake_e8s) {
      throw Error("Governance stake differs from the bound Ledger balance.");
    }
    return {phase,observed,target};
  };
  const args = terms => ({revision:plan.revision,step:kind === "dissolve" ? {StartDissolving:null} :
    {Disburse:{expected_amount_e8s:BigInt(terms.amount),expected_fee_e8s:BigInt(terms.fee)}}});
  const prepare = async () => {
    const {phase,observed,target} = await collect();
    if (kind === "dissolve") {
      if (phase !== "RecoverableTestReady" || target.dissolve_state[0]?.DissolveDelaySeconds !== plan.lock_seconds ||
          observed.management.cycles < plan.cycle_reserve) throw Error("Review requires the original undissolved test and adequate cycles.");
      const info = (await nns.get_neuron_info(BigInt(neuron))).Ok;
      if (info?.id?.[0]?.id !== BigInt(neuron) || !info.retrieved_at_timestamp_seconds) throw Error("Current Governance time is unavailable.");
      return {seconds:String(plan.lock_seconds),governanceTime:String(info.retrieved_at_timestamp_seconds)};
    }
    const [result,economics,ledgerFee] = await Promise.all([nns.get_neuron_info(BigInt(neuron)),
      nns.get_network_economics_parameters(),ledger.icrc1_fee()]);
    const info = result.Ok, timestamp = target.dissolve_state[0]?.WhenDissolvedTimestampSeconds;
    if (phase !== "Recovering" || info?.id?.[0]?.id !== BigInt(neuron) || typeof timestamp !== "bigint" ||
        info.retrieved_at_timestamp_seconds < timestamp || info.state !== dissolvedNeuronState ||
        economics.transaction_fee_e8s !== ledgerFee) throw Error("Governance has not independently established unlock and the current fee.");
    const amount = target.cached_neuron_stake_e8s-target.neuron_fees_e8s-ledgerFee;
    if (amount <= 0n) throw Error("Stake does not cover the exact fee.");
    return {amount:String(amount),fee:String(ledgerFee),unlock:String(timestamp)};
  };
  const verifyBlock = async (index,terms) => {
    const op = (await ctx.readLedgerBlock(index)).transaction.operation[0]?.Transfer;
    if (!op || !same(op.from,legacyAccount(governance,stakeAccount(plan,canister).subaccount[0])) ||
        !same(op.to,plan.return_account) || op.amount.e8s !== BigInt(terms.amount) ||
        op.fee.e8s !== BigInt(terms.fee)) throw Error("Disbursement block differs from the reviewed staking and return accounts.");
  };
  return originalCall(ctx,{method:"advance",destination:canister,actor:bootstrap,type:creationArgumentTypes.bootstrapAdvance,args,review:prepare,
    async checkFresh(terms) {
      const latest = await prepare();
      if (kind === "disburse" && stringify(latest) !== stringify(terms)) throw Error("Unlock, amount or fee changed.");
    },
    async settle(entry,actor,proof) {
      let {phase,observed} = await read();
      if (kind === "dissolve") {
        const timestamp = observed.target?.dissolve_state[0]?.WhenDissolvedTimestampSeconds;
        const earliest = BigInt(entry.review.governanceTime)+plan.lock_seconds;
        if (phase !== "Recovering" || typeof timestamp !== "bigint" || timestamp < earliest ||
            observed.state.pending.length || entry.unlock !== undefined && entry.unlock !== String(timestamp)) {
          throw Error("Original dissolution is unresolved. Do not issue a replacement.");
        }
        return {unlock:String(timestamp),unlockUtc:new Date(Number(timestamp)*1000).toISOString(),
          requestId:entry.binding.request_id,witness:proof?.witness ?? entry.witness};
      }
      if (phase !== "Recovered" && ctx.block !== undefined) {
        await verifyBlock(ctx.block,entry.review);
        const reconcile = {revision:plan.revision,step:{ReconcileDisbursement:BigInt(ctx.block)}};
        ctx.authorize({destination:canister,method:"advance",argument:bytesHex(IDL.encode([creationArgumentTypes.bootstrapAdvance],[reconcile])),
          dispatch:true,reconcile:true});
        await actor.advance(reconcile);
        ({phase,observed} = await read());
      }
      const index = observed.state.disbursement_block[0];
      if (phase !== "Recovered" || index === undefined || observed.state.pending.length ||
          ctx.block !== undefined && String(index) !== ctx.block || entry.block !== undefined && entry.block !== String(index)) {
        throw Error("Original stake disbursement is unresolved. Preserve the original intent and reconcile the Ledger block.");
      }
      await verifyBlock(index,entry.review);
      const id = BigInt(neuron);
      const [stakeAfter,destinationAfter,neuronInfo] = await Promise.all([
        ledger.icrc1_balance_of(stakeAccount(plan,canister)),ledger.icrc1_balance_of(defaultAccount(plan.owner)),
        nns.get_neuron_info(id),
      ]);
      if (stakeAfter !== 0n) throw Error("Original disbursement block is verified but the staking balance is not zero.");
      const neuronGone = neuronInfo.Err?.error_type === governanceNotFound;
      if (!neuronGone) {
        const {full_neurons: neurons} = await nns.list_neurons({neuron_ids:[id],include_neurons_readable_by_caller:false,
          include_empty_neurons_readable_by_caller:[true],include_public_neurons_in_full_neurons:[true],
          page_number:[0n],page_size:[1n],neuron_subaccounts:[]});
        const [target] = neurons;
        if (neuronInfo.Ok?.id?.[0]?.id !== id || neurons.length !== 1 || target.id?.[0]?.id !== id ||
            target.controller[0]?.toText() !== canister || !same(target.account,stakeAccount(plan,canister).subaccount[0]) ||
            target.cached_neuron_stake_e8s !== 0n) {
          throw Error("Original disbursement block is verified but Governance has not confirmed the final stake.");
        }
      }
      return {block:String(index),amount:entry.review.amount,fee:entry.review.fee,stakeAfter:String(stakeAfter),
        destinationAfter:String(destinationAfter),governanceStake:neuronGone ? "neuron absent" : "0",
        requestId:entry.binding.request_id,witness:proof?.witness ?? entry.witness};
    },
  });
}
