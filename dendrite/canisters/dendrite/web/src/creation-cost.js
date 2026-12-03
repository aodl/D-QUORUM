// The CMC rate is XDR permyriad per ICP. With 10^12 cycles per XDR and
// 10^8 e8s per ICP, one e8s converts to exactly rate cycles before fees.
export function conversionCost(allocation, {rate, fee, cyclesFee}, priorFees = 0n) {
  const price = rate?.xdr_permyriad_per_icp;
  if (typeof price !== "bigint" || price <= 0n || typeof fee !== "bigint" || fee < 0n
    || typeof cyclesFee !== "bigint" || cyclesFee < 0n) {
    throw Error("Current provisioning costs are unavailable.");
  }
  // One mint deposit fee and two creation fees (reservation and burn).
  const cycles = allocation + 3n * cyclesFee;
  const amount = (cycles + price - 1n) / price;
  return {amount, current: amount + 2n * fee, cumulative: amount + 2n * fee + priorFees};
}
