"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";

export function ActionForm({ action, className, children }: {
  action: (data: FormData) => Promise<void | { error: string }>;
  className?: string;
  children: ReactNode;
}) {
  const [pending, start] = useTransition();
  const submission = useRef<string | null>(null);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  return (
    <form method="post" className={className} aria-busy={pending} onSubmit={(event) => {
      event.preventDefault();
      if (busy.current) return;
      const form = event.currentTarget;
      const data = new FormData(form, (event.nativeEvent as SubmitEvent).submitter);
      submission.current ??= crypto.randomUUID();
      data.set("submission_id", submission.current);
      busy.current = true;
      setError("");
      setSaved(false);
      start(async () => {
        try {
          const result = await action(data);
          if (result?.error) setError(result.error);
          else {
            submission.current = null;
            form.reset();
            setSaved(true);
          }
        } catch {
          setError("Could not confirm the save. Check the record before retrying.");
        } finally {
          busy.current = false;
        }
      });
    }}>
      <fieldset className="action-fields" disabled={pending}>{children}</fieldset>
      {error && <p className="full" role="alert" style={{color:"#962022"}}>{error}</p>}
      {(pending || saved) && <p className="full" role="status">{pending ? "Saving…" : "Saved"}</p>}
    </form>
  );
}
