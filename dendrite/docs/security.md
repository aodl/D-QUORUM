# Security

## Threat boundaries

The route-loaded public report never invokes Dendrite. Transaction
controls rely on fresh transaction-scoped Dendrite review and final preflights; the
public report itself never authorizes a mutation.
Explicit operation ownership also prevents an old success, old failure, or old
`finally` block from mutating a replacement route or clearing its loading state.

Dependency query failures retain their bounded typed failure kind, message, and exact
requested IDs. Invalid batches are rejected atomically, failed promise-cache entries
remain retryable, and no analysis cache is persisted.

All neuron fields, strings, URLs, principals, errors, routes, IDs, and upstream
collections are untrusted. Typed clients enforce bounds and reject unexpected or
duplicate records before map construction. Successful omission is factual evidence;
rejection, decode failure, or structurally invalid evidence remains unavailable.
Unknown protocol semantics require a standard update.

The frontend creates text-safe DOM nodes, validates HTTPS links, never uses dynamic
`innerHTML`, and keeps NNS IDs as decimal strings or `bigint`. Production uses a
validated build-time canister principal, a fixed API origin, no root-key fetching,
strict CSP, and no third-party runtime content.

The rules interface preserves policy status as visible text; check, cross, question,
warning, and update symbols are decorative and hidden from assistive technology.
Each native row-disclosure button exposes `aria-expanded` and `aria-controls`; pointer
activation across the summary row delegates to that button without turning the table row
into an ARIA button. Links, copy controls, and text selection do not toggle a row.
Repeated copy actions use 44-pixel icon targets with complete accessible names and
transient `aria-live` feedback. Responsive rows wrap status and long titles without page
overflow, all frequent targets are at least 44 CSS pixels, focus uses a two-pixel
high-contrast perimeter, and reduced-motion and forced-colour modes are supported.
Status filtering, disclosure, and Raw Report copying issue no network request and persist
no preference. Canonical-origin authentication lives in the navbar; authority, receipts,
and mutation controls are kept in a top account workspace visible only when applicable.
Rule-group disclosures use the same native-button semantics, expose complete status
counts in their accessible names, retain focus while closing, and remove hidden child
controls from navigation. Controller diagnostics construct one exact Dashboard URL
from the structured target-controller principal through the reviewed HTTPS-link helper;
the visible link never initiates a fetch or preflight. Retained controller and hotkey
principals remain copyable text and are not assumed to identify canisters.

Public report loading adds separate anonymous read boundaries. Its generated actor
exposes only `list_neurons` and explicit-ID `get_neuron_info`, fixes Governance as the destination, explicitly requests
only public full neurons for bounded IDs, and verifies query signatures. Every response
batch is rejected atomically for unexpected/duplicate IDs, invalid paging, duplicate
topic keys, collection or string bound violations, invalid topic variants, contradictory
stake arithmetic, or inconsistent target timestamps. The in-memory promise cache is
route-scoped, never uses browser storage, and evicts failed entries. The browser does
not call management-canister `canister_info`; it performs only `read_state` for
the exact controller returned by validated Governance evidence. Controller rules can
pass or fail only after signature, freshness, effective-ID, delegation/range, exact
CBOR, controller bound, principal length, and module-hash status validation. Failure is
indeterminate and yields no partially trusted result.

Internet Identity introduces a browser-only boundary. Its app-origin parent may be
unscoped and remains private bootstrap authority. A signed child restricts the final
transaction key to fixed NNS Governance. Credentials are never logged, rendered,
serialized to Dendrite, or sent to the canister. Every mutation requires fresh authority evidence, an immutable exact review,
explicit confirmation, strict response validation, and no automatic retry. Ambiguous
outcomes block another mutation until acknowledged; this coordination and the single
current receipt are bounded, heap-only, and lost on reload.
Crossing the NNS update boundary with no conclusive response immediately removes
mutation controls. The public report stays visible. A later transaction-scoped
`check_neuron` does not clear the unresolved-outcome lock; acknowledgement
clears only that lock and never fabricates a verification. Known Governance rejection
and final-preflight failure remain non-ambiguous and do not take this path.

The transaction pipeline performs a Dendrite `check_neuron` update when preparing an
exact review and performs a new one immediately before mutation.
`LowCycles`, rate limiting, concurrency, duplicate-in-flight, transport, or decode
failure affects only Management; the public verdict remains unchanged and no NNS
mutation is sent after a failed final preflight. Successful mutation triggers a new
route-owned public report and discards the transaction-scoped preflight result.

Replicated controller blackholing is proven only by successful `canister_info`, no Wasm,
and no controllers. The browser report requires certified empty controllers and
certified module-hash absence. The neuron-to-controller relationship is replica-signed
Governance query evidence, not certified system-state evidence. A failed lookup is
indeterminate. During development and qualification, Dendrite's own controller can
replace both verifier code and the transaction-signing frontend and therefore remains
an explicit operator trust boundary. The intended terminal blackhole removes that
boundary irreversibly only after the documented final gate; it also removes every
recovery path. Other boundaries are the certified frontend, browser
runtime, Internet Identity, NNS Governance, management-canister reads, target and
manager neurons, build environment, release artifacts, and production lifecycle
identity.

Cycle exhaustion is bounded by a fixed 2T liquid-cycle reserve, at most two concurrent
checks, one in-flight check per neuron, and 20 admitted starts per 60 seconds. Guard
entries are heap-only, prune after 300 seconds, expose no counters, and reset on
upgrade.

Receiver checks request only explicit deduplicated IDs and distinguish readable,
not-returned-to-caller, and unavailable evidence. Final transaction preflight
fingerprints security-relevant authority and configuration while allowing ordinary
stake, time, and voting-power progression. A changed refresh timestamp or receiver
controller/hotkey set invalidates the review.

## Dependency exceptions

Creation's additional trust boundary is the provisional controller P: P can replace
C's reviewed code until all canister controllers are removed. A module checksum
does not constrain its controller's future actions. The bootstrap authenticates P,
fixes its one plan/neuron/return account, and retains dispatched effects across
upgrades; the service stores no onboarding state. Separately consented creation
delegations use named short-lived targets and memory-only keys. Management target
scoping does not restrict arguments or prevent another P-owned canister being
addressed. Exact request review and replica controller checks remain essential.

Receipts contain public operation identities and certified transition evidence,
never credentials. Imported JSON is bounded, schema checked and independently
verified; a checksum supplies no authority. Registration and rehearsal are observed
Governance decisions, not creator-supplied flags. Readiness uses current evaluator
results and replicated controller history. Uninstall precedes empty controllers,
with fresh checks at both steps and an unavoidable non-atomic gap. See
[creation and recovery](operations/creation.md) for the financial and restart limits.

The Dendrite maintainers reviewed both locked workspaces on 2026-12-09. The
exact-version OSV queries and RustSec snapshot
`35cac1c5054654c38bccc4e77818412dd03f1f3d` report four applicable
unmaintained notices for these packages. The older serde_cbor stack-exhaustion
advisory RUSTSEC-2019-0025 was fixed in 0.10.2. Unmaintained status carries
ongoing maintenance risk. The four exceptions expire on **2027-03-08**, or
require earlier review if a resolved version or exposure changes. Cargo Audit
still reports the notices, and the OSV configuration records their individual
IDs, versions, reasons and expiry. [RustSec advisory database](https://github.com/rustsec/advisory-db/tree/35cac1c5054654c38bccc4e77818412dd03f1f3d)

| Locked package | Applicable advisory | Activation and exposure | Renewal and removal condition |
| --- | --- | --- | --- |
| `backoff 0.4.0` | RUSTSEC-2025-0012 | Native PocketIC client retry policy. Local fixture HTTP progress and results can drive whether retrying continues. The package computes delays and parses no protocol payload or certificate. | PocketIC 16.1 uses `backon` 1.6. A coordinated client/server advance also raises the Candid floor and requires rerunning the pinned replica, root-key, gateway and fixed-protocol qualification. Retire this exception with that migration. |
| `instant 0.1.13` | RUSTSEC-2024-0384 | Only through `backoff`. Native retry elapsed time comes from the host clock. No network payload input. Its browser clock features are unnecessary for these native tests. | `web-time` is the supported browser-Wasm time alternative. Editing a transitive dependency to substitute it would retain the old retry library. The upstream `backon` migration removes this path. |
| `paste 1.0.15` | RUSTSEC-2024-0436 | Candid token concatenation executes on the build host for host tests and Wasm builds. It consumes Rust source tokens. Candid performs runtime network decoding. The macro has no deployed Wasm runtime. | Candid 0.10.38 still depends on `paste`. `pastey` provides a maintained source-level substitute, and `with_builtin_macros` offers related primitives with different syntax. Adopt a supported Candid release that removes or replaces `paste`, then verify generated Candid, symbols and wire compatibility. |
| `serde_cbor 0.11.2` | RUSTSEC-2021-0127 | Native PocketIC, deployed Dendrite HTTP certification encoding and deployed bootstrap refusal-proof decoding. | Retain pending a supported migration and protocol parity across the boundaries below. |

[PocketIC 16.1 dependencies](https://docs.rs/crate/pocket-ic/16.1.0) · [Backon](https://docs.rs/crate/backon/1.6.0) · [Web-time](https://docs.rs/crate/web-time/1.1.0) · [Candid 0.10.38 dependencies](https://docs.rs/crate/candid/0.10.38) · [Paste alternatives](https://rustsec.org/advisories/RUSTSEC-2024-0436.html)

The locked reverse graphs below use consumer-to-dependency order. Multiple
consumers listed on one line share the same outgoing edge. Cargo's native and
`wasm32-unknown-unknown` normal, build and dev views agree on the relevant
paths. The standalone PocketIC crate has a normal edge in the root test
package and a dev edge in nested Dendrite. Registry crates' own dev dependencies
are outside our resolved workspace graphs.

- Root `quorum-pocketic → pocket-ic 15.0.0 → backoff → instant`. Nested
  `dendrite [dev] → pocket-ic` has the same descendants. Both PocketIC
  instances also depend on `serde_cbor` directly and via
  `ic-transport-types 0.45.0`. Those native CBOR paths encode fixture ingress
  envelopes and read-state requests and decode fixture certificates and subnet
  metrics. They interact with the owned test replica. Production isolation
  checks exclude PocketIC and its retry and clock dependencies from Wasm.
- All `paste` paths end with `candid 0.10.24 → paste`. Root direct
  consumers of Candid are `quorum-pocketic`, `d-quorum`, `dendrite-types`,
  `quorum-ic-clients`, `quorum-accounting`, `ic-cdk 0.20.2` and its
  host macro crate. The in-repo edges into those consumers are
  `quorum-pocketic → d-quorum, dendrite-types, quorum-ic-clients,
  quorum-accounting, quorum-policy, quorum-mocks`,
  `d-quorum → dendrite-types, quorum-ic-clients, quorum-accounting,
  quorum-policy, ic-cdk`, `quorum-policy → dendrite-types`,
  `quorum-mocks → quorum-ic-clients` and
  `quorum-ic-clients → dendrite-types`. Both workspaces also reach Candid
  through PocketIC directly, `ic-management-canister-types 0.5.0` and
  `ic-transport-types 0.45.0`.
- In the nested workspace, `dendrite`, `dendrite-bootstrap` and
  `dendrite-test-governance` each reach Candid directly and through
  `dendrite-types` and `ic-cdk`. `dendrite` and `dendrite-bootstrap`
  reach `ic-cdk` through `ic-clients` as well. Both direct and
  `ic-asset-certification → ic-http-certification` paths from Dendrite
  reach Candid and serde_cbor. The bootstrap also depends directly on
  serde_cbor. These normal dependencies are present in native builds and in
  the relevant deployed Wasm graphs. The root `d-quorum` deployed Wasm
  graph reaches the host macro without including serde_cbor.

#### Certification and bootstrap CBOR review

The service calls `AssetRouter::serve_asset` from the public `http_request`
query. A remote URL and headers select a route and response variant in the
embedded asset table, with the configured fallback for unknown paths.
`ic-http-certification 3.2.0` serializes the generated hash-tree witness and
certification expression path with the self-described CBOR tag 55799.
The replica data certificate is Base64-encoded as received. This path has no
serde_cbor decode of HTTP request data or the replica certificate. The gateway
verifies the resulting certificate, hash tree, expression path and asset
response. The embedded routes, finite certification tree and gateway
verification bound the work and preserve integrity.

The deployed bootstrap decodes externally supplied bytes in
`advance(ResolveProposalRefusal)`, after owner and revision authorization and
binding to an existing dispatched proposal reservation that has no proposal ID.
The certificate and raw request argument are each capped at 8 KiB and the
nonce is capped at 64 bytes. The parser has a 128-level recursion guard and
`from_slice` rejects trailing data. Parsing precedes authentication of the
certificate, so malformed inputs from the authorized caller remain a parser
and instruction-budget concern. A successful decode still requires a BLS
root-subnet signature with the pinned root, no delegation, a reviewed
Governance module hash, an original-request time window and the exact stored
ingress request ID. The certified reply must decode as the reviewed typed
Governance refusal and carry an error code known to precede proposal creation.
Stable records use bounded Candid state. The refusal audit retains the
certificate and reply digests. Receipts can contain the original certified
evidence bytes, which the browser and headless client verify through the JS
agent. Ordinary claim, refresh, dissolution and stake disbursement do not call
the Rust refusal-certificate decoder.

`ciborium` provides a Serde decoder with an explicit recursion-limit API.
`minicbor` offers a low-level decoder and explicit input positioning.
Either migration must prove full input consumption and equivalent handling of
tags, CBOR byte strings, hash-tree tuples, malformed and excessive nesting,
unknown and duplicate fields, and signed historical certificate and request
fixtures. HTTP coverage must verify that the current gateway accepts emitted
certificate headers and witnesses with unchanged semantics. A direct
bootstrap substitution would still leave serde_cbor in native tests and the
certification libraries. PocketIC 16.1 and HTTP certification 4.0.1 still
declare serde_cbor. DFINITY's open IC migration to `serde_cbor_2` gives a
specific upstream change to track. Its eventual release and historical fixture
parity remain prerequisites for using it here. Changing a live proof codec
before those checks risks invalidating retained evidence or accepting new
malformed representations. The existing parser, authorization, size and
signature checks justify retaining the exact version temporarily.
[Ciborium decoder](https://github.com/enarx/ciborium/blob/main/ciborium/src/de/mod.rs) ·
[Minicbor](https://docs.rs/crate/minicbor/2.3.1) ·
[HTTP certification dependency manifest](https://docs.rs/crate/ic-http-certification/4.0.1/source/Cargo.toml.orig) ·
[DFINITY CBOR migration](https://github.com/dfinity/ic/pull/12386)

Pinned build inputs, production dependency isolation, RustSec and OSV checks,
reproducible artifact comparison, certified browser and protocol regressions,
and SBOMs are the compensating controls. The existing Apache-2.0 LLVM
toolchain expression remains the narrow license-policy exception.

## Scoped browser credentials and reviewed tooling findings

The final transaction key is restricted by a signed Governance-only child delegation.
An unscoped II parent is accepted only as private bootstrap authority. It is not an
acceptable transaction identity. All ancestor restrictions still apply, the original
app principal is preserved, and every link must be live. Real replica tests exercise
allowed Governance requests, denied non-Governance requests against a working control
destination, and invalid signing keys/expired or excluding ancestors. Client structural
checks alone do not verify all cryptographic signatures.

Narrowing limits the final transaction key. Hostile same-origin JavaScript while the
bootstrap signer is accessible can still misuse bootstrap authority. Local sign-out
removes local authority; it does not revoke already accepted requests or promise
network-wide revocation of an issued delegation. No browser credentials, private keys,
WebAuthn material, cookies, or complete delegation chains belong in retained evidence.
The pinned signer SDK can take its 120-second establishment timeout to report a popup
closed before the handshake; the browser cancellation regression uses that actual bound.

The November 2026 tooling review upgrades Puppeteer 24.36.0 to the supported 25.16.0
release and pins its matching Chrome 156.0.8078.47 container digest. The old 24.x
candidate remains affected by the reviewed chromium-bidi range. CycloneDX npm 6.0.1
fixes its Windows workspace shell-injection advisory; the trial of 6.0.1 and retained
5.0.0 established that staying on 5 leaves that high-severity finding. Compatible
lockfile fixes and brace-expansion 5.0.12 remove the other high findings. Runtime auth
7.1.0/core 5.4.0 are unchanged. Raw before/after full-development scans remain evidence;
zero production-only findings do not stand in for this review.

CycloneDX npm 7 removes the optional native XML build chain that contained the
previously reviewed glob and minimatch advisories. The JS tooling pins also
update the fixture archive and browser transport dependencies. The security
command records the full npm audit and requires it to pass, and separately runs
the production-only npm audit. SBOM execution uses JSON and ignores installation
scripts. The four Rust maintenance notices retain their individual reasons and
next-review date.

Creation recovery separates authentic historical transitions from fresh current
power. Historical certificate verification still checks the BLS signature, subnet
delegation and canister range, exact original ingress request and reply. Its SDK
clock is anchored narrowly to that certificate's signed time, with original-request
and present-future bounds. This does not renew a signing credential or substitute
for fresh module/controller, Governance and controller-history observations. A
static source-reviewed artifact map permits the two qualified V1 build variants;
unknown modules fail closed. An explicit upgrade binds the old module and new
module while preserving the original plan, accounts, nonce and pending operations.
Removed code is never reinstalled to resume finalisation.

Governance ballots are caller-filtered. Exact proposal execution and its aggregate
tally demonstrate the network's decision under that proposal's electorate. Fresh
following establishes present configuration. Neither proves historical voter IDs,
uninterrupted membership, independent humans or creator authority over every
manager. Other managers vote under their own existing authority, without granting
the creator hotkeys. Proposal refusal recovery requires a certified typed response
for the pre-reserved full ingress request ID, not just equal arguments or an error
message. Unavailable original evidence preserves uncertainty.

The unused controller-default ICP account is distinct from stake and user-owned
workflow accounts. Teardown requires an explicit C/T/plan-bound acknowledgement
of its observed balance and later arrivals. Unsolicited deposits do not revoke it.
There is no new sweep endpoint. Actual creation liabilities must still settle.
Financial attempts retain their independently prepared timestamps and ingress IDs;
the permanent staking nonce is never renewed. A bounded purpose-specific ICRC-2
compare-and-set reservation prevents competing tabs from both gaining dispatch
authority. Its additional fees and prior consumed reservation fees are reviewed;
ICP uses a management-principal spender; Cycles uses a fixed domain-derived
29-byte opaque marker because the pinned ledger denies management-principal
approvals before charging. No signing key or canister is created for that marker.
Its amount is additionally below the current fee. Original development approval
arguments remain immutable; only the exact pinned denied-owner error 100001 for
the management spender proves that legacy Cycles reservation did not execute.

The pinned signer 5.4.0 heartbeat source receives a digest-bound build patch in
`canisters/dendrite/web/sdk-heartbeat-policy.mjs`. It retains recent pending IDs,
checks the source and JSON-RPC shape for both ready and pending replies, and
schedules polls only after matching replies. Production and local builds apply
the same patch. Original and patched source hashes are fixed; drift fails the
build. Timeout durations, delegation expiry and certificate checks are unchanged.
Focused SDK tests include unpatched negative controls; they are not replica or
II authentication evidence. Same-origin script compromise remains within the
provisional controller trust boundary described above.

The frontend runtime SBOM annotates the signer component with the complete reviewed
heartbeat build policy and retains its upstream package version. SBOM generation
rechecks the actual pinned SDK source and transformed digest before writing this
annotation and a separate checksummed build-policy record.

Creation long-wait tests align the browser and the owned PocketIC process with
explicit replica time jumps. `tests/browser/pocketic-wall-clock.c` changes only
that process's real-time reads; monotonic timers and certificate/delegation limits
remain unchanged. It is test infrastructure and is never embedded in application
or bootstrap assets. The production journey includes a deliberately misaligned
gateway check that must fail response verification before alignment is restored.
The native virtual-authenticator target survives II document reloads, modelling
retained hardware without exporting a passkey or extending an old credential.
The local authenticator fixture retains its original II target through an
origin-checked public window-reference handoff after application document reloads.
It closes the previous SDK channel through `Signer.closeChannel()` before
reloading that target. No SDK envelopes or credentials are forwarded by this
handoff. Creation Chrome scheduling flags disable background power throttling;
the two-second SDK disconnect timeout is unchanged. Newly opened application
pages receive the virtual clock before loading the SDK, so they request fresh
short-lived credentials at replica time rather than extending an old delegation.
These checks do not establish browser qualification until their actual run passes.
