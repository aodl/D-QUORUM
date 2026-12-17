import {normalizeDissolution} from "./preliminary-evidence.js";

// Pinned Governance MakeProposal applies this to every non-ManageNeuron action.
export const GLOBAL_PROPOSAL_MINIMUM_DELAY = 15_778_800n;
const U64_MAX = (1n << 64n) - 1n;
const nat64 = value => typeof value === "bigint" && value >= 0n && value <= U64_MAX;

export function proposalEligibility(neuron, info, principal, fee, {management = false} = {}) {
  if (!neuron || !(neuron.controller?.[0]?.toText() === principal ||
      neuron.hot_keys?.some(key => key.toText() === principal))) {
    return {reason: "This Internet Identity has no controller or hotkey authority for the proposing neuron."};
  }
  const {cached_neuron_stake_e8s: stake, neuron_fees_e8s: fees} = neuron;
  if (![stake, fees, fee].every(nat64) || fees > stake) {
    return {reason: "The current proposal fee or available proposer stake could not be verified."};
  }
  const mintedStake = stake - fees;
  if (mintedStake === 0n || mintedStake < fee) return {reason: "The proposing neuron cannot cover the current proposal fee."};
  if (management) return {mintedStake};

  const observedAt = info?.retrieved_at_timestamp_seconds;
  const age = neuron.aging_since_timestamp_seconds?.[0];
  const state = neuron.dissolve_state;
  if (info?.id?.[0]?.id !== neuron.id?.[0]?.id || !nat64(observedAt) || observedAt === 0n ||
      !nat64(age) || !Array.isArray(state) || state.length !== 1) {
    return {reason: "The proposing neuron’s dissolve delay could not be verified."};
  }
  const {dissolveDelaySeconds} = normalizeDissolution(state[0], observedAt, age);
  if (dissolveDelaySeconds === undefined) {
    return {reason: "The proposing neuron’s dissolve delay could not be verified."};
  }
  if (dissolveDelaySeconds < GLOBAL_PROPOSAL_MINIMUM_DELAY) {
    return {reason: "This neuron’s remaining dissolve delay is too short to submit registration. Registration requires at least six months."};
  }
  return {mintedStake};
}
