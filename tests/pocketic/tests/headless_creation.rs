#[path = "support/creation.rs"]
mod creation;
mod support;

use candid::{Nat, Principal};
use pocket_ic::common::rest::{IcpFeatures, IcpFeaturesConfig};
use quorum_ic_clients::{LEDGER, ledger as l};
use serde_json::Value;
use std::{
    fs,
    os::unix::{fs::PermissionsExt, process::ExitStatusExt},
    process::Command,
    time::SystemTime,
};
use support::*;

#[test]
#[ignore = "requires real protocol fixtures, the qualified bootstrap, and the named dfx signer"]
fn real_pem_creation_resumes_certified_payment_and_refreshes_stake() {
    let output = Command::new("dfx")
        .args(["identity", "get-principal"])
        .env("DFX_IDENTITY", "codex_local")
        .output()
        .unwrap();
    assert!(output.status.success());
    let owner = Principal::from_text(String::from_utf8(output.stdout).unwrap().trim()).unwrap();
    let manager_id = 901;
    let contributor = user(91);
    let mut pic = builder()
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

    let state = fs::canonicalize(std::env::var("DENDRITE_HEADLESS_TEST_STATE_PARENT").unwrap())
        .unwrap()
        .join(format!("case-{}", std::process::id()));
    fs::create_dir(&state).unwrap();
    fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
    let wasm = std::env::var("DENDRITE_HEADLESS_TEST_BOOTSTRAP").unwrap();
    let runner = root().join("dendrite/tools/headless/create.mjs");
    let run = |command: &str, extra: &[&str]| {
        Command::new("node")
            .arg(&runner)
            .arg(command)
            .args([
                "--state",
                state.to_str().unwrap(),
                "--bootstrap",
                &wasm,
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
    let locked = run("disburse-local", &["--creation", id]);
    assert!(!locked.status.success());
    assert!(
        String::from_utf8_lossy(&locked.stderr)
            .contains("has not independently established unlock")
    );
    assert_eq!(receipt()["intents"], final_receipt["intents"]);
    println!(
        "local funding block {funding_block}; SIGKILL exit 137; certified conversion ID {} re-used; independent contribution block {contribution}\n{}",
        result["intents"][0]["requestId"],
        serde_json::to_string_pretty(&refreshed).unwrap()
    );
}
