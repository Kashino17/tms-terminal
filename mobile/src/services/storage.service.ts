import { durableStorage } from './durableStorage';
import * as SecureStore from 'expo-secure-store';
import { ServerProfile } from '../types/server.types';
import { step } from './stepTimeout';
import { iosNative } from './iosNative';

// iPhone: own keychain path on its own native queue (see TMSIosModule.Keychain).
const iosKeychain = iosNative && typeof iosNative.keychainSet === 'function' ? iosNative : null;

const SERVERS_KEY = 'tms_servers';
const TOKEN_PREFIX = 'tms_token_';

export const storageService = {
  async getServers(): Promise<ServerProfile[]> {
    // Read the profile index. Profiles live in AsyncStorage; tokens live in the
    // OS keychain (SecureStore). These MUST be treated independently: a keychain
    // read can transiently fail (locked/not-ready keystore right after boot or an
    // app update), and if that failure discards the whole list the user's servers
    // "vanish" — and any following addServer() would then persist the shortened
    // list, turning a transient glitch into permanent data loss.
    let servers: ServerProfile[] = [];
    try {
      // durableStorage: if AsyncStorage got wiped, the list comes back from the file copy.
      const data = await durableStorage.getItem(SERVERS_KEY);
      servers = data ? JSON.parse(data) : [];
    } catch {
      // The index itself is unreadable/corrupt — nothing we can safely return.
      return [];
    }
    // Hydrate tokens per-server, isolating failures: a token that can't be read
    // leaves its profile intact (token stays undefined) instead of dropping the
    // whole list. The profile still shows and can reconnect once the token reads.
    for (const server of servers) {
      try {
        const token = await getToken(server.id);
        if (token) {
          server.token = token;
        }
      } catch {
        // Keep the profile without its token.
      }
    }
    return servers;
  },

  async saveServers(servers: ServerProfile[]): Promise<void> {
    // Strip tokens before writing to AsyncStorage
    const stripped = servers.map(({ token: _, ...rest }) => rest);
    await durableStorage.setItem(SERVERS_KEY, JSON.stringify(stripped));
  },

  async addServer(server: ServerProfile): Promise<void> {
    // Save token to SecureStore if present
    if (server.token) {
      await step('Schlüssel im Schlüsselbund sichern', saveToken(server.id, server.token));
    }
    const servers = await step('Serverliste lesen', this.getServers());
    servers.push(server);
    await step('Serverliste speichern', this.saveServers(servers));
  },

  async updateServer(id: string, updates: Partial<ServerProfile>): Promise<void> {
    // If updating the token, save it to SecureStore
    if (updates.token) {
      await saveToken(id, updates.token);
    }
    const servers = await this.getServers();
    const index = servers.findIndex((s) => s.id === id);
    if (index >= 0) {
      servers[index] = { ...servers[index], ...updates };
      await this.saveServers(servers);
    }
  },

  async deleteServer(id: string): Promise<void> {
    const servers = await this.getServers();
    await this.saveServers(servers.filter((s) => s.id !== id));
    // Also remove token from SecureStore
    await deleteToken(id);
  },
};

// ── Secure token storage ────────────────────────────────────────────────────
// Tokens are stored in the OS keychain/keystore via expo-secure-store,
// NOT in AsyncStorage. Server profiles in AsyncStorage have their token field
// stripped; callers should use these functions to read/write tokens separately.

/** Store a server token securely in the OS keychain/keystore. */
export async function saveToken(serverId: string, token: string): Promise<void> {
  if (iosKeychain) {
    const status = await iosKeychain.keychainSet(`${TOKEN_PREFIX}${serverId}`, token);
    if (status !== 0) throw new Error(`Schlüsselbund-Fehler ${status}`);
    return;
  }
  await SecureStore.setItemAsync(`${TOKEN_PREFIX}${serverId}`, token);
}

/** Retrieve a server token from secure storage. Returns null if not found. */
export async function getToken(serverId: string): Promise<string | null> {
  if (iosKeychain) return iosKeychain.keychainGet(`${TOKEN_PREFIX}${serverId}`);
  return SecureStore.getItemAsync(`${TOKEN_PREFIX}${serverId}`);
}

/** Delete a server token from secure storage. */
export async function deleteToken(serverId: string): Promise<void> {
  if (iosKeychain) {
    await iosKeychain.keychainDelete(`${TOKEN_PREFIX}${serverId}`);
    return;
  }
  await SecureStore.deleteItemAsync(`${TOKEN_PREFIX}${serverId}`);
}
