Originally vendored without source edits from https://github.com/aodl/NNS_Dendrite_Standard
at b9bacd5e97eded6b5bcb0ad37d0a30b8a4ecb291 (Apache-2.0; LICENSE retained).
Only the pure evaluator/types and its exact parity fixture are included.
The upstream evaluator's SOURCE_REVISION is d55a0f4d4edfabe49d8fd543aff473084cb741f2;
this is policy provenance, separate from D-QUORUM's protocol/artifact pin.
All 23 direct rules remain unchanged. In particular DENDRITE-CONTROL-005's
not_for_profit=false check is preserved; its description is not used as a
protocol authorization assertion about dissolution, splitting or maturity.

The creation tranche corrects that misleading explanatory text in both copies and
their parity fixtures. No compliance predicate, status, rule ID, lock constant,
source revision, selection policy or reward arithmetic is changed.

The lifecycle tranche updates the manifest’s test-only serde_json pin in both
workspace copies to 1.0.157. The evaluator sources and parity fixtures retain
their prior bytes.

The UX remediation synchronises the vendored evaluator with the mirrored
Dendrite implementation. The lock rule now reports a zero-delay dissolved
neuron as dissolved and failing the separate locked-state rule. The upstream
source pin, 23 rule IDs, exact lock duration, not-for-profit predicate,
selection policy and reward arithmetic are unchanged.
