import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { encryptSecret, decryptSecret } from "@/lib/crypto";
import { getSql } from "@/lib/db";
import { getEnv } from "@/lib/env";

export class StoreBusy extends Error {}

export type Actor = { organizationId:string; userId:string; memberId:string; role:string };

export type StoreSql = import("postgres").TransactionSql;
export async function currentActor(organizationId:string,userId:string,connection?:StoreSql):Promise<Actor|null> {
  if (!organizationId || !userId) return null;
  const rows = await (connection ?? getSql())`select id,role from member where organization_id=${organizationId}
    and user_id=${userId} limit 2`;
  const row = rows[0];
  return rows.length === 1 && row?.id && ["owner","admin","member"].includes(row.role)
    ? {organizationId,userId,memberId:String(row.id),role:String(row.role)} : null;
}

const limit = 2 * 1024 * 1024;
const directory = () => path.resolve(getEnv().MEDIA_DIR,".turnos");
const missing = (e:unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

async function checkDirectory(dir:string) {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077)))
    throw Error("Unsafe state directory");
}

async function readFile(file:string, max:number) {
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max ||
        (process.platform !== "win32" && (stat.mode & 0o077))) throw Error("Unsafe state file");
    return await fd.readFile("utf8");
  } finally { await fd.close(); }
}

export async function directoryFile(name: "avavit.json" | "status.json"): Promise<unknown> {
  const dir = directory();
  await checkDirectory(dir);
  return JSON.parse(await readFile(path.join(dir,name), name === "status.json" ? 1024 : 512 * 1024));
}

export async function kitWorkerFile():Promise<unknown> {
  const dir = directory();
  await checkDirectory(dir);
  return JSON.parse(await readFile(path.join(dir,"kit-worker.json"),2048));
}

export async function readSwitches() {
  const off = {calendar:false,publicKey:null,token:null};
  try {
    await checkDirectory(directory());
    const config = JSON.parse(await readFile(path.join(directory(),"worker.json"),1024));
    const valid = typeof config.publicKey === "string" && /^B[A-Za-z0-9_-]{86}$/.test(config.publicKey) &&
      typeof config.tokenHash === "string" && /^[a-f0-9]{64}$/.test(config.tokenHash);
    return {calendar:config.calendar === true, publicKey:valid ? String(config.publicKey) : null,
      token:valid ? String(config.tokenHash) : null};
  } catch { return off; }
}

async function replace(file:string, value:string) {
  if (Buffer.byteLength(value) > limit) throw Error("State limit");
  const tmp = file + "." + randomUUID();
  const fd = await open(tmp,"wx",0o600);
  try {
    try { await fd.writeFile(value); await fd.sync(); } finally { await fd.close(); }
    await rename(tmp,file);
    if (process.platform !== "win32") {
      const parent = await open(path.dirname(file),"r");
      try { await parent.sync(); } finally { await parent.close(); }
    }
  } catch (e) { await unlink(tmp).catch(() => undefined); throw e; }
}

const storeId=(scope:string)=>createHash("sha256").update("turnos-v1:"+scope).digest("hex");

// Readers see only the old or the new file. Unauthenticated lookups never contend for a writer lock.
export async function readSnapshot<T>(scope:string,initial:()=>T):Promise<T> {
  const id = storeId(scope);
  const dir = directory();
  let raw:string;
  try {
    await checkDirectory(dir);
    raw = await readFile(path.join(dir,id+".enc"),limit);
  } catch (e) { if (missing(e)) return initial(); throw e; }
  const parsed = JSON.parse(decryptSecret(JSON.parse(raw)));
  if (parsed.id !== id || parsed.version !== 1 || !parsed.data) throw Error("Wrong state scope");
  return parsed.data as T;
}

// The private volume survives app-only upgrades. Never use a user-supplied path.
// Lock across the entire read/modify/rename, including concurrent Next processes.
export async function withStore<T,R>(scope:string,initial:()=>T, fn:(data:T,tx:StoreSql)=>Promise<R>):Promise<R> {
  const dir = directory();
  const id = storeId(scope);
  const file = path.join(dir,id+".enc");
  const sql = getSql();
  const result = await sql.begin(async tx => {
    const [lock] = await tx`select pg_try_advisory_xact_lock(hashtextextended(${"turnos:"+id},0)) as acquired`;
    if (!lock?.acquired) throw new StoreBusy();
    await mkdir(dir,{recursive:true,mode:0o700});
    const data = await readSnapshot(scope,initial);
    const before = JSON.stringify(data);
    const value = await fn(data,tx);
    if (JSON.stringify(data) !== before)
      await replace(file,JSON.stringify(encryptSecret(JSON.stringify({version:1,id,data}))));
    return {value};
  });
  return result.value;
}
