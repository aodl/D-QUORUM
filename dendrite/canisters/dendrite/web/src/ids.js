export const U64_MAX = 18446744073709551615n;
export const ALPHA_VOTE_NEURON_ID = "2947465672511369";
export const OMEGA_VOTE_NEURON_ID = "18363645821499695760";
export const OMEGA_REJECT_NEURON_ID = "18422777432977120264";
export function parseNeuronId(value) {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) throw new TypeError("Enter a neuron ID using digits 0–9 with no leading zero.");
  if (value.length > 20) throw new RangeError("Neuron ID must be at most 18446744073709551615.");
  const id = BigInt(value);
  if (id > U64_MAX) throw new RangeError("Neuron ID must be at most 18446744073709551615.");
  return id;
}
export function formatNeuronId(id) { if (typeof id !== "bigint" || id <= 0n || id > U64_MAX) throw new TypeError("Invalid neuron ID."); return id.toString(10); }
