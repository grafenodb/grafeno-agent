import { spawn } from "node:child_process";
import { join } from "node:path";
import { dataDir } from "../data-dir.js";
import type { WebApi } from "../web/api.js";
import { DeviceStore } from "../web/devices.js";
import {
  pairingLinkFor,
  startWebServer,
  webPort,
  WebStartError,
  type WebServer,
} from "../web/server.js";

export interface WebCommandIO {
  readonly say: (line: string) => void;
  readonly version: string;
  /** Opens a link in the user's browser; default: the system's own way. */
  readonly open?: (url: string) => void;
  /** Resolves when the server should stop; default: Ctrl+C. */
  readonly until?: (server: WebServer) => Promise<void>;
  readonly env?: Record<string, string | undefined>;
  /** The API over the agent's services (phase E2); without it, the server only pairs. */
  readonly api?: () => WebApi;
}

export const webDevicesFile = (env: Record<string, string | undefined> = process.env): string =>
  join(dataDir(env), "web", "devices.json");

/** Opens a link with the system's own handler, with fixed arguments only. */
export function openInBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}

const flag = (argv: readonly string[], name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};

function untilInterrupted(): Promise<void> {
  return new Promise((resolve) => {
    process.once("SIGINT", () => {
      resolve();
    });
    process.once("SIGTERM", () => {
      resolve();
    });
  });
}

/**
 * `grafeno-agent web [--port N] [--no-open]`: the web interface's server on
 * 127.0.0.1 (phase E1). `web devices` lists the paired browsers, and
 * `web devices --forget <id>` unpairs one.
 */
export async function webCommand(argv: readonly string[], io: WebCommandIO): Promise<number> {
  const env = io.env ?? process.env;
  const devices = new DeviceStore(webDevicesFile(env));
  if (argv[0] === "devices") {
    const forget = flag(argv, "--forget");
    if (forget !== undefined) {
      const done = devices.forget(forget);
      io.say(
        done
          ? `Unpaired ${forget}: its browser no longer opens the interface.`
          : `No paired browser has the id ${forget}.`,
      );
      return done ? 0 : 1;
    }
    const list = devices.list();
    if (list.length === 0) {
      io.say("No browser is paired.");
      return 0;
    }
    for (const d of list) {
      io.say(
        `${d.id}  ${d.name}  paired ${d.created.slice(0, 10)}, last seen ${d.lastSeen.slice(0, 10)}`,
      );
    }
    io.say("Unpair one with: grafeno-agent web devices --forget <id>");
    return 0;
  }

  let port: number;
  try {
    port = webPort(flag(argv, "--port"), env.AGENT_WEB_PORT);
  } catch (error) {
    io.say(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const open = argv.includes("--no-open") ? undefined : (io.open ?? openInBrowser);

  let server: WebServer;
  const api = io.api?.();
  try {
    server = await startWebServer({
      port,
      devices,
      version: io.version,
      ...(api ? { api } : {}),
    });
  } catch (error) {
    if (error instanceof WebStartError && error.kind === "running") {
      // The running server reads the same file: a new code pairs this browser.
      const link = pairingLinkFor(port, devices);
      io.say(`${error.message} To pair a browser, open (once, within 15 minutes):`);
      io.say(`  ${link}`);
      open?.(link);
      await api?.close();
      return 0;
    }
    await api?.close();
    io.say(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const link = server.pairingLink();
  io.say(`Grafeno Agent's web interface: ${server.url} (this computer only)`);
  io.say("To pair a browser, open this link once, within 15 minutes:");
  io.say(`  ${link}`);
  io.say("A browser already paired just opens the address. Ctrl+C stops the server.");
  open?.(link);
  await (io.until ?? untilInterrupted)(server);
  // What runs here stops with it: a chat turn is cancelled, a run paused (resume goes on).
  await api?.close();
  await server.close();
  io.say("The web interface stopped.");
  return 0;
}
