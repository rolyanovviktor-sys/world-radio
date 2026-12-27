import { DurableObject } from "cloudflare:workers";

// One SQLite-backed object per randomly generated, hashed consent handle.
// The provider encrypts the record before passing it to the storage adapter.
export class ConsentTransactionStore extends DurableObject {
  async save(value, ttl) {
    if(typeof value !== "string" || value.length > 262144 ||
       !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 600) {
      throw new Error("Invalid OAuth consent record");
    }
    const expiresAt = Date.now() + ttl * 1000;
    await this.ctx.storage.put("record", {value, expiresAt});
    await this.ctx.storage.setAlarm(expiresAt);
  }
  async take() {
    // Atomically consume. The upstream provider checks the handle's browser
    // cookie BEFORE calling get(). Thus an incorrect or absent cookie never
    // consumes the transaction. This closes its KV get/delete race as well.
    const value = await this.ctx.storage.transaction(async txn => {
      const row = await txn.get("record");
      if(!row) return null;
      await txn.delete("record");
      return row.expiresAt > Date.now() ? row.value : null;
    });
    await this.ctx.storage.deleteAlarm();
    return value;
  }
  async discard() {
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

function isConsentKey(key) {
  return typeof key === "string" && /^transaction:[a-f0-9]{64}$/.test(key);
}
export function consistentConsentKV(kv, namespace) {
  if(!kv || !namespace) throw new Error("OAuth consent storage unavailable");
  const object = key => namespace.get(namespace.idFromName(key));
  return {
    // The pinned OAuth provider 1.2.4 uses text-only get/put/delete for
    // transaction keys. Everything else goes unchanged to its original KV.
    async get(key, ...options) {
      return isConsentKey(key) ? object(key).take() : kv.get(key, ...options);
    },
    async put(key, value, options) {
      if(isConsentKey(key)) return object(key).save(value, options?.expirationTtl);
      return kv.put(key, value, options);
    },
    async delete(key) {
      if(isConsentKey(key)) return object(key).discard();
      return kv.delete(key);
    },
    async list(...options) { return kv.list(...options); }
  };
}
