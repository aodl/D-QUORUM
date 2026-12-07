import {spawn} from "node:child_process";
import {extname,resolve,join} from "node:path";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {parseArgs} from "node:util";
import {HttpAgent} from "@icp-sdk/core/agent";
import {IDL} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {createAnonymousActor} from "../../canisters/dendrite/web/src/actor.js";
import {CMC_CANISTER_ID, CYCLES_LEDGER_CANISTER_ID, ICP_LEDGER_CANISTER_ID, NNS_GOVERNANCE_CANISTER_ID} from "../../canisters/dendrite/web/src/auth.js";
import {newCreationReceipt,exportCreationReceipt} from "../../canisters/dendrite/web/src/creation-receipt.js";
import {createCreationController} from "../../canisters/dendrite/web/src/creation-controller.js";
import {bytesHex} from "../../canisters/dendrite/web/src/creation-accounts.js";
import {creationArgumentTypes, creationFinancialWithWitness, creationRequestBinding, encodeBootstrapPlan, provisioningActorsForAgent,
  readCreationLedgerBlock, readCreationStakeBalance} from "../../canisters/dendrite/web/src/creation-protocol.js";
import {createDfxSigner, dfxPrincipal} from "./dfx-signing.mjs";
import {fileJournal,privateDirectory,readPrivate} from "./journal.mjs";
import {artifact,certifiedConversionRate,checkManager,governanceReader,mainnet,managerId,readMainnetDraft,setupMainnet,stringify,verifyFundingTransfer} from "./setup.mjs";

const {positionals:[command],values} = parseArgs({allowPositionals:true,options:{
  state:{type:"string"}, bootstrap:{type:"string"}, service:{type:"string"}, port:{type:"string"},
  manager:{type:"string"}, creation:{type:"string"}, approval:{type:"string"}, interrupt:{type:"boolean"},
  "return-account":{type:"string"}, "allow-signer-default-return":{type:"boolean"}, "max-wallet-debit-e8s":{type:"string"},
}});
const commands = ["quote-mainnet","setup-mainnet","review-local","run-local","refresh-local","run-mainnet","reconcile-mainnet","reconcile-local"];
const variant = value => Object.keys(value ?? {})[0];

async function withJournalLock(dir, operation) {
  const handle = await open(join(dir,".lock"),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,0o600);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      throw Error("Invalid receipt lock file.");
    }
    // Linux flock locks the inherited open file description. Retaining handle
    // keeps the lock across the complete workflow, including receipt renames.
    await new Promise((resolve,reject) => {
      const child = spawn("flock",["--exclusive","--nonblock","--conflict-exit-code","75","3"],
        {stdio:["ignore","ignore","ignore",handle.fd]});
      child.once("error",reject);
      child.once("exit",code => {
        if (code === 0) resolve();
        else reject(Error(code === 75 ? "This receipt directory is already in use." : "Could not lock the receipt directory."));
      });
    });
    return await operation();
  } finally {
    await handle.close();
  }
}

function localBindings() {
  const port = values.port ?? "4943";
  if (!values.service || !["4943","4944"].includes(port) || !/^[1-9][0-9]{0,19}$/.test(values.manager ?? "")) {
    throw Error("Local commands require --service <canister> and --manager <neuron>; use port 4943 or 4944.");
  }
  const canisterId = Principal.fromText(values.service).toText();
  return {canisterId,host:"http://127.0.0.1:"+port,origin:`http://${canisterId}.localhost:${port}`,local:true};
}

async function approvedMainnetRun(dir,principal,{reconcileOnly}) {
  if (!values.approval || values.interrupt || !/^[0-9a-f]{64}$/.test(values.creation ?? "")) {
    throw Error("Mainnet execution requires the reviewed creation ID and a separately approved funding record.");
  }
  if (extname(values.approval) !== ".json") throw Error("The mainnet approval record must be JSON.");
  const raw = await readPrivate(resolve(values.approval));
  if (raw === undefined) throw Error("The separately approved funding record is missing.");
  const approval = JSON.parse(raw);
  const quoted = await readMainnetDraft(dir,principal,approval.returnAccount);
  if (values.creation !== quoted.creationId || approval.planDigest !== quoted.planDigest ||
      approval.fundingAccount !== quoted.funding.legacy || approval.returnAccount !== quoted.return.legacy ||
      approval.maximumWalletDebitE8s !== String(quoted.quote.maximumWalletDebit) ||
      !/^(0|[1-9][0-9]{0,19})$/.test(approval.fundingBlock ?? "") ||
      !/^[0-9a-f]{64}$/.test(approval.fundingSourceAccount ?? "") ||
      !/^[1-9][0-9]{0,19}$/.test(approval.fundingDepositE8s ?? "")) {
    throw Error("The approved funding record differs from the verified plan, accounts or maximum debit.");
  }
  if (!reconcileOnly) {
    const block = await readCreationLedgerBlock(BigInt(approval.fundingBlock),{...mainnet,fetchRootKey:false});
    verifyFundingTransfer(approval,quoted,block.transaction.operation?.[0]?.Transfer);
  }
  return quoted;
}

async function runWorkflow(dir,signed,principal) {
  const live = ["run-mainnet","reconcile-mainnet"].includes(command);
  const reconcileOnly = ["reconcile-local","reconcile-mainnet"].includes(command);
  if (reconcileOnly && values.interrupt) throw Error("Reconciliation does not dispatch financial requests.");
  const approval = live ? await approvedMainnetRun(dir,principal,{reconcileOnly}) : undefined;
  const bindings = live ? mainnet : localBindings();
  const manager = live ? managerId : BigInt(values.manager);
  const config = {...bindings,fetchRootKey:bindings.local};
  const workflowFetch = (url,init) => {
    const u = new URL(url);
    if (u.origin !== bindings.host) throw Error("The request escaped the configured replica.");
    return fetch(u,{...init,redirect:"error"});
  };
  let controller;
  const base = await HttpAgent.create({host:bindings.host,shouldFetchRootKey:config.fetchRootKey,fetch:workflowFetch,retryTimes:0});
  const signer = createDfxSigner({principal,rootKey:base.rootKey,permit({type,destination,method,arg,staging}) {
    const receipt = controller?.receipt;
    const plan = controller?.plan;
    const c = receipt?.canister_id;
    const reads = {
      [NNS_GOVERNANCE_CANISTER_ID]:["get_neuron_info","list_neurons","get_network_economics_parameters"],
      [ICP_LEDGER_CANISTER_ID]:["query_blocks","icrc1_fee","icrc1_balance_of","icrc2_allowance"],
      [CYCLES_LEDGER_CANISTER_ID]:["icrc1_fee","icrc1_balance_of","icrc2_allowance"],
      [CMC_CANISTER_ID]:["get_icp_xdr_conversion_rate"],
    };
    if (reads[destination]?.includes(method) && (destination !== NNS_GOVERNANCE_CANISTER_ID || type === "query")) return;
    if (type === "call" && !reconcileOnly && plan) {
      const encoded = bytesHex(new Uint8Array(arg));
      const intents = receipt.intents.filter(i => i.destination === destination);
      if (method === "notify_mint_cycles" && intents.some(i => i.kind === "ConvertCycles" &&
          i.state === "Unknown" && i.argument === encoded)) return;
      const writes = {
        [ICP_LEDGER_CANISTER_ID]:["icrc2_approve","icrc1_transfer"],
        [CYCLES_LEDGER_CANISTER_ID]:["icrc2_approve","create_canister"],
      };
      if (writes[destination]?.includes(method) && (staging || intents.some(i => i.state === "Unknown" &&
          (method === "icrc2_approve" ? i.dispatch_reservation?.argument === encoded :
            (method === "create_canister" ? i.kind === "CreateCanister" : ["PayConversion","PayStake"].includes(i.kind)) &&
            i.argument === encoded)))) return;
      if (c && destination === c) {
        if (method === "status" && IDL.decode([IDL.Nat64],arg)[0] === plan.revision) return;
        if (method === "advance") {
          const {revision,step} = IDL.decode([creationArgumentTypes.bootstrapAdvance],arg)[0];
          if (revision === plan.revision && ["Claim","Configure"].includes(variant(step))) return;
        }
      }
      if (c && destination === "aaaaa-aa") {
        if (method === "canister_status" && IDL.decode([creationArgumentTypes.canister],arg)[0].canister_id.toText() === c) return;
        if (method === "install_code") {
          const request = IDL.decode([creationArgumentTypes.install],arg)[0];
          if (request.canister_id.toText() === c && variant(request.mode) === "install" &&
              !request.sender_canister_version.length && Buffer.from(request.wasm_module).equals(signed.wasm) &&
              Buffer.from(request.arg).equals(Buffer.from(encodeBootstrapPlan(plan)))) return;
        }
      }
    }
    throw Error("Request is outside the RecoverableTest signer policy.");
  }});
  const agent = await HttpAgent.create({host:bindings.host,rootKey:base.rootKey,identity:signer,retryTimes:0,
    verifyQuerySignatures:true,fetch:workflowFetch});
  const governance = governanceReader(agent);
  // Attest with an offline-only dfx capture. Historical ingress lookup must
  // also work while Governance reads are unavailable.
  await signer.transformRequest({body:{request_type:"query",canister_id:Principal.fromText(NNS_GOVERNANCE_CANISTER_ID),
    method_name:"get_neuron_info",arg:IDL.encode([IDL.Nat64],[manager]),sender:principal}});
  if (!signer.fingerprint) throw Error("Could not attest the current dfx signer.");
  const service = await createAnonymousActor({...config,agentOptions:{fetch:workflowFetch,retryTimes:0}});
  const validate = () => {
    if (!signer.fingerprint) throw Error("The current dfx signer is unverified.");
  };
  const session = Object.freeze({principal,validate});
  const journal = fileJournal(dir,bindings);
  controller = createCreationController({bindings,journal,getSession:()=>session,getNnsActor:()=>governance,getService:()=>service,
    transport:{
      recoverableHeadless:true,
      readConversionRate:live ? () => certifiedConversionRate(base) : undefined,
      bootstrapManifest:signed.manifest,
      fetchBootstrap:async path => {
        if (path !== signed.manifest.wasm_path) throw Error("This runner accepts only the exact qualified bootstrap.");
        return new Response(signed.wasm);
      },
      authFactory:(profile,bootstrapCanisterId) => ({
        signIn:async () => Object.freeze({...session,profile,bootstrapCanisterId}),
        signOut:async () => {},
      }),
      actorsFactory:profile => provisioningActorsForAgent(profile,agent),
      prepareBinding:async args => {
        const envelope = await signer.stage(args);
        return creationRequestBinding({...args,nonce:envelope.nonce,ingressExpiry:envelope.ingress_expiry});
      },
      financialWithWitness:async (...args) => {
        const proof = await creationFinancialWithWitness(...args);
        const pending = controller.receipt.intents.find(intent => intent.state === "Unknown");
        if (bindings.local && values.interrupt && pending?.kind === "PayConversion" && args[1] === "icrc1_transfer" && proof.value.Ok !== undefined) {
          process.kill(process.pid,"SIGKILL");
          await new Promise(() => {});
        }
        return proof;
      },
      readLedgerBlock:index => readCreationLedgerBlock(index,config),
      readStakeBalance:(canister,nonce) => readCreationStakeBalance(canister,nonce,config),
    }});
  const checkJournal = () => {
    if (controller.journalError) throw Error("Receipt storage failed. No further operation is permitted.");
  };
  const saved = await journal.list(principal.toText());
  if (command === "review-local") {
    if (saved.length) throw Error("A local plan already exists in this receipt directory.");
    await controller.review({profile:"RecoverableTest",managers:[manager]});
    checkJournal();
    return {creationId:controller.receipt.plan.creation_id,planDigest:controller.receipt.plan_digest,funding:controller.fundingAccount(),
      stake:controller.plan.stake_e8s,fee:controller.plan.icp_fee_e8s,provisioningCap:controller.plan.funding_budget_e8s};
  }
  const row = saved.find(entry => entry.id === values.creation);
  if (!row && approval && !saved.length && !reconcileOnly) {
    const role = await checkManager(governance,principal,manager);
    if (!role.accessible) throw Error("The qualified bootstrap requires current controller or hotkey authority on the manager.");
    await controller.import(exportCreationReceipt(newCreationReceipt(approval.plan,{capped:true})));
  } else {
    if (!row || row.recoveryOnly) throw Error("Pass the exact --creation ID from the file journal.");
    await controller.import(row.json,{stored:row});
  }
  if (approval && controller.receipt.plan_digest !== approval.planDigest) {
    throw Error("Journal and approved mainnet plan differ.");
  }
  if (variant(controller.plan.profile) !== "RecoverableTest" || controller.plan.managers[0] !== manager ||
      bytesHex(controller.plan.bootstrap_sha256) !== signed.manifest.sha256 ||
      controller.receipt.bootstrap_upgrade || controller.receipt.proposed_plan || controller.receipt.sealed_witness ||
      controller.receipt.intents.some(i => !["PayConversion","ConvertCycles","CreateCanister","PayStake"].includes(i.kind))) {
    throw Error("The imported receipt is outside the RecoverableTest workflow.");
  }
  checkJournal();
  await controller.connect("FundProvisioning");
  if (command === "run-local" || live || reconcileOnly) {
    const pending = controller.receipt.intents.find(intent => ["Unknown","Prepared"].includes(intent.state));
    if (pending?.state === "Prepared" && !["ConvertCycles","PayConversion","CreateCanister","PayStake"].includes(pending.kind)) {
      throw Error("The last process saved a Prepared operation. Inspect its exact identity before proceeding.");
    }
    if (pending?.kind === "ConvertCycles" && !reconcileOnly) await controller.reconcileConversion();
    else if (pending && ["PayConversion","CreateCanister","PayStake"].includes(pending.kind)) await controller.readOriginalFinancialReply();
    else if (pending && !reconcileOnly) throw Error("An unresolved operation needs separate reconciliation.");
    checkJournal();
    if (reconcileOnly) return {creationId:controller.receipt.plan.creation_id,planDigest:controller.receipt.plan_digest,
      canister:controller.receipt.canister_id,neuron:controller.receipt.neuron_id,
      intents:controller.receipt.intents.map(({kind,state,references})=>({kind,state,references}))};

    for (let i=0;i<36;i++) {
      if (controller.receipt.canister_id && !controller.hasCapability("ManageBootstrap")) {
        await controller.connect("ManageBootstrap");
        await controller.connect("CallBootstrap");
      }
      await controller.refresh();
      checkJournal();
      const {receipt,observed,plan} = controller;
      const phase = variant(observed.state?.phase);
      if (phase === "RecoverableTestReady") break;
      if (!receipt.canister_id) await controller.prepareProvisioning();
      else if (!observed.system?.moduleHash) await controller.install();
      else if (observed.stopped) throw Error("The exact controller is stopped.");
      else if (phase === "AwaitingStake") {
        if (observed.stakeBalance >= plan.stake_e8s) await controller.advance({Claim:null});
        else await controller.prepareStakePayment();
      } else if (phase === "Configuring") await controller.advance({Configure:null});
      else throw Error("Unexpected local bootstrap phase; preserve the original receipt.");
      checkJournal();
      if (controller.prepared) await controller.dispatch({setup:true,confirmed:true});
      checkJournal();
    }
    if (variant(controller.observed.state?.phase) !== "RecoverableTestReady") throw Error("The run did not reach the recoverable checkpoint.");
  } else {
    if (!controller.receipt.neuron_id) throw Error("Only an already claimed local neuron can refresh stake.");
    await controller.connect("ManageBootstrap");
    await controller.connect("CallBootstrap");
    await controller.refresh();
    checkJournal();
    await controller.advance({Claim:null});
    await controller.refresh();
    checkJournal();
  }
  const owner = principal.toText();
  const {receipt,observed,plan} = controller;
  const target = observed.target;
  const following = target.followees.filter(([,entry]) => entry.followees.length);
  if (target.visibility[0] !== 2 || target.hot_keys.length || following.length !== 1 ||
      following[0][0] !== 1 || following[0][1].followees.length !== 1 ||
      following[0][1].followees[0].id !== manager ||
      target.dissolve_state[0]?.DissolveDelaySeconds !== plan.lock_seconds ||
      observed.state.pending.length || observed.stakeBalance !== target.cached_neuron_stake_e8s ||
      (command === "refresh-local" ? observed.stakeBalance < plan.stake_e8s : observed.stakeBalance !== plan.stake_e8s)) {
    throw Error("Independent Governance or Ledger readback differs from the reviewed test checkpoint.");
  }
  return {principal:owner,publicKeySha256:signer.fingerprint,creationId:receipt.plan.creation_id,
    canister:receipt.canister_id,neuron:receipt.neuron_id,phase:variant(observed.state.phase),
    controller:observed.system.controllers.map(p=>p.toText()),wasm:bytesHex(observed.system.moduleHash),
    cycleBalance:observed.management.cycles,fundingBalance:observed.fundingBalance,verifierError:observed.verifierError,
    stakeAccount:controller.stakingAccount(),ledgerStake:observed.stakeBalance,
    governanceStake:observed.target.cached_neuron_stake_e8s,returnAccount:receipt.plan.return_account,
    intents:receipt.intents.map(({kind,state,request_binding,references})=>({kind,state,requestId:request_binding?.request_id,references}))};
}

try {
  if (!commands.includes(command) || !values.state || !values.bootstrap) {
    throw Error("Usage: node create.mjs <quote-mainnet|setup-mainnet|review-local|run-local|refresh-local|run-mainnet|reconcile-mainnet|reconcile-local> --state <0700 directory> --bootstrap <qualified Wasm> [local options]");
  }
  if (command.endsWith("-mainnet") && [values.service,values.port,values.manager,values.interrupt].some(value => value !== undefined)) {
    throw Error("Mainnet commands use the fixed replica, service and manager. Local overrides are unsupported.");
  }
  if (values.approval !== undefined && !["run-mainnet","reconcile-mainnet"].includes(command)) {
    throw Error("Funding approval is only supported for mainnet execution or reconciliation.");
  }
  const setupOptions = ["return-account","allow-signer-default-return","max-wallet-debit-e8s"];
  if (command !== "setup-mainnet" && setupOptions.some(option => values[option] !== undefined)) {
    throw Error("Return-account and wallet-ceiling options are only supported during mainnet setup.");
  }
  const dir = resolve(values.state);
  await privateDirectory(dir);
  await withJournalLock(dir, async () => {
    const signed = await artifact(resolve(values.bootstrap));
    const principal = await dfxPrincipal();
    const result = ["quote-mainnet","setup-mainnet"].includes(command) ?
      await setupMainnet({principal,manifest:signed.manifest,dir,quoteOnly:command === "quote-mainnet",
        returnAccount:values["return-account"],allowSignerDefault:values["allow-signer-default-return"],
        maximumWalletDebitE8s:values["max-wallet-debit-e8s"]}) :
      await runWorkflow(dir,signed,principal);
    process.stdout.write(stringify(result));
  });
} catch (error) {
  process.stderr.write(String(error.message).split("\n")[0] + "\n");
  process.exitCode = 1;
}
