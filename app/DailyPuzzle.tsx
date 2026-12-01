"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  formatTimeUntilPuzzleLaunch,
  getNextPuzzleLaunchAt,
  type PublicPuzzle,
} from "../lib/public-puzzle";
import {
  ACTIVE_MODE_KEY,
  advancePracticeProgress,
  createPracticeProgress,
  PRACTICE_PROGRESS_KEY,
  challengePlayStorageKey,
  getActiveMode,
  practicePlayStorageKey,
  restoreOpaquePlayId,
  restorePracticeProgress,
  restorePracticePosition,
  type PlayState,
  type PracticeProgress,
  type Resolution,
} from "../lib/play-state";
import { feedbackPlayFields } from "../lib/feedback-payload";
import { playerHeaders, type BrowserIdentity } from "../lib/player-identity";
import { adminFetch } from "../lib/admin-auth";
import { BrandWordmark } from "./components/BrandWordmark";
import { KnowingMark } from "./components/KnowingMark";
import { DailyStreak, PlayerStatsPanel, ProgressStrip } from "./PlayerStats";

const SESSION_KEY = "emoji-daily-anonymous-session";

class AdminAuthorizationError extends Error {
  constructor(code: string) {
    super(code === "ADMIN_ACCESS_DENIED" ? "This account does not have puzzle administration access." : code === "ADMIN_AUTH_UNAVAILABLE" ? "Puzzle administration is temporarily unavailable." : "Sign in to puzzle administration again to continue the preview.");
    this.name = "AdminAuthorizationError";
  }
}

async function puzzleRequest(context: PublicPuzzle["context"], path: string, init: RequestInit): Promise<Response> {
  const response = await (context === "author-test" ? adminFetch(path, init) : fetch(path, init));
  if (context === "author-test" && [401, 403, 503].includes(response.status)) {
    const failure = await response.clone().json().catch(() => null) as { code?: string } | null;
    if (["ADMIN_AUTH_REQUIRED", "ADMIN_ACCESS_DENIED", "ADMIN_AUTH_UNAVAILABLE"].includes(failure?.code ?? "")) throw new AdminAuthorizationError(failure!.code!);
  }
  return response;
}

function createId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function freshPlay(): PlayState {
  return {
    version: 1,
    playId: createId(),
    guessCount: 0,
    hints: [],
    outcome: "playing",
    resolution: null,
    feedbackSent: false,
  };
}

type DailyPuzzleProps = {
  puzzle: PublicPuzzle;
  identity: BrowserIdentity;
  invalidateIdentity: () => void;
  beginUpgrade: () => void;
  upgradeReady: boolean;
  nextPuzzleNumber?: number;
  challengeBenchmark?: ChallengeBenchmark | null;
  resumePractice?: boolean;
};

function PlayerMenu({
  identity,
  onOpenStats,
  onSwitchPlayer,
}: {
  identity: BrowserIdentity;
  onOpenStats: () => void;
  onSwitchPlayer: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstItem?.focus();
    const closeForOutsidePointer = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !buttonRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeForEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); setOpen(false); buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeForOutsidePointer);
    document.addEventListener("keydown", closeForEscape);
    return () => { document.removeEventListener("pointerdown", closeForOutsidePointer); document.removeEventListener("keydown", closeForEscape); };
  }, [open]);

  function moveMenuFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!(["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? (current + 1 + items.length) % items.length : (current - 1 + items.length) % items.length;
    event.preventDefault(); items[next]?.focus();
  }

  const statsLabel = identity.kind === "anonymous" ? "Rankings" : "Stats & rankings";
  const label = identity.kind === "anonymous" ? "Player" : identity.displayName;

  return <div className="player-menu-wrap">
    <button ref={buttonRef} className="player-chip player-menu-button" type="button" aria-haspopup="menu" aria-expanded={open} aria-controls="player-menu" onClick={() => setOpen((value) => !value)}>{label}<span aria-hidden="true">▾</span></button>
    {open && <div ref={menuRef} className="player-menu" id="player-menu" role="menu" aria-label="Player menu" onKeyDown={moveMenuFocus}>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); buttonRef.current?.focus(); onOpenStats(); }}>{statsLabel}</button>
      <button type="button" role="menuitem" className="player-menu-reset" onClick={() => { setOpen(false); buttonRef.current?.focus(); onSwitchPlayer(); }}>Switch player / clear data</button>
    </div>}
  </div>;
}

function SwitchPlayerDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current; const previousFocus = document.activeElement as HTMLElement | null;
    element?.showModal();
    return () => { element?.close(); previousFocus?.focus(); };
  }, []);
  return <dialog ref={dialog} className="stats-dialog switch-player-dialog" aria-labelledby="switch-player-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="stats-heading"><div><p className="stats-eyebrow">Device reset</p><h2 id="switch-player-title">Switch player?</h2></div><button className="stats-close" type="button" onClick={onClose} aria-label="Close switch player confirmation">✕</button></div>
    <p>This clears this device’s game progress and player session. A named player can be recovered later with their email code.</p>
    <div className="switch-player-actions"><a className="danger-button" href="/startover/">Switch player / clear data</a><button className="secondary-button" type="button" onClick={onClose}>Keep playing</button></div>
  </dialog>;
}

export type ChallengeBenchmark = {
  outcome: "solved" | "revealed";
  guessCount: number;
  hintCount: number;
};

export function DailyPuzzle({
  puzzle,
  identity,
  invalidateIdentity,
  beginUpgrade,
  upgradeReady,
  nextPuzzleNumber,
  challengeBenchmark = null,
  resumePractice = false,
}: DailyPuzzleProps) {
  const [play, setPlay] = useState<PlayState>(() => freshPlay());
  const [guess, setGuess] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const [hydratedPuzzleId, setHydratedPuzzleId] = useState<string | null>(null);
  const [nextPuzzleCountdown, setNextPuzzleCountdown] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [switchPlayerOpen, setSwitchPlayerOpen] = useState(false);
  const [statsView, setStatsView] = useState<"daily" | "rankings" | "practice">(puzzle.context === "practice" ? "practice" : "daily");
  const [statsRefresh, setStatsRefresh] = useState(0);
  const [shareState, setShareState] = useState<"idle" | "shared" | "copied" | "error">("idle");
  const [nativeSharingAvailable, setNativeSharingAvailable] = useState(false);
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const [comment, setComment] = useState("");
  const [feedbackState, setFeedbackState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [playStorageKey, setPlayStorageKey] = useState<string | null>(null);
  const [trackingState, setTrackingState] = useState<"starting" | "ready" | "error">("starting");
  const [adminAuthRequired, setAdminAuthRequired] = useState(false);
  const [trackingRetry, setTrackingRetry] = useState(0);
  const [trackingMessage, setTrackingMessage] = useState("");
  const [dailyChanged, setDailyChanged] = useState(false);
  const pendingGuess = useRef<{ guess: string; operationId: string } | null>(null);
  const [practiceProgress, setPracticeProgress] = useState<PracticeProgress>({ position: 1, cycle: 0, order: [1] });
  const inputRef = useRef<HTMLInputElement>(null);
  const sharePanelRef = useRef<HTMLDivElement>(null);
  const isFinished = play.outcome !== "playing" && play.resolution !== null;

  useEffect(() => {
    const task = window.setTimeout(() => {
      if (puzzle.context === "daily") {
        // Daily state is canonical on the server; browser storage must not hold
        // guesses, hints, outcomes, resolutions, or feedback.
        setPlay(freshPlay());
        setPlayStorageKey("server-canonical");
      } else if (puzzle.context === "practice") {
        sessionStorage.setItem(ACTIVE_MODE_KEY, "practice");
        const progress = restorePracticeProgress(localStorage, puzzle.sequenceLength, puzzle.sequenceNumber);
        if (resumePractice && progress.position !== puzzle.sequenceNumber) {
          window.location.replace(`/practice?puzzle=${progress.position}`);
          return;
        }
        const currentProgress = progress.position === puzzle.sequenceNumber
          ? progress
          : createPracticeProgress(puzzle.sequenceLength, puzzle.sequenceNumber, progress.cycle);
        localStorage.setItem(PRACTICE_PROGRESS_KEY, JSON.stringify(currentProgress));
        setPracticeProgress(currentProgress);
        const nextStorageKey = practicePlayStorageKey(puzzle.id, currentProgress.cycle);
        const nextPlay = freshPlay();
        setPlay({ ...nextPlay, playId: restoreOpaquePlayId(localStorage, nextStorageKey) ?? nextPlay.playId });
        setPlayStorageKey(nextStorageKey);
      } else if (puzzle.context === "challenge") {
        sessionStorage.setItem(ACTIVE_MODE_KEY, "practice");
        const challengeKey = challengeBenchmark
          ? `${challengeBenchmark.outcome}-${challengeBenchmark.guessCount}-${challengeBenchmark.hintCount}`
          : "open";
        const nextStorageKey = challengePlayStorageKey(puzzle.id, challengeKey);
        const nextPlay = freshPlay();
        setPlay({ ...nextPlay, playId: restoreOpaquePlayId(localStorage, nextStorageKey) ?? nextPlay.playId });
        setPlayStorageKey(nextStorageKey);
      } else {
        const nextStorageKey = `emoji-daily-play:author-test:${puzzle.id}`;
        setPlay(freshPlay());
        setPlayStorageKey(nextStorageKey);
      }
      setGuess("");
      setMessage("");
      setBusy(false);
      setConfirmReveal(false);
      setNextPuzzleCountdown("");
      setShareOpen(false);
      setShareState("idle");
      setNativeSharingAvailable(typeof navigator.share === "function");
      setRating(null);
      setComment("");
      setFeedbackState("idle");
      setHydratedPuzzleId(puzzle.id);
      setTrackingState("starting");
      setTrackingMessage("");
      setDailyChanged(false);
    }, 0);
    return () => window.clearTimeout(task);
  }, [challengeBenchmark, puzzle, resumePractice]);

  useEffect(() => {
    if (hydratedPuzzleId !== puzzle.id || !playStorageKey) return;
    const controller = new AbortController();
    puzzleRequest(puzzle.context, "/api/plays/start", {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", ...playerHeaders(identity) },
      body: JSON.stringify({ playId: play.playId, puzzleId: puzzle.id, pool: puzzle.pool, context: puzzle.context }),
    }).then(async (response) => {
      if (response.status === 401) { invalidateIdentity(); return; }
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { error?: string; code?: string } | null;
        if (failure?.code === "DAILY_CHANGED") setDailyChanged(true);
        throw new Error(failure?.error ?? "Check your connection and try again.");
      }
      const data = await response.json() as { play: Pick<PlayState, "guessCount" | "outcome" | "playId"> & { hintCount: number; feedbackSubmittedAt?: string | null }; hints?: string[]; resolution?: Resolution };
      setPlay((current) => ({
        ...current,
        playId: data.play.playId,
        guessCount: data.play.guessCount,
        hints: data.hints ?? current.hints.slice(0, data.play.hintCount),
        outcome: data.play.outcome,
        resolution: data.play.outcome === "playing" ? null : data.resolution ?? current.resolution,
        feedbackSent: Boolean(data.play.feedbackSubmittedAt) || current.feedbackSent,
      }));
      setTrackingState("ready");
    }).catch((error) => { if (error?.name !== "AbortError") { if (error instanceof AdminAuthorizationError) setAdminAuthRequired(true); setTrackingMessage(error.message); setTrackingState("error"); } });
    return () => controller.abort();
  }, [hydratedPuzzleId, identity, invalidateIdentity, play.playId, playStorageKey, puzzle.context, puzzle.id, puzzle.pool, trackingRetry]);

  useEffect(() => {
    if (hydratedPuzzleId === puzzle.id && playStorageKey && puzzle.context !== "daily" && puzzle.context !== "author-test") {
      localStorage.setItem(playStorageKey, JSON.stringify({ playId: play.playId }));
    }
  }, [hydratedPuzzleId, play, playStorageKey, puzzle.context, puzzle.id]);

  useEffect(() => {
    if (puzzle.context !== "daily") return;
    if (getActiveMode(sessionStorage) !== "practice") return;
    const position = restorePracticePosition(localStorage);
    window.location.replace(position === null ? "/practice" : `/practice?puzzle=${position}`);
  }, [puzzle.context]);

  useEffect(() => {
    if (
      hydratedPuzzleId === puzzle.id &&
      play.outcome === "playing" &&
      window.matchMedia("(pointer: fine)").matches
    ) {
      inputRef.current?.focus();
    }
  }, [hydratedPuzzleId, play.outcome, puzzle.id]);

  useEffect(() => {
    if (!shareOpen) return;
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement as HTMLElement | null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShareOpen(false);
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);
    window.setTimeout(() => sharePanelRef.current?.querySelector<HTMLButtonElement>("button")?.focus(), 0);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      previousFocus?.focus();
    };
  }, [shareOpen]);

  useEffect(() => {
    if (!isFinished || puzzle.context !== "daily") return;
    const nextLaunchAt = getNextPuzzleLaunchAt();

    const updateCountdown = () => {
      const currentTime = Date.now();
      if (currentTime >= nextLaunchAt) {
        window.location.replace("/");
        return;
      }
      setNextPuzzleCountdown(formatTimeUntilPuzzleLaunch(currentTime, nextLaunchAt));
    };

    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1_000);
    return () => window.clearInterval(interval);
  }, [isFinished, puzzle.context]);

  async function submitGuess(event: FormEvent) {
    event.preventDefault();
    const trimmed = guess.trim();
    if (!trimmed || busy || play.outcome !== "playing") return;

    setBusy(true);
    setMessage("");
    const nextGuessCount = play.guessCount + 1;
    const operationId = pendingGuess.current?.guess === trimmed ? pendingGuess.current.operationId : `guess-${createId()}`;
    pendingGuess.current = { guess: trimmed, operationId };
    try {
      const response = await puzzleRequest(puzzle.context, "/api/guess", {
        method: "POST",
        headers: { "content-type": "application/json", ...playerHeaders(identity) },
        body: JSON.stringify({ puzzleId: puzzle.id, pool: puzzle.pool, playId: play.playId, operationId, guess: trimmed }),
      });
      if (response.status === 401) { invalidateIdentity(); return; }
      if (!response.ok) throw new Error("guess failed");
      const data = (await response.json()) as {
        correct?: boolean;
        resolution?: Resolution;
      };

      if (data.correct && data.resolution) {
        pendingGuess.current = null;
        setPlay((current) => ({
          ...current,
          guessCount: nextGuessCount,
          outcome: "solved",
          resolution: data.resolution ?? null,
        }));
        setMessage("");
      } else {
        pendingGuess.current = null;
        setPlay((current) => ({ ...current, guessCount: nextGuessCount }));
        setGuess("");
        setMessage("Not quite — try another angle.");
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
    } catch (error) {
      if (error instanceof AdminAuthorizationError) { setAdminAuthRequired(true); setMessage(error.message); }
      else setMessage("Something hiccupped. Your guess wasn’t counted—try again.");
    } finally {
      setBusy(false);
    }
  }

  async function requestHint() {
    if (busy || play.hints.length >= puzzle.hintCount) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await puzzleRequest(puzzle.context, "/api/hint", {
        method: "POST",
        headers: { "content-type": "application/json", ...playerHeaders(identity) },
        body: JSON.stringify({ puzzleId: puzzle.id, pool: puzzle.pool, playId: play.playId, operationId: `hint-${play.hints.length}`, hintIndex: play.hints.length }),
      });
      if (response.status === 401) { invalidateIdentity(); return; }
      if (!response.ok) throw new Error("hint failed");
      const data = (await response.json()) as { hint?: string };
      if (data.hint) {
        setPlay((current) => ({ ...current, hints: [...current.hints, data.hint as string] }));
      }
    } catch (error) {
      if (error instanceof AdminAuthorizationError) { setAdminAuthRequired(true); setMessage(error.message); }
      else setMessage("That hint got lost. Give it another tap.");
    } finally {
      setBusy(false);
    }
  }

  async function revealAnswer() {
    if (busy || play.outcome !== "playing") return;
    setBusy(true);
    try {
      const response = await puzzleRequest(puzzle.context, "/api/reveal", {
        method: "POST",
        headers: { "content-type": "application/json", ...playerHeaders(identity) },
        body: JSON.stringify({ puzzleId: puzzle.id, pool: puzzle.pool, playId: play.playId, operationId: "reveal" }),
      });
      if (response.status === 401) { invalidateIdentity(); return; }
      if (!response.ok) throw new Error("reveal failed");
      const data = (await response.json()) as { resolution?: Resolution };
      if (data.resolution) {
        setPlay((current) => ({
          ...current,
          outcome: "revealed",
          resolution: data.resolution ?? null,
        }));
      }
    } catch (error) {
      if (error instanceof AdminAuthorizationError) { setAdminAuthRequired(true); setMessage(error.message); }
      else setMessage("The answer wouldn’t open. Please try once more.");
    } finally {
      setBusy(false);
      setConfirmReveal(false);
    }
  }

  function switchMode(mode: "daily" | "practice") {
    sessionStorage.setItem(ACTIVE_MODE_KEY, mode);
    if (mode === "daily") {
      window.location.replace("/");
      return;
    }
    const position = restorePracticePosition(localStorage);
    window.location.replace(position === null ? "/practice" : `/practice?puzzle=${position}`);
  }

  function advancePractice() {
    const nextProgress = advancePracticeProgress(practiceProgress, puzzle.sequenceLength);
    localStorage.setItem(PRACTICE_PROGRESS_KEY, JSON.stringify(nextProgress));
    sessionStorage.setItem(ACTIVE_MODE_KEY, "practice");
    window.location.replace(`/practice?puzzle=${nextProgress.position}`);
  }

  function returnToPractice() {
    const position = restorePracticePosition(localStorage);
    sessionStorage.setItem(ACTIVE_MODE_KEY, "practice");
    window.location.replace(position === null ? "/practice" : `/practice?puzzle=${position}`);
  }

  function shareUrl() {
    if (puzzle.pool === "daily") return new URL("/", window.location.origin).toString();
    const url = new URL("/practice", window.location.origin);
    url.searchParams.set("challenge", String(puzzle.sequenceNumber));
    if (play.outcome !== "playing") {
      url.searchParams.set("outcome", play.outcome);
      url.searchParams.set("guesses", String(play.guessCount));
      url.searchParams.set("hints", String(play.hints.length));
    }
    return url.toString();
  }

  function shareText() {
    if (puzzle.pool === "practice") {
      if (play.outcome === "playing") {
        return "Can you solve this Emojizzle practice puzzle?";
      }
      const result = `${play.guessCount} ${play.guessCount === 1 ? "guess" : "guesses"} and ${play.hints.length} ${play.hints.length === 1 ? "hint" : "hints"}`;
      return play.outcome === "solved"
        ? `I solved an Emojizzle practice puzzle in ${result}. Can you beat my result?`
        : `I revealed an Emojizzle practice puzzle after ${result}. Can you solve it?`;
    }
    if (play.outcome === "playing") {
      return "Can you decode today’s Emojizzle?";
    }
    const solved = play.outcome === "solved";
    return [
      `Emojizzle #${puzzle.dateCode}`,
      `${solved ? "🟩 Solved" : "⬜ Revealed"} · ${play.guessCount} ${play.guessCount === 1 ? "guess" : "guesses"} · ${play.hints.length} ${play.hints.length === 1 ? "hint" : "hints"}`,
      "Can you decode today’s puzzle?",
    ].join("\n");
  }

  function openShareSheet() {
    setShareState("idle");
    setShareOpen(true);
  }

  async function shareWithDevice() {
    if (!navigator.share) return;

    try {
      await navigator.share({
        title: puzzle.pool === "practice"
          ? "Emojizzle Practice"
          : `Emojizzle #${puzzle.dateCode}`,
        text: shareText(),
        url: shareUrl(),
      });
      setShareState("shared");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setShareState("error");
    }
  }

  async function copyShareLink() {
    try {
      const url = shareUrl();
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const temporaryInput = document.createElement("textarea");
        temporaryInput.value = url;
        temporaryInput.style.position = "fixed";
        temporaryInput.style.opacity = "0";
        document.body.appendChild(temporaryInput);
        temporaryInput.select();
        const copied = document.execCommand("copy");
        temporaryInput.remove();
        if (!copied) throw new Error("copy failed");
      }
      setShareState("copied");
    } catch {
      setShareState("error");
    }
  }

  function shareByMessage() {
    window.location.href = `sms:?&body=${encodeURIComponent(`${shareText()}\n${shareUrl()}`)}`;
  }

  function shareByEmail() {
    const subject = encodeURIComponent(
      puzzle.pool === "practice"
        ? "Try Emojizzle Practice"
        : `Try Emojizzle #${puzzle.dateCode}`,
    );
    const body = encodeURIComponent(`${shareText()}\n\n${shareUrl()}`);
    window.location.href = `mailto:?subject=${subject}&body=${body}`;
  }

  function getAnonymousSessionId() {
    const existing = localStorage.getItem(SESSION_KEY);
    if (existing) return existing;
    const id = createId();
    localStorage.setItem(SESSION_KEY, id);
    return id;
  }

  async function submitFeedback(nextRating: "up" | "down", nextComment: string) {
    if (feedbackState === "sending" || feedbackState === "sent") return;
    setRating(nextRating);
    setFeedbackState("sending");
    try {
      const response = await puzzleRequest(puzzle.context, "/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json", ...playerHeaders(identity) },
        body: JSON.stringify({
          rating: nextRating,
          comment: puzzle.pool === "practice" ? "" : nextComment,
          pool: puzzle.pool,
          ...feedbackPlayFields(puzzle, play),
          anonymousSessionId: getAnonymousSessionId(),
          metadata: {
            playedDateUtc: new Date().toISOString().slice(0, 10),
            locale: navigator.language,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            pixelRatio: window.devicePixelRatio,
            reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          },
        }),
      });
      if (response.status === 401) { invalidateIdentity(); return; }
      if (!response.ok) throw new Error("feedback failed");
      setFeedbackState("sent");
      setPlay((current) => ({ ...current, feedbackSent: true }));
    } catch (error) {
      if (error instanceof AdminAuthorizationError) { setAdminAuthRequired(true); setMessage(error.message); }
      setFeedbackState("error");
    }
  }

  async function sendFeedback(event: FormEvent) {
    event.preventDefault();
    if (!rating) return;
    await submitFeedback(rating, comment);
  }

  if (trackingState !== "ready") return (
    <main className="utility-page" aria-busy={trackingState === "starting"}>
      <KnowingMark size={64} />
      <h1>{trackingState === "error" ? "Your play couldn’t start" : "Saving your place…"}</h1>
      <p>{trackingState === "error" ? trackingMessage || "Check your connection and try again." : "Just a moment."}</p>
      {adminAuthRequired && <a href="/admin/">Sign in to puzzle administration</a>}
      {trackingState === "error" && (dailyChanged
        ? <button className="primary-button" type="button" onClick={() => switchMode("daily")}>Open today’s Daily</button>
        : <button className="primary-button" type="button" onClick={() => { setTrackingState("starting"); setTrackingRetry((value) => value + 1); }}>Try again</button>)}
    </main>
  );

  return (
    <main className="game-shell">
      {adminAuthRequired && <p role="alert">{message || "Sign in to puzzle administration again to continue the preview."} <a href="/admin/">Open admin sign-in</a></p>}
      <header className="topbar">
        <button className="brand brand-button" type="button" onClick={() => switchMode("daily")} aria-label="Emojizzle home">
          <KnowingMark size={42} className="header-brand-mark" />
          <BrandWordmark />
        </button>
        <div className="topbar-actions">
          <button className="topbar-share" type="button" onClick={openShareSheet} aria-label="Share Emojizzle">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 16V3" />
              <path d="m7 8 5-5 5 5" />
              <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
            </svg>
            <span>Share</span>
          </button>
          <PlayerMenu identity={identity} onOpenStats={() => { setStatsView(identity.kind === "anonymous" ? "rankings" : puzzle.context === "practice" ? "practice" : "daily"); setStatsOpen(true); }} onSwitchPlayer={() => setSwitchPlayerOpen(true)} />
        </div>
      </header>

      {statsOpen && <PlayerStatsPanel identity={identity} initialView={statsView} onBecomePlayer={beginUpgrade} upgradeReady={upgradeReady} onClose={() => { setStatsOpen(false); setStatsRefresh((value) => value + 1); }} />}
      {switchPlayerOpen && <SwitchPlayerDialog onClose={() => setSwitchPlayerOpen(false)} />}

      <nav className="mode-switch" aria-label="Game mode">
        <button
          type="button"
          className={puzzle.pool === "daily" ? "selected" : ""}
          aria-current={puzzle.pool === "daily" ? "page" : undefined}
          onClick={() => switchMode("daily")}
        >
          Daily
        </button>
        <button
          type="button"
          className={puzzle.pool === "practice" ? "selected" : ""}
          aria-current={puzzle.pool === "practice" ? "page" : undefined}
          onClick={() => switchMode("practice")}
        >
          Practice
        </button>
      </nav>

      {identity.kind === "player" && (puzzle.context === "daily" || puzzle.context === "practice") && (
        <ProgressStrip identity={identity} mode={puzzle.context} outcome={play.outcome} refreshKey={`${play.outcome}:${statsRefresh}`} onOpen={() => { setStatsView(puzzle.context === "daily" ? "rankings" : "practice"); setStatsOpen(true); }} />
      )}

      {!isFinished ? (
        <section className="play-card" aria-labelledby="puzzle-title">
          {puzzle.pool !== "practice" && (
            <div className="day-pill puzzle-card-number">
              {puzzle.context === "daily"
                ? puzzle.dateCode
                : `TEST #${puzzle.number}`}
            </div>
          )}
          <div className="eyebrow">
            {puzzle.context === "challenge"
              ? "Practice challenge"
              : puzzle.pool === "practice"
                ? "Practice puzzle"
                : puzzle.context === "daily"
                  ? "Today’s puzzle"
                  : "Author test"}
          </div>
          <h1 id="puzzle-title">What do these mean?</h1>
          <p className="intro">
            {puzzle.context === "challenge"
              ? challengeBenchmark?.outcome === "revealed"
                ? "A friend revealed this one. Can you solve it?"
                : "A friend challenged you to beat their result."
              : "It could be a phrase, person, story—or something else entirely."}
          </p>

          <div className="emoji-stage" aria-label={`Emoji puzzle: ${puzzle.emoji}`}>
            <div className="emoji-glow" aria-hidden="true" />
            <div className="emoji-line">{puzzle.emoji}</div>
          </div>

          <form className="guess-form" onSubmit={submitGuess}>
            <label className="sr-only" htmlFor="guess">Your answer</label>
            <input
              ref={inputRef}
              id="guess"
              value={guess}
              onChange={(event) => setGuess(event.target.value)}
              placeholder="What does it mean?"
              maxLength={120}
              autoComplete="off"
              enterKeyHint="done"
              disabled={busy}
            />
            <button className="primary-button" type="submit" disabled={!guess.trim() || busy}>
              {busy ? "Checking…" : "Guess"}
            </button>
          </form>

          <div className="status-row" aria-live="polite">
            <span className={message ? "wrong-message" : "quiet-stat"}>
              {message || (play.guessCount ? `${play.guessCount} ${play.guessCount === 1 ? "guess" : "guesses"} so far` : "Take your time. There’s no guess limit.")}
            </span>
          </div>

          {play.hints.length > 0 && (
            <div className="hints" aria-label="Revealed hints">
              {play.hints.map((hint, index) => (
                <div className="hint" key={hint}>
                  <span>{index + 1}</span>
                  <p>{hint}</p>
                </div>
              ))}
            </div>
          )}

          <div className="help-actions">
            {play.hints.length < puzzle.hintCount ? (
              <button className="text-button hint-button" type="button" onClick={requestHint} disabled={busy}>
                <span aria-hidden="true">✦</span>
                {play.hints.length ? "Another hint" : "Need a hint?"}
                <small>{play.hints.length}/{puzzle.hintCount}</small>
              </button>
            ) : (
              <span className="all-hints">All hints revealed</span>
            )}

            {!confirmReveal ? (
              <button className="text-button reveal-link" type="button" onClick={() => setConfirmReveal(true)}>
                Reveal answer
              </button>
            ) : (
              <div className="reveal-confirm" role="group" aria-label="Confirm answer reveal">
                <p>Give up and reveal {puzzle.pool === "practice" ? "this practice" : "today’s"} answer?</p>
                <button type="button" onClick={revealAnswer} disabled={busy}>Show me</button>
                <button type="button" onClick={() => setConfirmReveal(false)}>Keep trying</button>
              </div>
            )}
          </div>
        </section>
      ) : (
        <section className={`result-card ${play.outcome}`} aria-labelledby="result-title">
          {puzzle.pool !== "practice" && (
            <div className="day-pill puzzle-card-number">
              {puzzle.context === "daily"
                ? puzzle.dateCode
                : `TEST #${puzzle.number}`}
            </div>
          )}
          <div className="confetti" aria-hidden="true">
            <i /><i /><i /><i /><i /><i />
          </div>
          <div className="result-brand-mark" aria-hidden="true"><KnowingMark size={48} /></div>
          <div className="result-kicker">{play.outcome === "solved" ? "Aha—you got it!" : "Here’s the answer"}</div>
          <div className="result-emoji" aria-hidden="true">{puzzle.emoji}</div>
          <div className="category-pill">{play.resolution?.category}</div>
          <h1 id="result-title">{play.resolution?.answer}</h1>
          <p className="explanation">{play.resolution?.explanation}</p>
          {puzzle.context === "daily" && identity.kind === "player" && <DailyStreak identity={identity} />}

          <div className="result-stats" aria-label="Your result">
            <div><strong>{play.guessCount}</strong><span>{play.guessCount === 1 ? "guess" : "guesses"}</span></div>
            <div><strong>{play.hints.length}</strong><span>{play.hints.length === 1 ? "hint" : "hints"}</span></div>
          </div>

          {puzzle.context === "challenge" && challengeBenchmark && (
            <div className="challenge-comparison" aria-label="Challenge result comparison">
              <div>
                <span>Friend’s result</span>
                <strong>{challengeBenchmark.outcome === "solved" ? "Solved" : "Revealed"}</strong>
                <small>{challengeBenchmark.guessCount} guesses · {challengeBenchmark.hintCount} hints</small>
              </div>
              <div>
                <span>Your result</span>
                <strong>{play.outcome === "solved" ? "Solved" : "Revealed"}</strong>
                <small>{play.guessCount} guesses · {play.hints.length} hints</small>
              </div>
            </div>
          )}

          <button className="share-button" type="button" onClick={openShareSheet}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 16V3" />
              <path d="m7 8 5-5 5 5" />
              <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
            </svg>
            Share result
          </button>
          {puzzle.context === "practice" ? (
            <button className="next-button" type="button" onClick={advancePractice}>
              Next puzzle <span aria-hidden="true">→</span>
            </button>
          ) : puzzle.context === "challenge" ? (
            <button className="next-button" type="button" onClick={returnToPractice}>
              Back to your practice <span aria-hidden="true">→</span>
            </button>
          ) : puzzle.context === "author-test" && nextPuzzleNumber ? (
            <Link className="next-button" href={`/next?puzzle=${nextPuzzleNumber}`}>
              Next puzzle <span aria-hidden="true">→</span>
            </Link>
          ) : puzzle.context === "daily" ? (
            <div className="next-release">
              <span>Next puzzle arrives in</span>
              <strong role="timer">{nextPuzzleCountdown || "…"}</strong>
            </div>
          ) : null}

          <aside className="feedback-card">
            {play.feedbackSent || feedbackState === "sent" ? (
              <div className="feedback-thanks">
                <span aria-hidden="true">✓</span>
                <div><strong>Feedback saved</strong><p>This is how the puzzles get better.</p></div>
              </div>
            ) : puzzle.pool === "practice" ? (
              <div className="feedback-topline">
                <div><strong>How was this puzzle?</strong><p>A quick rating helps tune Practice.</p></div>
                <div className="rating-buttons" role="group" aria-label="Rate this puzzle">
                  <button type="button" onClick={() => submitFeedback("up", "")} aria-label="Good puzzle" disabled={feedbackState === "sending"}>👍</button>
                  <button type="button" onClick={() => submitFeedback("down", "")} aria-label="Needs work" disabled={feedbackState === "sending"}>👎</button>
                </div>
                {feedbackState === "error" && <p className="feedback-error">Couldn’t save that. Please try again.</p>}
              </div>
            ) : (
              <form onSubmit={sendFeedback}>
                <div className="feedback-topline">
                  <div><strong>How was this puzzle?</strong><p>Help shape the next batch.</p></div>
                  <div className="rating-buttons" role="group" aria-label="Rate this puzzle">
                    <button className={rating === "up" ? "selected" : ""} type="button" onClick={() => setRating("up")} aria-label="Good puzzle" aria-pressed={rating === "up"}>👍</button>
                    <button className={rating === "down" ? "selected" : ""} type="button" onClick={() => setRating("down")} aria-label="Needs work" aria-pressed={rating === "down"}>👎</button>
                  </div>
                </div>
                {rating && (
                  <div className="comment-area">
                    <label htmlFor="comment">Anything we should know? <span>Optional</span></label>
                    <textarea id="comment" value={comment} onChange={(event) => setComment(event.target.value)} maxLength={500} placeholder="Too easy, unclear, loved the aha…" />
                    <button type="submit" disabled={feedbackState === "sending"}>
                      {feedbackState === "sending" ? "Saving…" : "Send feedback"}
                    </button>
                    {feedbackState === "error" && <p className="feedback-error">Couldn’t save that. Please try again.</p>}
                  </div>
                )}
              </form>
            )}
          </aside>
        </section>
      )}

      {shareOpen && (
        <div className="share-overlay" role="presentation" onPointerDown={(event) => {
          if (event.target === event.currentTarget) setShareOpen(false);
        }}>
          <div className="share-sheet" ref={sharePanelRef} role="dialog" aria-modal="true" aria-labelledby="share-title">
            <div className="share-handle" aria-hidden="true" />
            <div className="share-heading">
              <div>
                <div className="eyebrow">Invite someone</div>
                <h2 id="share-title">Share {puzzle.pool === "practice" ? "this practice puzzle" : "today’s puzzle"}</h2>
              </div>
              <button className="share-close" type="button" onClick={() => setShareOpen(false)} aria-label="Close share options">×</button>
            </div>
            <p className="share-description">
              {puzzle.pool === "practice"
                ? "The link opens this exact puzzle as a standalone challenge. The answer and emojis stay private."
                : "The link opens the daily puzzle. Your answer and emojis stay private."}
            </p>
            <div className="share-options">
              <button type="button" onClick={shareByMessage}><span aria-hidden="true">💬</span><strong>Messages</strong></button>
              <button type="button" onClick={shareByEmail}><span aria-hidden="true">✉️</span><strong>Email</strong></button>
              <button type="button" onClick={copyShareLink}><span aria-hidden="true">🔗</span><strong>Copy link</strong></button>
              {nativeSharingAvailable && (
                <button type="button" onClick={shareWithDevice}><span aria-hidden="true">•••</span><strong>More apps</strong></button>
              )}
            </div>
            <p className="share-status" aria-live="polite">
              {shareState === "copied" && "Emojizzle link copied!"}
              {shareState === "shared" && "Thanks for sharing!"}
              {shareState === "error" && "Couldn’t share this time. Please try again."}
            </p>
          </div>
        </div>
      )}

      <footer>
        <span>Looks obvious. Eventually.</span>
        <span aria-hidden="true">No account · No feed · Just the puzzle</span>
      </footer>
    </main>
  );
}
