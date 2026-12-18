import {
  createCredentialStorageContext,
  createOAuthFlow,
} from "@cloudflare/workers-auth";
import { CF_CLI, readUserPreferences } from "@cloudflare/workers-auth/cf";
import { chmod, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Alchemy receives a single token for the whole 30-minute release window.
const releaseWindow = 30 * 60_000;

async function profileToken(profile: string, deploy: boolean) {
  const logger = { debug() {}, info() {}, log() {}, warn() {}, error() {} };
  const isNonInteractiveOrCI = () => true;
  const store = createCredentialStorageContext({
    logger,
    isNonInteractiveOrCI,
    serviceName: CF_CLI.keyringServiceName,
    getConfigPath: CF_CLI.getConfigPath,
    isKeyringEnabled: () => readUserPreferences().keyring_enabled === true,
    loginCommand: CF_CLI.commands.login,
    format: CF_CLI.fileFormat,
  }).storageFactory(profile);
  const lastsThroughRelease = (expiry?: string) =>
    Date.parse(expiry ?? "") > Date.now() + releaseWindow;
  const auth = createOAuthFlow({
    logger,
    isNonInteractiveOrCI,
    clientId: CF_CLI.clientId,
    consent: CF_CLI.consent,
    cliDisplayName: CF_CLI.displayName,
    deviceLoginCommand: CF_CLI.commands.deviceLogin,
    redirectUri: CF_CLI.redirectUri,
    hasEnvCredentials: () => false,
    allowGlobalAuthKey: false,
    temporary: undefined,
    openInBrowser: async () => {
      throw new Error("Authenticate with the cf CLI first.");
    },
    // The SDK refreshes only expired tokens. Advance expiry for this read
    // alone so the SDK still manages storage and refresh token rotation.
    storageFactory: () => ({
      ...store,
      read() {
        const saved = store.read();
        if (
          deploy &&
          saved?.oauth_token &&
          !lastsThroughRelease(saved.expiration_time)
        )
          return { ...saved, expiration_time: new Date(0).toISOString() };
        return saved;
      },
    }),
  });
  const token = await auth.getOAuthTokenFromLocalState();
  if (token && deploy) {
    const saved = store.read();
    if (
      saved?.oauth_token !== token ||
      !lastsThroughRelease(saved.expiration_time)
    )
      return undefined;
  }
  return token;
}

export async function cloudflareEnvironment({ deploy = false } = {}) {
  const env = { ...process.env };
  const stateDirectory = (env.ALCHEMY_HOME ??= fileURLToPath(
    new URL("../.alchemy", import.meta.url),
  ));
  if (!env.CLOUDFLARE_ACCOUNT_ID) {
    throw new Error(
      "Set CLOUDFLARE_ACCOUNT_ID to the account Orumai should deploy to.",
    );
  }

  if (env.CLOUDFLARE_AUTH_PROFILE || !env.CLOUDFLARE_API_TOKEN) {
    const profile = env.CLOUDFLARE_AUTH_PROFILE ?? "dpeek";
    const token = await profileToken(profile, deploy);
    if (!token)
      throw new Error(
        `No valid cf login for profile ${profile}. Run cf auth create ${profile}.`,
      );
    env.CLOUDFLARE_API_TOKEN = token;
  }

  // Alchemy caches remote-state credentials here; keep the directory private.
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  await chmod(stateDirectory, 0o700);

  return env;
}
