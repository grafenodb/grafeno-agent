import { useEffect, useRef, useState } from "react";
import { get } from "./api.js";

interface Listing {
  readonly path: string;
  readonly parent: string | null;
  readonly folders: readonly { readonly name: string; readonly path: string }[];
  readonly roots: readonly { readonly name: string; readonly path: string }[];
  readonly problem?: string;
}

/**
 * A window to choose folders on this computer: walk them, tick several, or
 * type a path. Only folders are listed, never files.
 */
export function FolderPicker(props: {
  onClose: () => void;
  onChoose: (folders: readonly string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [listing, setListing] = useState<Listing | undefined>();
  const [typed, setTyped] = useState("");
  const [ticked, setTicked] = useState<readonly string[]>([]);

  // Only the last folder asked for is shown: a slow earlier answer (the
  // first, of the home folder) does not replace it when it comes late.
  // Nor does it replace a path typed while it was on its way.
  const asked = useRef(0);
  const edits = useRef(0);
  const go = (path?: string) => {
    const query = new URLSearchParams(path ? { path } : {});
    const mine = ++asked.current;
    const typing = edits.current;
    void get<Listing>(`/api/folders?${query.toString()}`).then((read) => {
      if (mine !== asked.current) return;
      setListing(read);
      if (typing === edits.current) setTyped(read.path);
    });
  };
  useEffect(() => {
    dialog.current?.showModal();
    go();
  }, []);

  const tick = (path: string) => {
    setTicked((list) => (list.includes(path) ? list.filter((p) => p !== path) : [...list, path]));
  };

  return (
    <dialog
      ref={dialog}
      className="project-dialog folder-picker"
      aria-labelledby="folder-picker-title"
      onClose={props.onClose}
    >
      <h2 id="folder-picker-title">Choose folders</h2>
      <form
        className="folder-path"
        onSubmit={(e) => {
          e.preventDefault();
          // Not on to the dialog that opened this one (React passes events through portals).
          e.stopPropagation();
          go(typed.trim());
        }}
      >
        <input
          aria-label="Folder path"
          value={typed}
          onChange={(e) => {
            edits.current++;
            setTyped(e.target.value);
          }}
        />
        <button type="submit">Go</button>
      </form>
      <div className="folder-roots" role="group" aria-label="Places">
        {listing?.roots.map((r) => (
          <button
            key={r.path}
            type="button"
            className="mini-button"
            onClick={() => {
              go(r.path);
            }}
          >
            {r.name}
          </button>
        ))}
      </div>
      {listing === undefined ? (
        <p role="status">Reading…</p>
      ) : (
        <ul className="folder-list" aria-label={`Folders in ${listing.path}`}>
          <li className="folder-here">
            <label>
              <input
                type="checkbox"
                checked={ticked.includes(listing.path)}
                onChange={() => {
                  tick(listing.path);
                }}
              />
              This folder <code title={listing.path}>{listing.path}</code>
            </label>
          </li>
          {listing.parent !== null && (
            <li>
              <span className="check-space" aria-hidden="true" />
              <button
                type="button"
                className="folder-open"
                onClick={() => {
                  if (listing.parent !== null) go(listing.parent);
                }}
              >
                <span className="name">↑ Up</span>
              </button>
            </li>
          )}
          {listing.problem && <li className="muted">{listing.problem}</li>}
          {listing.folders.map((f) => (
            <li key={f.path}>
              <input
                type="checkbox"
                aria-label={`Choose ${f.name}`}
                checked={ticked.includes(f.path)}
                onChange={() => {
                  tick(f.path);
                }}
              />
              <button
                type="button"
                className="folder-open"
                title={`Open ${f.name}`}
                onClick={() => {
                  go(f.path);
                }}
              >
                <span className="folder-icon" aria-hidden="true" />
                <span className="name">{f.name}</span>
                <span className="chevron-right" aria-hidden="true">
                  ›
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {ticked.length > 0 && (
        <p className="muted folder-chosen" aria-live="polite">
          {ticked.length} chosen: {ticked.join(", ")}
        </p>
      )}
      <div className="buttons">
        <button type="button" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={ticked.length === 0}
          onClick={() => {
            props.onChoose(ticked);
            dialog.current?.close();
          }}
        >
          Add {ticked.length > 1 ? `${String(ticked.length)} folders` : "folder"}
        </button>
      </div>
    </dialog>
  );
}
