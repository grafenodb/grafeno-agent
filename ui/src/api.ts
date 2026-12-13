/** Requests to the agent's server: same origin, its cookie, JSON. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function answer<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body.error ?? `The server answered ${String(response.status)}.`,
    );
  }
  return body as T;
}

export async function get<T>(path: string): Promise<T> {
  return answer<T>(await fetch(path, { credentials: "same-origin" }));
}

export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  return answer<T>(
    await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

/** Sends a file as it is (its bytes), to be attached to the next message. */
export async function upload<T>(path: string, file: Blob, name: string): Promise<T> {
  return answer<T>(
    await fetch(`${path}?${new URLSearchParams({ name }).toString()}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    }),
  );
}

/** The pairing going on, so a second load waits for it instead of racing it. */
let pairing: Promise<"paired" | "refused"> | undefined;

/**
 * Pairs this browser when the address carries a one-time code (the link
 * `grafeno-agent web` opens). The code leaves the address bar at once.
 * Called again while it pairs, it waits for the same answer.
 */
export function pairFromAddress(): Promise<"paired" | "refused" | "none"> {
  const match = /^#pair=([\w-]+)$/.exec(window.location.hash);
  if (!match) return pairing ?? Promise.resolve("none");
  history.replaceState(null, "", window.location.pathname + window.location.search);
  pairing = post("/api/pair", { code: match[1] }).then(
    () => "paired" as const,
    () => "refused" as const,
  );
  return pairing;
}
