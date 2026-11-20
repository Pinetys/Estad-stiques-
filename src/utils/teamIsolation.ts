import { Game, TeamProfile, Player } from '../types';
import { isDemoGame } from './libraryUtils';

export type AgeCategoryFamily =
  | 'infantil'
  | 'junior'
  | 'cadete'
  | 'mini'
  | 'premini'
  | 'sub21'
  | 'senior'
  | 'escuela'
  | 'unknown';

/**
 * Normalizes text and classifies basketball age categories into canonical families.
 * Crucial: Prevents cross-contamination between Junior, Infantil, Cadete, Mini, etc.
 */
export function classifyAgeCategory(catOrText?: string): AgeCategoryFamily {
  if (!catOrText) return 'unknown';
  const text = catOrText
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  // Strict priority order: specific youth categories first
  if (/\b(infantil|infant|sub[- ]?14|u[- ]?14|sub[- ]?13|u[- ]?13|pre[- ]?infantil)\b/.test(text)) {
    return 'infantil';
  }
  if (/\b(junior|júnior|sub[- ]?18|u[- ]?18|sub[- ]?17|u[- ]?17|pre[- ]?junior|\bjr\b)\b/.test(text)) {
    return 'junior';
  }
  if (/\b(cadete|cadet|sub[- ]?16|u[- ]?16|sub[- ]?15|u[- ]?15|pre[- ]?cadete)\b/.test(text)) {
    return 'cadete';
  }
  if (/\b(mini|alevin|alevi|minibasket|sub[- ]?12|u[- ]?12|sub[- ]?11|u[- ]?11)\b/.test(text)) {
    return 'mini';
  }
  if (/\b(pre[- ]?mini|premini|benjamin|benjami|sub[- ]?10|u[- ]?10|sub[- ]?9|u[- ]?9)\b/.test(text)) {
    return 'premini';
  }
  if (/\b(sub[- ]?21|u[- ]?21|sub[- ]?20|u[- ]?20)\b/.test(text)) {
    return 'sub21';
  }
  if (/\b(senior|sènior|veteran|veteranos|primera|segunda|tercera|copa|eBA|liga)\b/.test(text)) {
    return 'senior';
  }
  if (/\b(escuela|baby|babi)\b/.test(text)) {
    return 'escuela';
  }

  return 'unknown';
}

/**
 * Checks if two categories belong to the same canonical age category family.
 */
export function areCategoriesCompatible(catA?: string, catB?: string): boolean {
  const familyA = classifyAgeCategory(catA);
  const familyB = classifyAgeCategory(catB);
  if (familyA !== 'unknown' && familyB !== 'unknown') {
    return familyA === familyB;
  }
  return true;
}

/**
 * Normalizes club/team names by removing accents, punctuation, and common prefixes (CB, Club, etc.)
 * so slight naming differences like "Brafa" vs "CB Brafa" still match within compatible categories.
 */
export function normalizeClubName(name?: string): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.\-_/()]+/g, ' ')
    .replace(/\b(c\s*b|club|basquet|basket|cd|ud|ae|ce|seccio|esportiva)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function areClubNamesCompatible(homeName?: string, teamName?: string): boolean {
  const aRaw = (homeName || '').toLowerCase().trim();
  const bRaw = (teamName || '').toLowerCase().trim();
  if (!aRaw || !bRaw) return false;
  if (aRaw === bRaw) return true;

  const aNorm = normalizeClubName(homeName);
  const bNorm = normalizeClubName(teamName);
  if (!aNorm || !bNorm) return false;
  if (aNorm === bNorm) return true;

  // Allow prefix/containment when specific enough (e.g. "brafa" vs "brafa senior")
  if (aNorm.length >= 4 && bNorm.length >= 4) {
    if (aNorm.includes(bNorm) || bNorm.includes(aNorm)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the best owning TeamProfile for a match when teamId is missing or orphan.
 */
export function resolveOwningTeamForGame(
  game: Game,
  teams: TeamProfile[],
  activeTeamId?: string
): TeamProfile | null {
  if (!game || !teams || teams.length === 0) return null;

  // 1. Authoritative match if teamId exists in registered teams
  if (game.teamId) {
    const exactTeam = teams.find(t => t.id === game.teamId);
    if (exactTeam) {
      return exactTeam;
    }
  }

  const gameHome = (game.homeTeamName || '').toLowerCase().trim();
  const isGenericHome =
    !gameHome ||
    gameHome === 'local' ||
    gameHome === 'equipo local' ||
    gameHome === 'mi equipo';
  const gameFamily = classifyAgeCategory(`${game.category || ''} ${game.title || ''} ${game.homeTeamName || ''}`);
  const gameCatLower = (game.category || '').toLowerCase().trim();

  let bestTeam: TeamProfile | null = null;
  let bestScore = 0;

  teams.forEach(team => {
    const tName = (team.name || '').toLowerCase().trim();
    const tCatLower = (team.category || '').toLowerCase().trim();
    const teamFamily = classifyAgeCategory(`${team.category || ''} ${team.name || ''}`);

    // Hard category barrier unless categories are unknown
    if (gameFamily !== 'unknown' && teamFamily !== 'unknown' && gameFamily !== teamFamily) {
      return;
    }
    if (tCatLower && gameCatLower && !areCategoriesCompatible(tCatLower, gameCatLower)) {
      return;
    }

    let score = 0;

    // Exact or normalized club name match
    if (gameHome && tName && gameHome === tName) {
      score += 10;
    } else if (areClubNamesCompatible(game.homeTeamName, team.name)) {
      score += 7;
    }

    // Category match bonuses
    if (gameCatLower && tCatLower && gameCatLower === tCatLower) {
      score += 6;
    } else if (gameFamily !== 'unknown' && teamFamily === gameFamily) {
      score += 4;
    }

    // Roster matching bonus
    const rosterIds = new Set((team.roster || []).map(p => p.id));
    const rosterKeys = new Set(
      (team.roster || []).map(p => `${p.number}_${(p.name || '').toLowerCase().trim()}`)
    );
    let rosterMatchCount = 0;
    (game.players || []).forEach(p => {
      const key = `${p.number}_${(p.name || '').toLowerCase().trim()}`;
      if ((p.id && rosterIds.has(p.id)) || rosterKeys.has(key)) {
        rosterMatchCount++;
      }
    });
    score += rosterMatchCount * 3;

    // Active team tiebreaker when generic home name or compatible category
    if (activeTeamId && team.id === activeTeamId) {
      if (isGenericHome || score > 0 || teams.length === 1) {
        score += 3;
      }
    }

    // Single team fallback if category is compatible
    if (teams.length === 1 && score === 0) {
      score += 2;
    }

    if (score > bestScore) {
      bestScore = score;
      bestTeam = team;
    }
  });

  if (bestTeam && bestScore >= 6) {
    return bestTeam;
  }

  // Fallback: if single compatible team or active team matches compatible category with generic name
  if (bestTeam && teams.length === 1 && bestScore >= 2) {
    return bestTeam;
  }
  if (isGenericHome && activeTeamId) {
    const active = teams.find(t => t.id === activeTeamId);
    if (active) {
      const activeFamily = classifyAgeCategory(`${active.category || ''} ${active.name || ''}`);
      if (gameFamily === 'unknown' || activeFamily === 'unknown' || gameFamily === activeFamily) {
        return active;
      }
    }
  }

  return null;
}

/**
 * Strict check to determine if a match belongs to a specific team.
 * Protects against cross-contamination caused by team switching, shared club names,
 * missing teamIds, or dorsal collisions between Junior and Infantil.
 */
export function isGameForTeam(
  game: Game,
  team: TeamProfile,
  allRegisteredTeams: TeamProfile[] = []
): boolean {
  if (!game || !team) return false;

  const tId = team.id;
  const teamFamily = classifyAgeCategory(`${team.category || ''} ${team.name || ''}`);

  // Extract game family from game fields (category and title only, NEVER awayTeamName / rival)
  let gameFamily = classifyAgeCategory(`${game.category || ''} ${game.title || ''}`);
  if (gameFamily === 'unknown' && game.teamId && allRegisteredTeams.length > 0) {
    const owningTeam = allRegisteredTeams.find(t => t.id === game.teamId);
    if (owningTeam) {
      gameFamily = classifyAgeCategory(`${owningTeam.category || ''} ${owningTeam.name || ''}`);
    }
  }

  // 1. Explicit teamId assignment is AUTHORITATIVE:
  // If the game is assigned to this team's ID, it belongs to this team.
  if (game.teamId && game.teamId === tId) {
    return true;
  }

  // If the game has a DIFFERENT *existing* registered teamId, it belongs to that other team
  // (Notice: if taggedTeam doesn't exist in allRegisteredTeams, game.teamId is an orphan ID -> fall through to name/roster matching!)
  if (game.teamId && game.teamId !== tId) {
    const taggedTeam = allRegisteredTeams.find(ot => ot.id === game.teamId);
    if (taggedTeam) {
      if (
        (teamFamily === 'unknown' || gameFamily === 'unknown' || teamFamily === gameFamily) &&
        team.roster &&
        team.roster.length >= 2
      ) {
        const teamRosterIds = new Set((team.roster || []).map(p => p.id));
        const teamRosterKeys = new Set(
          (team.roster || []).map(p => `${p.number}_${(p.name || '').toLowerCase().trim()}`)
        );
        const matchesCount = (game.players || []).filter(
          p => (p.id && teamRosterIds.has(p.id)) || teamRosterKeys.has(`${p.number}_${(p.name || '').toLowerCase().trim()}`)
        ).length;
        if (matchesCount >= 2) {
          const taggedKeys = new Set(
            (taggedTeam.roster || []).map(p => `${p.number}_${(p.name || '').toLowerCase().trim()}`)
          );
          const taggedIds = new Set((taggedTeam.roster || []).map(p => p.id));
          const matchesTagged = (game.players || []).filter(
            p => (p.id && taggedIds.has(p.id)) || taggedKeys.has(`${p.number}_${(p.name || '').toLowerCase().trim()}`)
          ).length;
          if (matchesTagged === 0) {
            return true;
          }
        }
      }
      return false;
    }
  }

  // 2. HARD CATEGORY BARRIER for unassigned/orphan games:
  // If the game is clearly Infantil and the team is Junior (or vice-versa),
  // they cannot be the same team unless explicitly assigned by teamId.
  if (teamFamily !== 'unknown' && gameFamily !== 'unknown' && teamFamily !== gameFamily) {
    return false;
  }

  const tCat = (team.category || '').toLowerCase().trim();
  const gameCat = (game.category || '').toLowerCase().trim();
  if (tCat && gameCat && tCat !== gameCat && !areCategoriesCompatible(tCat, gameCat)) {
    return false;
  }

  // 3. Roster matching helper
  const teamRosterIds = new Set((team.roster || []).map(p => p.id));
  const teamRosterKeys = new Set(
    (team.roster || []).map(p => `${p.number}_${(p.name || '').toLowerCase().trim()}`)
  );

  const gamePlayers = game.players || [];
  let matchingPlayersCount = 0;

  gamePlayers.forEach(p => {
    const key = `${p.number}_${(p.name || '').toLowerCase().trim()}`;
    if ((p.id && teamRosterIds.has(p.id)) || teamRosterKeys.has(key)) {
      matchingPlayersCount++;
    }
  });

  // 4. Club name compatibility check (allows "Brafa" <-> "CB Brafa" etc.)
  const nameCompatible = areClubNamesCompatible(game.homeTeamName, team.name);
  if (!nameCompatible) {
    // Allow if strong roster match (>= 2 players) AND same category family
    return matchingPlayersCount >= 2;
  }

  // If another registered team clearly owns this game better via resolveOwningTeamForGame, defer to that team
  if (allRegisteredTeams.length > 1) {
    const resolvedOwner = resolveOwningTeamForGame(game, allRegisteredTeams);
    if (resolvedOwner && resolvedOwner.id !== tId) {
      return false;
    }
  }

  // If name matches and categories are compatible, verify at least 1 player matches ONLY when
  // another sibling team exists with the same club & category family that DOES match players
  if (team.roster && team.roster.length > 0 && gamePlayers.length > 0 && matchingPlayersCount === 0) {
    const siblingMatchesPlayers = allRegisteredTeams.some(other => {
      if (other.id === tId) return false;
      if (!areClubNamesCompatible(game.homeTeamName, other.name)) return false;
      if (!areCategoriesCompatible(other.category, game.category)) return false;
      const otherIds = new Set((other.roster || []).map(p => p.id));
      const otherKeys = new Set((other.roster || []).map(p => `${p.number}_${(p.name || '').toLowerCase().trim()}`));
      return gamePlayers.some(p => (p.id && otherIds.has(p.id)) || otherKeys.has(`${p.number}_${(p.name || '').toLowerCase().trim()}`));
    });
    if (siblingMatchesPlayers) return false;
  }

  return true;
}

/**
 * Filter all matches strictly belonging to a team
 */
export function getMatchesForTeam(
  team: TeamProfile,
  games: Game[],
  currentGame?: Game,
  allTeams: TeamProfile[] = []
): Game[] {
  if (!team) return [];

  const seenIds = new Set<string>();
  const matches: Game[] = [];

  // Consider current game ONLY IF it belongs to this team and has actual stats recorded or is finished
  const candidates: Game[] = [...games];
  if (currentGame && isGameForTeam(currentGame, team, allTeams)) {
    const isBlankUnplayed =
      currentGame.status !== 'finished' &&
      currentGame.events.length === 0 &&
      currentGame.homeScore === 0 &&
      currentGame.awayScore === 0;
    if (!isBlankUnplayed && !isDemoGame(currentGame)) {
      const existingIdx = candidates.findIndex(g => g.id === currentGame.id);
      if (existingIdx >= 0) {
        candidates[existingIdx] = currentGame;
      } else {
        candidates.push(currentGame);
      }
    }
  }

  candidates.forEach(g => {
    if (seenIds.has(g.id)) return;
    if (isDemoGame(g)) return;
    if (isGameForTeam(g, team, allTeams)) {
      seenIds.add(g.id);
      matches.push(g);
    }
  });

  // Sort by date descending
  return matches.sort((a, b) => {
    const timeA = a.events?.[0]?.timestamp || (a.date ? new Date(a.date).getTime() : 0);
    const timeB = b.events?.[0]?.timestamp || (b.date ? new Date(b.date).getTime() : 0);
    return timeB - timeA;
  });
}

/**
 * Audit and sanitize library games to heal any cross-contamination caused
 * by previous team-switching bugs or orphan/missing teamIds.
 */
export function sanitizeAndIsolateLibraryGames(
  games: Game[],
  teams: TeamProfile[]
): { sanitized: Game[]; changed: boolean } {
  if (!games || games.length === 0 || !teams || teams.length === 0) {
    return { sanitized: games || [], changed: false };
  }

  let changed = false;
  const sanitized: Game[] = [];
  const seenSignatures = new Set<string>();
  let activeTeamId: string | undefined;
  try {
    activeTeamId = localStorage.getItem('basketstats_active_team_id_v2') || undefined;
  } catch {}

  games.forEach(game => {
    const current = { ...game };

    // If the game already has a valid registered teamId, respect it directly!
    const existingRegisteredTeam = teams.find(t => t.id === current.teamId);
    if (existingRegisteredTeam) {
      if (!current.category && existingRegisteredTeam.category) {
        current.category = existingRegisteredTeam.category;
        changed = true;
      }
      if (!current.homeTeamName && existingRegisteredTeam.name) {
        current.homeTeamName = existingRegisteredTeam.name;
        changed = true;
      }
    } else {
      // Find the true owning team (handles both missing teamId and orphan/deleted teamId)
      const resolvedTeam = resolveOwningTeamForGame(current, teams, activeTeamId);
      if (resolvedTeam) {
        if (current.teamId !== resolvedTeam.id) {
          current.teamId = resolvedTeam.id;
          changed = true;
        }
        if (!current.homeTeamName || current.homeTeamName === 'Local' || current.homeTeamName === 'Equipo Local') {
          current.homeTeamName = resolvedTeam.name;
          changed = true;
        }
        if (resolvedTeam.category && !current.category) {
          current.category = resolvedTeam.category;
          changed = true;
        }
      }
    }

    // Deduplicate exact clones created by any previous team switch bug (preserve distinct opponents!)
    const pSig = (current.players || [])
      .slice(0, 3)
      .map(p => p.number)
      .join('-');
    const oppSig = (current.awayTeamName || '').toLowerCase().trim();
    const signature = `${current.teamId}_${oppSig}_${current.date}_${current.homeScore}_${current.awayScore}_${current.events?.length || 0}_${pSig}`;

    if (seenSignatures.has(signature)) {
      changed = true;
      return; // Skip duplicate
    }
    seenSignatures.add(signature);
    sanitized.push(current);
  });

  return { sanitized, changed };
}

/**
 * Creates a brand new, strictly isolated match for a team.
 * Initialized with 0-0, 0 events, and the team's roster.
 */
export function createInitialGameForTeam(team: TeamProfile): Game {
  const initialPlayers: Player[] = (team.roster || []).map((p, idx) => ({
    id: p.id,
    name: p.name,
    number: p.number,
    position: p.position || 'E',
    starter: idx < 5,
    onCourt: idx < 5,
    minutesPlayedSeconds: 0,
    foulsCount: 0,
    isFouledOut: false,
    quarterSeconds: {},
  }));

  const gameId = `game-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  return {
    id: gameId,
    teamId: team.id,
    category: team.category || 'Senior Masculino',
    title: `Jornada ${new Date().toLocaleDateString('es-ES')}`,
    date: new Date().toLocaleDateString('es-ES'),
    location: 'Pabellón Local',
    homeTeamName: team.name,
    homeTeamLogo: team.logo,
    homeTeamColor: team.primaryColor || '#ea580c',
    awayTeamName: 'Equipo Rival',
    awayTeamLogo: '🛡️',
    awayTeamColor: '#3b82f6',
    homeScore: 0,
    awayScore: 0,
    currentQuarter: 1,
    currentSecondsRemaining: 600,
    isClockRunning: false,
    homeTimeouts: 2,
    awayTimeouts: 2,
    homeQuarterFouls: 0,
    awayQuarterFouls: 0,
    shotClockSeconds: 24,
    isShotClockRunning: false,
    status: 'setup',
    settings: {
      quarterDurationMinutes: 10,
      totalQuarters: 4,
      foulOutLimit: 5,
      bonusFoulsLimit: 5,
      soundEnabled: true,
      vibrationEnabled: true,
      assistPromptEnabled: true,
      courtMode: false,
      shotChartAutoOpen: 'all',
    },
    players: initialPlayers,
    events: [],
    quarterScores: [
      { quarter: 1, quarterLabel: 'Q1', home: 0, away: 0 },
      { quarter: 2, quarterLabel: 'Q2', home: 0, away: 0 },
      { quarter: 3, quarterLabel: 'Q3', home: 0, away: 0 },
      { quarter: 4, quarterLabel: 'Q4', home: 0, away: 0 },
    ],
    updatedAt: new Date().toISOString(),
  };
}
export { ensureFivePlayersOnCourt } from './statsCalculator';
