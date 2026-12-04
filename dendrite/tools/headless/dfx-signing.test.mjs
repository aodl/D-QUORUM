import assert from "node:assert/strict";
import test from "node:test";
import {HttpAgent} from "@icp-sdk/core/agent";
import {IDL} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {creationArgumentTypes,creationRequestBinding,validateCreationRequestBinding} from "../../canisters/dendrite/web/src/creation-protocol.js";
import {createDfxSigner,dfxPrincipal,verifyEnvelope} from "./dfx-signing.mjs";

test("dfx signs ordinary updates and requires exact one-use envelopes for financial ingress",async () => {
  const owner = await dfxPrincipal();
  const agent = await HttpAgent.create({host:"http://127.0.0.1:4944",fetch:() => assert.fail("No replica calls are allowed in this test.")});
  const signer = createDfxSigner({principal:owner,rootKey:agent.rootKey,permit:() => {}});
  const cmc = Principal.fromText("rkp4c-7iaaa-aaaaa-aaaca-cai");
  const ledger = Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai");
  const argument = IDL.encode([],[]);
  const ordinary = await signer.transformRequest({body:{request_type:"call",canister_id:cmc,
    method_name:"get_icp_xdr_conversion_rate",arg:argument,sender:owner,nonce:new Uint8Array(32)}});
  assert.ok(verifyEnvelope(ordinary.body,owner).fingerprint);
  assert.equal(ordinary.body.content.method_name,"get_icp_xdr_conversion_rate");
  const transfer = IDL.encode([creationArgumentTypes.transfer],[{from_subaccount:[],to:{owner,subaccount:[]},fee:[],
    amount:0n,memo:[],created_at_time:[]}]);
  const fields = {destination:ledger,methodName:"icrc1_transfer",argument:transfer};
  const signed = await signer.stage(fields);
  const binding = creationRequestBinding({...fields,owner,nonce:signed.nonce,ingressExpiry:signed.ingress_expiry});
  validateCreationRequestBinding(binding,{...fields,owner});
  assert.equal(signed.nonce.length,16);
  const request = {body:{...signed,canister_id:ledger,sender:owner}};
  const exact = await signer.transformRequest(request);
  const proof = verifyEnvelope(exact.body,owner);
  assert.equal(Buffer.from(proof.requestId).toString("hex"),binding.request_id);
  await assert.rejects(signer.transformRequest(request),/absent from process memory/);
});
