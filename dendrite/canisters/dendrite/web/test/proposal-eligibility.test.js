import assert from "node:assert/strict";
import test from "node:test";
import {creationVotingMinimum} from "../src/creation-plan.js";
import {GLOBAL_PROPOSAL_MINIMUM_DELAY as minimum,proposalEligibility} from "../src/proposal-eligibility.js";

const now=1_797_500_000n,maximum=(1n<<64n)-1n,fee=5_000_000_000n;
const authority={toText:()=>"controller"};
const metadata={id:[{id:11n}],retrieved_at_timestamp_seconds:now};
const economics={voting_power_economics:[{neuron_minimum_dissolve_delay_to_vote_seconds:[1_209_600n]}]};
const neuron=state=>({id:[{id:11n}],controller:[authority],hot_keys:[],
  aging_since_timestamp_seconds:[now-10n],dissolve_state:[state],
  cached_neuron_stake_e8s:fee,neuron_fees_e8s:0n,deciding_voting_power:[0n]});
const locked=DissolveDelaySeconds=>neuron({DissolveDelaySeconds});
const review=(n=locked(minimum),info=metadata,principal="controller",charge=fee,options)=>proposalEligibility(n,info,principal,charge,options);

test("global submission is separate from the 14-day ordinary voting threshold and voting power",()=>{
  assert.equal(creationVotingMinimum(economics),1_209_600n);
  for(const delay of [1_209_600n,8_000_000n,minimum-1n])assert.match(review(locked(delay)).reason,/at least six months/);
  for(const delay of [minimum,minimum+1n,63_115_200n])assert.deepEqual(review(locked(delay)),{mintedStake:fee});
});

test("timestamp-based delay is bound to the matching NNS observation and its age sentinel",()=>{
  const dissolving={...neuron({WhenDissolvedTimestampSeconds:now+minimum}),aging_since_timestamp_seconds:[maximum]};
  assert.deepEqual(review(dissolving),{mintedStake:fee});
  assert.match(review(dissolving,{...metadata,retrieved_at_timestamp_seconds:now+1n}).reason,/too short/);
  for(const observation of [now+minimum,now+minimum+1n]){
    assert.match(review(dissolving,{...metadata,retrieved_at_timestamp_seconds:observation}).reason,/too short/);
  }
  assert.match(review({...dissolving,aging_since_timestamp_seconds:[now]}).reason,/could not be verified/);
  for(const info of [null,{...metadata,id:[{id:12n}]},{...metadata,retrieved_at_timestamp_seconds:0n}]){
    assert.match(review(dissolving,info).reason,/could not be verified/);
  }
  for(const dissolve_state of [[],[{}],[{DissolveDelaySeconds:0n}],[{DissolveDelaySeconds:minimum,WhenDissolvedTimestampSeconds:now}]]){
    assert.match(review({...locked(minimum),dissolve_state}).reason,/could not be verified/);
  }
});

test("authority, fee reserve and management submission have independent checks",()=>{
  const manager={...locked(1n),controller:[],hot_keys:[authority]};
  assert.deepEqual(review(manager,null,"controller",10_000n,{management:true}),{mintedStake:fee});
  assert.match(review(manager,metadata,"other").reason,/no controller or hotkey authority/);
  assert.match(review({...manager,neuron_fees_e8s:1n}).reason,/cannot cover/);
  assert.match(review(manager,metadata,"controller",null).reason,/could not be verified/);
  assert.match(review({...manager,neuron_fees_e8s:fee+1n}).reason,/could not be verified/);
});
