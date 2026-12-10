# Browser-led creation and recovery

This is an undeployed candidate workflow. A local development result is not a
release qualification or a mainnet compatibility assertion. The consolidated
qualification receipts identify the tested source, protocol modules and browser
build. No production writes are authorised by this document.

## Identities and custody

| Phase | Canister C | Neuron T | User's authority |
| --- | --- | --- | --- |
| Plan | Does not exist | Does not exist | P owns a deterministic workflow funding subaccount. Cancellation is local. |
| Provision/install | Empty, then approved bootstrap; sole controller `[P]` | Does not exist | P may replace C's code using normal management authority. Dendrite does not enforce immutability against its creator. |
| Fund/configure/register | Approved bootstrap, sole controller `[P]` | Governance neuron controlled by C; no target hotkeys | P authenticates C's narrow application commands. Managers may use Governance's existing management proposals. |
| Sealed/stopped | Approved module, quiesced, sole controller `[P]` | Registered and freshly checked | Explicit unseal before uninstall can restore the recoverable configuration path and invalidates readiness. |
| Code removed | No module or application state; sole controller `[P]` | Still controlled by principal C | P still has canister control. Resume from exported provenance and fresh external reads; no automatic reinstall. |
| Finalised | No module and no controllers | Still controlled by principal C | Ordinary creator controller authority is gone. Managers retain only commands the NNS actually permits. Developers cannot restore it. |

P is the stable II application principal for the reviewed Dendrite origin. An
ephemeral signing key's standalone principal is never installed as controller.
The NNS dapp may derive a different principal/account from the same II identity.
Dendrite and D-QUORUM receive no custody, controller authority or creation funds.

## Headless protocol experiments

The separate Node runner in `dendrite/tools/headless/create.mjs` uses the
existing `codex_local` identity through dfx. dfx sends its signed envelopes
to an ephemeral loopback peer for verification before the runner sends approved
requests to the selected replica. The loopback peer never forwards requests.
The runner does not parse or export the PEM. The application continues to use
Internet Identity and its existing delegation scopes.

Use `quote-mainnet --state <private-directory> --bootstrap <qualified-wasm>`
for the signed, read-only quote before receiving a return address. It verifies the
exact bootstrap bytes, the manager’s public known-neuron eligibility and observed role, and a fresh certified CMC quote without
creating a plan or a funding address. The operator supplies a public ICP ledger
account they control using `setup-mainnet --return-account <64-hex-account-id>`
with the same state and bootstrap options. Setup checks the account checksum,
binds it to the first-run plan, and independently derives the new unfunded
workflow account. Refreshing the quote preserves these accounts and the reviewed
ceiling. Use `--max-wallet-debit-e8s` during setup to keep the new draft within a
proposed wallet limit, including the funding transfer fee. If the operator
explicitly supplies the signer’s default account, `--allow-signer-default-return`
permits that destination and independently checks its derivation with dfx. An
operator must verify the return destination and separately approve the exact
funding and spend.

After separate authorisation, `run-mainnet` takes the exact `--creation` and a
private JSON `--approval` record. The record binds the plan digest, funding and
return accounts, approved maximum wallet debit, and the original funding block,
source account and deposit amount. Amounts are decimal e8s strings. The runner
reopens the matching draft and verifies the original funding transfer and
immutable ceiling. Before a new conversion payment, it independently verifies
the certified CMC quote and current fees and checks current Governance
economics and the exact public known manager. Existing payments keep their
original account, fee, ingress identity and Ledger block. Funding is
supplied by the operator. If an already completed deposit exceeds the wallet
ceiling, `acceptedRecordedWalletDebitE8s` records separate operator approval of
the exact ledger debit including its fee. The workflow spending cap still comes
from the reviewed plan.

For autonomous funding, first use `setup-mainnet` with the exact signer
default account, `--allow-signer-default-return`, and a separate private
directory for the new creation. Then run `fund-mainnet --creation <id>` with
the same state directory and qualified bootstrap. It checks the current quote,
fees, authority and available signer balance. The deposit covers the reviewed
ceiling and leaves enough source ICP for a separate 0.01 ICP contribution and
its fee. It records the exact transfer identity before sending and creates
`self-funding-approval.json` after proving the original Ledger transaction.
`run-mainnet` uses that record by default. Externally funded plans continue to
supply `--approval` explicitly.

Use one authoritative state directory, including its per-operation
`lifecycle-*.json` files. A restored copy replaces a lost directory and must
include its newest operation files. Local copies are for review while the
authoritative directory is active. The existing flock serializes operations in
that directory. Re-run the same command after an interruption to inspect the
original signed request outcome. For a pruned Ledger reply, the optional
`--block <original-ledger-index>` verifies its exact transaction, including
source, recipient, amount, fee, memo and Ledger timestamp. An unresolved
operation stays reserved even if the Ledger's deduplication window has passed.

The runner stops at `RecoverableTestReady` with C under
P’s control and leaves unused ICP in the workflow account. C is the caller
authorised by Governance to configure T. The qualified bootstrap independently
requires P to be a controller or hotkey of at least one selected manager before
it will claim or configure T. A public known-neuron entry only establishes eligibility.
Read-only ingress reconciliation and notification of a verified original CMC
payment can proceed while the manager role is unavailable. The headless signer cannot submit or vote on proposals. Its recoverable
checkpoint uses certified controller and module state, replicated bootstrap
status and direct Governance and ledger evidence. The verifier’s
controller-history update remains part of browser creation and production
finalisation. An unavailable live report is recorded separately from direct
checkpoint evidence.

The `review-local` and `run-local` commands require `--service <id>` and
`--manager <id>` on a loopback replica. Pass the draft's ID to
`run-local --creation <id>` after funding it locally. The CLI serializes
processes with Linux flock and fsyncs each receipt before moving funds. Restart
with the same state directory and creation ID. Use `reconcile-mainnet` with the
same mainnet approval, creation and bootstrap arguments, or `reconcile-local`
with the same local arguments, to look up the saved financial ingress without
new commitments. Reconciliation can update the local journal. Resume
`run-mainnet` or `run-local` to notify the CMC about an original verified payment
or to consider the next independently reviewed commitment.
It stops if proof is unavailable. The local-only PocketIC fixture uses
`--interrupt` to kill the runner after a certified transfer and before the
receipt records its reply. `refresh-local` refreshes the same claimed neuron
after an independent contribution. The creation commands end at the recoverable checkpoint. The separately
invoked lifecycle commands use the same bootstrap, state and creation ID.
`return-mainnet` requires all four provisioning intents and their certified
reservations to be settled. It can return residual ICP only to the existing
signer-default account bound into the plan. `contribute-mainnet` is limited to an
autonomously funded creation and sends one 0.01 ICP payment from the signer
default account, then refreshes the same neuron. `dissolve-mainnet` durably binds
the exact bootstrap request and records Governance's actual unlock timestamp.
`disburse-mainnet` requires a fresh dissolved-state read and an exact fee
agreement. If the original disbursement response is lost, rerun the same command
or supply its Ledger block with `--block` to reconcile through the bootstrap.
The same commands ending in `-local` support the loopback protocol fixtures.
The integrated signed headless lane uses the historical bootstrap from the
first controller, built at `7367146c2e63277f545212560b1a2d12d640f021` and
qualified in [hosted run 47156038594](https://github.com/aodl/D-QUORUM/actions/runs/47156038594).
It verifies the checked-in test fixture against SHA-256
`1c549d159f28a9bc124d09aa7191c4150ceb221cc3e47c98e17f24f0488f9afa`.
The hosted fixture recreates a disposable signing identity and uses only its
own PocketIC world. It advances both the test replica and client clocks, then
checks the exact disbursement and its restart after loss of the replica reply.
The replica clocks used for mainnet operations always follow real network time.

For recovery from loss of the operator host, retain a checksum-verified copy of
the operational archive in access-controlled encrypted storage on a separate
host or offline medium. Retain the existing dfx credential through the
operator's credential-backup process, using an approved encrypted backup of the
dfx keystore or encrypted system backup with separately controlled recovery
material. Keep the credential backup separate from the operational archive.
Test restoration on a trusted isolated machine by checking the recovered
principal against P before using it. An archive on the same host only supports
local restoration.

## Profiles and a reviewed plan

Use **Create a Dendrite** from the landing page. Recoverable tests follow **Set up →
Review → Create → Ready**. Choose one eligible public known manager. Dendrite
preselects the manager when authenticated discovery finds exactly one eligible
result. Governance starts the neuron with a seven-day lock. At Ready, use the
recovery controls to start dissolution and later withdraw the stake. Finalisation
is reserved for production candidates.

A production candidate follows **Set up → Review → Create → Register →
Finalise → Ready**. Setup review shows the named managers, committed topics,
default following and registration name. The two-year lock is separately
confirmed after initial configuration. Registration awaits NNS execution, then
a separately reviewed rehearsal requires a majority of the selected managers.
An interrupted setup payment or proposal is checked against its original
request before the workflow continues. Technical details contain the exact
request and recovery controls.

A production candidate uses the shared Standard: 5–15 distinct known public
managers, valid topic delegates/defaults, all required following, public visibility,
zero target hotkeys, `not_for_profit=false`, positive stake, the exact
63,115,200-second non-dissolving lock and current voting power. Current network
minimum stake, proposal fees and voting eligibility are read separately. A network
whose voting minimum conflicts with that fixed lock blocks production creation;
the application does not revise the Standard to fit it.

Review the setup total, lock and return destination. Production setup uses named
manager, topic and delegate selections and includes the proposed registration
metadata. Technical details contain the network, principal, cycle allocation,
nonce, artifact and policy identities. Registration establishes the public name.
It does not establish consent or independent human ownership. Creation leaves
existing managers' keys and following in their owners' control. A production
candidate requires a fresh production plan.

The pinned Governance API filters individual management ballots by the caller's
controller/hotkey authority. The creator needs authority over a proposed manager
to submit a rehearsal, not over every manager. Other managers use their own II
sessions in the creation-vote view, importing the creator's non-secret exact
proposal receipt. It grants no controller or financial authority. The view checks
certified creation and bootstrap reservation evidence, the actual proposal and
fresh target configuration before signing its single reviewed Yes vote.

An executed exact-target RefreshVotingPower proposal with a consistent aggregate
majority proves Governance executed that action with its recorded electorate.
Pinned Governance rewrites a stored Neuron Management proposal title to its exact target-ID title. Verification checks that generated title, restores only the originally reviewed title for comparison, then hashes the complete typed request against the bootstrap reservation; summary, URL, action, proposer and target remain bound. Individual voter identities may remain filtered. Browser acceptance uses five distinct II application principals: the creator controls only one manager and the other participants sign their own votes. Native real-Governance membership fault proposals change and restore topic-1 membership before, during and after rehearsal; those injected votes are labelled separately from the positive browser quorum. The aggregate count and fresh
following do not establish historical electorate identities or uninterrupted
membership. A presently changed management configuration blocks new rehearsal fee review, independent team voting and sealing/readiness. An
unobserved change away and back cannot be ruled out by these APIs; the workflow
must not describe its rehearsal as proof of continuous membership or independent
human ownership. Missing/pruned execution evidence blocks automatic finalisation.

## Setup funding and stake

The supported route is a P-owned workflow ICP subaccount, CMC conversion into the
same P-owned Cycles Ledger subaccount, Cycles Ledger creation with `[P]`, then
installation of the certified, checksum-bound bootstrap asset. No factory or
provisional management creation API is part of the positive journey.

New creation reads the current Governance minimum stake and reviews the total
from a fresh conversion quote and current ledger fees. Send one ICP deposit to
the setup address shown in the browser. Your wallet charges its own transfer fee.
An alternate wallet format is available beside the address. The browser checks
the balance and shows the shortfall while it waits.

Receipt V3 uses a cumulative provisioning ceiling. The conversion pays only the
rounded-up ICP required for the cycle allocation and known cycles fees. Prior
reservation fees and the current reservation and transfer fees count against the
ceiling. Unused headroom and overfunding stay as ICP in the setup account. V1 and V2
receipts retain their original exact-budget conversion semantics and their bound
bootstrap. Opening an old receipt never changes its stake, funding or return account.

The technical details show the exact payment, current ICP fee, conversion rate,
Cycles Ledger fees, authorised allocation and the fixed return destination.
Conversion is irreversible after successful minting; spent/converted cycles are
not refundable ICP. Costs depend on network economics and execution. There is no
promise of a perpetual cycle balance or universal fixed provisioning cost.

The permanent staking nonce never expires and is not a payment timestamp. Each
first reviewed financial attempt receives its own ledger timestamp and original
IC ingress identity before signing. A never-dispatched plan can therefore wait
days without changing its accounts. An uncertain attempt keeps its original
identity even after deduplication or ingress-history retention expires. A typed,
certified refusal proving no execution permits a separately reviewed new attempt;
absence from history does not.

To prevent two imported receipts or tabs from both dispatching an attempt, a
bounded ICRC-2 compare-and-set reservation uses a purpose-specific spender
subaccount. ICP reservations use the management principal. The pinned Cycles
Ledger denies that spender, so its reservations use the fixed 29-byte opaque
principal derived from `dendrite/cycles-dispatch-marker/v1`. No key or canister
is created for this marker; pinned ordinary canister allocation uses 10-byte
principals. The amount is 1–16 ledger units,
strictly below the current transfer fee; it grants no application or third party
a spending credential. Only a new successful approval grants this tab dispatch
authority. Duplicate approval, lost reply or conflicting allowance does not. The
review includes this additional ledger fee and all proved prior reservation fees.
The approval memo commits the exact subsequent ingress request ID. Renewing after
refusal requires certified original approval and original financial replies.
An original development Cycles approval to the management principal is retained
verbatim on import. Only its certified typed error code 100001 establishes the
pinned pre-mutation denied-owner refusal; other generic errors remain uncertain.
Converted cycles retain their own fee/balance checks; a later first canister
creation does not require a new ICP conversion or change the staking nonce.

Before a staking address appears, the browser verifies the original certified
creation reply, sole P controller, economical settings, never-installed status,
exact module hash and replicated plan binding. It uses `install`, never `reinstall`.
An uncertain install reply is resolved by checking that exact module/state.

The browser pays required stake from the setup account to Governance's
C-and-nonce-derived staking subaccount. It verifies the installed controller and
its plan first. With V3 it pays only the observed shortfall, and a confirmed
original payment cannot be used to justify another. A contribution arriving
before claim counts toward the minimum. A later contribution can be refreshed on
the same bound neuron. The funded balance, outgoing payment and Governance's
cached stake are separate values. Recovery uses refreshed actual stake, current
fees and the original return account. Older modules retain their original
behavior until the owner explicitly reviews a supported migration.

Readiness discloses C's otherwise unused default ICP balance. Before teardown,
P must explicitly acknowledge that its current balance and any later arrivals
will become inaccessible. This acknowledgement is bound to the exact C, T and
reviewed plan; no stake or user-workflow balance is covered. A third-party deposit,
including below-fee dust after uninstall, cannot revoke that acknowledgement or
veto controller removal. There is no sweep, transfer endpoint or promised refund.
For a meaningful mistaken deposit, decline teardown and retain P's recoverable
controller authority while separately investigating recovery. An unresolved
creation payment or proposal liability still blocks its affected action.

Independent management and Ledger calls are not atomic. Funds can arrive between
balance observation and either teardown step; the acknowledgement explicitly
covers that risk. Removing code or controllers is never itself financial recovery.

While P still controls C, inspect its fresh cycle balance/settings through the separately
consented management capability. Maintain at least the reviewed reserve and enough
for retries and teardown. If external maintenance is necessary, the exact C
principal is the destination; independently review the external cycle provider's
method and fees. The application does not silently convert more ICP or expand a
saved provisioning budget. Empty immutable controllers retain only system state;
this workflow does not promise infinite retention or an emergency recovery key.
After P's controller authority is removed, its management credential cannot read
the private cycle balance. The handover's balance is the last observation before
that boundary, rather than continuing public balance monitoring.

## Consent, signing and browser lifetime

Normal team management retains its Governance-only child identity. Creation uses
separate named, memory-only capabilities with a maximum 15-minute lifetime:
Ledger/CMC/Cycles Ledger funding, management plus exact C, and exact C application
calls. Each derives from genuine II authentication, preserves P, inherits parent
restrictions and is discarded on cancellation, sign-out or route changes.
The ordinary application login owns the SDK's shared idle manager; disposing one
creation capability does not exit that singleton or reload the receipt handover.
Application inactivity still clears the browser heap through the existing reload,
and each provisioning child independently retains its short expiry.

A management target `aaaaa-aa` does not constrain method or `canister_id`/amount
arguments. Real replica controller checks and exact reviewed requests remain
necessary. Same-origin script integrity and the user's provisional ability to
replace C are residual trust boundaries. Certified assets establish served bytes,
not freedom from a compromised browser or hostile creator.

## Receipts and uncertain outcomes

The browser saves the validated nonsecret receipt in an IndexedDB journal keyed
by network, canonical origin, creator and creation ID. It waits for durable
writes before dispatch, after a financial reservation and when it learns original
results. Revisions prevent a stale tab from replacing a newer journal. The
on-chain reservation independently controls financial dispatch.

Use **My creations** and sign in as the original Dendrite principal to reopen a
saved creation. The file export remains available for backup and another device.
When browser storage is unavailable before a prepared request, download its
recovery file before continuing. Review production proposals and each
irreversible finalisation action separately.

Receipts contain public plan history, account derivations, exact arguments and
protocol evidence. Signing keys, signed envelopes, identities and delegations
stay out of the journal. Reopened Prepared operations become Unknown because they
may have crossed the dispatch boundary. The browser independently re-establishes
the canister, neuron, accounts, plan, installed module and current controllers.

| Uncertain boundary | Supported evidence and limitation |
| --- | --- |
| ICP transfer | Exact original block, or a bounded search from its saved ledger anchor; Ledger-endorsed archive retrieval. Time or a lower balance does not prove absence. |
| CMC conversion | Re-notify the original verified ICP block; verify any refund block. Purged notification history may remain unresolved. Never replace the payment just because it is old. |
| Canister creation | Prove the original permanent cycles burn, then the exact deduplication request. Duplicate without C or expired deduplication cannot authorise another creation. |
| Install | Exact current module and replicated initial binding; never wipe an unknown module. A prior code-removal checkpoint/version blocks fresh installation. |
| Claim/configuration | C's durable original effect and fresh Governance account/configuration readback. Same nonce cannot intentionally produce a second target; additive lock is never blindly repeated. |
| Registration/rehearsal | Original reserved operation, proposer, exact marked payload and Governance proposal ID. A bounded descending Governance history search can suggest original IDs for explicit replicated bootstrap verification; it never submits or clears uncertainty. Filtered/pruned history, a lost dispatch grant, or no match can remain blocked and require external investigation. |
| Teardown | Historical sealed provenance plus current certified module/controllers and fresh Governance/evaluator facts. Separate calls have a non-atomic gap. |

Historical transition certificates and present authority have different clocks.
For creation replies and owner-authenticated bootstrap checkpoints only, the
verifier reconstructs the exact request hash, then verifies BLS signatures, subnet
delegation/canister ranges with the complete SDK clock anchored to the certificate's
signed time. That time must follow the original request window and cannot be in
the future relative to the present clock. It becomes authentic only after signature
verification. A later certified read may prove an older request reply; no upper
age limit is imposed on that historical transition. The original expiry remains
part of the exact certified request ID. This narrow rule does not renew credentials. Fresh certificates, II credentials,
current module/controllers, target state and controller-history observations keep
ordinary current-time checks. Missing/forged history still blocks finalisation.

The source-bound compatibility list includes both exact qualified V1 build
variants from source 97343f8. Their checksum-verified bytes are served as certified
assets. Receipt import may resume those reviewed artifacts; it cannot supply an
arbitrary Wasm hash or URL. The original plan, nonce, accounts and financial
identities remain fixed. Removed code is never reinstalled for recovery.

For an already claimed public neuron with an approved installed bootstrap and
exactly `[P]`, **Recovery only** can establish fresh certified module/controllers,
owner-authenticated replicated plan and exact Governance C/T/account bindings
without historical creation evidence. This narrower path grants no provisioning,
plan edits or finalisation. The original fixed return destination still applies.

Recovery-only resume offers separately consented dissolution, the actual waiting
period, fixed-account stake/unused-ICP return and original-return reconciliation.
It cannot provision, change the plan, configure a long lock, register or finalise.
Only a separately reviewed approved same-code unseal/checkpoint recovery can
restore its existing mutation path. Unknown financial operations retain their
original identities. Missing code, another controller, incompatible artifacts,
private/unavailable Governance bindings or changed plan/stake block recovery and
preserve the remaining authority for investigation. After uninstall this path is
unavailable: it cannot replace the required historical teardown provenance or
authorise reinstalling C. These are workflow restrictions; P still has normal
canister-controller authority and can replace provisional code outside the wizard.

An unresolved cycles-only creation does not consume untouched ICP. A separately
saved fixed-account return may recover currently available workflow ICP while the
original creation remains Unknown. This does not recover cycles, infer C's identity
or enable replacement provisioning. Other potentially executed financial operations
remain blocking until their own protocol evidence resolves them.

A callback trap can leave the in-memory execution guard held while its original
durable effect remains pending. The explicit same-code recovery upgrade uses only
the certified original Wasm, sole P authority, saved receipt and existing stable
checkpoint. It neither reinstalls an empty canister nor dispatches a Governance
command. It first stops C and waits for its original unbounded remote calls to
drain, restarts only the approved code to read the settled checkpoint, and skips
the upgrade if that operation has already completed. A still-pending checkpoint
is stopped again before the same-code upgrade; after restart the whole replicated
checkpoint is compared. Concurrent progress causes a mismatch and needs fresh
readback. If quiescence cannot be established, no upgrade is sent. The replica
must permit the upgrade, then the original effect still needs reconciliation. Sealed
or unknown modules cannot use this path. An upgrade is not cancellation of a remote
effect and does not prove that an ambiguous financial call did not execute.

## Registration, rehearsal and irreversible finalisation

Production follows **register first, then finalise**. Registration assistance
exports exact `RegisterKnownNeuron` Candid or submits it through a separately
selected eligible proposer using the existing Governance-only identity. Review the
current fee and truthful provisional-controller description. This is a global NNS
proposal; adoption/execution and actual metadata readback are required. Rejection,
name collision, unavailable status or adopted-but-unexecuted status are not success.
Final readiness also checks the registered committed-topic variants against the
reviewed plan; changed, duplicate, unknown or unavailable topic metadata blocks it.
Browsing or finishing configuration submits no proposal automatically.
Registration rejection exposure is charged to its proposing neuron and the
Neuron Management rehearsal fee is charged on submission. Neither comes from
the setup wallet transfer. Review both current charges before funding setup,
then recheck each exact current amount and authority at proposal submission.

Next, managers demonstrate an executed benign refresh proposal for exact T. The
application verifies the target/action, execution, current electorate and actual
quorum. Registration and this rehearsal do not prove independent human ownership.

Readiness runs the unchanged evaluator. Only the two specifically expected
bootstrap failures (installed code and P's retained controller authority) may
remain. All financial/configuration work must be settled, registration and
manager/delegate facts fresh, target hotkeys absent, current approved code and sole
P control proven, reserve sufficient and final receipt saved.

Seal and reconcile outgoing work. The replicated sealed reply binds C's management-history
counter (`total_num_changes`). Approved code permits no configuration work while sealed; unsealing
requires P first to upgrade the same approved module, changing that counter. Stop C
and verify quiescence and the unchanged history counter. The direct `certified_data`
read-state path is unsupported by the pinned replica and is not used as evidence.
After uninstall, require exactly the next history counter as well as certified
module absence and retained P. Another tab's upgrade/unseal invalidates an old
sealed receipt. Stop/uninstall does not undo an already dispatched remote command.

1. Confirm complete C and T identities and **remove code**. Verify certified module
   absence with controllers still exactly `[P]`. Save the Code removed checkpoint.
2. Independently recheck C/T, absent module, retained P and fresh target state.
   Enter the complete identities again, acknowledge the separate irreversible
   action and **remove every controller** using an explicit empty list.

A restart between these steps uses exported provenance and chain reads without
calling removed code. After controller removal, verify certified empty controllers
and absent module, then obtain a new full report. Only its actual Compliant result
can be labelled Compliant. Concurrent legitimate manager changes can invalidate
the final report; the UI does not fabricate a rollback. Fresh preflight cannot
make NNS and management calls atomic.

The handover view includes T/C, managers, topics, receipt and existing management
controls. Ongoing governance and voting-power refresh obligations continue;
creation does not maintain perpetual compliance.

A dispatched registration or rehearsal reservation is not cancelled merely
because the browser reports an error. For audited no-creation Governance error
codes, the bootstrap verifies the original request ID, fixed Governance module,
root signature and typed certified reply, retains a bounded terminal audit, and
then allows a new explicitly reviewed reservation. A successful original reply
resolves its exact proposal ID. Lost/malformed/external replies and pruned history
remain uncertain. Legacy reservations without a pre-dispatch full ingress binding
cannot be cleared by supplying a newly rejected request with the same arguments.

## Cancellation limits

Before spending, cancel locally. After provisioning or possible stake funding,
preserve C and its bindings. Return unused workflow ICP only to the plan's fixed
account with a separate exact review. A claimed seven-day test neuron must
separately start dissolution and wait the real lock before fixed-account stake
disbursement. A production two-year lock cannot be reduced or immediately refunded.

The bootstrap disburses only a proven dissolved neuron, binding the reviewed
amount/fee and fixed destination. A lost reply is reconciled through the original
ledger block rather than a second disbursement. Only the pinned, audited
pre-dispatch Governance error codes prove a
rejection without execution. External errors (including Ledger failures), unknown
codes and malformed replies retain the original effect and cannot authorise a
replacement disbursement. Even an actual Ledger refusal may require external
investigation when the public response does not prove its financial outcome.
For a headless RecoverableTest, retain the original receipt and use the same
dfx principal P. Before a separately authorised recovery, certify that C still
runs the approved bootstrap with exactly P as controller. Read the owner-only
bootstrap status at the original plan revision and check its creation ID,
digest, nonce, C/T binding and fixed ICP return account against the receipt.
Independently read Governance and the staking account. The creation runner
ends at `RecoverableTestReady`. The separate headless recovery commands limit
signing to the exact original bootstrap and its bounded recovery operations.

Submit `StartDissolving` for that exact revision, then read Governance’s
`WhenDissolvedTimestampSeconds`. For an untouched seven-day test, the timestamp
is 604,800 seconds after Governance starts dissolution. Use the recorded
timestamp and a fresh Governance observation to establish unlocked stake.
Before disbursement, read cached stake, accrued neuron fees, the current
Governance transaction fee, and the ledger staking balance. Review the expected
return as cached stake less accrued neuron fees and the transaction fee.
Journal the exact original `Disburse` request before dispatch, and verify the
original ICP Ledger block against the Governance staking account, fixed return
account, amount and fee. Retain any ambiguous outcome and reconcile its
original ledger block through `ReconcileDisbursement`. Keep C with P and
enough cycles to preserve recovery authority while evidence is pending. The
native PocketIC lane exercises the delay using simulated network time.

After code removal, bootstrap state
is gone; after controller removal, routine creator recovery is gone. No developer
or service recovery controller remains.

See [architecture](../architecture.md), [bootstrap](../../canisters/bootstrap/README.md)
and the consolidated source-bound qualification report for exact protocol pins,
supported evidence and any failed/unrun release gates.

## External protocol upgrades

Creation uses the public Candid APIs at the fixed CMC, NNS Governance, ICP Ledger
and Cycles Ledger principals. Their installed Wasm hashes are not a compatibility
allowlist and are not prerequisites for reviewing a plan, spending, configuration
or recovery. Unexpected API replies, unavailable evidence, changed fees and
unresolved original outcomes still block the affected action. An unknown outcome
never authorises a replacement payment or duplicate canister creation.
The [ICRC-2 interface](https://github.com/dfinity/ICRC-1/blob/main/standards/ICRC-2/README.md)
has an implementation-specific `GenericError`; its numeric code alone is not a
non-execution proof. This includes a saved legacy management-spender approval:
its uncertain reservation stays unresolved, without preventing unrelated plans.

Financial recovery verifies the original certified request and reply, preserving
its destination, sender, argument, nonce and request ID across system upgrades.
Only the special historical Governance *non-execution refusal proof* retains its
original audited executable binding; an unproven refusal leaves that proposal
reserved. It does not block unrelated creations. The deterministic published
executables in `../../../tests/pocketic/fixtures/protocol-releases.json` are test
fixtures, not a registry of permitted production versions.

Dendrite's own temporary bootstrap remains checksum-bound to its reviewed release,
with exact controller, plan, staking-account and neuron bindings unchanged.
