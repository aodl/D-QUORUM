import assert from "node:assert/strict";
import test from "node:test";
import { conversionCost } from "../src/creation-cost.js";

const quote = { rate: { xdr_permyriad_per_icp: 10n }, fee: 2n, cyclesFee: 3n };

test("conversion rounds only the required cycles and adds prior fees to the cumulative debit", () => {
  assert.deepEqual(conversionCost(11n, quote), { amount: 2n, current: 6n, cumulative: 6n });
  assert.deepEqual(conversionCost(12n, quote, 4n), { amount: 3n, current: 7n, cumulative: 11n });
});

test("conversion rejects absent, invalid or negative prices and fees before pricing an ICP payment", () => {
  for (const invalid of [
    { rate: undefined },
    { rate: {} },
    { rate: { xdr_permyriad_per_icp: 0n } },
    { rate: { xdr_permyriad_per_icp: -1n } },
    { fee: 2 },
    { fee: -1n },
    { cyclesFee: 3 },
    { cyclesFee: -1n },
  ]) {
    assert.throws(() => conversionCost(11n, { ...quote, ...invalid }), /provisioning costs are unavailable/);
  }
});
