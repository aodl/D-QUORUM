import { Principal } from "@icp-sdk/core/principal";
import { controlLabel, element } from "./dom.js";
import { parseIcpToE8s, buildAdvancedCommand, prepareStandardSetFollowing } from "./transaction.js";
import { TOPIC_LABELS } from "./compliance-view.js";

const field = (name, placeholder = "") => {
  const node = document.createElement("input");
  node.name = name; node.placeholder = placeholder;
  return node;
};
const choice = (values) => {
  const node = document.createElement("select");
  for (const [value, label] of values) { const item = document.createElement("option"); item.value = value; item.textContent = label; node.append(item); }
  return node;
};
const topicChoice = () => { const node = choice([...TOPIC_LABELS].map(([code, label]) => [String(code), `${code} — ${label}`])); node.name = "set-topic"; node.value = "1"; return node; };
const button = (label, listener) => { const node = element("button", label); node.type = "button"; node.addEventListener("click", listener); return node; };
const box = (title, warning) => { const node = document.createElement("fieldset"); node.append(element("legend", title), element("p", warning)); return node; };
const optionalNat = (value) => value === "" ? undefined : BigInt(value);
const optionalPercent = (value) => value === "" ? undefined : Number(value);
const hex32 = (value, label) => {
  if (!/^[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${label} must be exactly 64 hexadecimal characters.`);
  return Uint8Array.from(value.match(/../g), (pair) => Number.parseInt(pair, 16));
};
const csvIds = (value) => value === "" ? [] : value.split(",").map((part) => part.trim());

export function renderAdvancedCommands(root, context) {
  const section = document.createElement("details");
  section.className = "advanced-commands";
  section.append(element("summary", "Advanced Neuron Management commands"), element("p", "These operations are secondary. Standard-breaking or destructive requests require typing the target neuron ID during final confirmation."));
  const review = async (command, operation, highRisk = false) => context.showReview(await context.pipeline.reviewProposal({ targetId: context.report.neuron_id, managerId: context.managerId(), innerCommand: command, operation, highRisk }));
  const run = (action) => async () => { try { await action(); } catch (error) { context.fail(error); } };

  const configure = box("Configure", "Adding/removing target hotkeys or changing dissolution can change compliance. Join/Leave Community Fund changes financial-governance participation. Auto-stake maturity changes whether rewards are automatically staked. NNS is expected to reject making a known neuron private.");
  const configureKind = choice([["IncreaseDissolveDelay","Increase dissolve delay"],["SetDissolveTimestamp","Set dissolve timestamp"],["StartDissolving","Start dissolving"],["StopDissolving","Stop dissolving"],["AddHotKey","Add target hotkey"],["RemoveHotKey","Remove target hotkey"],["JoinCommunityFund","Join community fund"],["LeaveCommunityFund","Leave community fund"],["ChangeAutoStakeMaturity","Change auto-stake maturity"],["SetVisibility","Set visibility"]]);
  const configureValue = field("configure-value", "Seconds, principal, true/false, or visibility code");
  const visibilityChoice = choice([["1", "Private"], ["2", "Public"]]); visibilityChoice.name = "configure-visibility"; visibilityChoice.value = "2";
  const valueText = element("span"), valueLabel = controlLabel("", configureValue);
  valueLabel.replaceChildren(valueText, configureValue);
  const visibilityLabel = controlLabel("Configure visibility", visibilityChoice);
  const valueLabels = {
    IncreaseDissolveDelay: "Additional dissolve delay (seconds)",
    SetDissolveTimestamp: "Dissolve timestamp (Unix seconds)",
    AddHotKey: "Hotkey principal to add",
    RemoveHotKey: "Hotkey principal to remove",
    ChangeAutoStakeMaturity: "Auto-stake enabled (true or false)",
  };
  const updateConfigureFields = () => {
    const text = valueLabels[configureKind.value];
    valueLabel.hidden = !text;
    valueText.textContent = text ?? "";
    configureValue.placeholder = "";
    visibilityLabel.hidden = configureKind.value !== "SetVisibility";
  };
  configureKind.addEventListener("change", updateConfigureFields);
  updateConfigureFields();
  configure.append(controlLabel("Configure operation", configureKind), valueLabel, visibilityLabel, button("Review Configure", run(async () => {
    const kind = configureKind.value; const value = configureValue.value; let fields = { configureKind: kind };
    switch (kind) {
      case "IncreaseDissolveDelay": fields.seconds = Number(value); break;
      case "SetDissolveTimestamp": fields.timestampSeconds = BigInt(value); break;
      case "AddHotKey": case "RemoveHotKey": fields.principal = Principal.fromText(value).toText(); break;
      case "ChangeAutoStakeMaturity": if (value !== "true" && value !== "false") throw new Error("Enter true or false."); fields.enabled = value === "true"; break;
      case "SetVisibility": fields.visibility = Number(visibilityChoice.value); break;
      default: break;
    }
    await review(buildAdvancedCommand("Configure", fields), `Configure: ${kind}`, ["SetDissolveTimestamp","StartDissolving","AddHotKey","RemoveHotKey","JoinCommunityFund","LeaveCommunityFund","SetVisibility"].includes(kind));
  })));

  const spawn = box("Spawn", "Spawn moves maturity into a newly created neuron. A self-authenticating user controller is mandatory; omission would fall back to the blackholed Dendrite target controller and fail.");
  const spawnPercent = field("spawn-percent", "Optional percentage 1–100"), spawnController = field("spawn-controller", "Required self-authenticating user principal"), spawnNonce = field("spawn-nonce", "Optional nonce");
  spawn.append(controlLabel("Spawn percentage (optional)", spawnPercent), controlLabel("New neuron controller", spawnController), controlLabel("Spawn nonce (optional)", spawnNonce), button("Review Spawn", run(() => review(buildAdvancedCommand("Spawn", { percentage: optionalPercent(spawnPercent.value), newController: spawnController.value, nonce: optionalNat(spawnNonce.value) }), "Spawn from target maturity", true))));

  const split = box("Split", "Moves stake to a child neuron.");
  const splitAmount = field("split-amount", "Exact ICP amount"), splitMemo = field("split-memo", "Optional memo");
  split.append(controlLabel("Split amount in ICP", splitAmount), controlLabel("Split memo (optional)", splitMemo), button("Review Split", run(() => review(buildAdvancedCommand("Split", { amountE8s: parseIcpToE8s(splitAmount.value), memo: optionalNat(splitMemo.value) }), "Split target stake", true))));

  const claim = box("Claim or refresh cached stake", "Refreshes cached ledger stake and is different from RefreshVotingPower.");
  claim.append(button("Review ClaimOrRefresh", run(() => review(buildAdvancedCommand("ClaimOrRefresh"), "Refresh target cached ledger stake"))));

  const merge = box("Merge", "Source stake, maturity, and age may move into the target; Governance validates controller and state requirements.");
  const mergeSource = field("merge-source", "Source neuron ID");
  merge.append(controlLabel("Merge source neuron ID", mergeSource), button("Review Merge", run(() => review(buildAdvancedCommand("Merge", { sourceNeuronId: mergeSource.value }), "Merge source neuron into target", true))));

  const stake = box("Stake maturity", "Omitting percentage uses the NNS default.");
  const stakePercent = field("stake-percent", "Optional percentage 1–100");
  stake.append(controlLabel("Maturity percentage to stake (optional)", stakePercent), button("Review StakeMaturity", run(() => review(buildAdvancedCommand("StakeMaturity", { percentage: optionalPercent(stakePercent.value) }), "Stake target maturity"))));

  const maturity = box("Disburse maturity", "A destination is mandatory because proposal execution uses the blackholed target-controller context.");
  const maturityPercent = field("maturity-percent", "Percentage 1–100"), destinationKind = choice([["icrc","ICRC account"],["legacy","Legacy account identifier"]]), owner = field("maturity-owner", "ICRC owner principal"), destinationBytes = field("maturity-bytes", "Optional subaccount or legacy identifier: 64 hex characters"); destinationKind.name = "maturity-destination"; destinationKind.value = "icrc";
  const ownerLabel = controlLabel("ICRC owner principal", owner);
  const destinationLabel = controlLabel("", destinationBytes), destinationText = element("span");
  destinationLabel.replaceChildren(destinationText, destinationBytes);
  const updateDestinationFields = () => {
    const legacy = destinationKind.value === "legacy";
    ownerLabel.hidden = legacy;
    destinationText.textContent = legacy ? "Legacy account identifier (64 hex characters)" : "ICRC subaccount (optional, 64 hex characters)";
  };
  destinationKind.addEventListener("change", updateDestinationFields);
  updateDestinationFields();
  maturity.append(controlLabel("Maturity percentage to disburse (1–100)", maturityPercent), controlLabel("Disburse maturity destination type", destinationKind), ownerLabel, destinationLabel, button("Review DisburseMaturity", run(() => {
    const fields = { percentage: Number(maturityPercent.value) };
    if (destinationKind.value === "legacy") fields.accountIdentifier = hex32(destinationBytes.value, "Account identifier");
    else fields.account = { owner: Principal.fromText(owner.value).toText(), ...(destinationBytes.value ? { subaccount: hex32(destinationBytes.value, "Subaccount") } : {}) };
    return review(buildAdvancedCommand("DisburseMaturity", fields), "Disburse target maturity", true);
  })));

  const following = box("Set following", "Each explicit row replaces one recognised topic with zero to fifteen unique followees. Candidate restrictions are the same as the single-topic workflow.");
  const rows = document.createElement("div");
  const replacements = [];
  const addRow = () => {
    const row = element("div", undefined, "follow-replacement-row");
    const topic = topicChoice();
    const followees = field("set-followees", "Complete replacement; empty clears where permitted");
    const fixed = element("span", "");
    const update = () => {
      const code = Number(topic.value);
      const unrestricted = code === 1 || context.report.committed_topics?.some((entry) => entry.topic === code);
      fixed.textContent = unrestricted ? "" : "Exactly one approved default: alpha-vote, omega-vote, or omega-reject";
    };
    topic.addEventListener("change", update);
    update();
    row.append(controlLabel("Topic to replace", topic), controlLabel("Replacement followee neuron IDs", followees), fixed);
    replacements.push({ topic, followees });
    rows.append(row);
  };
  addRow();
  following.append(rows, button("Add topic row", addRow), button("Review SetFollowing", run(async () => {
    if (replacements.some(({ topic }) => topic.value === "")) throw new Error("Select an explicit recognised topic for every row.");
    const values = replacements.map(({ topic, followees }) => ({ topic: Number(topic.value), followeeIds: csvIds(followees.value) }));
    return context.showReview(await context.pipeline.reviewProposal({ targetId: context.report.neuron_id, managerId: context.managerId(), prepare: prepareStandardSetFollowing(values), operation: "Replace multiple topic followee lists", highRisk: true }));
  })));

  const unavailable = box("Recognised but unavailable", "Nested MakeProposal is rejected through a Neuron Management proposal; MergeMaturity was removed upstream; Disburse and DisburseToNeuron are rejected for a compliant not-for-profit=false target.");
  section.append(configure, spawn, split, claim, merge, stake, maturity, following, unavailable);
  root.append(section);
}
