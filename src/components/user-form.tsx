"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";

export function UserForm({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  return (
    <form method="post" action="/api/admin/users/manage" style={style} aria-busy={pending}
      onSubmit={async event => {
        event.preventDefault();
        if (busy.current) return;
        busy.current = true;
        const form = event.currentTarget;
        const data = new FormData(form);
        setPending(true);
        setError("");
        try {
          const response = await fetch("/api/admin/users/manage", { method: "POST", body: data });
          const url = new URL(response.url);
          if (url.origin !== location.origin || !response.ok) {
            setError("Could not confirm the change. Check your session before trying again.");
          } else if (url.searchParams.has("error")) {
            setError(url.searchParams.get("error") || "Check the details.");
          } else if (url.pathname === "/login" || url.searchParams.has("success")) {
            location.assign(url.href);
            return;
          } else {
            setError("Check your session and reload Users & Access.");
          }
        } catch {
          setError("Connection interrupted. Check the login before retrying.");
        }
        busy.current = false;
        setPending(false);
      }}>
      <fieldset className="action-fields" disabled={pending}>{children}</fieldset>
      {error && <p role="alert" style={{ color: "#962022" }}>{error}</p>}
      {pending && <span role="status">Saving…</span>}
    </form>
  );
}
