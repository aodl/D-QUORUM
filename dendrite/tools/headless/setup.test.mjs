import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Principal} from "@icp-sdk/core/principal";
import {bytesHex,legacyAccount} from "../../canisters/dendrite/web/src/creation-accounts.js";
import {createCreationPlan,creationPlanDigest,planJson} from "../../canisters/dendrite/web/src/creation-plan.js";
import {allocation,bootstrapSha256,mainnet,managerId,operatorReturnAccount,setupMainnet} from "./setup.mjs";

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
