"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { dismissAdminKeyboard, dismissKeyboardForAdminAction } from "../../lib/admin-ui";
import { signInAdmin } from "../../lib/admin-auth";

export function AdminLogin({ onSuccess, reason = "" }: { onSuccess: () => void; reason?: string }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    dismissAdminKeyboard();
    setBusy(true);
    setError("");
    try { await signInAdmin(); onSuccess(); }
    catch (failure) { setError(failure instanceof Error && failure.message.startsWith("Microsoft sign-in") ? failure.message : "Sign-in was not completed. Please try again."); }
    finally { setBusy(false); }
  }

  return (
    <main className="admin-login-shell" onClickCapture={(event) => dismissKeyboardForAdminAction(event.target)}>
      <form className="admin-login-card" onSubmit={submit}>
        <Link className="brand" href="/">emojizzle</Link>
        <p className="admin-eyebrow">Puzzle administration</p>
        <h1>Welcome back</h1>
        <p>Sign in with your approved Microsoft account to manage puzzles and feedback.</p>
        {(error || reason) && <p className="form-error" role="alert">{error || reason}</p>}
        <button className="primary-button admin-primary" disabled={busy}>{busy ? "Opening Microsoft…" : "Sign in with Microsoft"}</button>
      </form>
    </main>
  );
}
