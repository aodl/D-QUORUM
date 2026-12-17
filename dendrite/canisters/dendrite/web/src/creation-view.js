import {proposalEligibility} from "./proposal-eligibility.js";
import {acknowledgedDefaultIcp,defaultIcpDisclosure} from "./creation-default-icp.js";
import {element} from "./dom.js";
import {exactValue,renderExactNnsReview} from "./control-panel.js";
import {formatE8s} from "./transaction.js";
import {planJson,creationSetupIssues} from "./creation-plan.js";
import {TOPIC_LABELS} from "./compliance-view.js";
import {conversionCost} from "./creation-cost.js";
import {parseNeuronId} from "./ids.js";
import {OMEGA_REJECT_NEURON_ID} from "./preliminary-evidence.js";

const kind=value=>Object.keys(value??{})[0];
const field=(label,name,value="",type="text")=>{const wrap=element("label",label),input=document.createElement("input");input.name=name;input.type=type;if(type==="checkbox")input.checked=value===true;else input.value=value;wrap.append(input);return {wrap,input};};
function download(value,name,type="application/json") {const url=URL.createObjectURL(new Blob([value],{type})),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),0);}
const section=(label)=>{const root=document.createElement("section");root.append(element("h2",label));return root;};
const details=(label,body)=>{const root=document.createElement("details");root.append(element("summary",label),body);return root;};
const ids=text=>text.split(",").map(s=>s.trim()).filter(Boolean);

export function createCreationView({controller,copyText=()=>{},signedIn=()=>false,route=()=>"create",isCurrent=()=>true,owner=()=>undefined}){
  let root,error,copied,voteResult,productionProposer="",proofInput="",typedC="",typedT="",riskConfirmed=false,confirmationStage,editing=false;
  let discovery,catalogue,managerId="",teamManagerId="",idFallback=false,savedCreations,lookupFor,approved=false,working=false,progress,poll;
  let productionManagers=[],productionTopics=[],productionDelegates={},managerSearch="",reviewFailed=false,setupIssues=[],managerEvidence,draftOwner;
  const openDetails=new Set();
  const draft={profile:"",managers:"",stakeIcp:"2",provisionIcp:"1",provisionCycles:"2000000000000",committedTopics:"4",delegates:"",defaultNeuronId:"18422777432977120264",name:"",description:"",links:"",returnAccount:""};
  const emptyDraft={...draft};
  const c=controller;
  const act=operation=>async()=>{
    const principal=owner();
    error=undefined;
    try{await operation();}
    catch(cause){
      if(owner()===principal)error=String(cause?.message??cause)
        .replace(/Consent to (FundProvisioning|ManageBootstrap|CallBootstrap) first\./,"Continue with Internet Identity to authorise setup.").slice(0,1500);
    }
    if(!isCurrent()||owner()!==principal)return;
    render(root);
    if(error||setupIssues.length)root.querySelector?.('[role="alert"]')?.focus();
  };
  function button(label,operation){const b=element("button",label);b.type="button";b.disabled=c.busy;b.addEventListener("click",act(operation));return b;}
  function checkpoint(){return button("Save creation receipt",()=>{download(c.export(),`dendrite-creation-${c.receipt.plan.creation_id}.json`);});}
  function copyValue(label,value){const box=element("div",undefined,"creation-account");box.append(element("p",label),element("code",value),button(`Copy ${label}`,async()=>{await copyText(value);copied=label;}));return box;}
  function account(label,value){const box=section(label);box.append(copyValue("Account owner",value.owner),copyValue("Subaccount",value.subaccount),copyValue("Legacy account identifier",value.legacy));return box;}
  function importPanel(){const box=section("Resume creation"),file=document.createElement("input");file.type="file";file.accept="application/json,.json";file.name="creation-receipt";file.setAttribute("aria-label","Import creation receipt");
    const limited=field(" Recovery only: I am the original creator and still solely control the verified canister. I need to recover funds from its already claimed public neuron to the original fixed account. This route cannot provision, change the plan or finalise. My normal controller authority remains.","creation-recovery-only",false,"checkbox");
    file.addEventListener("change",act(async()=>{if(!file.files?.length)return;if(file.files[0].size>524288)throw Error("Receipt exceeds its size bound.");const json=await file.files[0].text();if(limited.input.checked)await c.import(json,{recoveryOnly:true,confirmed:true});else await c.import(json);}));
    box.append(element("p","Use a recovery file from this creation and sign in as its original creator."),file,details("Recovery-only options",limited.wrap));return box;}
  function teamVotePanel(){
    const box=element("div");if(!c.teamVote)return box;
    if(!signedIn()){box.append(element("p","Sign in above with your own Internet Identity to open the creator’s proposal file and review your vote."));return box;}
    const file=document.createElement("input");file.type="file";file.accept="application/json,.json";file.name="creation-team-receipt";
    file.setAttribute("aria-label","Import creator receipt for a manager vote");
    file.addEventListener("change",act(async()=>{
      if(!file.files?.length)return;
      if(file.files[0].size>524288)throw Error("Receipt exceeds its size bound.");
      voteResult=undefined;teamManagerId="";await c.teamVote.import(await file.files[0].text());
    }));
    box.append(element("p","Open the file from the creator to check the proposal and find your manager neurons."),file);
    const review=c.teamVote.review,pending=c.teamVote.prepared;
    if(review){
      const operation=review.kind==="Registration"?"Register":"Refresh voting power for";
      const proposer=review.proposerName?`${review.proposerName} (${review.proposer})`:`neuron ${review.proposer}`;
      const status={1:"Open",2:"Rejected",3:"Adopted",4:"Executed",5:"Failed"}[review.status]??"Unknown status";
      box.append(element("p",`${operation} ${review.name??"neuron"} (${review.target}). Proposal ${review.id} by ${proposer}. ${status}.`));
      if(review.kind==="Registration")box.append(element("p","Registration is decided by eligible NNS voters."));
      else if(review.tally)box.append(element("p",`Approval requires a majority of the proposal’s ${review.tally.total} manager ballots. Yes votes recorded: ${review.tally.yes}.`));
      const choices=review.choices.filter(choice=>choice.status==="Can vote");
      const display=choice=>choice.name?`${choice.name} (${choice.manager})`:String(choice.manager);
      const unavailable=review.choices.filter(choice=>choice.status!=="Can vote");
      if(!review.choices.length)box.append(element("p","This Internet Identity is not currently listed as controller or hotkey on any manager neuron in this creation."));
      for(const choice of unavailable)box.append(element("p",`${display(choice)} · ${choice.status}`));
      if(choices.length===1){
        box.append(element("p",`Vote using ${display(choices[0])}`),
          button("Review exact creation Yes vote",()=>c.teamVote.prepare(choices[0].manager)));
      }else if(choices.length>1){
        const label=element("label","Manager neuron for this vote"),select=document.createElement("select");
        select.name="creation-team-manager";
        const empty=element("option","Choose a manager neuron");empty.value="";select.append(empty);
        for(const choice of choices){const option=element("option",display(choice));option.value=String(choice.manager);select.append(option);}
        select.value=teamManagerId;
        const next=button("Review exact creation Yes vote",()=>c.teamVote.prepare(parseNeuronId(select.value)));
        next.disabled=!select.value;
        select.addEventListener("change",()=>{teamManagerId=select.value;next.disabled=!select.value;});
        label.append(select);box.append(label,next);
      }
    }
    if(voteResult)box.append(element("p",`Your Yes vote on proposal ${voteResult} was accepted by Governance.`,"status"));
    if(pending){
      const approve=field(" I reviewed this exact manager Yes vote","creation-team-consent",false,"checkbox");
      box.append(element("p",`Your Yes vote on proposal ${pending.id} will be cast by manager ${pending.manager}.`),
        details("Exact vote request",element("pre",exactValue(pending.request))),approve.wrap,
        button("Sign exact manager creation vote",async()=>{voteResult=await c.teamVote.submit({confirmed:approve.input.checked});}));
    }
    return box;
  }
  function planForm(){const form=document.createElement("form"),profile=document.createElement("select");profile.name="creation-profile";
    for(const [value,label]of[["","Choose a creation type"],["RecoverableTest","Recoverable test neuron — one manager"],["ProductionCandidate","Production Dendrite candidate — register first"]]){const option=element("option",label);option.value=value;profile.append(option);}profile.value=draft.profile;profile.disabled=Boolean(editing);
    const profileLabel=element("label","Creation profile");profileLabel.append(profile);form.append(profileLabel);profile.addEventListener("change",()=>{draft.profile=profile.value;render(root);});
    const production=draft.profile==="ProductionCandidate";
    form.append(element("p",production?"Requires 5–15 distinct public known managers, reviewed committed delegates, the Standard's two-year non-dissolving lock, registration and a real management quorum before finalisation.":"Requires one distinct public known manager, which may be your own. The pinned protocol initially locks the claimed neuron for seven days. It stays NonCompliant and recoverable; irreversible finalisation is unavailable."));
    const add=(label,name)=>{const f=field(label,name,draft[name]);f.input.disabled=editing&&["provisionIcp","provisionCycles","returnAccount"].includes(name);f.input.addEventListener("input",()=>draft[name]=f.input.value);form.append(f.wrap);};
    add(production?"Manager IDs (5–15, comma separated)":"Existing manager neuron ID","managers");add("Stake amount in ICP","stakeIcp");add("Maximum ICP for cycle provisioning, including reviewed ledger fees","provisionIcp");add("Cycles to authorise for creating the controller (1–10 trillion)","provisionCycles");add("Fixed recovery account identifier (blank uses P's default account)","returnAccount");
    if(production){add("Committed topic codes (comma separated)","committedTopics");add("Approved singleton default neuron ID","defaultNeuronId");
      const label=element("label","Delegates: one topic=manager,manager,manager row per committed topic"),input=document.createElement("textarea");input.name="delegates";input.value=draft.delegates;input.addEventListener("input",()=>draft.delegates=input.value);label.append(input);form.append(label);
      add("Proposed known-neuron name","name");add("Truthful proposed description","description");add("HTTPS links (comma separated)","links");}
    const submit=element("button",editing?"Review replacement plan":"Review creation plan");submit.disabled=c.busy||!signedIn();form.append(submit);if(editing)form.append(button("Cancel editing",()=>{editing=false;}));form.addEventListener("submit",event=>{event.preventDefault();act(async()=>{
      const delegates={};for(const line of draft.delegates.split(/\n/).map(s=>s.trim()).filter(Boolean)){const parts=line.split("=");if(parts.length!==2||delegates[parts[0]])throw Error("Each committed topic needs one distinct delegate row.");delegates[parts[0]]=ids(parts[1]);}
      const input={...draft,managers:ids(draft.managers),committedTopics:ids(draft.committedTopics).map(Number),delegates,metadata:production?{name:draft.name,description:draft.description,links:ids(draft.links)}:null};
      if(editing){await c.reviewRevision(input);editing=false;}else await c.review(input);
    })();});return form;}
  function selectField(label,name,choices,value,change){
    const wrap=element("label",label),input=document.createElement("select");
    input.name=name;
    for(const [value,text] of choices){const option=element("option",text);option.value=value;input.append(option);}
    input.value=value;
    input.addEventListener("change",()=>{change(input.value);render(root);});
    wrap.append(input);
    return wrap;
  }
  function primary(label,action){
    const control=button(label,action);
    control.className="button-primary";
    return control;
  }
  function guidedForm(){
    const form=element("form",undefined,"creation-card"),production=draft.profile==="ProductionCandidate";
    if(!editing)form.append(selectField("Creation type","creation-profile",[["","Choose a creation type"],["ProductionCandidate","Production Dendrite"],["RecoverableTest","Recoverable test"]],draft.profile,value=>{draft.profile=value;}));
    if(!draft.profile){
      form.append(element("p","Production aims to meet the Standard. It requires managers, a two-year lock, public registration and irreversible finalisation."),
        element("p","A recoverable test intentionally falls outside the Standard and retains recovery authority."));
      return form;
    }
    form.append(element("p",production?"Production requires 5–15 distinct public known manager neurons, a two-year lock, public registration, and approval of the rehearsal by a majority of manager neurons.":"The test intentionally remains outside the Standard. Once you start dissolution, withdrawing the stake takes seven days."));
    if(!signedIn()){form.append(element("p","Sign in with Internet Identity to find your manager neurons."));return form;}
    const known=discovery?.managers??[],choices=known.map(m=>[m.id,`${m.name} · ${m.id}`]);
    if(!discovery)form.append(element("p","Looking for your eligible managers…","status"));
    if(discovery&&!discovery.complete)form.append(element("p","Manager discovery is incomplete. Enter a manager ID if you do not see yours."));
    if(production){
      const names=new Map([...(catalogue??[]),...known].map(m=>[m.id,m.name]));
      const search=field("Find a manager by name or neuron ID","manager-search",managerSearch,"search");
      const usable=[...names].filter(([id])=>!productionManagers.includes(id));
      const results=selectField("Add a known manager","production-manager",[["","Choose a manager"]],"",value=>{if(value&&productionManagers.length<15){productionManagers.push(value);managerEvidence=undefined;}});
      const choices=results.children[0];
      const updateChoices=()=>{
        const query=managerSearch.trim().toLowerCase();
        choices.replaceChildren();
        for(const [id,label] of [["","Choose a manager"],...usable.filter(([id,name])=>/^\d+$/.test(query)?id===query:name.toLowerCase().includes(query)).map(([id,name])=>[id,`${name} · ${id}`])]){
          const option=element("option",label);option.value=id;choices.append(option);
        }
      };
      search.input.addEventListener("input",()=>{managerSearch=search.input.value;updateChoices();});
      updateChoices();
      form.append(search.wrap,results,element("p",`${productionManagers.length} managers selected. ${productionManagers.length<5?"Select at least 5.":"Up to 15 permitted."}`));
      if(catalogue&&!catalogue.length)form.append(element("p","The catalogue returned no known managers. Enter an exact ID or reload to check again."));
      const manual=field("Manager neuron ID","production-manager-id");
      const byId=element("div");
      byId.append(manual.wrap,button("Add manager by ID",()=>{
        const id=String(parseNeuronId(manual.input.value));
        if(productionManagers.includes(id))throw Error("That manager is already selected.");
        if(productionManagers.length===15)throw Error("Remove a manager before adding another. Production allows at most 15.");
        productionManagers.push(id);managerEvidence=undefined;
      }));
      form.append(details("Enter a manager ID",byId));
      const selected=element("ul",undefined,"creation-manager-list");
      for(const id of productionManagers){
        const name=names.get(id)??id;
        const item=element("li");
        const remove=button("Remove",()=>{productionManagers=productionManagers.filter(m=>m!==id);managerEvidence=undefined;for(const topic of productionTopics)productionDelegates[topic]=(productionDelegates[topic]??[]).filter(m=>m!==id);});
        remove.setAttribute("aria-label",`Remove ${name}`);
        const description=element("div");
        const evidence=managerEvidence?.get(id);
        const catalogueStatus=names.has(id)?"Listed as a known neuron.":"Known registration has not been confirmed.";
        const authority=evidence?.authority??known.find(m=>m.id===id)?.role??"No account authority confirmed.";
        description.append(element("span",name),element("p",id),element("p",catalogueStatus),element("p",authority));
        if(managerEvidence)description.append(element("p",evidence?"Public Governance record available.":"Public Governance record unavailable."));

        item.append(description,remove);
        selected.append(item);
      }
      if(productionManagers.length){
        form.append(selected);
        if(c.managerEvidence)form.append(button("Check manager evidence",async()=>{
          const requested=[...productionManagers],account=owner();
          const evidence=await c.managerEvidence(requested);
          if(owner()===account&&String(productionManagers)===String(requested))managerEvidence=evidence;
        }));
      }
      const topics=new Map([...TOPIC_LABELS].filter(([topic])=>topic>1));
      form.append(selectField("Add a committed topic","add-topic",[["","Choose a topic"],...[...topics].filter(([t])=>!productionTopics.includes(t)).map(([t,n])=>[String(t),n])],"",value=>{if(value)productionTopics.push(Number(value));}));
      form.append(element("p","Known registration, account authority and consent are separate. Each participating manager must authorise their own action."));
      form.append(element("p","For each committed topic, choose at least three of your managers. Each delegate must follow only Omega-reject on that topic."));
      for(const topic of productionTopics){
        const group=element("fieldset");
        group.append(element("legend",`${topics.get(topic)} delegates`),element("p",`${productionDelegates[topic]?.length??0} of at least 3 selected.`));
        for(const id of productionManagers){
          const available=productionDelegates[topic]??[];
          const f=field(names.get(id)??id,`delegate-${topic}-${id}`,available.includes(id),"checkbox");
          f.input.addEventListener("change",()=>{productionDelegates[topic]=f.input.checked?[...available,id]:available.filter(m=>m!==id);render(root);});
          const followees=managerEvidence?.get(id)?.followees.get(topic);
          const readiness=followees===undefined&&!managerEvidence?"Following not checked."
            : !managerEvidence?.has(id)?"Public following evidence unavailable."
            : followees?.length===1&&followees[0]===OMEGA_REJECT_NEURON_ID?"Follows only Omega-reject."
            :"Does not follow only Omega-reject.";
          const hint=element("span",readiness,"field-guidance");hint.id=`readiness-${topic}-${id}`;
          f.input.setAttribute("aria-describedby",hint.id);
          f.wrap.append(hint);group.append(f.wrap);
        }
        group.append(button(`Remove ${topics.get(topic)}`,()=>{productionTopics=productionTopics.filter(t=>t!==topic);delete productionDelegates[topic];}));
        form.append(group);
      }
      form.append(selectField("Default for other topics","defaultNeuronId",[["2947465672511369","Alpha vote"],["18363645821499695760","Omega vote"],["18422777432977120264","Omega reject"]],draft.defaultNeuronId,value=>{draft.defaultNeuronId=value;}));
      const descriptions={
        "2947465672511369":"Alpha-vote follows D-QUORUM and is registered to vote Reject late in the voting period if it has yet to vote.",
        "18363645821499695760":"Omega-vote is registered to copy D-QUORUM’s vote late in the voting period.",
        "18422777432977120264":"Omega-reject is registered to vote Reject late in the voting period.",
      };
      const followingHelp=element("div");
      followingHelp.append(element("p","Each uncommitted topic follows the single neuron you select."),
        element("p",descriptions[draft.defaultNeuronId]));
      form.append(details("How the default followees vote",followingHelp));
      for(const [label,name,hint] of [["Known neuron name","name","Required. Up to 200 UTF-8 bytes."],["Description (optional)","description","Up to 3,000 UTF-8 bytes."],["Links (optional)","links","Up to 10 HTTPS links, comma separated. Each can use up to 100 UTF-8 bytes."]]){
        const f=field(label,name,draft[name]);
        if(name==="description"){
          f.input.remove();
          f.input=element("textarea");f.input.name=name;f.input.rows=4;f.input.value=draft[name];f.wrap.append(f.input);
        }
        const guidance=element("span",hint,"field-guidance");guidance.id=`setup-hint-${name}`;
        f.input.setAttribute("aria-describedby",guidance.id);
        f.input.addEventListener("input",()=>{draft[name]=f.input.value;});
        f.wrap.append(guidance);form.append(f.wrap);
      }
    }else if(choices.length&&!idFallback&&(!managerId||known.some(m=>m.id===managerId))){
      form.append(selectField("Manager","manager-choice",[["","Choose a manager"],...choices],managerId,id=>{managerId=id;}),button("Enter a manager ID",()=>{idFallback=true;managerId="";}));
    }else{
      const manual=field("Existing manager neuron ID","manager-id",managerId);
      manual.input.addEventListener("input",()=>{managerId=manual.input.value;});form.append(manual.wrap);
      if(choices.length)form.append(button("Choose from your managers",()=>{idFallback=false;managerId="";}));
    }
    const destination=field("ICP wallet account identifier","creation-return-address",draft.returnAccount);
    destination.input.addEventListener("input",()=>{draft.returnAccount=destination.input.value;});
    const returnOptions=element("div");
    returnOptions.append(element("p","By default, withdrawals go to the ICP account for this Dendrite sign-in. To use a wallet you already control, enter its ICP account identifier."),destination.wrap);
    if(!editing)form.append(details("Choose a different withdrawal account",returnOptions));
    const proceed=element("button",editing==="revision"?"Review changes":reviewFailed?"Retry cost check":"Continue to cost review","button-primary");
    proceed.disabled=c.busy;
    const setupInput=()=>({
      profile:draft.profile,
      managers:production?productionManagers:[managerId],
      committedTopics:productionTopics,
      delegates:productionDelegates,
      defaultNeuronId:draft.defaultNeuronId,
      returnAccount:draft.returnAccount,
      metadata:production?{name:draft.name,description:draft.description,links:ids(draft.links)}:null,
    });
    const issueContainer=element("div",undefined,"setup-issue-container");
    const fields=[...(form.querySelectorAll?.("input, select, textarea")??[])];
    const descriptions=new Map(fields.map(control=>[control,control.getAttribute("aria-describedby")]));
    function showSetupIssues(){
      issueContainer.replaceChildren();
      for(const [control,hint] of descriptions){
        control.removeAttribute("aria-invalid");
        if(hint)control.setAttribute("aria-describedby",hint);
        else control.removeAttribute("aria-describedby");
      }
      if(!setupIssues.length)return;
      const summary=element("div",undefined,"error setup-errors");
      summary.setAttribute("role","alert");summary.tabIndex=-1;
      summary.append(element("p","Review these setup choices"));
      const list=element("ul");
      for(const [index,issue] of setupIssues.entries()){
        const item=element("li",issue.message);
        item.id=`setup-error-${index}`;
        list.append(item);
        const control=fields.find(input=>input.name===issue.field||input.name.startsWith(`${issue.field}-`)
          ||issue.field==="manager-id"&&input.name==="manager-choice");
        if(control){
          control.setAttribute("aria-invalid","true");
          control.setAttribute("aria-describedby",[control.getAttribute("aria-describedby"),item.id].filter(Boolean).join(" "));
        }
      }
      summary.append(list);
      issueContainer.append(summary);
    }
    if(setupIssues.length)setupIssues=creationSetupIssues(setupInput());
    showSetupIssues();
    form.addEventListener("input",()=>{
      if(!setupIssues.length)return;
      const issues=creationSetupIssues(setupInput());
      if(JSON.stringify(issues)===JSON.stringify(setupIssues))return;
      setupIssues=issues;
      showSetupIssues();
    });
    form.append(issueContainer,feedback(),proceed);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      void act(async()=>{
        const inputs=setupInput();
        if(editing==="revision"){
          await c.reviewRevision({...inputs,stakeIcp:draft.stakeIcp,provisionIcp:draft.provisionIcp,provisionCycles:draft.provisionCycles});
          editing=false;
        }else{
          setupIssues=creationSetupIssues(inputs);
          if(setupIssues.length){
            render(root);
            root.querySelector?.('[role="alert"]')?.focus();
            return;
          }
          progress="Checking current costs and public manager evidence…";
          try{await c.review(inputs,{replaceDraft:editing==="draft"});editing=false;reviewFailed=false;}
          catch(cause){reviewFailed=true;throw cause;}
          finally{progress=undefined;}
        }
      })();
    });
    if(editing)form.append(button("Cancel editing",()=>{editing=false;setupIssues=[];reviewFailed=false;}));
    if(c.busy)for(const control of form.querySelectorAll?.("input, select, textarea, button")??[])control.disabled=true;
    return form;
  }
  function feedback(){
    const message=element("p",error??progress??"",error?"error":"status");
    message.setAttribute("role",error?"alert":"status");
    if(error)message.tabIndex=-1;
    return message;
  }
  function setupCosts(){
    const q=c.observed.quote,p=c.plan;
    if(!q||q.cyclesOnly)return undefined;
    const cost=conversionCost(p.provision_cycles,q,c.observed.conversionFeesSpent??0n);
    return {...cost,fee:q.fee,total:p.stake_e8s+cost.current+2n*q.fee,maximum:p.stake_e8s+p.funding_budget_e8s+2n*q.fee};
  }
  function nextSetup(){
    const r=c.receipt,o=c.observed,p=c.plan,cost=setupCosts();
    if(c.prepared)return ["Dispatch",null];
    if(r.intents.some(i=>i.state==="Unknown"||i.state==="Prepared"))return ["Interrupted",null];
    if(!r.canister_id){
      if(!r.intents.some(i=>i.kind==="PayConversion"&&i.state==="Confirmed")){
        if(o.minimumChanged)return ["QuoteChanged",null];
        if(!cost||o.fundingBalance===undefined)return ["Refresh",null];
        if(cost.cumulative>p.funding_budget_e8s)return ["QuoteChanged",null];
        if(o.fundingBalance<cost.total)return ["Funding",null];
      }
      if(!c.hasCapability("FundProvisioning"))return ["FundProvisioning",null];
      return ["Provision",()=>c.prepareProvisioning()];
    }
    if(!c.hasCapability("ManageBootstrap"))return ["ManageBootstrap",null];
    if(!o.system)return ["Refresh",null];
    if(!o.system.moduleHash)return ["Install",()=>c.install()];
    if(o.stopped)return ["Stopped",null];
    if(!c.hasCapability("CallBootstrap"))return ["CallBootstrap",null];
    if(!o.state)return ["Refresh",null];
    const state=kind(o.state.phase),pending=kind(o.state.pending[0]?.step);
    if(pending&&!["Claim","Configure"].includes(pending))return ["Interrupted",null];
    if(state==="AwaitingStake"){
      if(o.stakeBalance===undefined)return ["Refresh",null];
      if(o.stakeBalance>=p.stake_e8s)return ["Claim",()=>c.advance({Claim:null})];
      if(r.intents.some(i=>i.kind==="PayStake"&&i.state==="Confirmed"))return ["StakeFunding",null];
      if(!c.hasCapability("FundProvisioning"))return ["FundProvisioning",null];
      if(o.fundingBalance<p.stake_e8s-o.stakeBalance+2n*(o.fee??p.icp_fee_e8s))return ["Funding",null];
      return ["PayStake",()=>c.prepareStakePayment()];
    }
    if(state==="Configuring")return ["Configure",()=>c.advance({Configure:null})];
    return [state,null];
  }
  async function driveSetup(){
    if(working)return;
    working=true;
    try{
      for(let i=0;i<62&&isCurrent()&&signedIn()&&approved;i++){
        let [step,run]=nextSetup();
        if(step==="Refresh"){await c.refresh();[step,run]=nextSetup();}
        if(step==="Dispatch"){
          if(c.journalError)return;
          await c.dispatch({setup:true,confirmed:true});await c.refresh();continue;
        }
        if(!run)return;
        progress={Provision:"Preparing your controller",Install:"Installing your controller",PayStake:"Preparing neuron stake",Claim:"Claiming your neuron",Configure:"Configuring your neuron"}[step];
        await run();
        if(!c.prepared&&step!=="Configure")await c.refresh();
      }
    }finally{working=false;progress=undefined;}
  }
  function connectSetup(profile){
    if(profile==="FundProvisioning"&&c.hasCapability(profile))return c.refresh().then(driveSetup);
    return c.connect(profile).then(()=>c.refresh()).then(driveSetup);
  }
  function monitor(){
    if(poll||!isCurrent()||!signedIn()||!approved||working||error)return;
    const [step]=nextSetup();
    if(!["Funding","StakeFunding","QuoteChanged"].includes(step))return;
    poll=setTimeout(async()=>{
      poll=undefined;
      if(!isCurrent()||!signedIn()||!approved||c.busy)return;
      await act(async()=>{await c.refresh();await driveSetup();})();
    },8000);
  }
  function creationSteps(test,index){
    const steps=element("ol",undefined,"creation-steps");
    (test?["Set up","Review","Create","Ready"]:["Set up","Review","Create","Register","Finalise","Ready"]).forEach((name,i)=>{
      const li=element("li",name);
      if(i===index)li.setAttribute("aria-current","step");
      steps.append(li);
    });
    return steps;
  }
  function beginEdit(mode){const p=c.plan,m=p.metadata[0];Object.assign(draft,{profile:kind(p.profile),managers:p.managers.join(","),stakeIcp:formatE8s(p.stake_e8s),provisionIcp:formatE8s(p.funding_budget_e8s),provisionCycles:String(p.provision_cycles),returnAccount:c.receipt.plan.return_account,committedTopics:p.committed_topics.join(","),delegates:p.following.filter(f=>p.committed_topics.includes(f.topic)).map(f=>`${f.topic}=${f.followees.join(",")}`).join("\n"),defaultNeuronId:String(p.following.find(f=>f.topic!==1&&!p.committed_topics.includes(f.topic))?.followees[0]??draft.defaultNeuronId),name:m?.name??"",description:m?.description??"",links:m?.links.join(",")??""});
      productionManagers=p.managers.map(String);productionTopics=[...p.committed_topics];productionDelegates=Object.fromEntries(p.following.filter(f=>p.committed_topics.includes(f.topic)).map(f=>[f.topic,f.followees.map(String)]));managerId=String(p.managers[0]);editing=mode;approved=false;managerEvidence=undefined;managerSearch="";setupIssues=[];reviewFailed=false;}
  function guidedWorkflow(){
    const r=c.receipt,p=c.plan,o=c.observed,test=kind(p.profile)==="RecoverableTest",cost=setupCosts(),[step]=nextSetup();
    const phase=kind(o.state?.phase);
    const done=["RecoverableTestReady","Recovering","Recovered"].includes(phase)&&test;
    const index=done?3:approved||r.intents.length||r.canister_id?2:1;
    const steps=creationSteps(test,index);
    const box=element("section",undefined,"creation-card"),managerNames=o.preflight?.managers.map(m=>m.scalar.known_neuron_data?.[0]?.name??String(m.id))??o.managerNames??p.managers.map(String);
    if(done){
      const title=phase==="Recovered"?"Stake returned":phase==="Recovering"?"Stake withdrawal":"Your test Dendrite is ready";
      box.append(element("h2",title),element("p",`Neuron ${r.neuron_id} · Managed by ${managerNames.join(", ")}`));
      const link=element("a","View neuron");link.href=`#/neuron/${r.neuron_id}`;
      box.append(link);
      const address=c.stakingAccount();
      if(address&&phase==="RecoverableTestReady"){
        const contribution=copyValue("staking address",address.legacy);
        contribution.append(button("Check stake balance",()=>c.refresh()));
        box.append(details("Add stake",contribution));
      }
      if(phase==="RecoverableTestReady"){
        if(o.stakeBalance>o.target?.cached_neuron_stake_e8s)box.append(button("Refresh contributed stake",async()=>{await c.advance({Claim:null});await c.refresh();}));
        const recoveryAction=element("div");
        recoveryAction.append(element("p","Starting dissolution begins the seven-day withdrawal period."),primary("Start dissolution",async()=>{await c.advance({StartDissolving:null},{confirmed:true});await c.refresh();}));
        box.append(details("Finish testing",recoveryAction));
      }else if(phase==="Recovering"){
        const unlock=o.target?.dissolve_state?.[0]?.WhenDissolvedTimestampSeconds;
        if(unlock!==undefined){
          box.append(element("p",`Withdrawal available ${new Date(Number(unlock)*1000).toLocaleString()}.`));
          if(o.stakeBalance>o.target?.cached_neuron_stake_e8s)box.append(primary("Refresh contributed stake",async()=>{await c.advance({Claim:null});await c.refresh();}));
          else if(unlock<=BigInt(Math.floor(Date.now()/1000)))box.append(primary("Review stake return",()=>c.prepareStakeDisbursement()));
          else box.append(primary("Check withdrawal status",()=>c.refresh()));
        }
      }else box.append(element("p",`ICP Ledger block ${o.state.disbursement_block[0]}.`));
      if(c.prepared)box.append(exactRequest());
    }else if(index===1){
      box.append(element("h2","Review setup costs"),element("p",`${test?"Manager":"Managers"}: ${managerNames.join(", ")}`));
      if(!test){
        const topics=p.following.filter(f=>p.committed_topics.includes(f.topic));
        const following=p.following.find(f=>f.topic===0)?.followees[0];
        const defaultName=new Map([["2947465672511369","Alpha vote"],["18363645821499695760","Omega vote"],["18422777432977120264","Omega reject"]]).get(String(following));
        box.append(element("p",`Name: ${p.metadata[0]?.name}`),element("p",`Committed topics: ${topics.map(f=>`${TOPIC_LABELS.get(f.topic)} (${f.followees.map(id=>managerNames[p.managers.indexOf(id)]??id).join(", ")})`).join("; ")}. Default: ${defaultName}.`));
      }
      if(!test&&o.governanceCosts){
        const registrationFee=o.governanceCosts.reject_cost_e8s;
        box.append(element("p","Before funding, confirm an authorised registration proposer with at least six months of remaining dissolve delay and enough available stake for the registration fee. The fee is charged to that neuron on submission and returned if the proposal is adopted."));
        const managers=o.preflight?.managers.filter(m=>m.role!=="No authority")??[];
        for(const {full,scalar} of managers){
          const reviewed=proposalEligibility(full,scalar,p.owner.toText(),registrationFee);
          box.append(element("p",`${scalar.known_neuron_data?.[0]?.name??full.id[0].id}: ${reviewed.reason??"Meets the observed registration proposer checks. Confirm the operator’s approval before spending."}`));
        }
      }
      if(cost){
        const setupSpend=cost.total-p.stake_e8s, withdrawal=r.plan.return_account;
        box.append(element("p",`${formatE8s(cost.total+cost.fee)} ICP estimated wallet debit`,"creation-total"),
          element("p",`${formatE8s(cost.maximum+cost.fee)} ICP maximum wallet debit. Both figures include one ${formatE8s(cost.fee)} ICP funding transfer fee.`),
          element("p",`${formatE8s(p.stake_e8s)} ICP becomes locked neuron stake. ${test?"Withdrawal is available seven days after you start dissolution.":"Production has a two-year lock."}`),
          element("p",`${formatE8s(setupSpend)} ICP estimated non-refundable setup cost, excluding the wallet transfer fee. Converted ICP and controller cycles are not automatically refunded.`),
          element("p",`Unused setup ICP can return only to the fixed withdrawal account ending ${withdrawal.slice(-8)}, subject to the return transfer fee.`),
          ...(!test&&o.governanceCosts?[element("p",`Governance proposal costs are separate: up to ${formatE8s(o.governanceCosts.reject_cost_e8s)} ICP for rejected registration and ${formatE8s(o.governanceCosts.neuron_management_fee_per_proposal_e8s)} ICP for rehearsal, charged to the proposing neuron.`)]:[]),
          details("Cost details",element("p",`Provisioning conversion ${formatE8s(cost.amount)} ICP. Setup ledger fees ${formatE8s(4n*cost.fee)} ICP. Provisioning contingency ${formatE8s(cost.maximum-cost.total>0n?cost.maximum-cost.total:0n)} ICP at this quote. Fixed withdrawal account ${withdrawal}.`)));
        if(o.minimumChanged||cost.cumulative>p.funding_budget_e8s)
          box.append(element("p","The stake minimum or quote changed. Review updated costs before approving."),primary("Review updated costs",()=>c.reviewUpdatedCosts()));
        else box.append(element("p","Approval accepts these setup terms. Guided setup can proceed within the reviewed limit after you fund the workflow account and separately grant the required signing permissions."),
          primary(test?"Approve test setup":"Approve candidate setup",async()=>{approved=true;await c.refresh();await driveSetup();}));
      }else box.append(primary("Refresh setup costs",()=>c.refresh()));
      if(c.canEditDraft)box.append(button("Edit setup",()=>beginEdit("draft")));
    }else if(step==="Funding"){
      const remaining=(r.canister_id?p.stake_e8s-(o.stakeBalance??0n)+2n*(o.fee??p.icp_fee_e8s):cost?.total??0n)-(o.fundingBalance??0n),address=c.fundingAccount();
      box.append(element("h2","Add funds for setup"),element("p",`Send ${formatE8s(remaining>0n?remaining:0n)} ICP. Dendrite checks this account automatically.`),copyValue("setup address",address.legacy),details("Other wallet formats",copyValue("account and subaccount",`${address.owner} / ${address.subaccount}`)));
    }else if(step==="StakeFunding"){
      box.append(element("h2","Waiting for neuron stake"),element("p",`${formatE8s(p.stake_e8s-o.stakeBalance)} ICP still needed in the staking account.`),copyValue("staking address",c.stakingAccount().legacy));
    }else if(step==="QuoteChanged"){
      box.append(element("h2","Setup costs changed"),element("p",o.minimumChanged?"Governance changed the minimum stake. Review the updated amount before continuing.":`The current price is above your approved provisioning ceiling of ${formatE8s(p.funding_budget_e8s)} ICP.`));
      if(!r.intents.length)box.append(primary("Review updated costs",async()=>{await c.reviewUpdatedCosts();approved=false;}));
    }else if(step==="Interrupted"){
      const pending=r.intents.find(i=>i.state==="Unknown"||i.state==="Prepared");
      box.append(element("h2","Checking an interrupted creation"),element("p","Dendrite will check the original request before continuing."));
      if(["PayConversion","PayStake","CreateCanister","ConvertCycles"].includes(pending?.kind)){
        const checkOriginal=async()=>{
          if(!c.hasCapability("FundProvisioning"))await c.connect("FundProvisioning");
          if(pending.kind==="ConvertCycles")await c.reconcileConversion();
          else{
            try{await c.readOriginalFinancialReply();}
            catch(error){
              if(!["PayConversion","PayStake"].includes(pending.kind)||pending.references.history_start===undefined)throw error;
              await c.searchOriginalPayment();
              if(pending.state==="Unknown")throw Error("The original payment is still unconfirmed. Continue the search to inspect more ledger history.");
            }
          }
          await c.refresh();
        };
        box.append(primary(c.hasCapability("FundProvisioning")?"Check original request":"Sign in to check the original request",checkOriginal));
      }
    }else if(step==="Dispatch"&&c.journalError&&!c.journalError.staleJournal){
      box.append(element("h2","Back up your creation"),element("p","Browser storage is unavailable. Download the recovery file before signing this request."),
        primary("Download recovery file and continue",async()=>{await checkpointBackup();await c.dispatch({setup:true,saved:true,confirmed:true});await c.refresh();await driveSetup();}));
    }else if(error&&c.journalError&&!c.journalError.staleJournal&&["Install","Claim","Configure"].includes(step)){
      box.append(element("h2","Back up your controller"),
        primary("Download recovery file and continue",()=>{checkpointBackup();approved=true;return driveSetup();}));
    }else{
      const scopes={FundProvisioning:"Continue with Internet Identity to fund setup",ManageBootstrap:"Continue with Internet Identity to install the controller",CallBootstrap:"Continue with Internet Identity to configure the neuron"};
      box.append(element("h2",working?"Creating your Dendrite":"Continue creation"));
      if(scopes[step])box.append(primary(scopes[step],()=>{approved=true;return connectSetup(step);}));
      else if(step==="Stopped")box.append(primary("Start the verified controller",()=>c.startInstalled()));
      else if(!working)box.append(primary("Resume setup",async()=>{approved=true;await c.refresh();await driveSetup();}));
    }
    if(!test)box.append(checkpoint());
    box.append(feedback());
    monitor();
    const technical=element("div");
    technical.append(...(test?[checkpoint()]:[]),capabilities(),details("Reviewed plan",element("pre",JSON.stringify(planJson(p),null,2))),recovery());
    if(o.fundingBalance!==undefined)technical.append(element("p",`Setup balance ${formatE8s(o.fundingBalance)} ICP. Fixed return account ${r.plan.return_account}.`));
    return [steps,box,details("Technical details",technical)];
  }
  function guidedProduction(){
    const r=c.receipt,p=c.plan,o=c.observed,phase=kind(o.state?.phase);
    const box=element("section",undefined,"creation-card");
    const pending=r.intents.find(i=>["Unknown","Prepared"].includes(i.state));
    const teardownPending=["Uninstall","ClearControllers"].includes(pending?.kind)&&!c.prepared;
    const finalised=!teardownPending&&(o.finalised||Boolean(r.sealed_witness&&o.system&&!o.system.moduleHash
      &&o.system.controllers.length===0&&r.intents.some(i=>i.kind==="ClearControllers"&&i.state==="Confirmed")));
    const verdict=kind(o.report?.overall_status);
    const completed=finalised&&verdict==="Compliant";
    const codeRemoved=o.system&&!o.system.moduleHash&&r.sealed_witness;
    const confirm=(label,name,action)=>{
      const acknowledge=field(label,name,false,"checkbox");
      box.append(acknowledge.wrap,primary(action.label,()=>action.run(acknowledge.input.checked)));
    };
    const latest=kind=>r.intents.findLast(i=>i.kind===kind&&i.state==="Confirmed")?.references.proposal_id;
    const stage=completed?5:r.sealed_witness||phase==="Sealed"||latest("Rehearsal")?4:phase==="AwaitingLock"?2:3;
    let checkpointVisible=Boolean(c.prepared);
    const refresh=()=>c.refresh();
    const reauthenticate=(label,profile)=>primary(label,async()=>{await c.connect(profile);await refresh();});

    box.append(element("h2",completed?"Your Dendrite is ready":finalised?"Controller removed":pending&&!c.prepared?"Check an interrupted creation":
      phase==="Recovering"?"Stake withdrawal":phase==="Recovered"?"Stake returned":
      phase==="AwaitingLock"?"Commit the two-year lock":r.sealed_witness||phase==="Sealed"?"Finalise your Dendrite":
      phase==="Rehearsing"||latest("Rehearsal")?"Verify manager approval":"Register your Dendrite"),
    element("p",`${p.metadata[0]?.name??"Dendrite"} · Neuron ${r.neuron_id}`));
    if(completed){
      const link=element("a","View verified neuron and management");
      link.href=`#/neuron/${r.neuron_id}`;
      box.append(element("p","The neuron meets the Dendrite Standard. Its controller canister has no installed code or controllers. Managers can use their existing Governance authority."),link);
    }else if(finalised){
      const link=element("a","View neuron and Standard report");
      link.href=`#/neuron/${r.neuron_id}`;
      const status={NonCompliant:"The latest Standard check found unmet requirements.",Indeterminate:"The latest Standard check could not establish compliance.",StandardUpdateRequired:"The latest Standard check requires an updated Standard."};
      box.append(element("p",`Controller removal is permanent. ${status[verdict]??"A fresh Standard check is still required."}`),
        link,primary("Check Standard verification",refresh));
    }else if(c.prepared){
      box.append(exactRequest({guided:true}));
    }else if(teardownPending){
      box.append(element("p","The original finalisation action is unconfirmed. Check its certified result before proceeding."),
        primary("Check original finalisation action",async()=>{await c.reconcileTeardown();await refresh();}));
    }else if(!c.hasCapability("ManageBootstrap")){
      box.append(reauthenticate("Continue with Internet Identity to verify your controller","ManageBootstrap"));
    }else if(!o.system){
      if(c.busy)box.append(element("p","Checking controller status…","status"));
      else box.append(primary("Check controller status",refresh));
    }else if(!codeRemoved&&!o.stopped&&!c.hasCapability("CallBootstrap")){
      box.append(reauthenticate("Continue with Internet Identity to verify creation progress","CallBootstrap"));
    }else if(pending){
      box.append(element("p","Check the original request before continuing. Its outcome must be reconciled before making a replacement request."));
      if(["Registration","Rehearsal"].includes(pending.kind)){
        box.append(primary("Check original proposal",async()=>{await c.readOriginalProposalReply();await refresh();}));
      }
    }else if(r.sealed_witness){
      box.append(element("p",`Controller canister ${r.canister_id}`));
      if(codeRemoved){
        box.append(element("p","The bootstrap code is gone. Removing all controllers permanently ends your ability to install code, recover the canister or change its settings. The neuron and manager following remain in place."),irreversible({guided:true}));
      }else if(o.stopped){
        box.append(element("p","Removing the bootstrap permanently deletes its local creation state. You still control the empty canister until the next, separate approval."),irreversible({guided:true}));
      }else{
        checkpointVisible=true;
        box.append(element("p","Readiness was verified. Save the recovery receipt, then stop the controller before reviewing permanent removal of its code."),checkpoint(),primary("Stop controller for final review",()=>c.stop()));
      }
    }else if(phase==="Sealed"&&o.state.rehearsal_proposal[0]!==undefined){
      box.append(element("p","Readiness was recorded on-chain. Recover the verified checkpoint and save your receipt before continuing."),
        primary("Recover verified readiness",async()=>{await c.seal(o.state.rehearsal_proposal[0]);await refresh();}));
    }else if(phase==="Recovering"||phase==="Recovered"){
      const unlock=o.target?.dissolve_state?.[0]?.WhenDissolvedTimestampSeconds;
      if(phase==="Recovered")box.append(element("p","The original stake return is confirmed. The controller remains under your authority."));
      else if(unlock!==undefined){
        box.append(element("p",`Governance records the end of dissolution as ${new Date(Number(unlock)*1000).toLocaleString()}.`));
        if(unlock<=BigInt(Math.floor(Date.now()/1000)))box.append(primary("Review stake return",()=>c.prepareStakeDisbursement()));
        else box.append(button("Check withdrawal status",refresh));
      }else box.append(button("Check withdrawal status",refresh));
    }else if(phase==="AwaitingLock"){
      box.append(element("p",`This commits ${formatE8s(p.stake_e8s)} ICP to a non-dissolving two-year delay. The delay cannot be shortened. Any later withdrawal requires starting dissolution and waiting the full delay.`));
      confirm("I approve committing the two-year lock","creation-lock-confirmed",{label:"Commit the two-year lock",run:async confirmed=>{await c.advance({CommitLock:null},{confirmed});await refresh();}});
    }else if(phase==="AwaitingRegistration"||phase==="Rehearsing"){
      const registering=phase==="AwaitingRegistration",proposal=latest(registering?"Registration":"Rehearsal");
      if(!proposal){
        const reviewed=o.preflight?.managers?.filter(m=>m.role!=="No authority").map(m=>({id:String(m.id),name:m.scalar.known_neuron_data?.[0]?.name}));
        const authorised=reviewed??discovery?.managers?.filter(m=>p.managers.includes(BigInt(m.id)))??[];
        const suggested=authorised.length===1?authorised[0]:undefined;
        const proposer=field(suggested?.name?`Proposing neuron ID · ${suggested.name}`:"Proposing neuron ID","creation-proposer",productionProposer||suggested?.id||"");
        proposer.input.addEventListener("input",()=>productionProposer=proposer.input.value);
        box.append(element("p",registering?"Submit the reviewed name and metadata to NNS Governance. The proposing neuron must have at least six months of remaining dissolve delay and cover the current rejection fee.":"Propose a voting-power refresh. A majority of the selected managers must approve it before you can finalise."),
          proposer.wrap,primary(registering?"Review registration proposal":"Review voting-power rehearsal",()=>c.prepareNnsProposal(registering?"Registration":"Rehearsal",parseNeuronId(proposer.input.value))));
        if(registering)box.append(details("Use an external proposer",(()=>{
          const steps=element("div");
          steps.append(element("p","The external proposer must verify their controller or hotkey authority, at least six months of remaining dissolve delay, and sufficient available stake for the current registration fee."),
            button("Export registration proposal",async()=>download(await c.exportRegistration(),`register-neuron-${r.neuron_id}.json`)),
            button("Verify external registration",async()=>{await c.advance({BeginRehearsal:null});await refresh();}));
          return steps;
        })()));
      }else{
        box.append(element("p",`Proposal ${proposal}. ${registering?"Registration requires adoption and execution by NNS Governance.":"The manager majority must approve and execute the voting-power refresh."}`),
          element("p","Share the saved proposal file and the My creations link. Each manager signs in with their own Internet Identity and reviews their own vote."));
        const votingLink=element("a","My creations · manager voting");votingLink.href="#/resume";box.append(votingLink);
        const observed=o.proposal?.id?.[0]?.id?.toString()===proposal?o.proposal:undefined;
        if(observed)box.append(element("p",({1:"Voting is open.",2:"The proposal was rejected.",3:"Adopted. Waiting for execution.",4:"The proposal executed.",5:"Proposal execution failed."})[observed.status]??"Governance has not returned a recognised proposal status.","status"));
        box.append(button("Check proposal status",()=>c.inspectProposal(BigInt(proposal))));
        if(registering){
          box.append(primary("Verify registration and begin rehearsal",async()=>{await c.advance({BeginRehearsal:null});await refresh();}));
        }else if(!acknowledgedDefaultIcp(r)){
          if(o.controllerIcpBalance===undefined)box.append(primary("Review controller balance before finalising",()=>c.reviewDefaultIcp()));
          else {
            box.append(element("p",`The controller account has ${formatE8s(o.controllerIcpBalance)} ICP. Finalisation makes this balance and later deposits inaccessible. Stake and unused setup ICP are separate.`));
            confirm("I accept that controller account funds become inaccessible","creation-default-icp-consent",{label:"Acknowledge controller balance",run:confirmed=>c.acknowledgeDefaultIcp({confirmed})});
          }
        }else box.append(primary("Verify manager approval and final readiness",async()=>{await c.seal(BigInt(proposal));await refresh();}));
      }
    }else box.append(primary("Check creation progress",refresh));
    const fee=o.fee??p.icp_fee_e8s;
    if(!pending&&!c.prepared&&o.fundingBalance>fee){
      const funds=element("div");
      funds.append(element("p",`Return ${formatE8s(o.fundingBalance-fee)} ICP to the fixed withdrawal account. The transfer fee is ${formatE8s(fee)} ICP.`),
        c.hasCapability("FundProvisioning")
          ?primary("Review return of unused setup ICP",()=>c.prepareReturnIcp())
          :reauthenticate("Continue with Internet Identity to return unused ICP","FundProvisioning"));
      box.append(details("Unused setup funds",funds));
    }
    if(!checkpointVisible)box.append(checkpoint());
    box.append(feedback());
    const technical=element("div");
    technical.append(capabilities(),details("Reviewed plan",element("pre",JSON.stringify(planJson(p),null,2))),recovery());
    return [creationSteps(false,stage),box,details("Technical details",technical)];
  }
  function checkpointBackup(){
    download(c.export(),`dendrite-creation-${c.receipt.plan.creation_id}.json`);
  }
  function resumePanel(){
    const box=element("section",undefined,"creation-card");
    if(!signedIn())box.append(element("p","Sign in to see the creations saved in this browser."));
    else if(!savedCreations)box.append(element("p","Looking for saved creations…","status"));
    else if(!savedCreations.length){
      const create=element("a","Create a Dendrite");create.href="#/create";
      box.append(element("p","No creations saved in this browser for this Dendrite account."),create);
    }
    else for(const row of savedCreations){
      const item=element("div",undefined,"creation-saved");
      item.append(element("p",`${row.plan.profile==="RecoverableTest"?"Recoverable test":"Production candidate"} · ${row.neuron?`Neuron ${row.neuron}`:row.canister?"Controller created":row.draft?"Draft — no funding recorded":"Setup in progress"}`),
        primary("Open creation",async()=>{approved=false;editing=false;await c.import(row.json,{stored:row,recoveryOnly:row.recoveryOnly,confirmed:row.recoveryOnly});await c.refresh();}));
      if(row.draft)item.append(element("p",`Draft reference ${row.plan.creation_id.slice(-8)}`));
      box.append(item);
    }
    box.append(element("p","Receipts stay in the browser where you saved them. To resume on this device, sign in as the original creator and import your recovery file."),feedback(),details("Import a recovery file",importPanel()),details("Vote as an independent manager",teamVotePanel()));
    return box;
  }
  function exactRequest({guided=false}={}){const pending=c.prepared,box=section("Review the exact next request");box.className="creation-review";
    const requestDetails=element("div");
    requestDetails.append(element("p",pending.details),element("p",`Destination: ${pending.intent.destination}. Argument SHA-256: ${pending.intent.argument_digest}. Recovery intent: ${pending.intent.id}.`),details("Exact typed request",element("pre",exactValue(pending.args))));
    if(guided&&!pending.nnsReview){
      const r=c.receipt;
      const effect={
        Uninstall:`Delete the code and creation state of controller ${r.canister_id} for neuron ${r.neuron_id}. You retain controller authority.`,
        ClearControllers:`Permanently remove all controller authority over ${r.canister_id}. The neuron ${r.neuron_id} remains bound to that canister. There is no routine rollback.`,
      }[pending.intent.kind];
      if(effect)box.append(element("p",effect));
      if(pending.intent.kind==="ReturnIcp")box.append(element("p",`Return ${formatE8s(pending.args.amount.e8s)} ICP to ${r.plan.return_account}. Transfer fee ${formatE8s(pending.args.fee.e8s)} ICP.`));
    }
    box.append(guided?details("Request details",requestDetails):requestDetails,checkpoint());
    if(pending.reservationArgs)box.append(element("p","Before this financial call, a bounded ICRC-2 compare-and-set reservation pays the separately reviewed Ledger fee. The exact fixed marker owner, subaccount and below-fee allowance are shown below; this grants no usable spending credential. Only a newly successful reservation permits this browser to dispatch the exact payment; duplicate/lost replies require reconciliation."),details("Exact atomic dispatch reservation",element("pre",exactValue(pending.reservationArgs))));
    const savedCheck=field(" I saved this exact recovery intent before dispatch","creation-intent-saved",false,"checkbox");box.append(savedCheck.wrap);
    if(pending.nnsReview){const pipeline={get state(){return c.prepared?"ready":"outcome-unknown";},submit:async(_review,{confirmed})=>{try{const result=await c.dispatch({saved:savedCheck.input.checked,confirmed});return {proposalId:result.proposal_id,operation:pending.nnsReview.operation};}catch(e){error=String(e?.message??e).slice(0,1500);render(root);throw e;}}};
      box.append(renderExactNnsReview(pipeline,pending.nnsReview,async()=>{},()=>{},{creation:guided}));}
    else {const approve=field(" I reviewed the exact source, destination, amount, fee and irreversible effects","creation-request-confirmed",false,"checkbox");box.append(approve.wrap,button("Sign exact creation request",()=>c.dispatch({saved:savedCheck.input.checked,confirmed:approve.input.checked})));}
    box.append(button("Cancel this unsent review",()=>c.discardPrepared()));return box;}
  function capabilities(){const box=document.createElement("div");box.className="creation-capabilities";
    for(const [profile,label]of[["FundProvisioning","Consent to funding capability"],["ManageBootstrap","Consent to controller management capability"],["CallBootstrap","Consent to exact bootstrap capability"]]){
      if(profile!=="FundProvisioning"&&!c.receipt?.canister_id)continue;
      if(profile!=="FundProvisioning"&&c.observed.system&&c.observed.system.controllers.length===0)continue;
      box.append(c.hasCapability(profile)?element("p",`${profile}: active, short-lived, memory only.`):button(label,()=>c.connect(profile)));}
    box.append(element("p","Management-canister target scoping does not constrain its canister_id, method, amount or settings arguments. Each exact review and the replica's actual controller check are additional safeguards. P can replace C's code while P remains its controller."));return details("Temporary signing capabilities and authority",box);}
  function irreversible({guided=false}={}){if(kind(c.plan.profile)!=="ProductionCandidate")return element("p","Recoverable test profiles cannot enter irreversible finalisation.");
    const stage=c.observed.system?.moduleHash?"remove-code":"remove-controllers";if(stage!==confirmationStage){confirmationStage=stage;typedC="";typedT="";riskConfirmed=false;}
    const box=document.createElement("div"),cf=field("Exact controller canister C","confirm-controller",typedC),tf=field("Exact neuron T","confirm-neuron",typedT),confirm=field(" I understand this separate irreversible action and its recovery boundary","creation-risk-confirmed",riskConfirmed,"checkbox");
    cf.input.addEventListener("input",()=>typedC=cf.input.value);tf.input.addEventListener("input",()=>typedT=tf.input.value);confirm.input.addEventListener("change",()=>riskConfirmed=confirm.input.checked);box.append(cf.wrap,tf.wrap,confirm.wrap);
    const params=()=>({typedCanister:typedC,typedNeuron:typedT,confirmed:riskConfirmed});
    if(c.observed.system&&!c.observed.system.moduleHash)box.append(button("Review removal of every controller",()=>c.prepareControllerRemoval(params())));
    else box.append(...(guided?[]:[button("Verify readiness",()=>c.readiness()),button("Stop and verify quiescence",()=>c.stop())]),button("Review removal of bootstrap code",()=>c.prepareUninstall(params())));
    return box;}
  function recovery(){const box=section("Interrupted operations and recovery"),block=field("Original ledger block or proposal ID","creation-recovery-reference",proofInput);block.input.addEventListener("input",()=>proofInput=block.input.value);
    box.append(element("p","Keep the original operation identity. Time passing, a lower balance, or a duplicate without a canister ID does not prove success or permit a replacement payment or canister."),block.wrap,
      button("Read the original certified financial reply",()=>c.readOriginalFinancialReply()),button("Verify original ICP transfer block",()=>c.reconcileLedger(BigInt(proofInput))),button("Search next bounded page for the original payment",()=>c.searchOriginalPayment()),button("Reconcile original CMC notification",()=>c.reconcileConversion()),
      button("Verify original cycles burn and recover its canister ID",()=>c.reconcileCreation(BigInt(proofInput))),button("Verify original teardown from certified state",()=>c.reconcileTeardown()),
      button("Inspect Governance proposal",()=>c.inspectProposal(BigInt(proofInput))));
    box.append(button("Reconcile the original reserved proposal ID",()=>c.reconcileNnsProposal(BigInt(proofInput))),button("Reconcile the original dissolved-stake return",()=>c.reconcileDisbursement(BigInt(proofInput))));
    const restartSearch=field(" Restart read-only proposal search from the latest page","creation-proposal-search-restart",false,"checkbox");box.append(restartSearch.wrap,button("Search one bounded Governance history page",()=>c.searchOriginalProposal({restart:restartSearch.input.checked})));
    if(c.observed.proposalSearch)box.append(element("p",`Proposal history inspection: ${JSON.stringify(c.observed.proposalSearch)}. Possible IDs require exact independent reconciliation; they are not submission or execution proof.`));
    const reservation=c.observed.state?.external_proposal?.[0];if(reservation){box.append(element("p",`Original ${kind(reservation.kind)} reservation: ${exactValue(reservation.intent_id)}. Dispatched: ${reservation.dispatched}. Proposal: ${reservation.proposal_id[0]??"unresolved"}.`));
      if(!reservation.dispatched&&!reservation.proposal_id.length){const cancel=field(" Release only this undispatched reservation; this does not cancel any NNS proposal","cancel-proposal-reservation",false,"checkbox");box.append(cancel.wrap,button("Cancel undispatched proposal reservation",()=>c.cancelUnsentProposalReservation({confirmed:cancel.input.checked})));}}
    box.append(button("Review return of leftover workflow ICP",()=>c.prepareReturnIcp()));
    const fresh=field(" I saved this creation's current receipt and will preserve its canister, funds and authority separately","creation-new-plan-consent",false,"checkbox");box.append(fresh.wrap,button("Start a separate fresh creation plan",()=>c.newPlan({confirmed:fresh.input.checked})));
    if(c.observed.recoveryScan)box.append(element("p",`Read-only ledger search: ${JSON.stringify(c.observed.recoveryScan)}. No match does not prove non-execution.`));
    if(c.receipt.neuron_id&&c.observed.system?.moduleHash){const consent=field(" I consent to starting dissolution and waiting the actual remaining lock; this does not refund spent cycles","creation-dissolution-consent",false,"checkbox");
      box.append(consent.wrap,button("Start reviewed recovery dissolution",()=>c.advance({StartDissolving:null},{confirmed:consent.input.checked})),button("Review dissolved stake disbursement",()=>c.prepareStakeDisbursement()));
      box.append(element("p",`Stake can return only to ${c.receipt.plan.return_account} once Governance allows the withdrawal, after applicable fees. A two-year lock cannot be shortened. Keep the controller canister and your control of it while waiting.`));}
    if(c.observed.state&&!c.receipt.sealed_witness&&!c.receipt.proposed_plan)box.append(button("Review plan changes",()=>beginEdit("revision")));
    if(c.observed.state?.pending.length&&!c.receipt.sealed_witness&&c.observed.system?.moduleHash){const upgrade=field(" I saved the original intent and approve upgrading only this same approved module, preserving its stable checkpoint","creation-upgrade-consent",false,"checkbox");box.append(upgrade.wrap,button("Recover interrupted bootstrap with the same approved code",()=>c.recoverUpgrade({confirmed:upgrade.input.checked})),element("p","An upgrade cannot undo an outgoing Governance effect. It restores a trapped execution guard only after the replica permits upgrading; the original pending effect must then be reconciled. Unknown or removed code is never reinstalled."));}
    if(c.receipt.sealed_witness&&c.observed.system?.moduleHash){const unseal=field(" I consent to unsealing this exact controller before code removal, invalidating finalisation readiness","creation-unseal-consent",false,"checkbox");box.append(unseal.wrap,button("Restore the recoverable configuration path",()=>c.unseal({confirmed:unseal.input.checked})));}
    if(c.observed.proposal)box.append(details("Observed proposal (read only)",element("pre",exactValue(c.observed.proposal))));
    return details("Recovery and remaining balances",box);}
  function limitedRecovery(){const box=section("Recover funds from an existing creation"),s=c.observed.state,unknown=c.receipt.intents.find(i=>["Unknown","Prepared"].includes(i.state));
    box.append(element("p","Recovery checks the approved code currently installed, the original creator’s sole controller authority, the stored plan and the public Governance binding to the same neuron and stake account. This route supports recovery only. It cannot provision, configure, change the plan, register or finalise. Stake can be withdrawn after Governance reports that it has unlocked."));
    if(c.observed.stopped)box.append(button("Start the verified installed bootstrap",()=>c.startInstalled()));
    else if(!c.observed.recoveryBound)box.append(element("p","Consent to controller management and the exact bootstrap capability, then refresh to verify the current on-chain recovery binding before any monetary action."));
    else if(kind(s?.phase)==="Sealed"){const consent=field(" I consent to the approved same-code unseal upgrade and invalidation of old readiness","creation-unseal-consent",false,"checkbox");box.append(checkpoint(),consent.wrap,button("Restore the recoverable configuration path",()=>c.unseal({confirmed:consent.input.checked})));}
    else if(unknown)box.append(element("p",`Original ${unknown.kind} intent ${unknown.id} is unresolved. Reconcile its exact evidence; no replacement spending is offered.`,"error"));
    else if(kind(s?.phase)==="Recovered")box.append(element("p",`The original stake return is confirmed at ledger block ${s.disbursement_block[0]}.`));
    else {const consent=field(" I separately consent to starting dissolution and waiting the actual remaining lock","creation-dissolution-consent",false,"checkbox");box.append(consent.wrap,button("Start reviewed recovery dissolution",()=>c.advance({StartDissolving:null},{confirmed:consent.input.checked})),button("Review dissolved stake disbursement",()=>c.prepareStakeDisbursement()));}
    const reference=field("Original return ledger block","creation-recovery-reference",proofInput);reference.input.addEventListener("input",()=>proofInput=reference.input.value);box.append(reference.wrap,button("Reconcile the original dissolved-stake return",()=>c.reconcileDisbursement(BigInt(proofInput))),button("Verify original ICP transfer block",()=>c.reconcileLedger(BigInt(proofInput))));if(!unknown)box.append(button("Review return of leftover workflow ICP",()=>c.prepareReturnIcp()));
    if(s?.pending.length){const upgrade=field(" I saved this receipt and consent to quiesced same-code recovery; it cannot repeat a financial effect","creation-upgrade-consent",false,"checkbox");box.append(upgrade.wrap,button("Recover original checkpoint with the approved same-code upgrade",()=>c.recoverUpgrade({confirmed:upgrade.input.checked})));}
    return box;
  }
  function configuration(){const s=c.observed.state,phase=kind(s?.phase),box=section("Configure and establish readiness");
    box.append(element("p",`Replicated bootstrap state: ${phase??"unavailable"}; bound neuron: ${c.receipt.neuron_id??"not claimed"}.`));
    if(s?.pending.length)box.append(element("p",`An original ${kind(s.pending[0].step)} operation remains unresolved. Use the same typed step to reconcile it; changing the plan cannot erase it.`,"error"));
    if(phase==="AwaitingStake")box.append(button("Verify funding and claim the one bound neuron",()=>c.advance({Claim:null})));
    if(phase==="Configuring")box.append(button("Advance one reviewed configuration step",()=>c.advance({Configure:null})));
    if(phase==="AwaitingLock"&&kind(c.plan.profile)==="ProductionCandidate"){const check=field(" I separately authorise the irreversible two-year non-dissolving lock","creation-lock-confirmed",false,"checkbox");box.append(check.wrap,button("Commit the reviewed lock",()=>c.advance({CommitLock:null},{confirmed:check.input.checked})));}
    if(phase==="RecoverableTestReady")box.append(element("p","Recoverable test ready — NonCompliant. P retains sole canister control. No target hotkey was added. Use the benign manager proposal rehearsal below; irreversible finalisation is unavailable.","status"));
    if(phase==="Recovered")box.append(element("h2","Recovered — stake return confirmed"),element("p",`Original stake return ledger block: ${s.disbursement_block[0]}. C remains under P's control; converted or spent provisioning costs are not an ICP refund. Preserve the receipt and controller identity.`),checkpoint());
    if(["AwaitingRegistration","Rehearsing","RecoverableTestReady"].includes(phase)){
      const proposer=field("Existing proposer or manager neuron ID","creation-proposer",c.plan.managers[0].toString()),proposal=field("Proposal ID to inspect, vote on or prove","creation-proposal",proofInput);
      proposal.input.addEventListener("input",()=>proofInput=proposal.input.value);box.append(proposer.wrap,proposal.wrap);
      if(kind(c.plan.profile)==="ProductionCandidate")box.append(button("Review global known-neuron registration proposal",()=>c.prepareNnsProposal("Registration",BigInt(proposer.input.value))),button("Export registration payload for an external proposer",async()=>download(await c.exportRegistration(),`register-neuron-${c.receipt.neuron_id}.json`)),button("Begin registered manager rehearsal",()=>c.advance({BeginRehearsal:null})));
      box.append(button("Review benign manager refresh proposal",()=>c.prepareNnsProposal("Rehearsal",BigInt(proposer.input.value))),button("Review manager Yes vote",()=>c.prepareCreationVote(BigInt(proposer.input.value),BigInt(proposal.input.value))),button("Inspect this proposal",()=>c.inspectProposal(BigInt(proposal.input.value))));
      if(kind(c.plan.profile)==="ProductionCandidate")box.append(button("Verify executed quorum and seal finalisation",()=>c.seal(BigInt(proposal.input.value))));}
    if(phase==="Sealed"&&kind(c.plan.profile)==="ProductionCandidate")box.append(element("p","Ready to finalise requires the last fresh evaluator and manager checks. Export the sealed receipt before stopping C. There are two separate irreversible confirmations."),checkpoint(),irreversible());
    return box;}
  function render(container){
    const focused=container?.contains?.(document.activeElement)?document.activeElement:undefined;
    renderContent(container);
    if(!container)return;
    for(const panel of container.querySelectorAll?.("details")??[]){
      const label=panel.querySelector("summary")?.textContent;
      panel.open=openDetails.has(label);
      panel.addEventListener("toggle",()=>{if(panel.isConnected){if(panel.open)openDetails.add(label);else openDetails.delete(label);}});
    }
    if(focused){
      const replacement=[...container.querySelectorAll("input, select, textarea, button, summary")].find(node=>node.tagName===focused.tagName&&(focused.name?node.name===focused.name:node.textContent===focused.textContent));
      (replacement?.disabled?undefined:replacement)?.focus({preventScroll:true});
    }
  }
  function renderContent(container){if(!container)return;root=container;root.replaceChildren();root.className="creation-workflow";root.setAttribute("aria-busy",String(c.busy));
    const resume=route()==="resume",principal=owner(),current=principal??signedIn();
    if(principal&&draftOwner&&principal!==draftOwner){
      Object.assign(draft,emptyDraft);
      managerId="";teamManagerId="";productionManagers=[];productionTopics=[];productionDelegates={};
      managerSearch="";reviewFailed=false;setupIssues=[];idFallback=false;editing=false;error=undefined;copied=undefined;
    }
    if(principal)draftOwner=principal;
    if(lookupFor!==current){
      lookupFor=current;voteResult=undefined;productionProposer="";discovery=undefined;catalogue=undefined;
      savedCreations=undefined;managerEvidence=undefined;approved=false;
    }
    if(signedIn()&&resume&&savedCreations===undefined&&c.savedCreations){
      savedCreations=null;
      void c.savedCreations().then(rows=>{if(lookupFor===current){savedCreations=rows;if(isCurrent())render(root);}},()=>{if(lookupFor===current){savedCreations=[];error="Saved creations are unavailable. You can import a recovery file.";if(isCurrent())render(root);}});
    }
    const needsManagers=editing==="draft"||!resume&&!c.plan||c.receipt?.version===3&&kind(c.plan?.profile)==="ProductionCandidate"
      &&["AwaitingRegistration","Rehearsing"].includes(kind(c.observed.state?.phase));
    if(needsManagers&&signedIn()&&discovery===undefined&&c.discoverManagers){
      discovery=null;
      void c.discoverManagers().then(result=>{if(lookupFor===current){discovery=result;if(result.complete&&result.managers?.length===1&&!idFallback&&!managerId)managerId=result.managers[0].id;if(isCurrent())render(root);}},()=>{if(lookupFor===current){discovery={complete:false};if(isCurrent())render(root);}});
    }
    if((!resume&&!c.plan||editing)&&signedIn()&&draft.profile==="ProductionCandidate"&&catalogue===undefined&&c.knownManagers){
      catalogue=null;
      void c.knownManagers().then(rows=>{if(lookupFor===current){catalogue=rows;if(isCurrent())render(root);}},()=>{if(lookupFor===current){catalogue=[];if(isCurrent())render(root);}});
    }
    root.append(element("h1",resume?"My creations":"Create a Dendrite"));
    if(principal&&c.plan&&c.receipt.plan.owner!==principal){root.append(resumePanel());return;}
    if(!c.plan&&resume){root.append(resumePanel());return;}
    if(!c.plan&&c.discoverManagers){root.append(creationSteps(draft.profile==="RecoverableTest",0),guidedForm());return;}
    if(c.receipt?.version===3&&!signedIn()){
      root.append(element("p","Sign in as the creator to open this saved creation."));return;
    }
    if(c.receipt?.version===3&&!editing&&!c.recoveryOnly&&!c.receipt.proposed_plan&&!c.receipt.bootstrap_upgrade){
      const phase=kind(c.observed.state?.phase);
      if(kind(c.plan.profile)==="ProductionCandidate"&&c.receipt.neuron_id
        &&(c.receipt.sealed_witness||!["AwaitingStake","Configuring"].includes(phase))){
        root.append(...guidedProduction());return;
      }
      root.append(...guidedWorkflow());return;
    }
    if(error){const message=element("p",error,"error");message.setAttribute("role","alert");root.append(message);}
    if(copied){const message=element("p",`Copied ${copied}.`,"status");message.setAttribute("role","status");root.append(message);}
    if(!signedIn())root.append(element("p","Sign in above to establish your stable II application principal P. Browsing never starts a payment or signature prompt."));
    if(!c.plan){root.append(planForm(),importPanel(),teamVotePanel());return;}
    if(editing){
      if(editing==="draft"){
        root.append(creationSteps(draft.profile==="RecoverableTest",0),
          element("p","Reviewing changes creates a separate unfunded draft with a fresh quote. The original draft and its funding account remain in My creations. Its fixed withdrawal account is carried forward."),
          guidedForm());
      }else root.append(element("p","Review changes to this creation’s manager or governance settings."),c.receipt.version===3?guidedForm():planForm());
      return;
    }
    const p=c.plan,r=c.receipt,o=c.observed;root.append(element("p",`Profile: ${kind(p.profile)}. Creator P: ${p.owner}. Controller C: ${r.canister_id??"not provisioned"}. Neuron T: ${r.neuron_id??"not claimed"}.`),element("p",`Stake: ${formatE8s(p.stake_e8s)} ICP. Separate maximum cycle-provisioning spend: ${formatE8s(p.funding_budget_e8s)} ICP; creation allocation: ${p.provision_cycles} cycles. Retained cycle reserve: ${p.cycle_reserve}.`),checkpoint(),capabilities(),button("Refresh independent chain evidence",()=>c.refresh()),details("Reviewed plan and authority",element("pre",JSON.stringify(planJson(p),null,2))));
    root.append(element("p",`Fixed settings bound by this profile and bootstrap artifact: public visibility (2), zero target hotkeys, observed not_for_profit=false, and a non-dissolving lock of ${p.lock_seconds} seconds. The not-for-profit value does not prevent every dissolution or economic command.`));
    if(o.preflight?.managers)for(const m of o.preflight.managers)root.append(element("p",`Manager ${m.id}: ${m.role}. Known registration does not prove independent human ownership or consent.`));
    if(kind(p.profile)==="ProductionCandidate"&&o.preflight?.managers.some(m=>m.role==="No authority"))root.append(element("p","Other managers use their own II sessions to vote on the exact exported creation proposal. Their individual ballots may be hidden from P; Governance execution and its aggregate tally establish the recorded quorum. This does not prove uninterrupted historical membership. Dendrite does not add manager hotkeys or change their following automatically.","error"));
    if(o.quote?.cyclesOnly)root.append(element("p",`Cycles are already converted. Current Cycles Ledger fee: ${o.quote.cyclesFee}. No new ICP payment or conversion quote is used for this creation step.`));else if(o.quote)root.append(element("p",`Last observed ICP fee ${o.quote.fee} e8s; cycles-ledger fee ${o.quote.cyclesFee}; XDR/ICP rate ${o.quote.rate.xdr_permyriad_per_icp}/10,000 at ${o.quote.rate.timestamp_seconds}. Provisioning dispatch independently requires a fresh quote.`));
    if(o.quoteError)root.append(element("p",`Provisioning quote unavailable: ${o.quoteError}. No conversion payment can be sent. Existing controller and recovery evidence remain separately inspectable.`,"error"));
    if(o.quote?.estimatedDepositCredit!==undefined)root.append(element("p",`Conversion estimate: ${o.quote.estimatedGrossCycles} gross cycles, less ${o.quote.cyclesFee} deposit fee. The atomic creation reservation and creation each charge ${o.quote.cyclesFee}; estimated cycles left in P's account: ${o.quote.estimatedRemainingCycles}. The ${p.provision_cycles} creation allocation includes management creation costs; actual C balance is checked before installation.`));
    if(o.fundingBalance!==undefined)root.append(element("p",`User-controlled workflow balance: ${o.fundingBalance} e8s ICP; ${o.cyclesBalance} cycles. Converted and spent cycles are not an ICP refund.`));
    if(o.controllerIcpBalance!==undefined)root.append(element("p",defaultIcpDisclosure(o.controllerIcpBalance),"warning"));
    if(r.canister_id&&r.neuron_id&&kind(c.plan.profile)==="ProductionCandidate"&&!o.finalised){const consent=field(" I understand that C's unused default ICP balance, including any later deposits, will be inaccessible after teardown. This does not settle any creation liability or authorise spending stake/workflow funds.","creation-default-icp-consent",false,"checkbox");root.append(button("Review unused controller-account funds",()=>c.reviewDefaultIcp()),consent.wrap,button("Acknowledge unused controller-account funds",()=>c.acknowledgeDefaultIcp({confirmed:consent.input.checked})));}
    if(o.management)root.append(element("p",`Last observed controller C cycle balance: ${o.management.cycles}; reviewed minimum reserve: ${p.cycle_reserve}. Execution and storage consume cycles. For independently reviewed external cycle maintenance, the exact destination is C=${r.canister_id}. No additional ICP conversion or increased budget is automatic.`));
    if(o.capabilityCleanupFailed)root.append(element("p","Local creation signing handles were discarded. SDK cleanup reported a failure; any further creation action requires fresh explicit consent.","status"));
    if(o.stakeBalance!==undefined)root.append(element("p",`Staking account balance ${formatE8s(o.stakeBalance)} ICP. Reviewed stake ${formatE8s(p.stake_e8s)} ICP.`));
    if(o.awaitingPublicVisibility)root.append(element("p","C has verified the new private neuron's binding through Governance. Publish visibility in the next configuration step before P can independently read its full public record. No public compliance report is asserted yet."));
    if(c.prepared){root.append(exactRequest(),c.recoveryOnly?limitedRecovery():recovery());return;}
    if(c.recoveryOnly){root.append(limitedRecovery());return;}
    if(r.proposed_plan){const consent=field(" I approve this exact revision and its invalidated readiness approvals","creation-revision-confirmed",false,"checkbox");root.append(element("h2","Reviewed plan revision — application unconfirmed"),details("Exact proposed revision",element("pre",JSON.stringify(r.proposed_plan,null,2))),checkpoint(),consent.wrap,button("Apply reviewed plan revision",()=>c.commitRevision({confirmed:consent.input.checked})),button("Reconcile plan revision after interruption",()=>c.reconcileRevision()),button("Cancel revision only if original plan is still confirmed",()=>c.cancelRevision()));return;}
    if(c.canUpgradeBootstrap){const approval=field(" I reviewed upgrading this exact historical C to the current certified bootstrap while preserving its original plan and financial identities","creation-upgrade-review",false,"checkbox");root.append(details("Supported historical bootstrap update",(()=>{const box=section("Review approved bootstrap migration");box.append(approval.wrap,button("Prepare approved bootstrap migration",()=>c.prepareBootstrapUpgrade({confirmed:approval.input.checked})));return box;})()));}
    if(r.bootstrap_upgrade&&r.bootstrap_upgrade.state!=="Confirmed"){const approve=field(" I saved the migration receipt and reviewed stop, exact approved upgrade and restart for this C","creation-upgrade-consent",false,"checkbox");root.append(element("p",`Historical module migration ${r.bootstrap_upgrade.state}: ${r.bootstrap_upgrade.from_sha256} → ${r.bootstrap_upgrade.to_sha256}. No replacement canister, staking nonce or account is created.`),approve.wrap,button("Apply or reconcile approved bootstrap migration",()=>c.applyBootstrapUpgrade({confirmed:approve.input.checked})));return;}
    const unresolved=r.intents.find(i=>["Unknown","Prepared"].includes(i.state));if(unresolved){if(["Registration","Rehearsal"].includes(unresolved.kind))root.append(button("Read the original certified proposal reply",()=>c.readOriginalProposalReply()),button("Reconcile certified proposal refusal",()=>c.reconcileProposalRefusal()));root.append(element("p",`Interrupted/unknown ${unresolved.kind}: retain original intent ${unresolved.id}. No replacement spending is enabled.`,"error"),recovery());return;}
    if(!r.canister_id){root.append(account("Fund your workflow-specific account",c.fundingAccount()),element("p",`Fund this P-owned account with ${p.funding_budget_e8s} e8s for cycle provisioning. Your external wallet pays its own additional funding fee. Stake is funded separately. Your NNS dapp principal/account may differ; no funds pass through Dendrite or D-QUORUM.`),button("Review next provisioning request",()=>c.prepareProvisioning()));}
    else if(o.finalised||(o.system&&!o.system.moduleHash&&o.system.controllers.length===0)){const status=kind(o.report?.overall_status)??"Unavailable";root.append(element("h2",`Finalised — ${status}`),element("p",`T=${r.neuron_id}; C=${r.canister_id}. Module absence and empty controllers must be independently observed. Continuing manager governance and voting-power refresh obligations remain.`));const link=element("a","Open existing neuron management controls");link.href=`#/neuron/${r.neuron_id}`;root.append(element("p",`Manager neurons: ${p.managers.join(", ")}. Committed topics: ${p.committed_topics.join(", ")}.`),details("Final topic following",element("pre",exactValue(p.following))),link,checkpoint());}
    else if(o.system&&!o.system.moduleHash){if(r.sealed_witness){root.append(element("h2","Code removed — P still controls C"),element("p","The bootstrap's application state is gone. Resume from historical provenance and current chain reads. There is no automatic reinstall."),irreversible());}else if(r.neuron_id||r.checkpoints.some(p=>["Installed","CodeRemoved","Finalised"].includes(p.kind))||o.management?.version!==0n)root.append(element("h2","Interrupted controller — provenance required"),element("p","Code is absent, but a never-installed creation is not established. Preserve C and its stake bindings. Installation and automatic finalisation are blocked."));else root.append(element("h2","Provision controller"),button("Install the pinned bootstrap (install only)",()=>c.install()));}
    else if(o.stopped&&r.sealed_witness){root.append(element("h2","Sealed and stopped — P still controls C"),element("p","The installed module is present and stopped. The sealed receipt and fresh external state provide readiness evidence."),checkpoint(),irreversible());}
    else if(o.stopped){root.append(element("h2","Interrupted — approved bootstrap is stopped"),element("p","P retains control. Start only this verified installed module, then read its original plan and outstanding operations. This does not reinstall code or repeat a financial command."),button("Start the verified installed bootstrap",()=>c.startInstalled()));}
    else if(o.state){const address=c.stakingAccount();if(address&&!r.neuron_id)root.append(account("Fund the verified neuron staking account",address),element("p",`Send exactly ${p.stake_e8s} e8s stake to this Governance-owned account. Underpayment pauses; extra unsolicited funding is not silently spent.`),button("Review optional payment from P's workflow balance",()=>c.prepareStakePayment()));root.append(configuration());}
    else root.append(element("p","Authenticate the exact bootstrap capability and refresh. The staking address stays hidden until the installed module and bound plan are verified."));
    root.append(recovery(),details("Non-secret receipt contents",element("pre",JSON.stringify({creation:r.plan.creation_id,plan:r.plan_digest,intents:r.intents,checkpoints:r.checkpoints},null,2))));
  }
  return {render};
}
