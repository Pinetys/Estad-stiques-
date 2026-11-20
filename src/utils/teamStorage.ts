import { Player, TeamProfile, Game } from '../types';
import { DEFAULT_ROSTER, OPPONENT_TEAMS } from '../data/defaultData';
import { getSavedGamesFromStorage, saveGamesToStorage, isDemoGame } from './libraryUtils';
import { getMatchesForTeam, isGameForTeam, areCategoriesCompatible } from './teamIsolation';
import { BRAFA_SENIOR_TEAM } from '../data/brafaTuroSeniorMatch';
import {
  syncTeamToCloud,
  deleteTeamFromCloud,
  fetchAllTeamsFromCloud,
} from '../lib/firebase';

const TEAMS_STORAGE_KEY = 'basketstats_registered_teams_v2';
const ACTIVE_TEAM_ID_KEY = 'basketstats_active_team_id_v2';
export const TEAM_TOMBSTONES_STORAGE_KEY = 'basketstats_deleted_team_tombstones_v1';
const SENIOR_TEAM_SEEDED_KEY = 'basketstats_senior_brafa_team_seeded_v2';

export function getDeletedTeamTombstones(): string[] {
  try {
    const raw = localStorage.getItem(TEAM_TOMBSTONES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addDeletedTeamTombstone(teamId: string): void {
  try {
    const current = getDeletedTeamTombstones();
    if (!current.includes(teamId)) {
      localStorage.setItem(TEAM_TOMBSTONES_STORAGE_KEY, JSON.stringify([...current, teamId]));
    }
  } catch {}
}

export function removeDeletedTeamTombstone(teamId: string): void {
  try {
    const current = getDeletedTeamTombstones().filter(id => id !== teamId);
    localStorage.setItem(TEAM_TOMBSTONES_STORAGE_KEY, JSON.stringify(current));
  } catch {}
}

export const DEMO_TEAM_IDS = new Set(['demo-sample-team-99']);

export function isDemoTeam(team: Partial<TeamProfile>): boolean {
  if (!team || !team.id) return false;
  const name = (team.name || '').trim().toLowerCase();
  if (
    name.includes('cb rival') ||
    name.includes('cbrival') ||
    name.includes('cb leones') ||
    name.includes('basket titanes')
  ) {
    return true;
  }
  return DEMO_TEAM_IDS.has(team.id);
}

export const DEFAULT_INITIAL_TEAMS: TeamProfile[] = [];

/**
 * Automatically creates and registers missing teams from imported matches
 * so that they seamlessly appear in the Teams Hub and match isolation engine.
 */
export function ensureTeamsForMatches(matches: Game[]): {
  teamsAdded: number;
  updatedMatches: Game[];
  teams: TeamProfile[];
} {
  if (!matches || matches.length === 0) {
    return { teamsAdded: 0, updatedMatches: matches || [], teams: getRegisteredTeams() };
  }

  const currentTeams = getRegisteredTeams();
  const teamsMap = new Map<string, TeamProfile>();
  currentTeams.forEach(t => {
    teamsMap.set(t.id, t);
    if (t.name) teamsMap.set(t.name.toLowerCase().trim(), t);
  });

  let teamsAdded = 0;
  const newTeams: TeamProfile[] = [...currentTeams];

  const updatedMatches = matches.map(match => {
    const updated = { ...match };
    const homeName = (updated.homeTeamName || '').trim();
    if (!homeName) return updated;

    const findMatchingTeamByNameAndCategory = (name: string, category?: string): TeamProfile | undefined => {
      const nameLower = name.toLowerCase().trim();
      const candidates = newTeams.filter(t => t.name?.toLowerCase().trim() === nameLower);
      if (candidates.length === 0) return undefined;
      const catLower = (category || '').toLowerCase().trim();
      return (
        candidates.find(t => catLower && (t.category || '').toLowerCase().trim() === catLower) ||
        candidates.find(t => areCategoriesCompatible(t.category, category))
      );
    };

    let matchingTeam =
      (updated.teamId ? teamsMap.get(updated.teamId) : undefined) ||
      findMatchingTeamByNameAndCategory(homeName, updated.category);

    if (!matchingTeam) {
      // Synthesize team profile from match data
      const teamId = updated.teamId || `team-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const roster: Player[] = (updated.players || []).map((p, idx) => ({
        ...p,
        id: p.id || `p-${teamId}-${p.number || idx}`,
        starter: p.starter ?? idx < 5,
        onCourt: false,
        foulsCount: 0,
        isFouledOut: false,
        minutesPlayedSeconds: 0,
        quarterSeconds: {},
      }));

      const newTeam: TeamProfile = {
        id: teamId,
        name: homeName,
        category: updated.category || 'General',
        season: '2025/2026',
        primaryColor: updated.homeTeamColor || '#f97316',
        logo: updated.homeTeamLogo || '🏀',
        roster,
        createdAt: new Date().toISOString(),
      };

      teamsMap.set(teamId, newTeam);
      teamsMap.set(homeName.toLowerCase(), newTeam);
      newTeams.push(newTeam);
      teamsAdded++;
      matchingTeam = newTeam;

      // Sync the new team to cloud and server
      syncTeamToCloud(newTeam).catch(() => {});
      fetch('/api/sync/team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ team: newTeam }),
      }).catch(() => {});
    }

    if (matchingTeam) {
      updated.teamId = matchingTeam.id;
      if (!updated.category && matchingTeam.category) {
        updated.category = matchingTeam.category;
      }
    }

    return updated;
  });

  if (teamsAdded > 0) {
    saveRegisteredTeams(newTeams);
    if (!getActiveTeamId() && newTeams.length > 0) {
      setActiveTeamId(newTeams[0].id);
    }
  }

  return { teamsAdded, updatedMatches, teams: newTeams };
}

/**
 * Get all registered clubs / teams created by the user
 */
export function getRegisteredTeams(): TeamProfile[] {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('fresh') === '1' || params.get('clean') === '1') {
      return [];
    }
  }

  const ensureSeniorTeamPresent = (list: TeamProfile[]): TeamProfile[] => {
    try {
      const tombstones = new Set(getDeletedTeamTombstones());
      const alreadySeeded = localStorage.getItem(SENIOR_TEAM_SEEDED_KEY) === 'true';
      const hasCanonicalTeam = list.some(t => t.id === BRAFA_SENIOR_TEAM.id);
      const cleaned = hasCanonicalTeam
        ? list.filter(t => t.id !== 'team-brafa-senior-masc')
        : list;
      const hasAnyBrafaSenior = cleaned.some(
        t => t.id === BRAFA_SENIOR_TEAM.id ||
             (t.name?.toLowerCase().trim() === 'brafa' && (t.category || '').toLowerCase().includes('senior'))
      );

      if (!alreadySeeded && !hasAnyBrafaSenior && !tombstones.has(BRAFA_SENIOR_TEAM.id)) {
        const updated = [BRAFA_SENIOR_TEAM, ...cleaned];
        localStorage.setItem(TEAMS_STORAGE_KEY, JSON.stringify(updated));
        localStorage.setItem(SENIOR_TEAM_SEEDED_KEY, 'true');
        return updated;
      }
      if (cleaned.length !== list.length) {
        localStorage.setItem(TEAMS_STORAGE_KEY, JSON.stringify(cleaned));
      }
      if (hasAnyBrafaSenior && !alreadySeeded) {
        localStorage.setItem(SENIOR_TEAM_SEEDED_KEY, 'true');
      }
      return cleaned;
    } catch {}
    return list;
  };

  try {
    const raw = localStorage.getItem(TEAMS_STORAGE_KEY);
    if (!raw) {
      return ensureSeniorTeamPresent([]);
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const tombstones = new Set(getDeletedTeamTombstones());
      // Filter out any mock/sample demo teams or tombstoned deleted teams
      const cleanUserTeams = parsed.filter(t => !isDemoTeam(t) && !tombstones.has(t.id));
      if (cleanUserTeams.length !== parsed.length) {
        // Overwrite storage with clean user teams
        localStorage.setItem(TEAMS_STORAGE_KEY, JSON.stringify(cleanUserTeams));
        // Clean up mock teams from Firestore
        parsed.filter(t => isDemoTeam(t)).forEach(demoTeam => {
          deleteTeamFromCloud(demoTeam.id);
        });
      }
      return ensureSeniorTeamPresent(cleanUserTeams);
    }
  } catch (err) {
    console.error('Error reading teams from storage:', err);
  }
  return ensureSeniorTeamPresent([]);
}

/**
 * Save the list of teams
 */
export function saveRegisteredTeams(teams: TeamProfile[]): void {
  try {
    const cleanUserTeams = teams.filter(t => !isDemoTeam(t));
    localStorage.setItem(TEAMS_STORAGE_KEY, JSON.stringify(cleanUserTeams));
    // Sync user teams to cloud Firestore
    cleanUserTeams.forEach(t => syncTeamToCloud(t));
  } catch (err) {
    console.error('Error saving teams to storage:', err);
  }
}

export function mergeCloudTeams(cloudTeams: TeamProfile[]): TeamProfile[] {
  const tombstones = new Set(getDeletedTeamTombstones());
  const cleanCloudTeams = cloudTeams.filter(t => {
    if (tombstones.has(t.id)) {
      return false;
    }
    if (isDemoTeam(t)) {
      deleteTeamFromCloud(t.id);
      return false;
    }
    return true;
  });

  const localTeams = getRegisteredTeams();
  const mergedMap = new Map<string, TeamProfile>();
  localTeams.forEach(t => {
    if (!tombstones.has(t.id)) mergedMap.set(t.id, t);
  });
  cleanCloudTeams.forEach(t => {
    if (!tombstones.has(t.id)) mergedMap.set(t.id, t);
  });
  const merged = Array.from(mergedMap.values()).filter(t => !isDemoTeam(t) && !tombstones.has(t.id));
  try {
    localStorage.setItem(TEAMS_STORAGE_KEY, JSON.stringify(merged));
  } catch (err) {
    console.warn('Error persisting merged teams:', err);
  }
  return merged;
}

/**
 * Fetch and merge teams from cloud Firestore (filtering out any demo teams)
 */
export async function syncTeamsFromCloud(): Promise<TeamProfile[]> {
  try {
    const cloudTeams = await fetchAllTeamsFromCloud();
    if (cloudTeams.length > 0) {
      return mergeCloudTeams(cloudTeams);
    }
  } catch (err) {
    console.warn('Sync from cloud failed:', err);
  }
  return getRegisteredTeams();
}

/**
 * Get the currently active team ID
 */
export function getActiveTeamId(): string {
  try {
    const active = localStorage.getItem(ACTIVE_TEAM_ID_KEY);
    if (active && !DEMO_TEAM_IDS.has(active)) {
      const teams = getRegisteredTeams();
      if (teams.some(t => t.id === active)) {
        return active;
      }
    }
  } catch {}
  const registered = getRegisteredTeams();
  return registered.length > 0 ? registered[0].id : '';
}

/**
 * Set the currently active team ID
 */
export function setActiveTeamId(teamId: string): void {
  try {
    localStorage.setItem(ACTIVE_TEAM_ID_KEY, teamId);
  } catch {}
}

/**
 * Create or update a team profile
 */
export function upsertTeamProfile(team: TeamProfile): TeamProfile[] {
  const teams = getRegisteredTeams();
  const existingIdx = teams.findIndex(t => t.id === team.id);
  let updated: TeamProfile[];

  if (existingIdx >= 0) {
    updated = [...teams];
    updated[existingIdx] = team;
  } else {
    updated = [team, ...teams];
  }

  saveRegisteredTeams(updated);
  syncTeamToCloud(team);

  // Retroactively synchronize category to matches in library for this team
  if (team.category && team.category.trim()) {
    try {
      const allMatches = getSavedGamesFromStorage();
      let changed = false;
      const updatedMatches = allMatches.map(m => {
        // Only update if it belongs to THIS team by teamId, or if no teamId and matches both name and existing category
        if (m.teamId === team.id) {
          if (!m.category || m.category !== team.category) {
            changed = true;
            return { ...m, category: team.category };
          }
        } else if (!m.teamId && m.homeTeamName?.toLowerCase().trim() === team.name.toLowerCase().trim()) {
          if (!m.category || m.category.toLowerCase().trim() === team.category.toLowerCase().trim()) {
            changed = true;
            return { ...m, category: team.category, teamId: team.id };
          }
        }
        return m;
      });
      if (changed) {
        saveGamesToStorage(updatedMatches);
      }
    } catch (e) {
      console.warn('Error syncing matches category for team:', e);
    }
  }

  return updated;
}

/**
 * Delete a team profile everywhere (locally, cloud Firestore and server DB)
 */
export function deleteTeamProfile(teamId: string): TeamProfile[] {
  // 1. Add to local tombstones so it never resurrects
  addDeletedTeamTombstone(teamId);

  // 2. Filter out locally and persist
  const teams = getRegisteredTeams().filter(t => t.id !== teamId);
  try {
    localStorage.setItem(TEAMS_STORAGE_KEY, JSON.stringify(teams));
  } catch (err) {
    console.error('Error saving teams after deletion:', err);
  }

  // 3. Delete from cloud Firestore
  deleteTeamFromCloud(teamId).catch(() => {});

  // 4. Delete from server DB
  try {
    fetch(`/api/sync/team/${encodeURIComponent(teamId)}`, {
      method: 'DELETE',
    }).catch(() => {});
    fetch('/api/sync/team/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId }),
    }).catch(() => {});
  } catch {}

  // 5. If deleted team was active, switch to another
  if (getActiveTeamId() === teamId) {
    if (teams.length > 0) {
      setActiveTeamId(teams[0].id);
    } else {
      localStorage.removeItem(ACTIVE_TEAM_ID_KEY);
    }
  }
  return teams;
}

/**
 * Filter all saved matches for a specific team reliably and in sync with the general library.
 */
export function getTeamMatches(
  teamIdOrName: string,
  customMatches?: Game[],
  currentGame?: Game
): Game[] {
  const baseMatches = customMatches || getSavedGamesFromStorage();
  const teams = getRegisteredTeams();
  const team = teams.find(
    t => t.id === teamIdOrName || t.name.toLowerCase().trim() === teamIdOrName.toLowerCase().trim()
  );
  if (!team) return [];

  const allMatches = [...baseMatches];
  if (currentGame && currentGame.id && !isDemoGame(currentGame)) {
    const initialSecs = (currentGame.settings?.quarterDurationMinutes || 10) * 60;
    const curMins = (currentGame.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
    const hasContent =
      currentGame.status === 'finished' ||
      (currentGame.events?.length || 0) > 0 ||
      (currentGame.homeScore || 0) > 0 ||
      (currentGame.awayScore || 0) > 0 ||
      (currentGame.currentQuarter || 1) > 1 ||
      curMins > 0 ||
      currentGame.currentSecondsRemaining < initialSecs;
    if (hasContent) {
      const idx = allMatches.findIndex(m => m.id === currentGame.id);
      if (idx >= 0) {
        const existing = allMatches[idx];
        const curEvents = currentGame.events?.length || 0;
        const exEvents = existing.events?.length || 0;
        const curUpdated = currentGame.updatedAt ? new Date(currentGame.updatedAt).getTime() : 0;
        const exUpdated = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
        const exMins = (existing.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
        if (
          (currentGame.status === 'finished' && existing.status !== 'finished') ||
          curUpdated > exUpdated ||
          (curEvents > exEvents && (!exUpdated || curUpdated >= exUpdated)) ||
          (curEvents === exEvents && (curMins > exMins || currentGame.currentSecondsRemaining < existing.currentSecondsRemaining))
        ) {
          allMatches[idx] = currentGame;
        }
      } else {
        allMatches.unshift(currentGame);
      }
    }
  }

  return allMatches
    .filter(g => {
      if (isDemoGame(g)) return false;
      return isGameForTeam(g, team, teams);
    })
    .sort((a, b) => {
      const timeA = a.events?.[0]?.timestamp || (a.date ? new Date(a.date).getTime() : 0);
      const timeB = b.events?.[0]?.timestamp || (b.date ? new Date(b.date).getTime() : 0);
      return timeB - timeA;
    });
}

export interface RecordedOpponent {
  name: string;
  logo?: string;
  count: number;
  lastPlayed?: string;
}

const SAVED_OPPONENTS_KEY = 'basketstats_saved_opponents_v1';

/**
 * Get all recorded opponent teams from past matches, custom additions, and defaults
 */
export function getRecordedOpponents(): RecordedOpponent[] {
  const map = new Map<string, RecordedOpponent>();

  // 1. Defaults
  OPPONENT_TEAMS.forEach(name => {
    const key = name.trim().toLowerCase();
    map.set(key, { name: name.trim(), logo: '🛡️', count: 0 });
  });

  // 2. Custom saved opponents in localStorage
  try {
    const raw = localStorage.getItem(SAVED_OPPONENTS_KEY);
    if (raw) {
      const parsed: RecordedOpponent[] = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach(opp => {
          if (opp.name && opp.name.trim()) {
            const key = opp.name.trim().toLowerCase();
            const existing = map.get(key);
            map.set(key, {
              name: opp.name.trim(),
              logo: opp.logo || existing?.logo || '🛡️',
              count: (existing?.count || 0) + (opp.count || 0),
              lastPlayed: opp.lastPlayed || existing?.lastPlayed,
            });
          }
        });
      }
    }
  } catch (err) {
    console.warn('Error reading saved opponents:', err);
  }

  // 3. Scan saved match library
  try {
    const games = getSavedGamesFromStorage();
    const registeredTeams = getRegisteredTeams();
    const registeredNames = new Set(registeredTeams.map(t => t.name.trim().toLowerCase()));

    games.forEach(g => {
      // Away team is typically the opponent
      const awayName = g.awayTeamName?.trim();
      if (awayName) {
        const key = awayName.toLowerCase();
        const existing = map.get(key);
        map.set(key, {
          name: awayName,
          logo: g.awayTeamLogo || existing?.logo || '🛡️',
          count: (existing?.count || 0) + 1,
          lastPlayed: g.date || existing?.lastPlayed,
        });
      }

      // If home team wasn't one of our registered clubs, it might be an opponent (e.g. played as away)
      const homeName = g.homeTeamName?.trim();
      if (homeName && !registeredNames.has(homeName.toLowerCase())) {
        const key = homeName.toLowerCase();
        const existing = map.get(key);
        map.set(key, {
          name: homeName,
          logo: g.homeTeamLogo || existing?.logo || '🛡️',
          count: (existing?.count || 0) + 1,
          lastPlayed: g.date || existing?.lastPlayed,
        });
      }
    });
  } catch (err) {
    console.warn('Error reading games for opponents:', err);
  }

  // Convert to array and sort: most played first, then alphabetically
  return Array.from(map.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
  });
}

/**
 * Save a custom opponent so it stays in recorded opponents list
 */
export function saveRecordedOpponent(name: string, logo?: string): RecordedOpponent[] {
  if (!name.trim()) return getRecordedOpponents();
  try {
    const raw = localStorage.getItem(SAVED_OPPONENTS_KEY);
    let list: RecordedOpponent[] = raw ? JSON.parse(raw) : [];
    const trimmed = name.trim();
    const existingIndex = list.findIndex(o => o.name.toLowerCase() === trimmed.toLowerCase());
    if (existingIndex >= 0) {
      list[existingIndex] = {
        ...list[existingIndex],
        name: trimmed,
        logo: logo || list[existingIndex].logo,
      };
    } else {
      list.push({
        name: trimmed,
        logo: logo || '🛡️',
        count: 1,
        lastPlayed: new Date().toLocaleDateString('es-ES'),
      });
    }
    localStorage.setItem(SAVED_OPPONENTS_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn('Error saving opponent:', err);
  }
  return getRecordedOpponents();
}

/**
 * Suggest a balanced basketball starting five based on positions (PG, SG, SF, PF, C)
 * or historical starter status / roster order
 */
export function getSuggestedStarterIds(roster: Player[]): string[] {
  if (!roster || roster.length === 0) return [];
  if (roster.length <= 5) return roster.map(p => p.id);

  const selectedIds: string[] = [];
  const targetPositions: Array<Player['position']> = ['B', 'E', 'A', 'AP', 'P'];

  // 1. Try to pick 1 player for each position
  for (const pos of targetPositions) {
    const candidate = roster.find(p => p.position === pos && !selectedIds.includes(p.id));
    if (candidate) {
      selectedIds.push(candidate.id);
    }
  }

  // 2. If fewer than 5, pick players marked as starter
  if (selectedIds.length < 5) {
    for (const p of roster) {
      if (selectedIds.length >= 5) break;
      if (p.starter && !selectedIds.includes(p.id)) {
        selectedIds.push(p.id);
      }
    }
  }

  // 3. If still fewer than 5, pick remaining available players in roster order
  if (selectedIds.length < 5) {
    for (const p of roster) {
      if (selectedIds.length >= 5) break;
      if (!selectedIds.includes(p.id)) {
        selectedIds.push(p.id);
      }
    }
  }

  return selectedIds;
}

export function applySuggestedStarters(roster: Player[]): Player[] {
  const starterIds = new Set(getSuggestedStarterIds(roster));
  return roster.map(p => {
    const isStarter = starterIds.has(p.id);
    return {
      ...p,
      starter: isStarter,
      onCourt: isStarter,
    };
  });
}

