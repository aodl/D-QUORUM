#[allow(dead_code)]
#[path = "support/browser_clock.rs"]
mod browser_clock;
#[path = "support/creation.rs"]
mod creation;
mod support;

use candid::{CandidType, Deserialize, Nat, Principal};
use pocket_ic::common::rest::{IcpFeatures, IcpFeaturesConfig};
use quorum_ic_clients::{GOVERNANCE, LEDGER, governance as g, ledger as l};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::{fs::PermissionsExt, process::ExitStatusExt},
    path::Path,
    process::{Child, Command},
    time::{Duration, Instant, SystemTime},
};
use support::*;

const HISTORICAL_BOOTSTRAP: &str =
    "1c549d159f28a9bc124d09aa7191c4150ceb221cc3e47c98e17f24f0488f9afa";

#[derive(CandidType, Deserialize)]
struct UnlockObservation {
    id: Option<g::NeuronId>,
    retrieved_at_timestamp_seconds: u64,
    state: i32,
}

#[derive(CandidType)]
struct ManagerRequest {
    neuron_id_or_subaccount: Option<g::Id>,
    command: Option<ManagerCommand>,
}

#[derive(CandidType)]
enum ManagerCommand {
    Configure(ConfigureManager),
}

#[derive(CandidType)]
struct ConfigureManager {
    operation: Option<ManagerOperation>,
}

#[derive(CandidType)]
enum ManagerOperation {
    RemoveHotKey {
        hot_key_to_remove: Option<Principal>,
    },
}

#[test]
#[ignore = "requires real protocol fixtures, the qualified bootstrap, and the named dfx signer"]
fn real_signed_headless_lifecycle_disburses_after_unlock() {
    signed_lifecycle(false);
}

#[test]
#[ignore = "requires real protocol fixtures, the qualified bootstrap, and the named dfx signer"]
fn real_signed_headless_lifecycle_recovers_lost_disbursement_reply() {
    signed_lifecycle(true);
}

fn signed_lifecycle(lose_reply: bool) {
    let output = Command::new("dfx")
        .args(["identity", "get-principal"])
        .env("DFX_IDENTITY", "codex_local")
        .output()
        .unwrap();
    assert!(output.status.success());
    let owner = Principal::from_text(String::from_utf8(output.stdout).unwrap().trim()).unwrap();
    let manager_id = 901;
    let contributor = user(91);
    let case = fs::canonicalize(std::env::var("DENDRITE_HEADLESS_TEST_STATE_PARENT").unwrap())
        .unwrap()
        .join(format!("case-{}-{lose_reply}", std::process::id()));
    fs::create_dir(&case).unwrap();
    fs::set_permissions(&case, fs::Permissions::from_mode(0o700)).unwrap();
    let clock = browser_clock::ClockServer::start(&case);
    let mut pic = builder()
        .with_server_url(clock.url.parse().unwrap())
        .with_initial_time(SystemTime::now().into())
        .with_icp_features(IcpFeatures {
            registry: Some(IcpFeaturesConfig::DefaultConfig),
            cycles_minting: Some(IcpFeaturesConfig::DefaultConfig),
            ..Default::default()
        })
        .build();
    println!("PocketIC instance started.");
    let mut manager = seed(manager_id, contributor, now(&pic));
    manager.hot_keys.push(owner);
    manager.known_neuron_data = Some(known(manager_id));
    install_real(
        &pic,
        vec![manager],
        vec![(
            l::Account {
                owner: contributor,
                subaccount: None,
            },
            1_000_000_000,
        )],
        artifact("governance-canister"),
        artifact("ledger-canister"),
    );
    creation::install_provisioning(&pic);
    let service = pic.create_canister();
    pic.add_cycles(service, 100_000_000_000_000);
    pic.install_canister(
        service,
        dendrite_wasm(),
        candid::encode_args(()).unwrap(),
        None,
    );
    println!("Real Governance, ICP Ledger, CMC and Cycles Ledger installed.");
    let gateway = pic.make_live(Some(4944));
    assert_eq!(gateway.port(), Some(4944));

    let state = case.join("journal");
    fs::create_dir(&state).unwrap();
    fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
    let wasm = root().join(format!(
        "dendrite/canisters/bootstrap/compat/{HISTORICAL_BOOTSTRAP}.wasm"
    ));
    assert_eq!(
        hex::encode(Sha256::digest(fs::read(&wasm).unwrap())),
        HISTORICAL_BOOTSTRAP
    );
    let runner = root().join("dendrite/tools/headless/create.mjs");
    let run_with_fault = |command: &str, extra: &[&str], lose_for: Option<Principal>| {
        let mut node = Command::new("node");
        browser_clock::align_command(&mut node, &case);
        if let Some(canister) = lose_for {
            node.arg("--import")
                .arg(root().join("tests/browser/headless-disbursement-fault.mjs"))
                .env("DENDRITE_TEST_DISBURSE_CANISTER", canister.to_text());
        }
        node.arg(&runner)
            .arg(command)
            .args([
                "--state",
                state.to_str().unwrap(),
                "--bootstrap",
                wasm.to_str().unwrap(),
                "--service",
                &service.to_text(),
                "--port",
                "4944",
                "--manager",
                &manager_id.to_string(),
            ])
            .args(extra)
            .output()
            .unwrap()
    };
    let run = |command, extra: &[&str]| run_with_fault(command, extra, None);
    let success = |output: std::process::Output| -> Value {
        assert!(
            output.status.success(),
            "runner: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let review = success(run("review-local", &[]));
    println!("Signed local review passed.");
    let id = review["creationId"].as_str().unwrap();
    let sub = hex::decode(review["funding"]["subaccount"].as_str().unwrap()).unwrap();
    assert_eq!(review["funding"]["owner"], owner.to_text());
    assert_eq!(
        review["funding"]["legacy"],
        hex::encode(l::account_id(owner, Some(&sub)))
    );
    let transfer = |to: l::Account, amount: u64| -> Nat {
        let response: Result<Nat, l::TransferError> = update(
            &pic,
            LEDGER,
            contributor,
            "icrc1_transfer",
            l::TransferArg {
                from_subaccount: None,
                to,
                fee: Some(Nat::from(10_000u64)),
                amount: Nat::from(amount),
                memo: None,
                created_at_time: None,
            },
        );
        response.unwrap()
    };
    let fund = l::Account {
        owner,
        subaccount: Some(sub),
    };
    let insufficient = run("fund-local", &["--creation", id]);
    assert!(!insufficient.status.success());
    let failure = String::from_utf8_lossy(&insufficient.stderr);
    assert!(failure.contains("outside this plan"), "{failure}");
    let unfunded: Nat = query(&pic, LEDGER, "icrc1_balance_of", fund.clone());
    assert_eq!(unfunded, Nat::from(0u64));
    transfer(
        l::Account {
            owner,
            subaccount: None,
        },
        200_000_000,
    );
    let interrupted_funding = run("fund-local", &["--creation", id, "--interrupt"]);
    assert_eq!(
        interrupted_funding.status.signal(),
        Some(9),
        "{}",
        String::from_utf8_lossy(&interrupted_funding.stderr)
    );
    let funding = success(run("fund-local", &["--creation", id]));
    assert_eq!(
        funding["sourceAccount"],
        hex::encode(l::account_id(owner, None))
    );
    let funded: Nat = query(&pic, LEDGER, "icrc1_balance_of", fund.clone());
    let repeat_funding = success(run("fund-local", &["--creation", id]));
    assert_eq!(repeat_funding["block"], funding["block"]);
    let still_funded: Nat = query(&pic, LEDGER, "icrc1_balance_of", fund.clone());
    assert_eq!(still_funded, funded);
    let funding_block = funding["block"].as_str().unwrap();
    let receipt_path = fs::read_dir(&state)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .ends_with(&format!("-{id}.json"))
        })
        .unwrap();
    let receipt = || {
        let row: Value = serde_json::from_slice(&fs::read(&receipt_path).unwrap()).unwrap();
        serde_json::from_str::<Value>(row["json"].as_str().unwrap()).unwrap()
    };
    let interrupted = run("run-local", &["--creation", id, "--interrupt"]);
    assert_eq!(
        interrupted.status.signal(),
        Some(9),
        "{}",
        String::from_utf8_lossy(&interrupted.stderr)
    );
    let before = receipt();
    let original = &before["intents"][0];
    assert_eq!(original["kind"], "PayConversion");
    assert_eq!(original["state"], "Unknown");
    assert!(original["reply_witness"].is_null());
    let reserved = original["dispatch_reservation"]["block_id"].clone();
    assert!(!reserved.is_null());
    let remaining: Nat = query(&pic, LEDGER, "icrc1_balance_of", fund.clone());
    assert!(remaining < funded);
    let recovered = success(run("reconcile-local", &["--creation", id]));
    assert_eq!(recovered["intents"][0]["state"], "Confirmed");
    assert_eq!(recovered["intents"].as_array().unwrap().len(), 1);
    assert!(recovered["canister"].is_null());
    let unchanged: Nat = query(&pic, LEDGER, "icrc1_balance_of", fund.clone());
    assert_eq!(unchanged, remaining);
    let result = success(run("run-local", &["--creation", id]));
    let final_receipt = receipt();
    let reconciled = &final_receipt["intents"][0];
    assert_eq!(reconciled["kind"], "PayConversion");
    assert_eq!(reconciled["state"], "Confirmed");
    assert_eq!(reconciled["request_binding"], original["request_binding"]);
    assert_eq!(reconciled["dispatch_reservation"]["block_id"], reserved);
    assert_eq!(
        reconciled["reply_witness"]["request_id"],
        original["request_binding"]["request_id"]
    );
    assert_eq!(final_receipt["intents"].as_array().unwrap().len(), 4);
    assert_eq!(result["phase"], "RecoverableTestReady");
    let repeated = success(run("run-local", &["--creation", id]));
    for field in ["canister", "neuron", "intents", "fundingBalance"] {
        assert_eq!(repeated[field], result[field]);
    }
    let canister = Principal::from_text(result["canister"].as_str().unwrap()).unwrap();
    let neuron_id: u64 = result["neuron"].as_str().unwrap().parse().unwrap();
    let reader = public_neuron(&pic, neuron_id);
    assert_eq!(reader.controller, Some(canister));
    assert!(reader.hot_keys.is_empty());
    assert_eq!(
        reader
            .followees
            .iter()
            .find(|(topic, _)| *topic == 1)
            .unwrap()
            .1
            .followees[0]
            .id,
        manager_id
    );
    assert_eq!(pic.get_controllers(canister), vec![owner]);
    assert_eq!(result["governanceStake"], "100000000");
    assert_eq!(
        result["returnAccount"],
        hex::encode(l::account_id(owner, None))
    );
    let interrupted_contribution = run("contribute-local", &["--creation", id, "--interrupt"]);
    assert_eq!(
        interrupted_contribution.status.signal(),
        Some(9),
        "{}",
        String::from_utf8_lossy(&interrupted_contribution.stderr)
    );
    assert_eq!(
        public_neuron(&pic, neuron_id).cached_neuron_stake_e8s,
        100_000_000
    );
    let refreshed = success(run("contribute-local", &["--creation", id]));
    let contribution = refreshed["block"].as_str().unwrap();
    assert_eq!(refreshed["neuron"], result["neuron"]);
    assert_eq!(refreshed["governanceStake"], "101000000");
    assert_eq!(refreshed["ledgerStake"], "101000000");
    let repeat_contribution = success(run("contribute-local", &["--creation", id]));
    assert_eq!(repeat_contribution["block"], refreshed["block"]);
    assert_eq!(
        public_neuron(&pic, neuron_id).cached_neuron_stake_e8s,
        101_000_000
    );

    let interrupted_return = run("return-local", &["--creation", id, "--interrupt"]);
    assert_eq!(
        interrupted_return.status.signal(),
        Some(9),
        "{}",
        String::from_utf8_lossy(&interrupted_return.stderr)
    );
    let returned = success(run("return-local", &["--creation", id]));
    assert_eq!(returned["sourceAfter"], "0");
    assert_eq!(returned["destinationAccount"], result["returnAccount"]);
    assert_eq!(
        success(run("return-local", &["--creation", id]))["block"],
        returned["block"]
    );

    let interrupted_dissolve = run("dissolve-local", &["--creation", id, "--interrupt"]);
    assert_eq!(
        interrupted_dissolve.status.signal(),
        Some(9),
        "{}",
        String::from_utf8_lossy(&interrupted_dissolve.stderr)
    );
    let dissolving = success(run("dissolve-local", &["--creation", id]));
    assert_eq!(
        success(run("dissolve-local", &["--creation", id]))["unlock"],
        dissolving["unlock"]
    );
    let unlock: u64 = dissolving["unlock"].as_str().unwrap().parse().unwrap();
    let governance = || -> Result<UnlockObservation, g::GovernanceError> {
        query(&pic, GOVERNANCE, "get_neuron_info", neuron_id)
    };
    let before_unlock = governance().unwrap();
    let ledger_account = l::Account {
        owner: GOVERNANCE,
        subaccount: Some(reader.account.clone()),
    };
    let return_account = l::Account {
        owner,
        subaccount: None,
    };
    let balance =
        |account: &l::Account| -> Nat { query(&pic, LEDGER, "icrc1_balance_of", account.clone()) };
    let full = public_neuron(&pic, neuron_id);
    assert_eq!(
        full.dissolve_state,
        Some(g::DissolveState::WhenDissolvedTimestampSeconds(unlock))
    );
    assert_eq!(before_unlock.id.unwrap().id, neuron_id);
    assert_eq!(before_unlock.state, 2);
    assert!(before_unlock.retrieved_at_timestamp_seconds < unlock);
    assert!(unlock - before_unlock.retrieved_at_timestamp_seconds <= 7 * 86_400);
    assert_eq!(
        balance(&ledger_account),
        Nat::from(full.cached_neuron_stake_e8s)
    );
    let destination_before = balance(&return_account);
    let history = |start, length| -> l::History {
        query(
            &pic,
            LEDGER,
            "query_blocks",
            l::BlocksArgs { start, length },
        )
    };
    let first_new_block = history(0, 1).chain_length;
    let locked = run("disburse-local", &["--creation", id]);
    assert!(!locked.status.success());
    assert!(
        String::from_utf8_lossy(&locked.stderr)
            .contains("has not independently established unlock")
    );
    let journal_path = state.join("lifecycle-disburse.json");
    assert!(!journal_path.exists());
    assert_eq!(history(0, 1).chain_length, first_new_block);
    assert_eq!(balance(&return_account), destination_before);
    assert_eq!(
        balance(&ledger_account),
        Nat::from(full.cached_neuron_stake_e8s)
    );

    let manager_update: g::ManageResponse = update(
        &pic,
        GOVERNANCE,
        contributor,
        "manage_neuron",
        ManagerRequest {
            neuron_id_or_subaccount: Some(g::Id::NeuronId(g::NeuronId { id: manager_id })),
            command: Some(ManagerCommand::Configure(ConfigureManager {
                operation: Some(ManagerOperation::RemoveHotKey {
                    hot_key_to_remove: Some(owner),
                }),
            })),
        },
    );
    assert!(matches!(
        manager_update.command,
        Some(g::ResponseCommand::Configure(_))
    ));
    assert!(!public_neuron(&pic, manager_id).hot_keys.contains(&owner));

    browser_clock::advance(&pic, &case, Duration::from_secs(unlock - now(&pic) + 1));
    let unlocked = governance().unwrap();
    assert_eq!(unlocked.id.unwrap().id, neuron_id);
    assert_eq!(unlocked.state, 3);
    assert!(unlocked.retrieved_at_timestamp_seconds >= unlock);
    let fee: Nat = query_empty(&pic, LEDGER, "icrc1_fee");
    let fee = u64::try_from(fee.0).unwrap();
    let expected = full.cached_neuron_stake_e8s - full.neuron_fees_e8s - fee;
    let journal = || serde_json::from_slice::<Value>(&fs::read(&journal_path).unwrap()).unwrap();

    let interrupted = if lose_reply {
        let output = run_with_fault("disburse-local", &["--creation", id], Some(canister));
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.signal(), Some(9), "{stderr}");
        assert!(
            stderr.contains("Dropped the original PocketIC disbursement response"),
            "{stderr}"
        );
        let entry = journal();
        assert_eq!(entry["state"], "Unknown");
        assert!(entry["block"].is_null());
        assert!(entry["witness"].is_null());
        assert_eq!(
            balance(&return_account),
            Nat(&destination_before.0 + expected)
        );
        Some(entry["binding"]["request_id"].clone())
    } else {
        None
    };
    let disbursed = success(run("disburse-local", &["--creation", id]));
    let confirmed = journal();
    let block: u64 = disbursed["block"].as_str().unwrap().parse().unwrap();
    assert!(block >= first_new_block);
    let original = history(block, 1);
    assert_eq!(original.first_block_index, block);
    assert_eq!(original.blocks.len(), 1);
    assert!(matches!(
        &original.blocks[0].transaction.operation,
        Some(l::Operation::Transfer { from, to, amount, fee: charge, .. })
            if *from == l::account_id(GOVERNANCE, Some(&reader.account))
                && hex::encode(to) == result["returnAccount"].as_str().unwrap()
                && amount.e8s == expected && charge.e8s == fee
    ));
    assert_eq!(disbursed["amount"], expected.to_string());
    assert_eq!(disbursed["fee"], fee.to_string());
    assert_eq!(confirmed["state"], "Confirmed");
    assert_eq!(confirmed["review"]["unlock"], unlock.to_string());
    assert_eq!(confirmed["binding"]["request_id"], disbursed["requestId"]);
    if let Some(request) = interrupted {
        assert_eq!(disbursed["requestId"], request);
    } else {
        assert_eq!(confirmed["witness"]["request_id"], disbursed["requestId"]);
    }
    let destination_after = Nat(&destination_before.0 + expected);
    assert_eq!(balance(&return_account), destination_after);
    assert_eq!(balance(&ledger_account), Nat::from(0u64));
    assert_eq!(disbursed["stakeAfter"], "0");
    assert_eq!(
        disbursed["destinationAfter"],
        destination_after.0.to_string()
    );
    match governance() {
        Ok(info) => {
            assert_eq!(info.id.unwrap().id, neuron_id);
            let empty: g::ListNeuronsResponse = update(
                &pic,
                GOVERNANCE,
                Principal::anonymous(),
                "list_neurons",
                g::ListNeurons {
                    neuron_ids: vec![neuron_id],
                    include_neurons_readable_by_caller: false,
                    include_empty_neurons_readable_by_caller: Some(true),
                    include_public_neurons_in_full_neurons: Some(true),
                    page_number: Some(0),
                    page_size: Some(1),
                    neuron_subaccounts: None,
                },
            );
            let [neuron] = empty.full_neurons.as_slice() else {
                panic!("missing final Governance stake");
            };
            assert_eq!(neuron.controller, Some(canister));
            assert_eq!(neuron.account, reader.account);
            assert_eq!(neuron.cached_neuron_stake_e8s, 0);
            assert_eq!(disbursed["governanceStake"], "0");
        }
        Err(error) => {
            assert_eq!(error.error_type, 4);
            assert_eq!(disbursed["governanceStake"], "neuron absent");
        }
    }
    let replay = success(run("disburse-local", &["--creation", id]));
    assert_eq!(replay, disbursed);
    assert_eq!(journal(), confirmed);
    assert_eq!(history(0, 1).chain_length, original.chain_length);
    assert_eq!(balance(&return_account), destination_after);
    assert_eq!(balance(&ledger_account), Nat::from(0u64));
    assert_eq!(pic.get_controllers(canister), vec![owner]);
    assert_eq!(receipt()["intents"], final_receipt["intents"]);
    println!(
        "Historical bootstrap {HISTORICAL_BOOTSTRAP}; funding block {funding_block}; contribution block {contribution}; unlock {unlock}; disbursement block {block}; returned {expected} e8s; fee {fee} e8s; lost reply {lose_reply}; original disbursement request {}",
        disbursed["requestId"],
    );
}
