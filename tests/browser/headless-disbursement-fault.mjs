import {writeSync} from "node:fs";
import {Cbor} from "../../dendrite/node_modules/@icp-sdk/core/lib/esm/agent/index.js";

const endpoint = process.env.DENDRITE_TEST_DISBURSE_CANISTER;
const fetchReplica = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const request = new URL(url);
  const response = await fetchReplica(url, options);
  if (request.origin === "http://127.0.0.1:4944" &&
      request.pathname === `/api/v3/canister/${endpoint}/call` &&
      response.status === 200 && Cbor.decode(options.body).content.method_name === "advance") {
    await response.arrayBuffer();
    writeSync(2, "Dropped the original PocketIC disbursement response\n");
    process.kill(process.pid, "SIGKILL");
  }
  return response;
};
