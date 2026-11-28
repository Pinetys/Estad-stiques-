import { Game } from '../types';

export interface GameSnapshot {
  id: string;
  gameId: string;
  timestamp: number;
  dateFormatted: string;
  homeTeamName: string;
  awayTeamName: string;
  category: string;
  homeScore: number;
  awayScore: number;
  eventsCount: number;
  status: string;
  gameData: Game;
}

const VAULT_STORAGE_KEY = 'basketstats_game_snapshots_vault_v1';
const MAX_SNAPSHOTS = 40;

let cachedVaultSnapshots: GameSnapshot[] | null = null;
let pendingVaultWriteTimer: ReturnType<typeof setTimeout> | null = null;
let pendingVaultToWrite: GameSnapshot[] | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === VAULT_STORAGE_KEY) {
      cachedVaultSnapshots = null;
    }
  });
}

function cloneGameFast(game: Game): Game {
  try {
    if (typeof structuredClone === 'function') {
      return structuredClone(game);
    }
  } catch {}
  return JSON.parse(JSON.stringify(game));
}

export function flushPendingVaultWrite(): void {
  if (pendingVaultWriteTimer) {
    clearTimeout(pendingVaultWriteTimer);
    pendingVaultWriteTimer = null;
  }
  if (pendingVaultToWrite) {
    const toWrite = pendingVaultToWrite;
    pendingVaultToWrite = null;
    try {
      localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(toWrite));
    } catch (e) {
      console.warn('Failed to flush vault snapshots:', e);
    }
  }
}

export function getVaultSnapshots(): GameSnapshot[] {
  if (cachedVaultSnapshots !== null) {
    return [...cachedVaultSnapshots];
  }
  try {
    const raw = localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) {
      cachedVaultSnapshots = [];
      return [];
    }
    const parsed = JSON.parse(raw);
    cachedVaultSnapshots = Array.isArray(parsed) ? parsed : [];
    return [...cachedVaultSnapshots];
  } catch (e) {
    console.warn('Error reading vault snapshots:', e);
    return [];
  }
}

export function saveSnapshotToVault(game: Game): void {
  if (!game || !game.id) return;
  // Only save if match has at least 1 event or non-zero score or status is live/finished
  if (game.events.length === 0 && game.homeScore === 0 && game.awayScore === 0 && game.status === 'setup') {
    return;
  }

  try {
    const snapshots = getVaultSnapshots();
    const now = Date.now();
    const isFinished = game.status === 'finished';

    // Throttle live snapshots to at most once every 30s per match (unless match just finished)
    if (!isFinished) {
      const recentSnap = snapshots.find(
        s => s.gameId === game.id && Math.abs(now - s.timestamp) < 30000
      );
      if (recentSnap) return;
    }

    const newSnapshot: GameSnapshot = {
      id: `snap-${now}-${Math.random().toString(36).slice(2, 6)}`,
      gameId: game.id,
      timestamp: now,
      dateFormatted: new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' ' + (game.date || ''),
      homeTeamName: game.homeTeamName || 'Local',
      awayTeamName: game.awayTeamName || 'Rival',
      category: game.category || 'Senior',
      homeScore: game.homeScore || 0,
      awayScore: game.awayScore || 0,
      eventsCount: game.events?.length || 0,
      status: game.status || 'live',
      gameData: cloneGameFast(game),
    };

    const updated = [newSnapshot, ...snapshots.filter(s => s.gameId !== game.id || s.eventsCount !== game.events.length)].slice(0, MAX_SNAPSHOTS);
    cachedVaultSnapshots = updated;

    if (!isFinished && typeof window !== 'undefined') {
      pendingVaultToWrite = updated;
      if (!pendingVaultWriteTimer) {
        pendingVaultWriteTimer = setTimeout(() => {
          pendingVaultWriteTimer = null;
          const toWrite = pendingVaultToWrite;
          pendingVaultToWrite = null;
          if (!toWrite) return;
          const win = window as any;
          if (typeof win.requestIdleCallback === 'function') {
            win.requestIdleCallback(() => {
              try {
                localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(toWrite));
              } catch {}
            }, { timeout: 2000 });
          } else {
            try {
              localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(toWrite));
            } catch {}
          }
        }, 1500);
      }
      return;
    }

    if (pendingVaultWriteTimer) {
      clearTimeout(pendingVaultWriteTimer);
      pendingVaultWriteTimer = null;
    }
    pendingVaultToWrite = null;
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.warn('Failed to save snapshot to vault:', e);
  }
}

/**
 * Scans all device storage for any match containing a query keyword (e.g. 'Horta' or 'Brafa')
 */
export function scanDeviceForMatches(query: string = ''): Array<{ source: string; game: Partial<Game> }> {
  const results: Array<{ source: string; game: Partial<Game> }> = [];
  const normalized = query.toLowerCase().trim();

  try {
    // 1. Check active game storage
    const activeRaw =
      localStorage.getItem('basketstats_current_game_v3') ||
      localStorage.getItem('basketstats_active_game_v1') ||
      localStorage.getItem('basketstats_active_game');
    if (activeRaw) {
      const parsed = JSON.parse(activeRaw);
      if (parsed && parsed.id) {
        const text = JSON.stringify(parsed).toLowerCase();
        if (!normalized || text.includes(normalized)) {
          results.push({ source: 'Almacenamiento Local (Partido Activo)', game: parsed });
        }
      }
    }

    // 1b. Check safety backup storage
    const safetyRaw = localStorage.getItem('basketstats_matches_backup_safety');
    if (safetyRaw) {
      try {
        const parsed = JSON.parse(safetyRaw);
        if (Array.isArray(parsed)) {
          parsed.forEach(g => {
            const text = JSON.stringify(g).toLowerCase();
            if (!normalized || text.includes(normalized)) {
              results.push({ source: 'Copia de Seguridad de Emergencia', game: g });
            }
          });
        }
      } catch {}
    }

    // 2. Check games library storage
    const libRaw = localStorage.getItem('basketstats_games_library_v2') || localStorage.getItem('basketstats_games_library');
    if (libRaw) {
      const parsed = JSON.parse(libRaw);
      if (Array.isArray(parsed)) {
        parsed.forEach(g => {
          const text = JSON.stringify(g).toLowerCase();
          if (!normalized || text.includes(normalized)) {
            results.push({ source: 'Almacenamiento Local (Biblioteca)', game: g });
          }
        });
      }
    }

    // 3. Check vault snapshots
    const snapshots = getVaultSnapshots();
    snapshots.forEach(s => {
      const text = `${s.homeTeamName} ${s.awayTeamName} ${s.category} ${s.dateFormatted}`.toLowerCase();
      if (!normalized || text.includes(normalized)) {
        results.push({ source: `Bóveda de Respaldo (${s.dateFormatted})`, game: s.gameData });
      }
    });

    // 4. Exhaustive search across any other keys in localStorage & sessionStorage
    const searchStorage = (storage: Storage, label: string) => {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key) continue;
        if (
          key === 'basketstats_current_game_v3' ||
          key === 'basketstats_matches_backup_safety' ||
          key === 'basketstats_games_library_v2' ||
          key === VAULT_STORAGE_KEY
        ) {
          continue;
        }
        try {
          const val = storage.getItem(key);
          if (!val || val.length < 30) continue;
          if (val.includes('events') || val.includes('homeScore') || val.toLowerCase().includes('argentona')) {
            const parsed = JSON.parse(val);
            if (parsed && typeof parsed === 'object') {
              if (parsed.id && (Array.isArray(parsed.events) || parsed.homeScore !== undefined)) {
                const text = JSON.stringify(parsed).toLowerCase();
                if (!normalized || text.includes(normalized)) {
                  results.push({ source: `${label} (${key})`, game: parsed });
                }
              } else if (Array.isArray(parsed)) {
                parsed.forEach((item, idx) => {
                  if (item && item.id && (Array.isArray(item.events) || item.homeScore !== undefined)) {
                    const text = JSON.stringify(item).toLowerCase();
                    if (!normalized || text.includes(normalized)) {
                      results.push({ source: `${label} (${key} #${idx + 1})`, game: item });
                    }
                  }
                });
              }
            }
          }
        } catch {}
      }
    };

    if (typeof localStorage !== 'undefined') searchStorage(localStorage, 'Memoria Local');
    if (typeof sessionStorage !== 'undefined') searchStorage(sessionStorage, 'Memoria Sesión');
  } catch (e) {
    console.warn('Error scanning storage:', e);
  }

  return results;
}
