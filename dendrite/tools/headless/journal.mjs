import {constants} from "node:fs";
import {lstat, mkdir, open, rename, rm, readdir} from "node:fs/promises";
import {join} from "node:path";
import {createHash, randomUUID} from "node:crypto";

export async function privateDirectory(path) {
  await mkdir(path,{mode:0o700,recursive:true});
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw Error("The receipt directory must be owned by this user with mode 0700.");
  }
}

export async function atomicWrite(file, value) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    const handle = await open(temp,"wx",0o600);
    try {
      await handle.writeFile(value);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp,file);
    const dir = await open(join(file,".."),constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } finally {
    await rm(temp,{force:true});
  }
}

export async function readPrivate(file) {
  let handle;
  try {
    handle = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 8 * 1024 * 1024) {
      throw Error("Invalid private receipt file.");
    }
    return await handle.readFile("utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  } finally {
    await handle?.close();
  }
}

// The CLI holds an exclusive flock for the directory throughout the workflow.
export function fileJournal(dir,{local,origin}) {
  const prefix = owner => createHash("sha256").update(JSON.stringify([local,origin,owner])).digest("hex") + "-";
  function file(owner,id) {
    if (!/^[0-9a-f]{64}$/.test(id)) throw Error("Invalid creation ID.");
    return join(dir,prefix(owner) + id + ".json");
  }
  async function row(owner,id) {
    const json = await readPrivate(file(owner,id));
    if (json === undefined) return;
    const value = JSON.parse(json);
    if (value.version !== 1 || value.id !== id || value.owner !== owner ||
        value.origin !== origin || value.local !== local || typeof value.json !== "string" ||
        !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.recoveryOnly !== "boolean") {
      throw Error("Invalid file journal row.");
    }
    return value;
  }
  return {
    async list(owner) {
      const start = prefix(owner);
      const files = await readdir(dir);
      const ids = files.filter(name => name.startsWith(start) && /^[0-9a-f]{64}\.json$/.test(name.slice(start.length)));
      return Promise.all(ids.map(name => row(owner,name.slice(start.length,-5))));
    },
    async save(owner,id,json,expectedRevision,recoveryOnly) {
      const previous = await row(owner,id);
      if (previous?.json === json && previous.recoveryOnly === recoveryOnly) return previous.revision;
      if (previous?.revision !== expectedRevision) {
        const error = Error("The receipt changed on disk. Reopen the journal before making another request.");
        error.staleJournal = true;
        throw error;
      }
      const revision = (expectedRevision ?? 0) + 1;
      await atomicWrite(file(owner,id), JSON.stringify({version:1,owner,id,origin,local,revision,json,recoveryOnly}) + "\n");
      return revision;
    },
  };
}
