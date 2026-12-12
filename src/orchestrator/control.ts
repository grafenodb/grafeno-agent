import type { OperationalStore } from "./store.js";
import { liveness } from "./supervisor.js";

export type ControlOutcome =
  | { readonly status: "unknown"; readonly message: string }
  /** Nothing ran it and it was cancelled here. */
  | { readonly status: "cancelled"; readonly message: string }
  /** Nothing runs it: nothing to pause or cancel. */
  | { readonly status: "idle"; readonly message: string }
  /** The process running it was asked, through the store. */
  | { readonly status: "asked"; readonly message: string };

/**
 * Pauses or cancels a run from anywhere (phase D4): the process running it
 * is asked through the store; a run nothing runs is cancelled at once, and
 * has nothing to pause. The command line and the web interface share this.
 */
export function controlRun(
  store: OperationalStore,
  id: string,
  control: "pause" | "cancel",
): ControlOutcome {
  const run = store.run(id);
  if (!run) return { status: "unknown", message: `No run ${id} here.` };
  if (liveness(store, id).liveness !== "running") {
    if (control === "cancel" && run.state !== "completed" && run.state !== "cancelled") {
      for (const task of store.tasks(id)) {
        if (task.state !== "completed" && task.state !== "cancelled") {
          store.transition(id, task.id, "cancelled", { reason: "the run was cancelled" });
        }
      }
      store.setRunState(id, "cancelled");
      return { status: "cancelled", message: `${id} is cancelled (no process was running it).` };
    }
    return {
      status: "idle",
      message: `No process runs ${id} now (${run.state}): there is nothing to ${control}.`,
    };
  }
  store.requestControl(id, control);
  return {
    status: "asked",
    message:
      control === "pause"
        ? `Asked ${id} to pause: what runs finishes, nothing new starts.`
        : `Asked ${id} to cancel: what runs is stopped.`,
  };
}
