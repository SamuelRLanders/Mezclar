import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { KeywordsPlayerView, SessionResponse } from "../../shared/types/messages";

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
    eligible_count: players.length, submitted_player_ids: [],
  };
  const keywords: KeywordsPlayerView = {
    phase: "voting", group_index: 0, group_color: "Red", group_label: "Red",
    single_group: true, members: players, ready_player_ids: [], role_seen_player_ids: [],
    is_faker: true, keyword: null, speaking_order: [], current_speaker_id: null,
    has_submitted: false, submitted_count: 0, result: null,
  };
  await page.addInitScript(() => sessionStorage.setItem("mezclar-player:TEST", "p1"));
  let socket: WebSocketRoute;
  await page.routeWebSocket("**/ws/session/**", (connection) => {
    socket = connection;
    connection.send(JSON.stringify({
      type: "connected", player_id: "p1", name: "Alex", game_id: gameId, players: session.players,
    }));
  });
  await page.route("**/api/session/TEST**", (route) =>
    route.fulfill({ json: gameId === "keywords" ? keywords : session }),
  );

  return {
    session, keywords,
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
