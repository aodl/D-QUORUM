import {spawn, execFile} from "node:child_process";
import {createHash, createPublicKey, verify} from "node:crypto";
import {createServer} from "node:http";
import {promisify} from "node:util";
import {AnonymousIdentity, Cbor, requestIdOf} from "@icp-sdk/core/agent";
import {Principal} from "@icp-sdk/core/principal";

const run = promisify(execFile);
const identityName = "codex_local";
const exactFinancial = new Set(["icrc1_transfer","icrc2_approve","create_canister"]);
const governance = "rrkah-fqaaa-aaaaa-aaaaq-cai";
const domain = Buffer.from([10, ...Buffer.from("ic-request")]);
const dfxEnv = {...process.env, DFX_IDENTITY:identityName};
const equal = (a,b) => Buffer.from(a).equals(Buffer.from(b));
const text = value => Buffer.from(value).toString();

export async function dfxPrincipal() {
  const {stdout} = await run("dfx", ["--identity",identityName,"identity","get-principal"], {env:dfxEnv});
  return Principal.fromText(stdout.trim());
}

export async function dfxAccount(principal, subaccount) {
  const args = ["--identity",identityName,"ledger","account-id", "--of-principal", principal.toText()];
  if (subaccount) args.push("--subaccount", Buffer.from(subaccount).toString("hex"));
  const {stdout} = await run("dfx", args, {env:dfxEnv});
  return stdout.trim();
}

export function verifyEnvelope(envelope, principal) {
  const {content,sender_pubkey:der,sender_sig:signature} = envelope;
  if (!der || !signature || envelope.sender_delegation ||
      !equal(content.sender, principal.toUint8Array()) ||
      Principal.selfAuthenticating(der).toText() !== principal.toText()) {
    throw Error("dfx signed with a different caller or returned a delegated key.");
  }
  const key = createPublicKey({key:Buffer.from(der), format:"der", type:"spki"});
  if (!(key.asymmetricKeyType === "ed25519" ||
      key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "secp256k1")) {
    throw Error("The dfx envelope uses an unsupported key type.");
  }
  const requestId = requestIdOf(content);
  if (!verify(key.asymmetricKeyType === "ec" ? "sha256" : null,
    Buffer.concat([domain, requestId]), {key, dsaEncoding:"ieee-p1363"}, signature)) {
    throw Error("The dfx request signature is invalid.");
  }
  return {requestId, fingerprint:createHash("sha256").update(der).digest("hex")};
}

// dfx keeps custody of the key. The loopback peer receives an envelope and
// refuses the request locally. It has no code path to any replica.
async function capture(rootKey, args, matches, input) {
  let result, failure;
  const server = createServer(async (req,res) => {
    try {
      if (req.method === "GET" && req.url === "/api/v2/status") {
        res.end(Cbor.encode({root_key:rootKey}));
        return;
      }
      if (req.method === "POST" && /^\/api\/v[234]\/canister\/[a-z0-9-]+\/(call|query|read_state)$/.test(req.url)) {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 4 * 1024 * 1024) throw Error("dfx envelope exceeded the runner limit.");
          chunks.push(chunk);
        }
        const envelope = Cbor.decode(Buffer.concat(chunks));
        if (matches(envelope.content,req.url)) {
          if (result) throw Error("dfx attempted to sign the same operation twice.");
          result = envelope;
        }
      }
      res.writeHead(400).end();
    } catch (error) {
      failure = error;
      res.destroy();
    }
  });
  await new Promise((resolve,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  try {
    const network = "http://127.0.0.1:" + server.address().port;
    await new Promise((resolve,reject) => {
      const child = spawn("dfx", ["--identity",identityName,"canister",...args,"--network",network], {
        env:dfxEnv, timeout:20_000, killSignal:"SIGKILL", stdio:["pipe","ignore","ignore"],
      });
      child.once("error",reject);
      child.once("exit",resolve);
      child.stdin.on("error",() => {});
      child.stdin.end(input);
    });
    if (failure) throw failure;
    if (!result) throw Error("dfx did not sign the expected ingress.");
    return result;
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

export function createDfxSigner({principal,rootKey,permit}) {
  let fingerprint;
  const staged = new Map();
  const anonymous = new AnonymousIdentity();
  const attest = envelope => {
    const proof = verifyEnvelope(envelope,principal);
    if (fingerprint && fingerprint !== proof.fingerprint) throw Error("dfx changed its signing key.");
    fingerprint = proof.fingerprint;
    return proof;
  };
  async function sign({request_type:type,canister_id:id,method_name:method,arg},staging=false) {
    const destination = id.toText();
    permit({type,destination,method,arg,staging});
    const args = ["call",type === "call" ? "--async" : "--query","--type","raw","--argument-file","-",destination,method];
    const route = type === "call" ? "/call" : "/query";
    const envelope = await capture(rootKey,args,(content,url) =>
      url.endsWith(route) && content.request_type === type &&
      equal(content.canister_id,id.toUint8Array()) && content.method_name === method && equal(content.arg,arg),
    Buffer.from(arg).toString("hex"));
    attest(envelope);
    return envelope;
  }
  return {
    getPrincipal:() => principal,
    get fingerprint() { return fingerprint; },
    async stage({destination,methodName,argument}) {
      const envelope = await sign({request_type:"call",canister_id:Principal.from(destination),method_name:methodName,arg:argument},true);
      const {requestId} = attest(envelope);
      staged.set(Buffer.from(requestId).toString("hex"),envelope);
      return envelope.content;
    },
    async transformRequest(request) {
      const {body,...rest} = request;
      if (body.request_type === "read_state") {
        const statuses = body.paths.filter(path => text(path[0]) === "request_status");
        if (!statuses.length) return anonymous.transformRequest({...request,body:{...body,sender:Principal.anonymous()}});
        const [,requestId] = statuses[0];
        if (requestId?.length !== 32 || statuses.some(path => !equal(path[1],requestId)) ||
            body.paths.some(path => !["request_status","time"].includes(text(path[0])))) {
          throw Error("Unsupported headless request status paths.");
        }
        const id = Buffer.from(requestId).toString("hex");
        const envelope = await capture(rootKey,["request-status","0x"+id,governance],(content,url) =>
          url.endsWith("/read_state") && content.request_type === "read_state" &&
          content.paths.length === 1 && text(content.paths[0][0]) === "request_status" &&
          content.paths[0].length === 2 && equal(content.paths[0][1],requestId));
        attest(envelope);
        return {...rest,body:envelope};
      }
      // HttpAgent also supplies a generated nonce for ordinary updates. Only
      // the financial methods must match a pre-journaled dfx envelope.
      if (body.request_type === "call") {
        const id = Buffer.from(requestIdOf(body)).toString("hex");
        const envelope = staged.get(id);
        if (envelope) {
          permit({type:"call",destination:body.canister_id.toText(),method:body.method_name,arg:body.arg,staged:true});
          staged.delete(id);
          return {...rest,body:envelope};
        }
        if (exactFinancial.has(body.method_name)) throw Error("The original financial ingress is absent from process memory. Reconcile its certified status.");
      }
      return {...rest,body:await sign(body)};
    },
  };
}
