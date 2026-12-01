"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type TouchEvent } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { AdminPuzzle, PuzzleStatus } from "../../lib/admin-types";
import { dismissAdminKeyboard, dismissKeyboardForAdminAction } from "../../lib/admin-ui";
import { AdminHeader } from "./AdminHeader";
import { AdminLogin } from "./AdminLogin";

type StatusFilter = PuzzleStatus | "all";

function canReorderPuzzle(puzzle: AdminPuzzle) {
  return puzzle.status === "published" && !puzzle.readOnly;
}

export function AdminDashboard() {
  const [puzzles, setPuzzles] = useState<AdminPuzzle[]>([]);
  const [auth, setAuth] = useState<"loading" | "signed-in" | "signed-out">("loading");
  const [query, setQuery] = useState("");
  const [pool, setPool] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("published");
  const [history, setHistory] = useState("current");
  const [error, setError] = useState("");
  const [moving, setMoving] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const load = useCallback(async () => {
    setError("");
    const session = await fetch("/api/manage/session", { cache: "no-store" });
    if (!session.ok || !(await session.json() as { authenticated?: boolean }).authenticated) { setAuth("signed-out"); return; }
    const response = await fetch("/api/manage/puzzles", { cache: "no-store" });
    if (response.status === 401) { setAuth("signed-out"); return; }
    if (!response.ok) { setError("Puzzles could not be loaded."); setAuth("signed-in"); return; }
    const data = await response.json() as { puzzles: AdminPuzzle[] };
    setPuzzles(data.puzzles);
    setAuth("signed-in");
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => {
      const value = new URLSearchParams(window.location.search).get("status");
      if (value === "draft" || value === "archived" || value === "all") setStatus(value);
      void load();
    }, 0);
    return () => window.clearTimeout(task);
  }, [load]);

  function changeStatus(value: StatusFilter) {
    setStatus(value);
    const url = new URL(window.location.href);
    if (value === "published") url.searchParams.delete("status");
    else url.searchParams.set("status", value);
    url.hash = "";
    window.history.replaceState(window.history.state, "", url);
  }

  const visible = useMemo(() => puzzles.filter((puzzle) => {
    const text = `${puzzle.number} ${puzzle.answer} ${puzzle.emoji} ${puzzle.category}`.toLocaleLowerCase();
    // The default view also includes issued Daily puzzles when history is enabled.
    const matchesStatus = status === "all" || puzzle.status === status || (status === "published" && puzzle.readOnly);
    return (!query || text.includes(query.toLocaleLowerCase())) &&
      (pool === "all" || puzzle.pool === pool) &&
      matchesStatus &&
      (history === "all" || !puzzle.readOnly);
  }).sort((a, b) => {
    const poolOrder = a.pool.localeCompare(b.pool); if (poolOrder) return poolOrder;
    if (a.pool === "daily" && b.pool === "daily") {
      const scheduleOrder = Number(Boolean(b.dailyDate)) - Number(Boolean(a.dailyDate));
      if (scheduleOrder) return scheduleOrder;
    }
    return a.position - b.position || a.number - b.number;
  }), [history, pool, puzzles, query, status]);
  useEffect(() => {
    if (auth !== "signed-in" || !window.location.hash) return;
    const task = window.setTimeout(() => {
      const anchor = decodeURIComponent(window.location.hash.slice(1));
      document.getElementById(anchor)?.scrollIntoView({ block: "center" });
    }, 0);
    return () => window.clearTimeout(task);
  }, [auth, visible.length]);
  const canReorder = !moving && !deleting;

  async function movePuzzle(id: string, targetId: string, dropAfter = false) {
    dismissAdminKeyboard();
    if (!canReorder || id === targetId || moving) return;
    const source = puzzles.find((item) => item.id === id); const target = puzzles.find((item) => item.id === targetId);
    if (!source || !target || !canReorderPuzzle(source) || !canReorderPuzzle(target) || source.pool !== target.pool) return;
    const siblings = puzzles.filter((item) => item.pool === source.pool).sort((a, b) => a.position - b.position || a.number - b.number);
    const from = siblings.findIndex((item) => item.id === id); const to = siblings.findIndex((item) => item.id === targetId);
    const targetPosition = source.position < target.position ? target.position - 1 : target.position;
    const requestedPosition = targetPosition + (dropAfter ? 1 : 0);
    const next = siblings.filter((item) => item.id !== id); next.splice(Math.max(0, Math.min(next.length, requestedPosition - 1)), 0, source);
    const nextPuzzles = puzzles.map((item) => { const index = next.findIndex((entry) => entry.id === item.id); return index >= 0 ? { ...item, position: index + 1 } : item; });
    setPuzzles(nextPuzzles); setMoving(id); setError("");
    try {
      const response = await fetch(`/api/manage/puzzles/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json", "if-match": source.etag }, body: JSON.stringify({ position: requestedPosition }) });
      if (!response.ok) throw new Error(response.status === 409 ? "Someone else changed this puzzle. Reload before moving it." : "The move could not be saved.");
      await load();
    } catch (moveError) { setPuzzles(puzzles); setError(moveError instanceof Error ? moveError.message : "The move could not be saved."); }
    finally { setMoving(null); }
    void from; void to;
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const source = puzzles.find((item) => item.id === active.id);
    const target = puzzles.find((item) => item.id === over.id);
    if (!source || !target || source.pool !== target.pool) return;
    const activeRect = active.rect.current.translated ?? active.rect.current.initial;
    const dropAfter = Boolean(activeRect && over.rect && activeRect.top + activeRect.height / 2 > over.rect.top + over.rect.height / 2);
    void movePuzzle(String(active.id), String(over.id), dropAfter);
  }

  async function deletePuzzle(puzzle: AdminPuzzle) {
    dismissAdminKeyboard();
    if (deleting || puzzle.readOnly || !window.confirm(`Delete “${puzzle.answer}”? This cannot be undone.`)) return;
    setDeleting(puzzle.id); setError("");
    try {
      const response = await fetch(`/api/manage/puzzles/${encodeURIComponent(puzzle.id)}`, { method: "DELETE", headers: { "if-match": puzzle.etag } });
      if (!response.ok) throw new Error(response.status === 409 ? "Someone else changed this puzzle. Reload before deleting it." : "The puzzle could not be deleted.");
      await load();
    } catch (deleteError) { setError(deleteError instanceof Error ? deleteError.message : "The puzzle could not be deleted."); }
    finally { setDeleting(null); }
  }

  if (auth === "loading") return <main className="utility-page" aria-busy="true"><h1>Opening admin…</h1></main>;
  if (auth === "signed-out") return <AdminLogin onSuccess={() => void load()} />;

  return (
    <main className="admin-shell" onClickCapture={(event) => dismissKeyboardForAdminAction(event.target)}>
      <AdminHeader title="Puzzles" />
      <section className="admin-toolbar">
        <div><p className="admin-eyebrow">Puzzle catalog</p><h1>Shape the next “aha.”</h1><p>{puzzles.length} puzzles in Azure Table Storage</p></div>
        <div className="admin-toolbar-actions"><a className="secondary-button" href="/admin/feedback/">Feedback</a><a className="primary-button admin-primary" href="/admin/puzzle/">New puzzle</a></div>
      </section>
      <section className="admin-filters" aria-label="Puzzle filters">
        <label><span>Search</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Answer, emoji, category…" /></label>
        <label><span>Pool</span><select value={pool} onChange={(event) => setPool(event.target.value)}><option value="all">All pools</option><option value="daily">Daily</option><option value="practice">Practice</option></select></label>
        <label><span id="status-filter-label">Status</span><select aria-labelledby="status-filter-label" value={status} onChange={(event) => changeStatus(event.target.value as StatusFilter)}><option value="published">Published</option><option value="draft">Drafts</option><option value="archived">Archived</option><option value="all">All statuses</option></select></label>
        <label><span>Daily puzzles</span><select value={history} onChange={(event) => setHistory(event.target.value)}><option value="current">Today + upcoming</option><option value="all">Include previous</option></select></label>
      </section>
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="reorder-help" role="status">{(status === "published" || status === "all") && "Drag a handle to reorder live. "}On touch screens, swipe a card right to delete it.</p>
      <p className="results-count" aria-live="polite">Showing {visible.length} puzzles</p>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={visible.map((puzzle) => puzzle.id)} strategy={verticalListSortingStrategy}>
          <section className="puzzle-list" aria-label="Puzzle catalog">
            {visible.map((puzzle) => <SortablePuzzleRow key={puzzle.id} puzzle={puzzle} disabled={!canReorder || !canReorderPuzzle(puzzle)} deleting={deleting === puzzle.id} onDelete={deletePuzzle} returnTo={`${window.location.pathname}${window.location.search}`} />)}
          </section>
        </SortableContext>
      </DndContext>
    </main>
  );
}

function SortablePuzzleRow({ puzzle, disabled, deleting, onDelete, returnTo }: { puzzle: AdminPuzzle; disabled: boolean; deleting: boolean; onDelete: (puzzle: AdminPuzzle) => Promise<void>; returnTo: string }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: puzzle.id, disabled });
  const start = useRef<{ x: number; y: number } | null>(null);
  const distance = useRef(0);
  const suppressClick = useRef(false);
  const [swipe, setSwipe] = useState(0);
  const [swiping, setSwiping] = useState(false);

  function touchStart(event: TouchEvent<HTMLDivElement>) {
    if (puzzle.readOnly || event.touches.length !== 1 || (event.target as HTMLElement).closest(".drag-handle")) return;
    start.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    distance.current = 0;
    setSwiping(true);
  }

  function touchMove(event: TouchEvent<HTMLDivElement>) {
    if (!start.current || event.touches.length !== 1) return;
    const horizontal = event.touches[0].clientX - start.current.x;
    const vertical = event.touches[0].clientY - start.current.y;
    if (horizontal <= 0 || Math.abs(horizontal) <= Math.abs(vertical)) return;
    distance.current = Math.min(horizontal, 112);
    setSwipe(distance.current);
  }

  function touchEnd() {
    if (!start.current) return;
    suppressClick.current = distance.current > 8;
    const shouldDelete = distance.current >= 72;
    start.current = null; distance.current = 0;
    setSwiping(false);
    setSwipe(shouldDelete ? 112 : 0);
    if (shouldDelete) void onDelete(puzzle).finally(() => setSwipe(0));
  }

  function touchCancel() {
    start.current = null; distance.current = 0;
    setSwiping(false); setSwipe(0);
  }

  function linkClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!suppressClick.current) return;
    event.preventDefault();
    suppressClick.current = false;
  }

  return <div id={`puzzle-${puzzle.number}`} ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`puzzle-row-swipe ${isDragging ? "is-moving" : ""} ${swiping ? "is-swiping" : ""} ${puzzle.readOnly ? "is-read-only" : ""}`} onTouchStart={touchStart} onTouchMove={touchMove} onTouchEnd={touchEnd} onTouchCancel={touchCancel}>
    {!puzzle.readOnly && <span className="swipe-delete-action" aria-hidden="true">{deleting ? "Deleting…" : "Delete"}</span>}
    <div className="puzzle-row" style={{ transform: `translateX(${swipe}px)` }}>
      <button className="drag-handle" type="button" aria-label={`Drag ${puzzle.answer} to reorder`} disabled={disabled} {...attributes} {...listeners}>⠿</button>
      <a className="puzzle-row-link" href={`/admin/puzzle/?id=${encodeURIComponent(puzzle.id)}&returnTo=${encodeURIComponent(returnTo)}`} onClick={linkClick}>
        <span className="puzzle-number"><strong>{puzzle.pool === "daily" ? "Daily" : "Practice"} {puzzle.status === "published" ? puzzle.position : puzzle.status === "draft" ? "· Draft" : "· Archived"}</strong><small>Catalog #{puzzle.number}</small>{puzzle.readOnly && <em className="history-badge">Previous · {puzzle.dailyDate}</em>}</span><span className="puzzle-row-emoji" aria-hidden="true">{puzzle.emoji}</span>
        <span className="puzzle-row-main"><strong>{puzzle.answer}</strong><small>{puzzle.category} · {puzzle.pool}</small></span>
        <span className="row-arrow" aria-hidden="true">›</span>
      </a>
    </div>
  </div>;
}
