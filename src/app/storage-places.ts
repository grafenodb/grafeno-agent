import { dirname, join } from "node:path";
import { attachmentsDir } from "../attachments.js";
import { dataDir } from "../data-dir.js";
import { runFolderOf } from "../orchestrator/orchestrator.js";
import { folderOf, sessionsDir } from "../sessions/store.js";
import { settingsPath } from "../settings-file.js";
import { usageFile } from "../usage-ledger.js";

/** A folder (or file) where the agent keeps what it makes. */
export interface StoragePlace {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly note: string;
}

/** Where the agent keeps what it makes: the same places on every system, under its data folder. */
export function storagePlaces(
  project: string,
  conversation: string,
  env: Record<string, string | undefined> = process.env,
): StoragePlace[] {
  const data = dataDir(env);
  return [
    {
      id: "attachments",
      label: "This conversation's files",
      path: attachmentsDir(conversation, env),
      note: "What you attached to its messages. Deleted with the conversation.",
    },
    {
      id: "conversations",
      label: "Conversations",
      path: join(sessionsDir(env), folderOf(project)),
      note: "This project's conversations, one JSON file each.",
    },
    {
      id: "runs",
      label: "Runs",
      path: join(data, "worktrees", runFolderOf(project)),
      note: "The orchestrator's work: a git worktree per task, merged when approved.",
    },
    {
      id: "usage",
      label: "Usage ledger",
      path: usageFile(env),
      note: "What each turn spent: tokens, cost, model and project.",
    },
    {
      id: "data",
      label: "Data folder",
      path: data,
      note: "Everything above, run histories and caches.",
    },
    {
      id: "settings",
      label: "Settings",
      path: dirname(settingsPath(env)),
      note: "config.env and the scheduled tasks.",
    },
  ];
}
