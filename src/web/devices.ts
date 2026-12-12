import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A browser paired with the web interface. Only a hash of its secret is kept. */
export interface Device {
  readonly id: string;
  readonly name: string;
  readonly created: string;
  readonly lastSeen: string;
}

interface StoredDevice extends Device {
  readonly hash: string;
}

interface Pairing {
  readonly hash: string;
  readonly expires: number;
  readonly failures: number;
}

interface StoreFile {
  devices: StoredDevice[];
  pairing?: Pairing;
}

/** How long a pairing link works, and how many wrong codes retire it. */
export const PAIRING_TTL_MS = 15 * 60_000;
export const PAIRING_MAX_FAILURES = 10;
/** How often a device's "last seen" is written: not on every request. */
const SEEN_EVERY_MS = 60 * 60_000;

const hashOf = (secret: string): string => createHash("sha256").update(secret).digest("hex");

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The paired browsers and the pairing code waiting, in one file of the
 * agent's data folder (readable by the user only). Secrets and codes are
 * never written: only their SHA-256. The file is read on each use, so a
 * second `grafeno-agent web` can issue a code the running server accepts.
 */
export class DeviceStore {
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  #read(): StoreFile {
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<StoreFile>;
      return {
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        ...(parsed.pairing ? { pairing: parsed.pairing } : {}),
      };
    } catch {
      return { devices: [] };
    }
  }

  #write(data: StoreFile): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }

  list(): Device[] {
    return this.#read().devices.map(({ id, name, created, lastSeen }) => ({
      id,
      name,
      created,
      lastSeen,
    }));
  }

  /** A new pairing code, in place of any earlier one. Shown once, never stored. */
  newCode(ttlMs: number = PAIRING_TTL_MS): string {
    const code = randomBytes(24).toString("base64url");
    const data = this.#read();
    data.pairing = { hash: hashOf(code), expires: this.now() + ttlMs, failures: 0 };
    this.#write(data);
    return code;
  }

  /**
   * Trades a pairing code for a device: its token (`id.secret`) is returned
   * once, to go into the browser's cookie. A code works once, until it
   * expires; too many wrong codes retire it.
   */
  pair(code: string, name: string): { device: Device; token: string } | undefined {
    const data = this.#read();
    const pairing = data.pairing;
    if (!pairing) return undefined;
    if (pairing.expires <= this.now()) {
      delete data.pairing;
      this.#write(data);
      return undefined;
    }
    if (!sameHash(hashOf(code), pairing.hash)) {
      const failures = pairing.failures + 1;
      if (failures >= PAIRING_MAX_FAILURES) delete data.pairing;
      else data.pairing = { ...pairing, failures };
      this.#write(data);
      return undefined;
    }
    delete data.pairing;
    const id = randomBytes(6).toString("hex");
    const secret = randomBytes(32).toString("base64url");
    const at = new Date(this.now()).toISOString();
    const device: StoredDevice = {
      id,
      name: name.slice(0, 80) || "A browser",
      created: at,
      lastSeen: at,
      hash: hashOf(secret),
    };
    data.devices.push(device);
    this.#write(data);
    return {
      device: { id, name: device.name, created: at, lastSeen: at },
      token: `${id}.${secret}`,
    };
  }

  /** The device a token belongs to, if it is still paired. */
  verify(token: string | undefined): Device | undefined {
    if (!token) return undefined;
    const dot = token.indexOf(".");
    if (dot <= 0) return undefined;
    const id = token.slice(0, dot);
    const secret = token.slice(dot + 1);
    const data = this.#read();
    const found = data.devices.find((d) => d.id === id);
    if (!found || !sameHash(hashOf(secret), found.hash)) return undefined;
    if (this.now() - Date.parse(found.lastSeen) > SEEN_EVERY_MS) {
      const lastSeen = new Date(this.now()).toISOString();
      data.devices = data.devices.map((d) => (d.id === id ? { ...d, lastSeen } : d));
      this.#write(data);
      return { id, name: found.name, created: found.created, lastSeen };
    }
    return { id, name: found.name, created: found.created, lastSeen: found.lastSeen };
  }

  /** Unpairs a device: its cookie no longer opens anything. */
  forget(id: string): boolean {
    const data = this.#read();
    const kept = data.devices.filter((d) => d.id !== id);
    if (kept.length === data.devices.length) return false;
    data.devices = kept;
    this.#write(data);
    return true;
  }
}
