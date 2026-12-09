import {writeSync} from "node:fs";
import {Cbor, lookup_path, lookupResultToBuffer, requestIdOf} from "../../dendrite/node_modules/@icp-sdk/core/lib/esm/agent/index.js";

const endpoint = process.env.DENDRITE_TEST_DISBURSE_CANISTER;
const call = `/api/v4/canister/${endpoint}/call`;
const readState = `/api/v3/canister/${endpoint}/read_state`;
const fetchReplica = globalThis.fetch;
let disbursement;
globalThis.fetch = async (url, options) => {
  const request = new URL(url);
  if (request.origin !== "http://127.0.0.1:4944") return fetchReplica(url, options);
  if (request.pathname === call) {
    const {content} = Cbor.decode(options.body);
    if (content.method_name === "advance") disbursement = requestIdOf(content);
  }
  const response = await fetchReplica(url, options);
  if (disbursement && response.status === 200 && [call, readState].includes(request.pathname)) {
    const {certificate} = Cbor.decode(new Uint8Array(await response.clone().arrayBuffer()));
    if (certificate) {
      // Drop only the completed original reply, including when the SDK polls it.
      const {tree} = Cbor.decode(certificate);
      const status = lookupResultToBuffer(lookup_path(["request_status", disbursement, "status"], tree));
      if (status && new TextDecoder().decode(status) === "replied") {
        writeSync(2, "Dropped the original PocketIC disbursement response\n");
        process.kill(process.pid, "SIGKILL");
      }
    }
  }
  return response;
};
