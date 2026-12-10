import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { GameFeedback, KeywordsPlayerView, SessionResponse } from "../../shared/types/messages";

async function mockGame(page: Page, gameId: "quiplash" | "keywords") {
  const players = ["Alex", "Sam", "Jo", "Lee"].map((name, index) => ({
    player_id: `p${index + 1}`, name, ready: true, hidden: false, is_mod: false,
  }));
  const session: SessionResponse = {
    session_id: "TEST", host_name: "Host", settings: { gameId },
    player_count: players.length, players, auto_generate_names: false, allow_late_join: true,
    requires_password: false, profanity_filter: false, game_started: true,
    game_id: gameId, minimum_players: 2, maximum_players: 8,
    current_round: 1, total_rounds: 3, current_prompt: "Name a strange pet.",
    answers: {}, groups: [
      { group_index: 0, prompt: "Name a strange pet.", players: players.slice(0, 2), answers: {}, vote_counts: {} },
      { group_index: 1, prompt: "Name a strange hobby.", players: players.slice(2), answers: {}, vote_counts: {} },
    ],
    round_duration_seconds: null, round_deadline: null, game_paused: false,
    paused_remaining: null, phase: "answering", scores: { p1: 0 },
    round_results: [], event_log: [], leaderboard: [], submitted_count: 0,
    eligible_count: players.length, submitted_player_ids: [], draft_groups: [],
  };
  const keywords: KeywordsPlayerView = {
    phase: "voting", game_finished: false, group_index: 0, group_color: "Red", group_label: "Red",
    single_group: true, members: players, ready_player_ids: [], role_seen_player_ids: [],
    is_faker: true, keyword: null, speaking_order: [], current_speaker_id: null,
    has_submitted: false, submitted_count: 0, result: null,
  };
  await page.addInitScript(() => {
    sessionStorage.setItem("mezclar-player:TEST", "p1");
    sessionStorage.setItem("mezclar-host:TEST", "host-test-token");
  });
  let socket: WebSocketRoute;
  await page.routeWebSocket("**/ws/session/**", (connection) => {
    socket = connection;
    if (connection.url().includes("/player/")) {
      connection.send(JSON.stringify({
        type: "connected", player_id: "p1", name: "Alex", game_id: gameId,
        game_started: session.game_started, ready: session.players[0].ready, players: session.players,
      }));
    }
  });
  const submissions: string[] = [];
  const feedback: GameFeedback[] = [];
  await page.route("**/api/session/TEST**", (route) => {
    const request = route.request();
    if (request.url().endsWith("/reports")) {
      return route.fulfill({ json: [] });
    }
    if (request.url().endsWith("/feedback/p1")) {
      if (request.method() === "POST") feedback.push(request.postDataJSON());
      return route.fulfill({ json: { submitted: feedback.length > 0 } });
    }
    if (request.url().endsWith("/feedback")) {
      if (request.headers()["x-host-token"] !== "host-test-token") {
        return route.fulfill({ status: 403, json: { detail: "Only the host can control this game." } });
      }
      return route.fulfill({ json: feedback });
    }
    if (request.url().endsWith("/submit-answer")) {
      const { answer } = request.postDataJSON();
      submissions.push(answer);
      session.submitted_player_ids = ["p1"];
      session.submitted_count = 1;
      session.groups[0].answers.p1 = answer;
    }
    if (request.url().endsWith("/keywords/submit")) {
      submissions.push(request.postDataJSON().text);
      keywords.has_submitted = true;
      keywords.submitted_count = 1;
    }
    if (request.url().endsWith("/return-to-lobby") || request.url().endsWith("/restart")) {
      expect(request.headers()["x-host-token"]).toBe("host-test-token");
      session.game_started = false;
      session.phase = "lobby";
      session.players.forEach((player) => { player.ready = false; });
    }
    if (request.url().endsWith("/keywords/host-state")) {
      return route.fulfill({ json: { finished: session.phase === "finished", groups: [] } });
    }
    return route.fulfill({ json: request.url().includes("/keywords/") ? keywords : session });
  });

  return {
    session, keywords, submissions,
    send: (message: object) => socket.send(JSON.stringify(message)),
  };
}

test("Quiplash updates the group after a kick and a new assignment", async ({ page }) => {
  const game = await mockGame(page, "quiplash");
  const [alex, sam, jo, lee] = game.session.players;
  await page.goto("/player/TEST/game");
  const firstGroup = page.getByRole("region", { name: "Group 1" });
  await expect(firstGroup).toContainText("Alex, Sam");
  await expect(firstGroup).not.toContainText("Jo");

  game.session.players = [alex, jo, lee];
  game.send({ type: "players_updated", players: game.session.players });
  await expect(firstGroup).not.toContainText(sam.name);

  game.session.current_round = 2;
  game.session.groups[0].players = [lee];
  game.session.groups[1].players = [alex, jo];
  game.send({ type: "round_updated" });
  const nextGroup = page.getByRole("region", { name: "Group 2" });
  await expect(nextGroup).toContainText("Alex, Jo");
  await page.reload();
  await expect(nextGroup).toContainText("Alex, Jo");
});

for (const gameId of ["quiplash", "keywords"] as const) {
  test(`${gameId} host can return to the same lobby after finishing`, async ({ page }) => {
    const game = await mockGame(page, gameId);
    game.session.phase = "finished";
    await page.goto(gameId === "keywords" ? "/host/keywords/TEST" : "/host/game/TEST");
    const returnToLobby = page.getByRole("button", { name: "Return to lobby" });
    await expect(returnToLobby).toBeVisible();
    await expect(page.getByRole("button", { name: "Restart game" })).toHaveCount(0);
    await returnToLobby.click();
    await expect(page).toHaveURL("/host/lobby/TEST");
    await page.reload();
    await expect(page.getByRole("button", { name: "Start Game" })).toBeEnabled();
    await expect(page.getByText("0 of 4 players ready")).toBeVisible();
  });

  test(`${gameId} player returns to the lobby on a reset event`, async ({ page }) => {
    const game = await mockGame(page, gameId);
    const gamePath = gameId === "keywords" ? "/player/TEST/keywords" : "/player/TEST/game";
    await page.goto(gamePath);
    await expect(page.getByRole("region", { name: "Group 1" })).toBeVisible();
    game.session.game_started = false;
    game.session.phase = "lobby";
    game.session.players[0].ready = false;
    game.send({ type: "game_restarted", session_id: "TEST" });
    await expect(page).toHaveURL("/player/TEST");
    await page.goto(gamePath);
    await expect(page).toHaveURL("/player/TEST");
  });
}

test("the host can still restart an active Quiplash game", async ({ page }) => {
  await mockGame(page, "quiplash");
  await page.goto("/host/game/TEST");
  const restart = page.getByRole("button", { name: "Restart game" });
  await expect(restart).toBeVisible();
  await expect(page.getByRole("button", { name: "Return to lobby" })).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  const response = page.waitForResponse((response) => response.url().endsWith("/restart") && response.ok());
  await restart.click();
  await response;
  await expect(page).toHaveURL("/host/lobby/TEST");
});

test("a waiting player sees their group once a round admits them", async ({ page }) => {
  const game = await mockGame(page, "quiplash");
  await page.goto("/player/TEST/in-session");
  await expect(page.getByRole("heading", { name: "Waiting for a group assignment" })).toBeVisible();
  await expect(page.getByText("Connection: Connected")).toBeVisible();

  game.session.current_round = 2;
  game.send({ type: "round_joined", current_round: 2 });
  await expect(page.getByRole("region", { name: "Group 1" })).toContainText("Alex, Sam");
});

test("Keywords shows its assigned group and reflects the live roster", async ({ page }) => {
  const game = await mockGame(page, "keywords");
  await page.goto("/player/TEST/keywords");
  const group = page.getByRole("region", { name: "Group 1" });
  await expect(group).toContainText("Alex, Sam, Jo, Lee");
  await expect(page.getByText("Connection: Connected")).toBeVisible();

  game.session.players = game.session.players.filter((player) => player.name !== "Sam");
  game.send({ type: "players_updated", players: game.session.players });
  await expect(group).toContainText("Alex, Jo, Lee");
  await page.reload();
  await expect(group).toContainText("Alex, Jo, Lee");
});

test("Quiplash offers the scramble after submission and closes it for voting", async ({ page }) => {
  const game = await mockGame(page, "quiplash");
  await page.goto("/player/TEST/game");
  const activity = page.getByText("Play word scramble", { exact: true });
  const quip = page.getByRole("textbox", { name: "Your quip" });
  await expect(quip).toBeVisible();
  await expect(activity).toHaveCount(0);

  await quip.fill("A lizard that tells jokes");
  await page.getByRole("button", { name: "Submit quip" }).click();
  await expect(page.getByText("Response received", { exact: true })).toBeVisible();
  await activity.click();
  const guess = page.getByRole("textbox", { name: "Unscramble NETPAL" });
  await guess.fill("comet");
  await guess.press("Enter");
  await expect(page.getByText("Try again.", { exact: true })).toBeVisible();
  await guess.fill("Planet");
  await guess.press("Enter");
  await expect(page.getByText("Correct!", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Next word" }).click();
  await expect(page.getByRole("textbox", { name: "Unscramble DENGAR" })).toBeVisible();
  expect(game.submissions).toEqual(["A lizard that tells jokes"]);
  expect(game.session.submitted_count).toBe(1);
  expect(game.session.scores).toEqual({ p1: 0 });

  await page.reload();
  await expect(quip).toHaveValue("A lizard that tells jokes");
  await activity.click();
  await expect(guess).toBeVisible();
  game.session.phase = "voting";
  game.send({ type: "voting_started", current_round: 1, groups: [{
    group_index: 1, prompt: "Name a strange hobby.",
    answers: [{ player_id: "p3", answer: "Competitive napping" }],
  }] });
  await expect(page.getByRole("button", { name: "A Competitive napping" })).toBeVisible();
  await expect(activity).toHaveCount(0);

  game.session.phase = "answering";
  game.session.current_round = 2;
  game.session.submitted_player_ids = [];
  game.send({ type: "round_updated" });
  await expect(quip).toBeEnabled();
  await expect(activity).toHaveCount(0);
});

test("Keywords offers the scramble while answers are pending and closes it at reveal", async ({ page }) => {
  const game = await mockGame(page, "keywords");
  await page.goto("/player/TEST/keywords");
  const activity = page.getByText("Play word scramble", { exact: true });
  const answer = page.getByRole("textbox", { name: "Your guess at the keyword" });
  await expect(answer).toBeVisible();
  await expect(activity).toHaveCount(0);

  await answer.fill("Pineapple");
  await page.getByRole("button", { name: "Lock in answer" }).click();
  await expect(page.getByText("1/4 answered")).toBeVisible();
  await expect(activity).toBeVisible();
  await page.reload();
  await activity.click();
  await expect(page.getByRole("textbox", { name: "Unscramble NETPAL" })).toBeVisible();
  expect(game.submissions).toEqual(["Pineapple"]);

  game.keywords.phase = "reveal";
  game.keywords.result = {
    winner: "players", faker_id: "p1", faker_name: "Alex", keyword: "Telescope",
    faker_guess: "Pineapple", faker_caught: true, faker_guessed_keyword: false,
    vote_counts: { p1: 3 },
  };
  game.send({ type: "keywords_state", ...game.keywords });
  await expect(page.getByRole("heading", { name: "Players win!" })).toBeVisible();
  await expect(activity).toHaveCount(0);
});

test("a player submits feedback once and the host can reread it after refresh", async ({ page }) => {
  const game = await mockGame(page, "quiplash");
  game.session.phase = "finished";
  await page.goto("/player/TEST/game");
  await page.getByLabel("Rating (1–5)").selectOption("4");
  await page.getByLabel("Comment (optional)").fill("Loved the prompts");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByText("Thanks for your feedback!")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Thanks for your feedback!")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send feedback" })).toHaveCount(0);

  await page.goto("/host/game/TEST");
  await page.getByRole("link", { name: "View feedback" }).click();
  await expect(page).toHaveURL("/host/feedback/TEST");
  await expect(page.getByText("4 out of 5")).toBeVisible();
  await expect(page.getByText("Loved the prompts")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Loved the prompts")).toBeVisible();
});

test("Keywords feedback opens only when every group has finished", async ({ page }) => {
  const game = await mockGame(page, "keywords");
  game.keywords.phase = "reveal";
  await page.goto("/player/TEST/keywords");
  await expect(page.getByText("Connection: Connected")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Game feedback" })).toHaveCount(0);

  game.keywords.game_finished = true;
  game.send({ type: "keywords_state", ...game.keywords });
  await page.getByLabel("Rating (1–5)").selectOption("5");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByText("Thanks for your feedback!")).toBeVisible();
});
