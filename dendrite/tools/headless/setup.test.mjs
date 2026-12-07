import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Principal} from "@icp-sdk/core/principal";
import {bytesHex,legacyAccount} from "../../canisters/dendrite/web/src/creation-accounts.js";
import {createCreationPlan,creationPlanDigest,planJson} from "../../canisters/dendrite/web/src/creation-plan.js";
import {allocation,bootstrapSha256,mainnet,managerId,operatorReturnAccount,readMainnetDraft,setupMainnet,verifyFundingTransfer} from "./setup.mjs";

const signer = Principal.selfAuthenticating(Uint8Array.of(1));
const operator = Principal.selfAuthenticating(Uint8Array.of(2));
const destination = bytesHex(legacyAccount(operator));

test("the operator supplies a checksum-verified return account distinct from the signer default", () => {
  assert.equal(operatorReturnAccount(signer,destination.toUpperCase()),destination);
  assert.throws(() => operatorReturnAccount(signer,undefined),/Supply the operator/);
  assert.throws(() => operatorReturnAccount(signer,destination.slice(2)),/Supply the operator/);
  const wrongChecksum = (destination[0] === "0" ? "1" : "0") + destination.slice(1);
  assert.throws(() => operatorReturnAccount(signer,wrongChecksum),/checksum/);
  assert.throws(() => operatorReturnAccount(signer,bytesHex(legacyAccount(signer))),/must differ/);
});

test("an explicitly selected signer default is accepted and still checksum-verified", () => {
  const signerAccount = bytesHex(legacyAccount(signer));
  assert.equal(operatorReturnAccount(signer,signerAccount,true),signerAccount);
  assert.throws(() => operatorReturnAccount(signer,undefined,true),/Supply the operator/);
  const invalid = (signerAccount[0] === "0" ? "1" : "0") + signerAccount.slice(1);
  assert.throws(() => operatorReturnAccount(signer,invalid,true),/checksum/);
});

const manifest = {sha256:bootstrapSha256};
const reviewedPlan = returnAccount => createCreationPlan({profile:"RecoverableTest",managers:[managerId],
  stakeE8s:100_000_000n,ledgerFeeE8s:10_000n,provisionE8s:155_000_000n,provisionCycles:allocation,
  returnAccount},signer,mainnet,manifest);

test("the return destination is part of the reviewed plan digest", () => {
  const plan = reviewedPlan(operatorReturnAccount(signer,destination));
  assert.equal(planJson(plan).return_account,destination);
  const otherReturn = {...plan,return_account:legacyAccount(signer)};
  assert.notEqual(creationPlanDigest(plan),creationPlanDigest(otherReturn));
});

test("execution preflight must reopen an existing plan", async () => {
  await assert.rejects(setupMainnet({principal:signer,returnAccount:destination,requireDraft:true,
    dir:join(import.meta.dirname,"missing-test-state-"+process.pid)}),/reviewed first-run draft is missing/);
});

test("an earlier draft cannot be reassigned to the new return destination", async () => {
  const dir = await mkdtemp(join(tmpdir(),"dendrite-return-"));
  try {
    const oldDraft = planJson(reviewedPlan(bytesHex(legacyAccount(signer))));
    await writeFile(join(dir,"mainnet-draft.json"),JSON.stringify(oldDraft),{mode:0o600,flag:"wx"});
    await assert.rejects(setupMainnet({principal:signer,manifest,dir,returnAccount:destination}),
      /different fixed return account/);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});

test("a signer-default approval cannot create an execution draft", async () => {
  await assert.rejects(setupMainnet({principal:signer,returnAccount:bytesHex(legacyAccount(signer)),requireDraft:true,
    dir:join(import.meta.dirname,"missing-signer-state-"+process.pid)}),/reviewed first-run draft is missing/);
});

test("only a separately approved exact historical wallet debit can exceed the deposit ceiling", () => {
  const approval = {fundingSourceAccount:bytesHex(legacyAccount(operator)),fundingAccount:destination,
    fundingDepositE8s:"300000000"};
  const quoted = {funding:{maximumDeposit:254023040n},quote:{externalFundingFee:10000n,maximumWalletDebit:254033040n}};
  const amount = 300000000n;
  const transfer = {from:Buffer.from(approval.fundingSourceAccount,"hex"),to:Buffer.from(destination,"hex"),
    amount:{e8s:amount},fee:{e8s:10000n}};
  assert.throws(() => verifyFundingTransfer(approval,quoted,transfer),/separate overfunding approval/);
  const accepted = {...approval,acceptedRecordedWalletDebitE8s:"300010000"};
  assert.equal(verifyFundingTransfer(accepted,quoted,transfer),amount);
  assert.throws(() => verifyFundingTransfer({...accepted,acceptedRecordedWalletDebitE8s:"300000000"},quoted,transfer),
    /differs from the funding block/);
  assert.throws(() => verifyFundingTransfer(accepted,quoted,{...transfer,fee:{e8s:10001n}}),
    /does not match its approved account, amount and fee/);
  assert.equal(quoted.quote.maximumWalletDebit,254033040n);
});

test("historical mainnet funding binds immutable terms without a live quote or fee", async () => {
  const dir = await mkdtemp(join(tmpdir(),"dendrite-original-terms-"));
  try {
    const plan = reviewedPlan(destination);
    await writeFile(join(dir,"mainnet-draft.json"),JSON.stringify(planJson(plan)),{mode:0o600,flag:"wx"});
    const historical = await readMainnetDraft(dir,signer,destination);
    assert.equal(historical.planDigest,creationPlanDigest(plan));
    assert.equal(historical.quote.externalFundingFee,10000n);
    assert.equal(historical.quote.maximumWalletDebit,255030000n);
    assert.equal(historical.funding.maximumDeposit,255020000n);
    assert.equal(historical.funding.legacy,bytesHex(legacyAccount(signer,historical.subaccount)));
    await assert.rejects(readMainnetDraft(dir,operator,destination),/approved mainnet bindings/);
    await assert.rejects(readMainnetDraft(dir,signer,bytesHex(legacyAccount(signer))),/approved mainnet bindings/);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
