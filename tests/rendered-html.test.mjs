import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  DAILY_PUZZLES,
  ADDITIONAL_PRACTICE_PUZZLES,
  ALL_PUZZLES,
  GAME_CONFIG,
  PRACTICE_PUZZLES,
  PUZZLES,
  formatTimeUntilPuzzleLaunch,
  getDailyPuzzle,
  getNextPuzzle,
  getNextPuzzleLaunchAt,
  getPracticePuzzleByPosition,
  getPuzzleById,
  getPuzzleDateCode,
  isRankingEligible,
  isAcceptedGuess,
  normalizeGuess,
  toPublicPuzzle,
} from "../lib/puzzles.ts";
import {
  advancePracticeProgress,
  createPracticeProgress,
  getActiveMode,
  practicePlayStorageKey,
  restoreOpaquePlayId,
  restorePracticePosition,
  restorePracticeProgress,
} from "../lib/play-state.ts";
import { LEGACY_PLAYER_IDENTITY_KEY, PLAYER_IDENTITY_KEY, migratePlayerIdentity, normalizePlayerName, playerHeaders, readPlayerIdentity, savePlayerIdentity } from "../lib/player-identity.ts";
import { applyGameDataEpoch, GAME_DATA_EPOCH, GAME_DATA_EPOCH_KEY } from "../lib/game-data-epoch.ts";
import { emojiTokens, normalizeEmojiSequence, puzzleListReturnUrl } from "../lib/admin-ui.ts";

function memoryStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    removeItem(key) { values.delete(key); },
  };
}

test("normalizes emoji sequences without splitting compound emoji", () => {
  assert.deepEqual(emojiTokens("  👨‍👩‍👧‍👦   🏳️‍🌈\t👍🏽 "), ["👨‍👩‍👧‍👦", "🏳️‍🌈", "👍🏽"]);
  assert.equal(normalizeEmojiSequence("👨‍👩‍👧‍👦 🏳️‍🌈    👍🏽"), "👨‍👩‍👧‍👦  🏳️‍🌈  👍🏽");
});

test("returns to the saved puzzle anchor without losing list filters", () => {
  assert.equal(puzzleListReturnUrl("/admin/?status=draft#old", 42), "/admin/?status=draft#puzzle-42");
});

test("persists only valid versioned player identities and builds credential headers", () => {
  const identity = { kind: "player", playerId: "123e4567-e89b-42d3-a456-426614174000", displayName: "Puzzle Dad", sessionId: "223e4567-e89b-42d3-a456-426614174000", token: "a".repeat(43) };
  const storage = memoryStorage(); savePlayerIdentity(storage, identity);
  assert.deepEqual(readPlayerIdentity(storage), identity);
  assert.deepEqual(playerHeaders(identity), { "x-emojizzle-player-id": identity.playerId, "x-emojizzle-player-session-id": identity.sessionId, "x-emojizzle-player-token": identity.token });
  assert.equal(normalizePlayerName("  PUZZLE   Dad ")?.normalizedDisplayName, "puzzle dad");
  assert.equal(readPlayerIdentity(memoryStorage({ [PLAYER_IDENTITY_KEY]: "broken" })), null);
  const anonymous = { kind: "anonymous", playerId: "123e4567-e89b-42d3-a456-426614174001", sessionId: "223e4567-e89b-42d3-a456-426614174001", token: "b".repeat(43) };
  savePlayerIdentity(storage, anonymous); assert.deepEqual(readPlayerIdentity(storage), anonymous);
  const legacy = memoryStorage({ [LEGACY_PLAYER_IDENTITY_KEY]: JSON.stringify({ ...identity, kind: undefined }) });
  assert.deepEqual(migratePlayerIdentity(legacy), identity); assert.equal(legacy.getItem(PLAYER_IDENTITY_KEY) !== null, true);
});

test("new game-data epoch clears old progress while preserving player identity", () => {
  const identity = { kind: "player", playerId: "123e4567-e89b-42d3-a456-426614174000", displayName: "Puzzle Dad", sessionId: "223e4567-e89b-42d3-a456-426614174000", token: "a".repeat(43) };
  const local = memoryStorage({
    [PLAYER_IDENTITY_KEY]: JSON.stringify(identity),
    "emojizzle-known-player:v1": JSON.stringify({ displayName: identity.displayName }),
    "emoji-daily-play:daily:260905:first": JSON.stringify({ outcome: "solved" }),
    "emoji-daily-play:practice:2:second": JSON.stringify({ outcome: "revealed" }),
    "emoji-daily-practice-progress": JSON.stringify({ position: 17, cycle: 2 }),
    "emoji-daily-anonymous-session": "feedback-session",
  });
  const session = memoryStorage({ "emoji-daily-active-mode": "practice" });

  assert.equal(applyGameDataEpoch(local, session), true);
  assert.deepEqual(readPlayerIdentity(local), identity);
  assert.equal(local.getItem("emojizzle-known-player:v1"), JSON.stringify({ displayName: identity.displayName }));
  assert.equal(local.getItem("emoji-daily-play:daily:260905:first"), null);
  assert.equal(local.getItem("emoji-daily-play:practice:2:second"), null);
  assert.equal(local.getItem("emoji-daily-practice-progress"), null);
  assert.equal(local.getItem("emoji-daily-anonymous-session"), "feedback-session");
  assert.equal(session.getItem("emoji-daily-active-mode"), null);
  assert.equal(local.getItem(GAME_DATA_EPOCH_KEY), GAME_DATA_EPOCH);
  assert.equal(applyGameDataEpoch(local, session), false, "the migration is idempotent");
});

test("ships 100 varied, fully authored puzzles for the U.S. public test", () => {
  assert.equal(PUZZLES.length, 100);
  assert.deepEqual(
    PUZZLES.map((puzzle) => puzzle.number),
    Array.from({ length: 100 }, (_, index) => index + 1),
  );
  assert.equal(new Set(PUZZLES.map((puzzle) => puzzle.id)).size, 100);
  for (const puzzle of PUZZLES) {
    assert.equal(puzzle.hints.length, 3);
    assert.ok(puzzle.acceptedAnswers.length >= 2);
    assert.equal(isAcceptedGuess(puzzle, puzzle.answer), true, `canonical answer rejected for #${puzzle.number}`);
    assert.ok(puzzle.id.length > 0);
    assert.ok(puzzle.emoji.length > 0);
    assert.ok(puzzle.category.length > 0);
    assert.ok(puzzle.explanation.length > 30);
  }
});

test("separates the active daily rotation from the spoiler-safe practice sequence", () => {
  assert.deepEqual(DAILY_PUZZLES.map((puzzle) => puzzle.number), Array.from({ length: 20 }, (_, index) => index + 1));
  assert.equal(ADDITIONAL_PRACTICE_PUZZLES.length, 250);
  assert.equal(PRACTICE_PUZZLES.length, 330);
  assert.equal(ALL_PUZZLES.length, 350);
  assert.deepEqual(ADDITIONAL_PRACTICE_PUZZLES.map((puzzle) => puzzle.number), Array.from({ length: 250 }, (_, index) => index + 101));
  assert.deepEqual(
    PRACTICE_PUZZLES.map((puzzle) => puzzle.number).toSorted((left, right) => left - right),
    Array.from({ length: 330 }, (_, index) => index + 21),
  );
  const firstFifty = PRACTICE_PUZZLES.slice(0, 50);
  assert.ok(firstFifty.some((puzzle) => puzzle.number <= 100), "the original records are mixed near the front");
  assert.ok(firstFifty.some((puzzle) => puzzle.number >= 101), "the new records are mixed near the front");
  assert.notEqual(getPracticePuzzleByPosition(1).number, 21, "Practice is no longer in authored-number order");
  assert.equal(new Set(ALL_PUZZLES.map((puzzle) => puzzle.id)).size, 350);
  assert.equal(getPuzzleById(DAILY_PUZZLES[0].id, "practice"), undefined);
  assert.equal(getPuzzleById(PRACTICE_PUZZLES[0].id, "daily"), undefined);
});

test("adds lenient authored variants for longer practice answers", () => {
  const lordOfTheRings = ADDITIONAL_PRACTICE_PUZZLES.find((puzzle) => puzzle.id === "lord-rings-practice");
  const peanutButter = ADDITIONAL_PRACTICE_PUZZLES.find((puzzle) => puzzle.id === "peanut-butter-jelly-practice");
  assert.ok(lordOfTheRings);
  assert.ok(peanutButter);
  assert.equal(isAcceptedGuess(lordOfTheRings, "lord of rings"), true);
  assert.equal(isAcceptedGuess(peanutButter, "pbj"), true);
  assert.ok(lordOfTheRings.acceptedAnswers.length >= 3);
});

test("normalizes diacritics, punctuation, casing, apostrophes, ampersands, and whitespace deterministically", () => {
  assert.equal(normalizeGuess("  It’s  RAINING, cats & dogs! "), "its raining cats and dogs");
  assert.equal(normalizeGuess("Víncent van Gogh"), "vincent van gogh");
  assert.equal(isAcceptedGuess(PUZZLES[0], "ITS raining, cats & dogs!"), true);
  assert.equal(isAcceptedGuess(PUZZLES[0], "cloudy with a chance of meatballs"), false);
});

test("accepts separator differences without accepting typos or semantic alternatives", () => {
  for (const guess of ["Víncent van Gogh", "Vincent van-Gogh", "Vincent van—Gogh", "VincentvanGogh"]) {
    assert.equal(isAcceptedGuess(PUZZLES[2], guess), true, `rejected ${guess}`);
  }

  assert.equal(isAcceptedGuess(PUZZLES[2], "Vincnet van Gogh"), false);
  assert.equal(isAcceptedGuess(PUZZLES[9], "Think inside the box"), false);
});

test("keeps shortened and cultural spellings explicitly authored", () => {
  assert.equal(isAcceptedGuess(PUZZLES[8], "Elvis"), true);

  const spellingVariantPuzzle = {
    ...PUZZLES[3],
    answer: "Color theory",
    acceptedAnswers: ["color theory", "colour theory"],
  };
  assert.equal(isAcceptedGuess(spellingVariantPuzzle, "colour theory"), true);
  assert.equal(isAcceptedGuess(spellingVariantPuzzle, "collour theory"), false);
});

test("keeps puzzle answers and emoji visible in the narrow admin list", async () => {
  const [admin, styles] = await Promise.all([
    readFile(new URL("../app/admin/AdminDashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(admin, /distance\.current >= 72/);
  assert.match(admin, /swipe a card right to delete it/i);
  assert.match(admin, /This cannot be undone/);
  assert.match(admin, /<option value="current">Today \+ upcoming<\/option>/);
  assert.match(admin, /<option value="all">Include previous<\/option>/);
  assert.match(admin, /history === "all" \|\| !puzzle\.readOnly/);
  assert.match(admin, /id=\{`puzzle-\$\{puzzle\.number\}`\}/);
  assert.match(admin, /<option value="draft">Drafts<\/option>/);
  assert.match(admin, /<option value="archived">Archived<\/option>/);
  assert.match(styles, /"number arrow"\s*"emoji emoji"\s*"main main"/);
  assert.match(styles, /\.puzzle-row-swipe \{[^}]*touch-action: pan-y;/);
  assert.match(styles, /\.puzzle-row-emoji \{[^}]*overflow: visible;[^}]*white-space: normal;/);
  assert.match(styles, /\.puzzle-row-main strong, \.puzzle-row-main small \{[^}]*overflow: visible;[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/);
});

test("uses one shared UTC puzzle for the whole calendar day", () => {
  const secondDay = new Date(Date.parse(`${GAME_CONFIG.launchDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const morning = getDailyPuzzle(new Date(`${secondDay}T00:00:01Z`));
  const evening = getDailyPuzzle(new Date(`${secondDay}T23:59:59Z`));
  assert.equal(morning.id, evening.id);
  assert.equal(morning.number, 2);
});

test("derives the daily edition code from the actual UTC date", () => {
  const now = new Date(Date.parse(`${GAME_CONFIG.launchDate}T00:00:00Z`) + DAILY_PUZZLES.length * 86_400_000 + 18 * 3_600_000);
  const publicPuzzle = toPublicPuzzle(getDailyPuzzle(now), { pool: "daily", context: "daily", now });
  assert.equal(getPuzzleDateCode(now), now.toISOString().slice(2, 10).replace(/-/g, ""));
  assert.equal(publicPuzzle.dateCode, getPuzzleDateCode(now));
  assert.equal(publicPuzzle.rankingEligible, true);
  assert.equal(publicPuzzle.legacyStorageEligible, false, "a repeated puzzle must not restore its first-cycle save");
});

test("cycles Daily after 20 and Practice after its independent final puzzle", () => {
  assert.equal(getNextPuzzle(DAILY_PUZZLES[0], "daily").number, 2);
  assert.equal(getNextPuzzle(DAILY_PUZZLES.at(-1), "daily").number, 1);
  assert.equal(getNextPuzzle(PRACTICE_PUZZLES.at(-1), "practice").id, PRACTICE_PUZZLES[0].id);
  const secondCycle = new Date(Date.parse(`${GAME_CONFIG.launchDate}T00:00:00Z`) + DAILY_PUZZLES.length * 86_400_000);
  assert.equal(getDailyPuzzle(secondCycle).number, 1);
});

test("only the genuine daily context is ranking eligible", () => {
  assert.equal(isRankingEligible("daily"), true);
  for (const context of ["practice", "challenge", "author-test"]) {
    assert.equal(isRankingEligible(context), false);
  }
});

test("restores only opaque attempt IDs from browser storage", () => {
  const key = practicePlayStorageKey("practice-puzzle", 2);
  const storage = memoryStorage({ [key]: JSON.stringify({ playId: "practice-play-id" }) });
  assert.equal(restoreOpaquePlayId(storage, key), "practice-play-id");
  assert.equal(restoreOpaquePlayId(memoryStorage({ [key]: JSON.stringify({ playId: "bad id", outcome: "solved" }) }), key), null);
  assert.equal(restoreOpaquePlayId(memoryStorage({ [key]: "broken" }), key), null);
});

test("creates an independently shuffled Practice deck without repeats", () => {
  const firstDevice = createPracticeProgress(4, 2, 0, () => 0);
  const secondDevice = createPracticeProgress(4, 2, 0, () => 0.999);
  assert.equal(firstDevice.position, 2);
  assert.equal(secondDevice.position, 2);
  assert.deepEqual(firstDevice.order.toSorted((left, right) => left - right), [1, 2, 3, 4]);
  assert.deepEqual(secondDevice.order.toSorted((left, right) => left - right), [1, 2, 3, 4]);
  assert.notDeepEqual(firstDevice.order, secondDevice.order);

  const visited = [];
  let progress = firstDevice;
  for (let count = 0; count < 4; count += 1) {
    visited.push(progress.position);
    progress = advancePracticeProgress(progress, 4, () => 0.999);
  }
  assert.deepEqual(visited.toSorted((left, right) => left - right), [1, 2, 3, 4]);
  assert.equal(progress.cycle, 1);
  assert.notEqual(progress.position, visited.at(-1), "a reshuffle does not immediately repeat the last puzzle");
});

test("restores shuffled practice progress, migrates old positions, and isolates replay cycles", () => {
  const storage = memoryStorage({
    "emoji-daily-practice-progress": JSON.stringify({ position: 3, cycle: 2, order: [3, 1, 2, 4] }),
  });
  assert.deepEqual(restorePracticeProgress(storage, 4), { position: 3, cycle: 2, order: [3, 1, 2, 4] });
  const legacy = memoryStorage({ "emoji-daily-practice-progress": JSON.stringify({ position: 2, cycle: 1 }) });
  const migrated = restorePracticeProgress(legacy, 4, 1, () => 0.999);
  assert.equal(migrated.position, 2);
  assert.equal(migrated.cycle, 1);
  assert.deepEqual(migrated.order.toSorted((left, right) => left - right), [1, 2, 3, 4]);
  assert.equal(restorePracticePosition(legacy), 2);
  assert.notEqual(practicePlayStorageKey("practice-puzzle", 2), practicePlayStorageKey("practice-puzzle", 3));
  const recovered = restorePracticeProgress(memoryStorage({ "emoji-daily-practice-progress": "broken" }), 4, 3, () => 0.999);
  assert.equal(recovered.position, 3);
  assert.deepEqual(recovered.order.toSorted((left, right) => left - right), [1, 2, 3, 4]);
});

test("shuffles newly added Practice puzzles into the unplayed deck", () => {
  const storage = memoryStorage({
    "emoji-daily-practice-progress": JSON.stringify({ position: 3, cycle: 2, order: [1, 3, 2, 4] }),
  });
  const expanded = restorePracticeProgress(storage, 6, 1, () => 0);
  assert.equal(expanded.position, 3);
  assert.deepEqual(expanded.order.slice(0, 2), [1, 3], "already played positions stay consumed");
  assert.deepEqual(expanded.order.slice(2).toSorted((left, right) => left - right), [2, 4, 5, 6]);
  assert.notDeepEqual(expanded.order.slice(2), [2, 4, 5, 6], "new positions join the shuffled remainder");
});

test("defaults a new tab session to Daily and retains an explicit Practice selection", () => {
  assert.equal(getActiveMode(memoryStorage()), "daily");
  assert.equal(getActiveMode(memoryStorage({ "emoji-daily-active-mode": "daily" })), "daily");
  assert.equal(getActiveMode(memoryStorage({ "emoji-daily-active-mode": "practice" })), "practice");
});

test("counts down to the next UTC puzzle launch in hours and minutes", () => {
  const now = new Date("2026-12-31T22:54:30Z");
  const launchAt = getNextPuzzleLaunchAt(now);
  assert.equal(launchAt, Date.parse("2027-01-01T00:00:00Z"));
  assert.equal(formatTimeUntilPuzzleLaunch(now.getTime(), launchAt), "1h 6m");
  assert.equal(formatTimeUntilPuzzleLaunch(launchAt - 42 * 60_000, launchAt), "0h 42m");
  assert.equal(formatTimeUntilPuzzleLaunch(launchAt - 1, launchAt), "0h 1m");
  assert.equal(formatTimeUntilPuzzleLaunch(launchAt, launchAt), "0h 0m");
});

test("keeps answers and credentials out of public payloads and includes the identified Azure interaction loop", async () => {
  const [page, practicePage, loader, gate, client, statsUi, api, storage, admin, feedbackAdmin, editor, emojiSearch, nextRoute, startOverRoute, staticConfig] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/practice/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/GameLoader.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/PlayerIdentityGate.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/DailyPuzzle.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/PlayerStats.tsx", import.meta.url), "utf8"),
    readFile(new URL("../api/src/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../api/src/storage.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/AdminDashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/feedback/FeedbackDashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/puzzle/PuzzleEditor.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/puzzle/EmojiSearch.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/next/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/startover/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../staticwebapp.config.json", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(page, /acceptedAnswers|answer:/);
  assert.doesNotMatch(`${page}\n${practicePage}\n${loader}\n${client}`, /from ["']\.\.\/lib\/puzzles/);
  assert.match(client, /Need a hint\?/);
  assert.match(client, /Reveal answer/);
  assert.match(client, /Share result/);
  assert.match(client, /Copy link/);
  assert.match(client, /Messages/);
  assert.match(client, /Email/);
  assert.match(client, /Next puzzle/);
  assert.match(client, /Next puzzle arrives in/);
  assert.match(client, /hydratedPuzzleId === puzzle\.id/);
  assert.match(client, /PRACTICE_PROGRESS_KEY/);
  assert.match(client, /ACTIVE_MODE_KEY/);
  assert.match(client, /sessionStorage\.setItem/);
  assert.match(client, /challengePlayStorageKey/);
  assert.match(client, /feedbackPlayFields\(puzzle, play\)/);
  assert.match(client, /window\.location\.replace\("\/"\)/);
  assert.match(client, /How was this puzzle\?/);
  assert.match(client, /puzzle\.dateCode/);
  assert.match(client, /Daily/);
  assert.match(client, /Practice/);
  assert.match(client, /Can you beat my result/);
  assert.match(client, /Player menu/);
  assert.match(client, /Switch player \/ clear data/);
  assert.match(client, /href="\/startover\/"/);
  assert.match(client, /aria-haspopup="menu"/);
  assert.match(client, /playerHeaders\(identity\)/);
  assert.match(client, /JSON\.stringify\(\{ playId: play\.playId \}\)/);
  assert.doesNotMatch(client, /JSON\.stringify\(play\)/);
  assert.doesNotMatch(client, /dailyPlayStorageKey/);
  assert.match(statsUi, /StatsView = "daily" \| "rankings" \| "practice"/);
  assert.match(statsUi, /players\/me\/glance/);
  assert.doesNotMatch(statsUi, /progress-arrow/);
  assert.match(client, /puzzle\.context === "daily" \? "rankings" : "practice"/);
  assert.doesNotMatch(statsUi, /stats\.challenges|Practice challenges/);
  assert.match(loader, /PlayerIdentityGate/);
  assert.match(gate, /Choose your player name/);
  assert.match(gate, /Play anonymously/);
  assert.match(gate, /Create my player/);
  assert.match(gate, /anonymous-sessions/);
  assert.match(gate, /anonymous-upgrade/);
  assert.match(gate, /ClueTagProvider/);
  assert.match(gate, /players\/availability/);
  const sharingBlock = client.slice(client.indexOf("function shareUrl"), client.indexOf("function getAnonymousSessionId"));
  assert.doesNotMatch(sharingBlock, /identity|playerId|token/);
  assert.match(client, /puzzle\.pool !== "practice"/);
  assert.doesNotMatch(client, /PRACTICE \$\{puzzle\.sequenceNumber\}/);
  assert.match(api, /anonymousSessionId/);
  assert.match(api, /players\/availability/);
  assert.match(api, /player-verifications\/confirm/);
  assert.match(api, /anonymous-sessions/);
  assert.match(api, /player-sessions\/current/);
  assert.match(api, /plays\/start/);
  assert.match(api, /authenticatedPlayer/);
  assert.match(api, /pool === "practice" && comment !== null/);
  assert.match(api, /payload\.status === undefined \? existing\.status/);
  assert.match(api, /deletePuzzle\(existing, etag\)/);
  assert.match(api, /Previous Daily puzzles are read-only/);
  assert.match(storage, /PuzzleCatalog/);
  assert.match(storage, /PuzzleFeedback/);
  assert.match(storage, /PlayerDirectory/);
  assert.match(storage, /PuzzlePlays/);
  assert.match(storage, /PlayerVerifications/);
  assert.doesNotMatch(storage, /guess(?:Text|Value|Candidate)/i);
  assert.match(storage, /etag/);
  assert.match(admin, /New puzzle/);
  assert.match(feedbackAdmin, /Anonymous/);
  assert.match(statsUi, /You’re playing anonymously/);
  assert.match(statsUi, /Become a player/);
  assert.match(startOverRoute, /player-sessions\/current/);
  assert.match(startOverRoute, /localStorage\.clear\(\)/);
  assert.match(startOverRoute, /sessionStorage\.clear\(\)/);
  assert.match(startOverRoute, /document\.cookie/);
  assert.match(editor, /Saved and live/);
  assert.match(editor, /window\.location\.replace\(puzzleListReturnUrl\(returnTo, data\.number\)\)/);
  assert.match(editor, />Delete</);
  assert.match(editor, /disabled=\{puzzle\.readOnly \|\| busy\}/);
  assert.match(editor, /already run\. Its content and position are locked/);
  assert.doesNotMatch(editor, /Save draft|>Publish<|>Archive<|Restore draft/);
  assert.match(emojiSearch, /Use suggested/);
  assert.match(emojiSearch, /Copy/);
  assert.match(emojiSearch, /Undo/);
  assert.match(emojiSearch, /Drag clues to reorder/);
  assert.match(loader, /context === "challenge"/);
  assert.match(practicePage, /GameLoader mode="practice"/);
  assert.match(nextRoute, /GameLoader mode="next"/);
  assert.doesNotMatch(nextRoute, /redirect/);
  assert.match(staticConfig, /node:22/);
  assert.match(startOverRoute, /localStorage\.clear\(\)/);
  assert.match(startOverRoute, /sessionStorage\.clear\(\)/);
  assert.match(startOverRoute, /window\.location\.replace\("\/"\)/);
});
