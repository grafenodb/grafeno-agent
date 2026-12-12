import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";

/** A Grafeno server of its own, in memory: clean for each run, gone when it stops. */
export interface EvalGrafeno {
  readonly url: string;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

/**
 * Starts `grafeno serve --memory` on a free port of 127.0.0.1. With
 * `ownerToken`, every request needs a key, and that token may make them.
 * Only this server is ever stopped.
 *
 * The Grafeno is, in order: the image in `GRAFENO_IMAGE` (such as
 * `ghcr.io/grafenodb/grafeno:0.10.1`), run as a container whose port is
 * published on 127.0.0.1 only, so a given release is tested without
 * installing it; else the program in `GRAFENO_BIN`; else `grafeno` from the
 * PATH.
 */
export async function startGrafeno(options: { ownerToken?: string } = {}): Promise<EvalGrafeno> {
  const image = process.env.GRAFENO_IMAGE?.trim();
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const token = options.ownerToken === undefined ? [] : ["--token", options.ownerToken];
  const name = `grafeno-agent-eval-${String(port)}`;
  const program = image ? "docker" : (process.env.GRAFENO_BIN ?? "grafeno");
  const args = image
    ? [
        "run",
        "--rm",
        "--name",
        name,
        "-p",
        `127.0.0.1:${String(port)}:${String(port)}`,
        // The image's own entrypoint chooses a database: the program itself, in memory.
        "--entrypoint",
        "grafeno",
        image,
        "serve",
        "--memory",
        "--addr",
        `0.0.0.0:${String(port)}`,
        ...token,
      ]
    : ["serve", "--memory", "--addr", `127.0.0.1:${String(port)}`, ...token];
  const child: ChildProcess = spawn(program, args, { stdio: "ignore", windowsHide: true });
  let failed: Error | undefined;
  child.on("error", (error) => {
    failed = error;
  });
  const stopContainer = () =>
    new Promise<void>((resolve) => {
      execFile("docker", ["rm", "-f", name], { windowsHide: true }, () => {
        resolve();
      });
    });

  // A container takes longer to start than the program does.
  const deadline = Date.now() + (image ? 60_000 : 15_000);
  const what = image ?? program;
  for (;;) {
    if (failed) throw new Error(`Could not start ${what}: ${failed.message}`);
    if (child.exitCode !== null) throw new Error(`${what} ended (code ${String(child.exitCode)})`);
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      child.kill();
      if (image) await stopContainer();
      throw new Error(`${what} did not answer at ${url}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return {
    url,
    stop: () =>
      new Promise<void>((resolve) => {
        if (image) {
          // Killing the docker client would leave the container running.
          void stopContainer().then(resolve);
          return;
        }
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => {
          resolve();
        });
        child.kill();
      }),
  };
}
