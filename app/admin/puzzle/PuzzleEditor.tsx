"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import type { AdminPuzzle } from "../../../lib/admin-types";
import { dismissAdminKeyboard, dismissKeyboardForAdminAction, normalizeEmojiSequence, puzzleListReturnUrl } from "../../../lib/admin-ui";
import { adminFetch, adminIdentity } from "../../../lib/admin-auth";
import { AdminHeader } from "../AdminHeader";
import { AdminLogin } from "../AdminLogin";
import { EmojiSearch } from "./EmojiSearch";

const blank: AdminPuzzle = { id: "", number: 0, pool: "practice", position: 0, status: "published", emoji: "", answer: "", acceptedAnswers: [], category: "", hints: ["", "", ""], explanation: "", createdAt: "", updatedAt: "", etag: "" };

export function PuzzleEditor() {
  const [puzzle, setPuzzle] = useState<AdminPuzzle>(blank);
  const [auth, setAuth] = useState<"loading" | "signed-in" | "signed-out">("loading");
  const [identityName, setIdentityName] = useState("");
  const [authReason, setAuthReason] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<{ emoji: string; category: string; acceptedAnswers: string[]; hints: string[]; explanation: string } | null>(null);
  const [returnTo, setReturnTo] = useState("/admin/");
  const [id, setId] = useState<string | null>(null);
  const [loadedPosition, setLoadedPosition] = useState(0);

  const load = useCallback(async () => {
    if (id === null) return;
    setLoadError(false);
    setError("");
    let session;
    try { session = await adminIdentity(); }
    catch (failure) { setAuthReason(failure instanceof Error ? failure.message : "Sign-in is unavailable."); setAuth("signed-out"); return; }
    if (!session.identity) { setAuthReason(session.status === 403 ? "This Microsoft account does not have admin access." : session.status === 503 ? "Administration is not configured yet." : ""); setAuth("signed-out"); return; }
    setIdentityName(session.identity.identity.name ?? session.identity.identity.id);
    if (!id) { setPuzzle(blank); setAuth("signed-in"); return; }
    let response: Response;
    try { response = await adminFetch(`/api/manage/puzzles/${encodeURIComponent(id)}`, { cache: "no-store" }); }
    catch { setError("This puzzle could not be loaded. Please try again."); setLoadError(true); setAuth("signed-in"); return; }
    if (response.status === 401 || response.status === 403) { setAuth("signed-out"); return; }
    if (!response.ok) { setError("This puzzle could not be loaded."); setLoadError(true); setAuth("signed-in"); return; }
    let loaded: AdminPuzzle;
    try { loaded = await response.json() as AdminPuzzle; }
    catch { setError("This puzzle could not be loaded. Please try again."); setLoadError(true); setAuth("signed-in"); return; }
    setPuzzle(loaded);
    setLoadedPosition(loaded.position);
    setDirty(loaded.status !== "published");
    setAuth("signed-in");
  }, [id]);

  useEffect(() => { const task = window.setTimeout(() => setId(new URLSearchParams(window.location.search).get("id") ?? ""), 0); return () => window.clearTimeout(task); }, []);
  useEffect(() => { const task = window.setTimeout(() => { const value = new URLSearchParams(window.location.search).get("returnTo") || ""; setReturnTo(value.startsWith("/admin") ? value : "/admin/"); }, 0); return () => window.clearTimeout(task); }, []);
  useEffect(() => { if (id === null) return; const task = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(task); }, [id, load]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function update<K extends keyof AdminPuzzle>(key: K, value: AdminPuzzle[K]) {
    setPuzzle((current) => ({ ...current, [key]: value }));
    setDirty(true);
    setNotice("");
  }

  async function save(event?: FormEvent) {
    event?.preventDefault();
    dismissAdminKeyboard();
    if (puzzle.readOnly) return;
    const next = { ...puzzle, emoji: normalizeEmojiSequence(puzzle.emoji), status: "published" as const, acceptedAnswers: Array.from(new Set([puzzle.answer, ...puzzle.acceptedAnswers].map((value) => value.trim()).filter(Boolean))) };
    if (id && !window.confirm("Save these changes to the live puzzle?")) return;
    if (id && puzzle.pool === "daily" && loadedPosition > 0 && next.position !== loadedPosition && !window.confirm("Change this puzzle’s position in the Daily rotation?")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await adminFetch(id ? `/api/manage/puzzles/${encodeURIComponent(id)}` : "/api/manage/puzzles", {
        method: id ? "PATCH" : "POST",
        headers: { "content-type": "application/json", ...(id && puzzle.etag ? { "if-match": puzzle.etag } : {}) },
        body: JSON.stringify(next),
      });
      const data = await response.json().catch(() => ({})) as AdminPuzzle & { error?: string };
      if (!response.ok) { setError(response.status === 409 ? "Someone else changed this puzzle. Reload before saving again." : data.error ?? "The puzzle could not be saved."); return; }
      setPuzzle(data); setLoadedPosition(data.position); setDirty(false); setNotice("Saved and live");
      window.location.replace(puzzleListReturnUrl(returnTo, data.number));
    } catch { setError("The puzzle could not be saved. Please try again."); }
    finally { setBusy(false); }
  }

  async function getAiHelp() {
    dismissAdminKeyboard();
    if (!puzzle.answer.trim()) { setError("Enter an answer before asking for AI help."); return; }
    setAiBusy(true); setError("");
    try {
      const response = await adminFetch("/api/manage/puzzle-suggestions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answer: puzzle.answer.trim() }) });
      const data = await response.json().catch(() => ({})) as typeof aiSuggestion & { error?: string };
      if (!response.ok || !data) throw new Error(data.error ?? "AI help is unavailable.");
      setAiSuggestion(data);
    } catch (error) { setError(error instanceof Error ? error.message : "AI help is unavailable."); }
    finally { setAiBusy(false); }
  }

  function applyAi(field: "emoji" | "category" | "acceptedAnswers" | "hints" | "explanation") {
    dismissAdminKeyboard();
    if (!aiSuggestion) return;
    update(field, aiSuggestion[field] as AdminPuzzle[typeof field]);
  }

  async function deletePuzzle() {
    dismissAdminKeyboard();
    if (!id || puzzle.readOnly || !window.confirm(`Delete “${puzzle.answer}”? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const response = await adminFetch(`/api/manage/puzzles/${encodeURIComponent(id)}`, { method: "DELETE", headers: { "if-match": puzzle.etag } });
      if (!response.ok) { setError(response.status === 409 ? "Someone else changed this puzzle. Reload before deleting it." : "The puzzle could not be deleted."); return; }
      window.location.replace(returnTo);
    } catch { setError("The puzzle could not be deleted. Please try again."); }
    finally { setBusy(false); }
  }

  if (auth === "loading") return <main className="utility-page" aria-busy="true"><h1>Opening editor…</h1></main>;
  if (auth === "signed-out") return <AdminLogin reason={authReason} onSuccess={() => void load()} />;
  if (loadError) return <main className="utility-page"><p role="alert">{error}</p><button type="button" onClick={() => void load()}>Try again</button><a href="/admin/">All puzzles</a></main>;

  return (
    <main className="admin-shell editor-shell" onClickCapture={(event) => dismissKeyboardForAdminAction(event.target)}>
      <AdminHeader title={id ? `Puzzle #${puzzle.number}` : "New puzzle"} identity={identityName} />
      <form className="puzzle-editor" onSubmit={(event) => void save(event)}>
        <div className="editor-title"><div><a className="back-link" href={id ? puzzleListReturnUrl(returnTo, puzzle.number) : returnTo}>← All puzzles</a><p className="admin-eyebrow">{puzzle.readOnly ? `Daily ${puzzle.dailyDate} · read only` : id ? `${puzzle.pool} · live` : "New puzzle"}</p><h1>{puzzle.answer || "Untitled puzzle"}</h1></div><div className="live-preview"><span>{puzzle.emoji || "✨  ❓"}</span><small>Player preview</small></div></div>
        {puzzle.readOnly && <p className="readonly-notice">This Daily puzzle has already run. Its content and position are locked.</p>}
        <fieldset className="editor-fields" disabled={puzzle.readOnly}>
        <section className="editor-card">
          <h2>Puzzle</h2>
          <div className="field-grid two"><label><span>Answer</span><input value={puzzle.answer} onChange={(e) => update("answer", e.target.value)} required /><button className="secondary-button" type="button" onClick={() => void getAiHelp()} disabled={aiBusy || !puzzle.answer.trim()}>{aiBusy ? "Thinking…" : "AI help"}</button></label><label><span>Emoji sequence</span><div className="input-action"><input value={puzzle.emoji} onChange={(e) => update("emoji", e.target.value)} /><button type="button" onClick={() => setShowEmoji(true)}>Build sequence</button></div></label></div>
          <div className="field-grid two"><label><span>Pool</span><select value={puzzle.pool} onChange={(e) => update("pool", e.target.value as AdminPuzzle["pool"])}><option value="daily">Daily</option><option value="practice">Practice</option></select></label><label><span>Pool position <small>leave blank to add at end</small></span><input type="number" min="1" value={puzzle.position || ""} onChange={(e) => update("position", e.target.value ? Math.max(1, Number.parseInt(e.target.value, 10) || 1) : 0)} /></label></div>
          <label><span>Category</span><input value={puzzle.category} onChange={(e) => update("category", e.target.value)} /></label>
          <label><span>Accepted answers <small>one per line</small></span><textarea rows={5} value={puzzle.acceptedAnswers.join("\n")} onChange={(e) => update("acceptedAnswers", e.target.value.split("\n"))} /></label>
        </section>
        {aiSuggestion && <section className="editor-card ai-suggestion" aria-live="polite"><h2>AI suggestions</h2><p>Review these ideas before applying them. They are not saved automatically.</p><div className="ai-suggestion-grid">{(["emoji", "category", "acceptedAnswers", "hints", "explanation"] as const).map((field) => <div key={field}><strong>{field === "acceptedAnswers" ? "Accepted answers" : field[0].toUpperCase() + field.slice(1)}</strong><pre>{Array.isArray(aiSuggestion[field]) ? aiSuggestion[field].join("\n") : aiSuggestion[field]}</pre><button className="secondary-button" type="button" onClick={() => applyAi(field)}>Apply</button></div>)}</div><button className="primary-button admin-primary" type="button" onClick={() => { (Object.keys(aiSuggestion) as Array<keyof typeof aiSuggestion>).forEach((field) => applyAi(field)); }}>Apply all suggestions</button></section>}
        <section className="editor-card"><h2>Progressive hints</h2>{[0,1,2].map((index) => <label key={index}><span>Hint {index + 1}</span><input value={puzzle.hints[index] ?? ""} onChange={(e) => { const hints = [...puzzle.hints]; hints[index] = e.target.value; update("hints", hints); }} /></label>)}</section>
        <section className="editor-card"><h2>The reveal</h2><label><span>Explanation</span><textarea rows={5} value={puzzle.explanation} onChange={(e) => update("explanation", e.target.value)} /></label></section>
        </fieldset>
        {showEmoji && <div className="admin-overlay" role="dialog" aria-modal="true" aria-label="Emoji search"><div className="emoji-sheet"><button className="sheet-close" type="button" onClick={() => setShowEmoji(false)} aria-label="Done editing emoji">Done</button><EmojiSearch phrase={puzzle.answer} value={puzzle.emoji} onChange={(value) => update("emoji", value)} /></div></div>}
        <div className="editor-actions">
          <a className="secondary-button" href={id ? puzzleListReturnUrl(returnTo, puzzle.number) : returnTo}>{puzzle.readOnly ? "Back" : "Cancel"}</a>
          {!puzzle.readOnly && id && <button className="danger-button" type="button" disabled={busy} onClick={() => void deletePuzzle()}>Delete</button>}
          {!puzzle.readOnly && <button className="primary-button admin-primary" type="submit" disabled={busy || !dirty}>{busy ? "Saving…" : "Save"}</button>}
          <span className="save-notice" aria-live="polite">{notice}</span>
        </div>
        {error && <p className="form-error sticky-error" role="alert">{error}{id && !dirty && <button type="button" onClick={() => void load()}>Try again</button>}</p>}
      </form>
    </main>
  );
}
