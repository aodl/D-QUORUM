import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {extname,join} from "node:path";
import {Actor, Cbor, Certificate, HttpAgent, lookup_path, lookupResultToBuffer, reconstruct} from "@icp-sdk/core/agent";
import {IDL} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {idlFactory as governanceIdl} from "../../src/declarations/nns-governance/nns-governance.did.js";
import {CMC_CANISTER_ID, CYCLES_LEDGER_CANISTER_ID, ICP_LEDGER_CANISTER_ID, NNS_GOVERNANCE_CANISTER_ID} from "../../canisters/dendrite/web/src/auth.js";
import {conversionCost} from "../../canisters/dendrite/web/src/creation-cost.js";
import {createCreationPlan, creationPlanDigest, natString, parseCreationPlan, planJson} from "../../canisters/dendrite/web/src/creation-plan.js";
import {bytesHex, fundingSubaccount, legacyAccount, sha256Hex, validateLegacyAccount} from "../../canisters/dendrite/web/src/creation-accounts.js";
import {createDfxSigner, dfxAccount} from "./dfx-signing.mjs";
import {atomicWrite, readPrivate} from "./journal.mjs";

export const bootstrapSha256 = "1c549d159f28a9bc124d09aa7191c4150ceb221cc3e47c98e17f24f0488f9afa";
export const qualifiedSource = "7367146c2e63277f545212560b1a2d12d640f021";
export const allocation = 2_000_000_000_000n;
export const mainnet = Object.freeze({
  host:"https://icp-api.io", origin:"https://hp4av-oiaaa-aaaar-qcaha-cai.icp0.io",
  canisterId:"hp4av-oiaaa-aaaar-qcaha-cai", local:false,
});
export const managerId = 16459595263909468577n;
const maxEnvelope = 600_000_000n;
const query = (arg,ret) => IDL.Func(arg,ret,["query"]);
const rateType = IDL.Record({timestamp_seconds:IDL.Nat64,xdr_permyriad_per_icp:IDL.Nat64});
const economy = "get_network_economics_parameters";
const methods = ["get_neuron_info", "list_neurons", economy];
const allGovernanceMethods = new Map(governanceIdl({IDL})._fields);
const {Ok: publicNeuronInfo,Err: governanceError} =
  Object.fromEntries(allGovernanceMethods.get("get_neuron_info").retTypes[0]._fields);
const recoveryNeuronInfo = IDL.Variant({
  Ok:IDL.Record({...Object.fromEntries(publicNeuronInfo._fields),state:IDL.Int32}),
  Err:governanceError,
});
export function governanceReader(agent) {
  return actor(agent,NNS_GOVERNANCE_CANISTER_ID,Object.fromEntries(methods.map(name => {
    const {argTypes,retTypes} = allGovernanceMethods.get(name);
    return [name,query(argTypes,name === "get_neuron_info" ? [recoveryNeuronInfo] : retTypes)];
  })));
}
function actor(agent,canisterId,methods) {
  return Actor.createActor(() => IDL.Service(methods),{agent,canisterId});
}
export const stringify = value => JSON.stringify(value,(_,v) => typeof v === "bigint" ? v.toString() : v,2) + "\n";

export async function artifact(file) {
  if (extname(file) !== ".wasm") throw Error("Supply the exact qualified bootstrap Wasm file.");
  const handle = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== 1455731) throw Error("Wrong qualified bootstrap file or byte count.");
    const wasm = await handle.readFile();
    if (wasm.length !== 1455731 || sha256Hex(wasm) !== bootstrapSha256) {
      throw Error("Bootstrap bytes do not match the qualified canonical artifact.");
    }
    return {wasm,manifest:{sha256:bootstrapSha256,bytes:wasm.length,wasm_path:"qualified-bootstrap"}};
  } finally {
    await handle.close();
  }
}

export async function checkManager(nns, principal, id) {
  const req = {neuron_ids:[id],include_neurons_readable_by_caller:false,include_empty_neurons_readable_by_caller:[false],
    include_public_neurons_in_full_neurons:[true],page_number:[0n],page_size:[1n],neuron_subaccounts:[]};
  const [info,pub,restricted] = await Promise.all([
    nns.get_neuron_info(id), nns.list_neurons(req),
    nns.list_neurons({...req,include_public_neurons_in_full_neurons:[false]}),
  ]);
  const [n] = pub.full_neurons;
  const name = info.Ok?.known_neuron_data?.[0]?.name;
  if (!name || info.Ok.id?.[0]?.id !== id || info.Ok.visibility?.[0] !== 2 ||
      pub.full_neurons.length !== 1 || n?.id?.[0]?.id !== id || n.visibility?.[0] !== 2 ||
      !n.controller[0] || !Array.isArray(n.hot_keys)) {
    throw Error("Governance did not return the exact public known manager.");
  }
  const isController = n.controller[0].toText() === principal.toText();
  const isHotkey = n.hot_keys.some(key => key.toText() === principal.toText());
  const accessible = restricted.full_neurons.length === 1 && restricted.full_neurons[0]?.id?.[0]?.id === id;
  if (restricted.full_neurons.length > 1 || accessible !== (isController || isHotkey)) {
    throw Error("Manager authority evidence is inconsistent.");
  }
  return {id,name,isController,isHotkey,hotkeysInUse:n.hot_keys.length,accessible};
}

export function operatorReturnAccount(principal, value, allowSignerDefault=false) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) {
    throw Error("Supply the operator's public 64-character ICP return account.");
  }
  const address = bytesHex(validateLegacyAccount(value.toLowerCase()));
  if (!allowSignerDefault && address === bytesHex(legacyAccount(principal))) {
    throw Error("The return destination must differ from the dfx signer's default account.");
  }
  return address;
}

export function verifyFundingTransfer(approval, quoted, transfer) {
  const deposit = BigInt(approval.fundingDepositE8s);
  if (!transfer || bytesHex(transfer.from) !== approval.fundingSourceAccount ||
      bytesHex(transfer.to) !== approval.fundingAccount || transfer.amount.e8s !== deposit ||
      transfer.fee.e8s !== quoted.quote.externalFundingFee) {
    throw Error("The original funding block does not match its approved account, amount and fee.");
  }
  const acceptedDebit = approval.acceptedRecordedWalletDebitE8s;
  if (acceptedDebit !== undefined && acceptedDebit !== String(deposit+transfer.fee.e8s)) {
    throw Error("The approved historical wallet debit differs from the funding block.");
  }
  if (deposit > quoted.funding.maximumDeposit && acceptedDebit === undefined) {
    throw Error("The deposit exceeds the workflow ceiling and has no separate overfunding approval.");
  }
  return deposit;
}

export async function readMainnetDraft(dir,principal,returnAccount) {
  const raw = await readPrivate(join(dir,"mainnet-draft.json"));
  if (raw === undefined) throw Error("The reviewed first-run draft is missing.");
  const plan = parseCreationPlan(JSON.parse(raw),mainnet);
  const address = operatorReturnAccount(principal,returnAccount,true);
  if (plan.owner.toText() !== principal.toText() || bytesHex(plan.return_account) !== address ||
      bytesHex(plan.bootstrap_sha256) !== bootstrapSha256 || plan.managers.length !== 1 ||
      plan.managers[0] !== managerId || !("RecoverableTest" in plan.profile) || plan.provision_cycles !== allocation) {
    throw Error("The saved draft differs from the approved mainnet bindings.");
  }
  const subaccount = fundingSubaccount(principal,plan.creation_id);
  const fundingAccount = bytesHex(legacyAccount(principal,subaccount));
  const maximumDeposit = plan.stake_e8s+plan.funding_budget_e8s+2n*plan.icp_fee_e8s;
  const maximumWalletDebit = maximumDeposit+plan.icp_fee_e8s;
  if (fundingAccount === address || maximumWalletDebit+2n*plan.icp_fee_e8s > maxEnvelope) {
    throw Error("The reviewed accounts or wallet ceiling are outside the first-run bounds.");
  }
  return {plan,subaccount,creationId:bytesHex(plan.creation_id),planDigest:creationPlanDigest(plan),
    funding:{legacy:fundingAccount,maximumDeposit},return:{legacy:address},
    quote:{externalFundingFee:plan.icp_fee_e8s,maximumWalletDebit}};
}

async function verifyConversionRate(response,agent) {
  const cmcId = Principal.fromText(CMC_CANISTER_ID);
  const certificate = await Certificate.create({certificate:Uint8Array.from(response.certificate),rootKey:agent.rootKey,
    principal:{canisterId:cmcId},agent});
  const tree = Cbor.decode(response.hash_tree);
  const commitment = lookupResultToBuffer(certificate.lookup_path(["canister",cmcId.toUint8Array(),"certified_data"]));
  const rateLeaf = lookupResultToBuffer(lookup_path(["ICP_XDR_CONVERSION_RATE"],tree));
  if (!commitment || bytesHex(commitment) !== bytesHex(await reconstruct(tree)) ||
      !rateLeaf || bytesHex(rateLeaf) !== bytesHex(IDL.encode([rateType],[response.data]))) {
    throw Error("The certified CMC witness does not bind the quoted rate.");
  }
}
export async function certifiedConversionRate(agent) {
  const cmc = actor(agent,CMC_CANISTER_ID,{get_icp_xdr_conversion_rate:query([],[
    IDL.Record({data:rateType, hash_tree:IDL.Vec(IDL.Nat8),certificate:IDL.Vec(IDL.Nat8)}),
  ])});
  const response = await cmc.get_icp_xdr_conversion_rate();
  await verifyConversionRate(response,agent);
  return response;
}

export async function setupMainnet({principal,manifest,dir,returnAccount,quoteOnly=false,requireDraft=false,
  allowSignerDefault=false,maximumWalletDebitE8s}) {
  const address = quoteOnly ? undefined : operatorReturnAccount(principal,returnAccount,allowSignerDefault || requireDraft);
  const signerReturn = address === bytesHex(legacyAccount(principal));
  const walletLimit = maximumWalletDebitE8s === undefined ? undefined : natString(maximumWalletDebitE8s,{nonzero:true});
  const draftPath = join(dir,"mainnet-draft.json");
  const draftJson = quoteOnly ? undefined : await readPrivate(draftPath);
  if (requireDraft && draftJson === undefined) throw Error("The reviewed first-run draft is missing.");
  const savedPlan = draftJson === undefined ? undefined : parseCreationPlan(JSON.parse(draftJson),mainnet);
  if (savedPlan && bytesHex(savedPlan.return_account) !== address) {
    throw Error("This draft has a different fixed return account. Use a new unfunded state directory.");
  }
  const {host} = mainnet;
  const readFetch = (url,opts) => {
    const u = new URL(url);
    if (u.origin !== host || !/^\/api\/v3\/(canister|subnet)\/[a-z0-9-]+\/(query|read_state)$/.test(u.pathname)) {
      throw Error("Unexpected request in read-only mainnet setup.");
    }
    return fetch(u,{...opts,redirect:"error"});
  };
  const publicAgent = await HttpAgent.create({host,fetch:readFetch,retryTimes:0,verifyQuerySignatures:true});
  const signer = createDfxSigner({principal,rootKey:publicAgent.rootKey,permit:({type,destination,method}) => {
    if (type !== "query" || destination !== NNS_GOVERNANCE_CANISTER_ID || !methods.includes(method)) {
      throw Error("This mode can only sign read-only Governance queries.");
    }
  }});
  const agent = await HttpAgent.create({host,identity:signer,fetch:readFetch,retryTimes:0,verifyQuerySignatures:true});
  const nns = governanceReader(agent);
  const ledgerReads = {icrc1_fee:query([],[IDL.Nat]),icrc1_balance_of:query([
    IDL.Record({owner:IDL.Principal,subaccount:IDL.Opt(IDL.Vec(IDL.Nat8))}),
  ],[IDL.Nat])};
  const icp = actor(publicAgent,ICP_LEDGER_CANISTER_ID,ledgerReads);
  const cycles = actor(publicAgent,CYCLES_LEDGER_CANISTER_ID,ledgerReads);
  const [manager,economics,fee,cyclesFee,response] = await Promise.all([
    checkManager(nns,principal,managerId),nns[economy](),icp.icrc1_fee(),cycles.icrc1_fee(),certifiedConversionRate(publicAgent),
  ]);
  if (!quoteOnly && !manager.accessible) throw Error("The qualified bootstrap requires current controller or hotkey authority on the manager.");
  const rate = response.data;
  const now = new Date();
  const age = BigInt(Math.floor(now.getTime()/1000)) - rate.timestamp_seconds;
  if (age < -300n || age > 300n) throw Error("The latest on-chain CMC quote is outside the qualified 300-second window.");
  if (fee !== economics.transaction_fee_e8s) throw Error("Governance and ICP Ledger fees disagree.");
  const stake = economics.neuron_minimum_stake_e8s;
  const cost = conversionCost(allocation,{rate,fee,cyclesFee});
  const quotedCap = cost.current+(cost.current+19n)/20n;
  const walletCap = walletLimit === undefined ? quotedCap : walletLimit-stake-3n*fee;
  const cap = savedPlan?.funding_budget_e8s ?? (walletCap < quotedCap ? walletCap : quotedCap);
  if (cost.current > cap || walletLimit !== undefined && cap > walletCap) {
    throw Error("The fresh conversion or saved draft exceeds the proposed wallet ceiling.");
  }
  if (!signer.fingerprint) throw Error("The signed manager reads did not establish the caller.");
  const deposit = stake+cost.current+2n*fee;
  const maxDeposit = stake+cap+2n*fee;
  const maxDebit = maxDeposit+fee;
  const conservativeMax = maxDebit+fee+economics.transaction_fee_e8s;
  if (conservativeMax > maxEnvelope) throw Error("The first-run bound exceeds the provisional envelope.");
  const evidence = {qualifiedSource,bootstrapSha256,observedAt:now.toISOString(),principal:principal.toText(),
    publicKeySha256:signer.fingerprint,manager,
    quote:{publishedAt:new Date(Number(rate.timestamp_seconds)*1000).toISOString(),ageSeconds:age,rate:rate.xdr_permyriad_per_icp,
      allocation,cyclesFeePerOperation:cyclesFee,cyclesFees:3n*cyclesFee,currentConversion:cost.amount,
      nonRefundableAtQuote:cost.amount+5n*fee,
      maximumConversionIncludingIcpFees:cap,stake,icpFeePerOperation:fee,
      setupFees:4n*fee,requiredDeposit:deposit,maximumDeposit:maxDeposit,externalFundingFee:fee,
      unusedIcpReturnFee:fee,stakeReturnFee:economics.transaction_fee_e8s,
      stakeAfterUnlockAndFee:stake-economics.transaction_fee_e8s,
      recoverableUnusedIcpAtMaxFunding:maxDeposit-deposit > fee ? maxDeposit-deposit-fee : 0n,
      walletDebitAtQuote:deposit+fee,maximumWalletDebit:maxDebit,conservativeMax,
      aggregateProvisionalCeiling:maxEnvelope,plannedManagerProposalFees:0n},
    mainnetWrites:0};
  if (quoteOnly) {
    await atomicWrite(join(dir,"mainnet-quote.json"),stringify(evidence));
    return evidence;
  }

  const plan = savedPlan ?? createCreationPlan({profile:"RecoverableTest",managers:[managerId],stakeE8s:stake,
    ledgerFeeE8s:fee,provisionE8s:cap,provisionCycles:allocation,returnAccount:address},principal,mainnet,manifest);
  if (plan.owner.toText() !== principal.toText() || bytesHex(plan.return_account) !== address ||
      bytesHex(plan.bootstrap_sha256) !== bootstrapSha256 || plan.stake_e8s !== stake ||
      plan.icp_fee_e8s !== fee || plan.managers.length !== 1 || plan.managers[0] !== managerId ||
      !("RecoverableTest" in plan.profile) || plan.provision_cycles !== allocation) {
    throw Error("The saved draft differs from the current minimum, fee or approved bindings.");
  }
  const subaccount = fundingSubaccount(principal,plan.creation_id);
  const fundingAccount = bytesHex(legacyAccount(principal,subaccount));
  const account = {owner:principal,subaccount:[subaccount]};
  const [separateFunding,balance,cyclesBalance,signerReturnEvidence] = await Promise.all([
    dfxAccount(principal,subaccount),icp.icrc1_balance_of(account),cycles.icrc1_balance_of(account),
    signerReturn ? Promise.all([dfxAccount(principal),icp.icrc1_balance_of({owner:principal,subaccount:[]})]) : undefined,
  ]);
  if (separateFunding !== fundingAccount || fundingAccount === address) {
    throw Error("The independently derived funding account must differ from the return destination.");
  }
  if (signerReturn && signerReturnEvidence[0] !== address) {
    throw Error("dfx did not independently derive the signer’s default return account.");
  }
  if (savedPlan === undefined) {
    if (balance !== 0n || cyclesBalance !== 0n) throw Error("A new draft's funding account must be unfunded.");
    await atomicWrite(draftPath,stringify(planJson(plan)));
  }
  Object.assign(evidence,{
    creationId:bytesHex(plan.creation_id),planDigest:creationPlanDigest(plan),
    funding:{owner:principal.toText(),subaccount:bytesHex(subaccount),legacy:fundingAccount,balance,cyclesBalance,
      requiredDeposit:deposit,maximumDeposit:maxDeposit},
    return:{legacy:address,source:"operator",checksumVerified:true,...(signerReturn ?
      {owner:principal.toText(),subaccount:"default",balance:signerReturnEvidence[1],dfxVerified:true} : {})},
  });
  await atomicWrite(join(dir,"mainnet-readonly.json"),stringify(evidence));
  return evidence;
}
