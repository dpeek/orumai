export const seededRunnerStage = "runner_seeded";
export const devFixtureEmail = "owner@orumai.test";
export const devFixturePassword = "orumai-local-dev-fixture-owner-password-v01";

// The member starts without a grant so tests can exercise the invitation flow.
export const devFixtureAccounts = [
  { name: "owner", email: devFixtureEmail, password: devFixturePassword },
  {
    name: "member",
    email: "member@orumai.test",
    password: "orumai-member-dev-fixture-user-password-v01",
  },
  {
    name: "outsider",
    email: "outsider@orumai.test",
    password: "orumai-outsider-fixture-user-password-v0001",
  },
] as const;

export function devFixtureLogin(
  name = "owner",
  legacy?: { email: string; password: string },
) {
  const login =
    legacy ?? devFixtureAccounts.find((account) => account.name === name);
  if (!login) throw new Error("Unknown seeded fixture account.");
  return {
    waitFor: 'input[type="password"]',
    commands: [
      ["fill", 'input[type="email"]', login.email],
      ["fill", 'input[type="password"]', login.password],
      ["click", 'button[type="submit"]'],
    ],
  };
}
