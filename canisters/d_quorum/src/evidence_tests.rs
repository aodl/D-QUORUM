use candid::Principal;
use dendrite_types::{
    ALPHA_VOTE_NEURON_ID, ComplianceStatus, ControllerEvidence, EvaluationEvidence, KnownNeuron,
    MAX_DISSOLVE_DELAY_SECONDS as STANDARD, NeuronLookup, OMEGA_REJECT_NEURON_ID,
    RECOGNISED_TOPICS, RuleStatus, SOURCE_REVISION, evaluate,
};
use quorum_ic_clients::{
    evidence::normalize,
    governance::{DissolveState, Followees, Neuron, NeuronId},
};

const OBSERVED: u64 = 1_000_000;
const MANAGERS: [u64; 5] = [100, 101, 102, 103, 104];

fn following(topic: i32, ids: &[u64]) -> (i32, Followees) {
    (
        topic,
        Followees {
            followees: ids.iter().map(|&id| NeuronId { id }).collect(),
        },
    )
}

fn known(id: u64) -> KnownNeuron {
    KnownNeuron {
        id,
        name: format!("Known neuron {id}"),
        description: None,
        links: vec![],
    }
}

fn otherwise_compliant(
    state: Option<DissolveState>,
    observed_at: u64,
    aging_since: u64,
) -> EvaluationEvidence {
    let mut followees = vec![following(1, &MANAGERS), following(4, &MANAGERS[..3])];
    followees.extend(
        RECOGNISED_TOPICS
            .into_iter()
            .filter(|topic| !matches!(topic, 1 | 4))
            .map(|topic| following(topic, &[ALPHA_VOTE_NEURON_ID])),
    );
    let mut target = normalize(
        Neuron {
            id: Some(NeuronId { id: 42 }),
            controller: Some(Principal::from_slice(&[1])),
            cached_neuron_stake_e8s: 100_000_000,
            dissolve_state: state,
            aging_since_timestamp_seconds: aging_since,
            voting_power_refreshed_timestamp_seconds: Some(OBSERVED - 1),
            deciding_voting_power: Some(10),
            potential_voting_power: Some(10),
            followees,
            ..Default::default()
        },
        observed_at,
    )
    .unwrap();
    target.known_data = Some(known(42));
    let dependencies = MANAGERS
        .into_iter()
        .enumerate()
        .map(|(index, id)| {
            let mut manager = normalize(
                Neuron {
                    id: Some(NeuronId { id }),
                    followees: if index < 3 {
                        vec![following(4, &[OMEGA_REJECT_NEURON_ID])]
                    } else {
                        vec![]
                    },
                    ..Default::default()
                },
                OBSERVED,
            )
            .unwrap();
            manager.known_data = Some(known(id));
            (id, NeuronLookup::Found(Box::new(manager)))
        })
        .collect();
    EvaluationEvidence {
        now_seconds: OBSERVED,
        target: NeuronLookup::Found(Box::new(target)),
        dependencies,
        controller: Some(ControllerEvidence {
            call_succeeded: true,
            module_hash: None,
            controllers: vec![],
        }),
        source_failures: vec![],
        unknown_committed_topics: 0,
    }
}

#[test]
fn governance_dissolution_evidence_preserves_standard_admission() {
    use ComplianceStatus::{Compliant, Indeterminate, NonCompliant};
    use DissolveState::{DissolveDelaySeconds as Delay, WhenDissolvedTimestampSeconds as At};
    use RuleStatus::{Fail, Indeterminate as Unknown, Pass};
    let missing = (
        None,
        None,
        Unknown,
        Unknown,
        "dissolving state unavailable",
        Indeterminate,
    );
    let dissolved = (Some(0), Some(false), Fail, Fail, "dissolved", NonCompliant);
    let cases = [
        (
            "exact",
            Some(Delay(STANDARD)),
            OBSERVED,
            1,
            (
                Some(STANDARD),
                Some(false),
                Pass,
                Pass,
                "locked and not dissolving",
                Compliant,
            ),
        ),
        (
            "short",
            Some(Delay(STANDARD - 1)),
            OBSERVED,
            1,
            (
                Some(STANDARD - 1),
                Some(false),
                Pass,
                Fail,
                "locked and not dissolving",
                NonCompliant,
            ),
        ),
        (
            "long",
            Some(Delay(STANDARD + 1)),
            OBSERVED,
            1,
            (
                Some(STANDARD + 1),
                Some(false),
                Pass,
                Fail,
                "locked and not dissolving",
                NonCompliant,
            ),
        ),
        (
            "future with exact remaining delay",
            Some(At(OBSERVED + STANDARD)),
            OBSERVED,
            u64::MAX,
            (
                Some(STANDARD),
                Some(true),
                Fail,
                Pass,
                "dissolving",
                NonCompliant,
            ),
        ),
        (
            "immediately before",
            Some(At(101)),
            100,
            u64::MAX,
            (Some(1), Some(true), Fail, Fail, "dissolving", NonCompliant),
        ),
        ("at unlock", Some(At(101)), 101, u64::MAX, dissolved),
        ("after unlock", Some(At(101)), 102, u64::MAX, dissolved),
        (
            "maximum timestamp",
            Some(At(u64::MAX)),
            1,
            u64::MAX,
            (
                Some(u64::MAX - 1),
                Some(true),
                Fail,
                Fail,
                "dissolving",
                NonCompliant,
            ),
        ),
        (
            "minimum timestamp",
            Some(At(0)),
            u64::MAX,
            u64::MAX,
            dissolved,
        ),
        ("invalid zero delay", Some(Delay(0)), OBSERVED, 1, missing),
        ("contradictory age", Some(At(101)), 100, 1, missing),
        (
            "absent observation time",
            Some(At(101)),
            0,
            u64::MAX,
            missing,
        ),
        ("absent dissolve state", None, OBSERVED, 1, missing),
    ];
    for (
        name,
        state,
        at,
        age,
        (delay, dissolving, lock_result, delay_result, lock_observed, overall),
    ) in cases
    {
        let evidence = otherwise_compliant(state, at, age);
        let target = evidence.target.as_ref().unwrap();
        assert_eq!(
            (target.dissolve_delay_seconds, target.dissolving),
            (delay, dissolving),
            "{name}"
        );
        let report = evaluate(42, &evidence, SOURCE_REVISION);
        let rule = |id| report.rules.iter().find(|rule| rule.rule_id == id).unwrap();
        let lock_rule = rule("DENDRITE-LOCK-001");
        let delay_rule = rule("DENDRITE-LOCK-002");
        assert_eq!(lock_rule.status, lock_result, "{name}");
        assert_eq!(lock_rule.observed.as_deref(), Some(lock_observed), "{name}");
        assert_eq!(
            lock_rule.expected.as_deref(),
            Some("locked and not dissolving"),
            "{name}"
        );
        assert_eq!(delay_rule.status, delay_result, "{name}");
        let observed_delay = delay.map_or_else(
            || "unavailable".into(),
            |seconds| format!("{seconds} seconds"),
        );
        assert_eq!(
            delay_rule.observed.as_deref(),
            Some(observed_delay.as_str()),
            "{name}"
        );
        assert_eq!(
            delay_rule.expected.as_deref(),
            Some("63115200 seconds"),
            "{name}"
        );
        assert_eq!(report.overall_status, overall, "{name}");
        assert_eq!(
            quorum_policy::admit(&report).is_ok(),
            overall == Compliant,
            "{name}"
        );
    }
}
