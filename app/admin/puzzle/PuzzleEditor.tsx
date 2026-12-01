"use client";

import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useRef, useState, type FormEvent, type Ref } from "react";
import type { AdminPuzzle } from "../../../lib/admin-types";
import { dismissAdminKeyboard, dismissKeyboardForAdminAction, normalizeEmojiSequence, puzzleListReturnUrl } from "../../../lib/admin-ui";
import { AdminHeader } from "../AdminHeader";
import { AdminLogin } from "../AdminLogin";
const EmojiSearch = lazy(() => import("./EmojiSearch").then((module) => ({ default: module.EmojiSearch })));

const blank: AdminPuzzle = { id: "", number: 0, pool: "practice", position: 0, status: "published", emoji: "", answer: "", acceptedAnswers: [], category: "", hints: ["", "", ""], explanation: "", createdAt: "", updatedAt: "", etag: "" };

export function PuzzleEditor() {
  const [puzzle, setPuzzle] = useState<AdminPuzzle | null>(null);
  const [auth, setAuth] = useState<"loading" | "signed-in" | "signed-out">("loading");
  const [error, setError] = useState("");
  const [returnTo, setReturnTo] = useState("/admin/");

  const load = useCallback(async () => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    const destination = params.get("returnTo");
    if (destination?.startsWith("/admin/")) setReturnTo(destination);
    setError("");
    try {
      const session = await fetch("/api/manage/session", { cache: "no-store" });
      if (!session.ok || !(await session.json() as { authenticated?: boolean }).authenticated) { setAuth("signed-out"); return; }
      if (!id) { setPuzzle(blank); setAuth("signed-in"); return; }
      const response = await fetch(`/api/manage/puzzles/${encodeURIComponent(id)}`, { cache: "no-store" });
      if (response.status === 401) { setAuth("signed-out"); return; }
      if (!response.ok) throw new Error("This puzzle could not be loaded.");
      setPuzzle(await response.json() as AdminPuzzle);
      setAuth("signed-in");
    } catch {
      setError("This puzzle could not be loaded.");
      setAuth("signed-in");
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  if (auth === "loading") return <main className="utility-page" aria-busy="true"><h1>Opening editor…</h1></main>;
  if (auth === "signed-out") return <AdminLogin onSuccess={() => void load()} />;

  return (
    <main className="admin-shell editor-shell" onClickCapture={(event) => dismissKeyboardForAdminAction(event.target)}>
      <AdminHeader title={puzzle?.id ? `Puzzle #${puzzle.number}` : "New puzzle"} />
      {puzzle ? (
        <PuzzleEditorForm
          initialPuzzle={puzzle}
          returnTo={returnTo}
          onSave={(data) => window.location.replace(puzzleListReturnUrl(returnTo, data.number))}
          onDelete={() => window.location.replace(returnTo)}
        />
      ) : <p className="form-error" role="alert">{error}</p>}
    </main>
  );
}

export type PuzzleEditorHandle = { canLeave: () => boolean };

type PuzzleEditorFormProps = {
  initialPuzzle: AdminPuzzle;
  onSave: (puzzle: AdminPuzzle) => void;
  onDelete: () => void;
  onClose?: () => void;
  returnTo?: string;
  ref?: Ref<PuzzleEditorHandle>;
};

export function PuzzleEditorForm({ initialPuzzle, onSave, onDelete, onClose, returnTo = "/admin/", ref }: PuzzleEditorFormProps) {
  const [edited, setEdited] = useState<AdminPuzzle | null>(null);
  const puzzle = edited ?? initialPuzzle;
  const { id } = puzzle;
  const dirty = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<{ emoji: string; category: string; acceptedAnswers: string[]; hints: string[]; explanation: string } | null>(null);

  useImperativeHandle(ref, () => ({
    canLeave: () => !busy && (!dirty.current || window.confirm("Discard your unsaved puzzle changes?")),
  }), [busy]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  function update<K extends keyof AdminPuzzle>(key: K, value: AdminPuzzle[K]) {
    dirty.current = true;
    setEdited((current) => ({ ...(current ?? initialPuzzle), [key]: value }));
    setNotice("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    dismissAdminKeyboard();
    if (busy || puzzle.readOnly) return;
    const next = { ...puzzle, emoji: normalizeEmojiSequence(puzzle.emoji), status: "published" as const, acceptedAnswers: Array.from(new Set([puzzle.answer, ...puzzle.acceptedAnswers].map((value) => value.trim()).filter(Boolean))) };
    if (id && !window.confirm(puzzle.status === "draft" ? "Publish this draft with these changes?" : "Save these changes to the live puzzle?")) return;
    if (id && puzzle.pool === "daily" && initialPuzzle.position > 0 && next.position !== initialPuzzle.position && !window.confirm("Change this puzzle’s position in the Daily rotation?")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(id ? `/api/manage/puzzles/${encodeURIComponent(id)}` : "/api/manage/puzzles", {
        method: id ? "PATCH" : "POST",
        headers: { "content-type": "application/json", ...(id && puzzle.etag ? { "if-match": puzzle.etag } : {}) },
        body: JSON.stringify(next),
      });
      const data = await response.json().catch(() => ({})) as AdminPuzzle & { error?: string };
      if (!response.ok) {
        setError(response.status === 409 ? "Someone else changed this puzzle. Reload before saving again." : data.error ?? "The puzzle could not be saved.");
        return;
      }
      dirty.current = false;
      setEdited(null);
      setNotice("Saved and live");
      onSave(data);
    } catch {
      setError("The puzzle could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function getAiHelp() {
    dismissAdminKeyboard();
    if (!puzzle.answer.trim()) { setError("Enter an answer before asking for AI help."); return; }
    setAiBusy(true); setError("");
    try {
      const response = await fetch("/api/manage/puzzle-suggestions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answer: puzzle.answer.trim() }) });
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
    if (busy || !id || puzzle.readOnly || !window.confirm(`Delete “${puzzle.answer}”? This cannot be undone.`)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/manage/puzzles/${encodeURIComponent(id)}`, { method: "DELETE", headers: { "if-match": puzzle.etag } });
      if (!response.ok) {
        setError(response.status === 409 ? "Someone else changed this puzzle. Reload before deleting it." : "The puzzle could not be deleted.");
        return;
      }
      dirty.current = false;
      onDelete();
    } catch {
      setError("The puzzle could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  const Heading = onClose ? "h2" : "h1";
  const listUrl = id ? puzzleListReturnUrl(returnTo, puzzle.number) : returnTo;

  return (
    <form className="puzzle-editor" onSubmit={(event) => void save(event)}>
      <div className="editor-title">
        <div>
          {onClose ? <button className="back-link" type="button" onClick={onClose}>← Back to list</button> : <a className="back-link" href={listUrl}>← All puzzles</a>}
          <p className="admin-eyebrow">{puzzle.readOnly ? `Daily ${puzzle.dailyDate} · read only` : id ? `${puzzle.pool} · ${puzzle.status === "published" ? "live" : puzzle.status}` : "New puzzle"}</p>
          <Heading>{puzzle.answer || "Untitled puzzle"}</Heading>
        </div>
        <div className="live-preview"><span>{puzzle.emoji || "✨  ❓"}</span><small>Player preview</small></div>
      </div>
      {puzzle.readOnly && <p className="readonly-notice">This Daily puzzle has already run. Its content and position are locked.</p>}
      <fieldset className="editor-fields" disabled={puzzle.readOnly || busy}>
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
      {showEmoji && (
        <div className="admin-overlay" role="dialog" aria-modal="true" aria-label="Emoji search">
          <div className="emoji-sheet">
            <button className="sheet-close" type="button" onClick={() => setShowEmoji(false)} aria-label="Done editing emoji">Done</button>
            <Suspense fallback={<p role="status">Loading emoji search…</p>}>
              <EmojiSearch phrase={puzzle.answer} value={puzzle.emoji} onChange={(value) => update("emoji", value)} />
            </Suspense>
          </div>
        </div>
      )}
      <div className="editor-actions">
        {onClose ? <button className="secondary-button" type="button" onClick={onClose}>{puzzle.readOnly ? "Back" : "Close"}</button> : <a className="secondary-button" href={listUrl}>{puzzle.readOnly ? "Back" : "Cancel"}</a>}
        {!puzzle.readOnly && id && <button className="danger-button" type="button" disabled={busy} onClick={() => void deletePuzzle()}>Delete</button>}
        {!puzzle.readOnly && <button className="primary-button admin-primary" type="submit" disabled={busy || (!edited && puzzle.status === "published")}>{busy ? "Saving…" : "Save"}</button>}
        <span className="save-notice" aria-live="polite">{notice}</span>
      </div>
      {error && <p className="form-error sticky-error" role="alert">{error}</p>}
    </form>
  );
}
