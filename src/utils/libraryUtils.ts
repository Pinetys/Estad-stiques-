import { Game, PlayerAccumulatedStats, SeasonAggregatedStats, TeamProfile, Player, PlayEvent } from '../types';
import { calculatePlayerStats, calculateTeamStats, formatMinutesPlayed, ensureFivePlayersOnCourt } from './statsCalculator';
import { syncMatchToCloud, deleteMatchFromCloud, fetchAllMatchesFromCloud } from '../lib/firebase';
import { isMasterAdmin } from './accessControl';
import { getDeviceRole } from './deviceRole';
import { saveSnapshotToVault, getVaultSnapshots } from './vaultBackups';
import { areCategoriesCompatible, resolveOwningTeamForGame } from './teamIsolation';
import { BRAFA_VS_TURO_SENIOR_GAME } from '../data/brafaTuroSeniorMatch';
import { IDB_KEYS, idbGet, idbSet, isIndexedDBSupported } from './indexedDbStorage';

export const LIBRARY_STORAGE_KEY = 'basketstats_games_library_v2';
export const LIBRARY_INITIALIZED_KEY = 'basketstats_library_initialized_v2';
const SENIOR_MATCH_SEEDED_KEY = 'basketstats_senior_brafa_turo_seeded_v2';

export const DEMO_GAME_IDS = new Set(['game-sample-01', 'game-sample-02', 'sample-game-1', 'sample-game-2']);
export const CURATED_INITIAL_GAME_IDS = new Set(['game-brafa-gaudi', 'game-brafa-bam', 'game-brafa-ubsa']);

/**
 * Helper to safely extract total minutes played in seconds from varied formats (strings, decimals, null, NaN).
 */
export function parsePlayerMinutesPlayedSeconds(rawMinutes: any, rawQuarterSecs?: any): number {
  if (rawMinutes !== undefined && rawMinutes !== null) {
    if (typeof rawMinutes === 'number') {
      if (Number.isFinite(rawMinutes) && rawMinutes >= 0) {
        return Math.round(rawMinutes);
      }
    } else if (typeof rawMinutes === 'string') {
      const trimmed = rawMinutes.trim();
      if (trimmed.includes(':')) {
        const parts = trimmed.split(':');
        const m = Number(parts[0]) || 0;
        const s = Number(parts[1]) || 0;
        if (Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0) {
          return Math.round(m * 60 + s);
        }
      }
      const num = Number(trimmed);
      if (Number.isFinite(num) && num >= 0) {
        return Math.round(num);
      }
    }
  }

  // Fallback: If minutesPlayedSeconds is 0 or missing, check quarterSeconds sum!
  if (rawQuarterSecs && typeof rawQuarterSecs === 'object') {
    let sum = 0;
    Object.values(rawQuarterSecs).forEach((val: any) => {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) sum += n;
    });
    if (sum > 0) return Math.round(sum);
  }

  return 0;
}

/**
 * Helper to safely normalize quarterSeconds into a Record<number, number> map.
 */
export function parsePlayerQuarterSeconds(rawQuarterSecs: any, totalMinutesSeconds?: number): Record<number, number> {
  const result: Record<number, number> = {};
  if (rawQuarterSecs && typeof rawQuarterSecs === 'object') {
    if (Array.isArray(rawQuarterSecs)) {
      rawQuarterSecs.forEach((val, idx) => {
        const n = Number(val);
        if (Number.isFinite(n) && n >= 0) {
          result[idx + 1] = Math.round(n);
        }
      });
    } else {
      Object.entries(rawQuarterSecs).forEach(([k, val]) => {
        const qNum = parseInt(k, 10);
        const secVal = Number(val);
        if (Number.isFinite(qNum) && qNum >= 1 && Number.isFinite(secVal) && secVal >= 0) {
          result[qNum] = Math.round(secVal);
        }
      });
    }
  }

  // If quarterSeconds was empty but player has total minutes, initialize Q1
  if (Object.keys(result).length === 0 && totalMinutesSeconds && totalMinutesSeconds > 0) {
    result[1] = Math.round(totalMinutesSeconds);
  }

  return result;
}

/**
 * Safely parse JSON text from attached files or clipboard (handles UTF-8 BOM, markdown code fences, and trailing text).
 */
export function parseJsonFlexible(rawText: string): any {
  const cleaned = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\u0000/g, '')
    .trim();

  if (!cleaned) {
    throw new Error('El archivo está vacío o no contiene texto.');
  }

  if (cleaned.startsWith('%PDF-')) {
    throw new Error('Has adjuntado un archivo PDF. Aquí debes seleccionar un archivo .json.');
  }

  // Direct parse first
  try {
    return JSON.parse(cleaned);
  } catch {
    // Strip markdown fences ```json ... ```
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch {}
    }

    // Try extracting the outermost JSON object or array
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    const firstArr = cleaned.indexOf('[');
    const lastArr = cleaned.lastIndexOf(']');

    const startObjValid = firstObj !== -1 && lastObj > firstObj;
    const startArrValid = firstArr !== -1 && lastArr > firstArr;

    if (startObjValid && (!startArrValid || firstObj < firstArr)) {
      try {
        return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      } catch {}
    }
    if (startArrValid) {
      try {
        return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      } catch {}
    }

    throw new Error('El contenido no tiene un formato JSON válido.');
  }
}

/**
 * Safely read and parse an uploaded File object across desktop, iOS Safari, and Android tablets.
 */
export async function readJsonFileSafely(file: File): Promise<any> {
  if (!file) {
    throw new Error('No se ha seleccionado ningún archivo.');
  }

  let rawText = '';
  if (typeof file.text === 'function') {
    try {
      rawText = await file.text();
    } catch {
      rawText = '';
    }
  }

  if (!rawText) {
    rawText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = ev => resolve(String(ev.target?.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo desde el dispositivo.'));
      reader.readAsText(file, 'UTF-8');
    });
  }

  return parseJsonFlexible(rawText);
}

/**
 * Import tactical plays if the user attaches a Pizarra Táctica JSON export.
 */
export function extractAndSaveTacticalPlaysFromImport(parsed: any): number {
  const candidates = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.plays)
    ? parsed.plays
    : Array.isArray(parsed?.jugadasTacticas)
    ? parsed.jugadasTacticas
    : [];

  const validPlays = candidates.filter(
    (p: any) => p && typeof p === 'object' && Array.isArray(p.frames) && p.frames.length > 0
  );
  if (validPlays.length === 0) return 0;

  try {
    const STORAGE_KEY = 'basketstats_tactical_plays_v2';
    const rawExisting = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('basketstats_tactical_plays');
    const existing = rawExisting ? JSON.parse(rawExisting) : [];
    const existingList = Array.isArray(existing) ? existing : [];
    const map = new Map<string, any>();
    existingList.forEach((pl: any) => {
      if (pl && pl.id) map.set(pl.id, pl);
    });
    validPlays.forEach((pl: any, idx: number) => {
      const id = String(pl.id || `play-imp-${Date.now()}-${idx}`);
      map.set(id, { ...pl, id });
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(map.values())));
    return validPlays.length;
  } catch {
    return 0;
  }
}

function extractTeamFieldString(val: any): string {
  if (!val) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val).trim();
  if (typeof val === 'object') {
    const candidate = val.name || val.nombre || val.teamName || val.title || val.club;
    return candidate ? String(candidate).trim() : '';
  }
  return '';
}

function parseScoreStringPair(val: any): { home?: number; away?: number } {
  if (typeof val !== 'string') return {};
  const m = val.trim().match(/^(\d{1,3})\s*[-:/]\s*(\d{1,3})$/);
  if (!m) return {};
  return { home: Number(m[1]), away: Number(m[2]) };
}

/**
 * Robust JSON Validator and Normalizer for Game objects.
 * Handles legacy backups, different field names, Spanish/English aliases, nested objects, and missing properties safely.
 */
export function validateAndNormalizeGame(raw: any): Game | null {
  if (!raw || typeof raw !== 'object') return null;

  // Check if this object is actually a Game/Match and not a Team or other random object
  const hasGameIndicators = Boolean(
    raw.homeTeamName ||
    raw.awayTeamName ||
    raw.homeTeam ||
    raw.awayTeam ||
    raw.equipoLocal ||
    raw.equipoVisitante ||
    raw.local ||
    raw.visitante ||
    raw.rival ||
    raw.opponent ||
    (raw.title && typeof raw.title === 'string' && (raw.title.includes('vs') || raw.title.includes('VS') || raw.title.includes(' - ') || raw.title.includes('Jornada') || raw.title.includes('Partido'))) ||
    raw.events ||
    raw.plays ||
    raw.jugadas ||
    raw.acciones ||
    raw.quarterScores ||
    raw.homeScore !== undefined ||
    raw.awayScore !== undefined ||
    raw.scoreUs !== undefined ||
    raw.scoreThem !== undefined ||
    raw.puntosLocal !== undefined ||
    raw.puntosVisitante !== undefined ||
    raw.marcador ||
    raw.resultado ||
    raw.score ||
    raw.currentQuarter !== undefined ||
    (Array.isArray(raw.players) && (raw.rival || raw.opponent || raw.category || raw.categoria || raw.date || raw.fecha))
  );
  if (!hasGameIndicators) return null;

  const rawId = raw.id || raw.gameId || raw._id || raw.matchId;
  const homeName =
    extractTeamFieldString(raw.homeTeamName) ||
    extractTeamFieldString(raw.homeTeam) ||
    extractTeamFieldString(raw.equipoLocal) ||
    extractTeamFieldString(raw.local) ||
    extractTeamFieldString(raw.home) ||
    extractTeamFieldString(raw.teamName) ||
    extractTeamFieldString(raw.club) ||
    (raw.scoreUs !== undefined ? 'Brafa' : 'Equipo Local');

  const awayName =
    extractTeamFieldString(raw.awayTeamName) ||
    extractTeamFieldString(raw.awayTeam) ||
    extractTeamFieldString(raw.equipoVisitante) ||
    extractTeamFieldString(raw.visitante) ||
    extractTeamFieldString(raw.rival) ||
    extractTeamFieldString(raw.opponent) ||
    extractTeamFieldString(raw.away) ||
    'Rival';

  // If no valid team names could be determined and no title and no id, reject
  if ((!homeName || homeName === 'Equipo Local') && (!awayName || awayName === 'Rival') && !raw.title && !rawId && !raw.events && !raw.players) {
    return null;
  }

  const id = String(rawId || `game-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`);
  const title = String(raw.title || raw.titulo || `${homeName} vs ${awayName}`);
  const date = String(raw.date || raw.fecha || (raw.createdAt ? String(raw.createdAt).slice(0, 10) : new Date().toISOString().slice(0, 10)));
  const category = raw.category || raw.categoria ? String(raw.category || raw.categoria).trim() : undefined;
  const teamId = raw.teamId ? String(raw.teamId).trim() : undefined;

  // Events mapping first so we can use them for score fallbacks if needed
  const rawEvents = Array.isArray(raw.events) ? raw.events : Array.isArray(raw.plays) ? raw.plays : Array.isArray(raw.jugadas) ? raw.jugadas : Array.isArray(raw.acciones) ? raw.acciones : [];
  const events: PlayEvent[] = rawEvents.map((ev: any, idx: number) => {
    const isOpponent = Boolean(
      ev.isOpponentAction ||
      ev.isOpponent ||
      ev.opponent ||
      ev.rival ||
      ev.team === 'away' ||
      ev.team === 'rival' ||
      ev.equipo === 'visitante' ||
      ev.side === 'away' ||
      String(ev.actionType || ev.type || ev.action || '').toUpperCase().startsWith('OPP_')
    );

    let rawActionType = String(ev.actionType || ev.type || ev.action || '2PM').trim().toUpperCase();
    // Normalize aliases (must match statsCalculator StatActionType: OREB/DREB)
    if (rawActionType === '2P' || rawActionType === '2PT' || rawActionType === '2P_MADE' || rawActionType === 'CANASTA_2' || rawActionType === '2P_IN') rawActionType = '2PM';
    if (rawActionType === 'FALLO_2' || rawActionType === '2P_OUT' || rawActionType === '2P_MISSED' || rawActionType === '2PMISS') rawActionType = '2PA';
    if (rawActionType === '3P' || rawActionType === '3PT' || rawActionType === '3P_MADE' || rawActionType === 'TRIPLE' || rawActionType === '3P_IN' || rawActionType === 'TRIPLE_ANOTADO') rawActionType = '3PM';
    if (rawActionType === 'FALLO_3' || rawActionType === '3P_OUT' || rawActionType === '3P_MISSED' || rawActionType === '3PMISS') rawActionType = '3PA';
    if (rawActionType === '1P' || rawActionType === 'FT_MADE' || rawActionType === '1P_MADE' || rawActionType === 'TIRO_LIBRE' || rawActionType === 'TL' || rawActionType === 'TL_IN' || rawActionType === 'FT') rawActionType = 'FTM';
    if (rawActionType === 'TL_OUT' || rawActionType === 'FALLO_TL' || rawActionType === 'FT_MISSED' || rawActionType === '1P_MISSED') rawActionType = 'FTA';
    if (rawActionType === 'FOUL' || rawActionType === 'FALTA' || rawActionType === 'FALTA_PERSONAL') rawActionType = 'PF';
    if (rawActionType === 'REB' || rawActionType === 'REBOTE' || rawActionType === 'REB_DEF' || rawActionType === 'RD' || rawActionType === 'REBOTE_DEFENSIVO') rawActionType = 'DREB';
    if (rawActionType === 'REB_OFF' || rawActionType === 'RO' || rawActionType === 'REBOTE_OFENSIVO') rawActionType = 'OREB';
    if (rawActionType === 'AST' || rawActionType === 'ASISTENCIA' || rawActionType === 'ASSIST') rawActionType = 'AST';
    if (rawActionType === 'STL' || rawActionType === 'ROBO' || rawActionType === 'RECUPERACION' || rawActionType === 'STEAL') rawActionType = 'STL';
    if (rawActionType === 'BLK' || rawActionType === 'TAPON' || rawActionType === 'BLOCK') rawActionType = 'BLK';
    if (rawActionType === 'TO' || rawActionType === 'PERDIDA' || rawActionType === 'TURNOVER') rawActionType = 'TO';
    if (rawActionType === 'OPP_2PM' || (isOpponent && rawActionType === '2PM')) rawActionType = 'OPP_2P';
    if (rawActionType === 'OPP_3PM' || (isOpponent && rawActionType === '3PM')) rawActionType = 'OPP_3P';
    if (rawActionType === 'OPP_FTM' || (isOpponent && rawActionType === 'FTM')) rawActionType = 'OPP_1P';

    let pointsAdded = Number(ev.pointsAdded ?? ev.points ?? ev.puntos ?? 0);
    if (isNaN(pointsAdded) || pointsAdded === 0) {
      if (rawActionType === '3PM' || rawActionType === 'OPP_3P') pointsAdded = 3;
      else if (rawActionType === '2PM' || rawActionType === 'OPP_2P') pointsAdded = 2;
      else if (rawActionType === 'FTM' || rawActionType === 'OPP_1P') pointsAdded = 1;
    }

    const quarter = Math.max(1, Number(ev.quarter || ev.cuarto || ev.period || 1));
    const gameSeconds = Number(ev.gameSeconds ?? ev.secondsRemaining ?? 600);
    const gameTimeFormatted = ev.gameTimeFormatted || ev.formattedTime || ev.tiempo || '10:00';

    // Shot location normalization
    let shotLocation = ev.shotLocation || ev.location || ev.coords || ev.shot;
    if (shotLocation && typeof shotLocation === 'object') {
      const x = Number(shotLocation.x ?? 50);
      const y = Number(shotLocation.y ?? 20);
      const made = Boolean(shotLocation.made ?? (rawActionType === '2PM' || rawActionType === '3PM' || rawActionType === 'OPP_2P' || rawActionType === 'OPP_3P'));
      const points = Number(shotLocation.points ?? (rawActionType === '3PM' || rawActionType === 'OPP_3P' ? 3 : 2));
      const zone = shotLocation.zone || (x <= 14 ? 'corner3_left' : x >= 86 ? 'corner3_right' : Math.hypot(x - 50, y - 11) >= 43 ? 'top3' : (x >= 34 && x <= 66 && y <= 42) ? 'paint' : 'mid');
      shotLocation = { x, y, zone, made, points };
    } else {
      shotLocation = undefined;
    }

    return {
      id: String(ev.id || `ev-${id}-${idx}-${Date.now()}`),
      gameId: id,
      timestamp: Number(ev.timestamp || Date.now()),
      quarter,
      gameSeconds,
      gameTimeFormatted,
      playerId: ev.playerId ? String(ev.playerId) : undefined,
      playerName: ev.playerName ? String(ev.playerName) : undefined,
      playerNumber: ev.playerNumber !== undefined ? Number(ev.playerNumber) : (ev.dorsal !== undefined ? Number(ev.dorsal) : undefined),
      actionType: rawActionType as any,
      actionLabel: String(ev.actionLabel || ev.label || rawActionType),
      pointsAdded,
      assistedByPlayerId: ev.assistedByPlayerId ? String(ev.assistedByPlayerId) : undefined,
      assistedByPlayerName: ev.assistedByPlayerName ? String(ev.assistedByPlayerName) : undefined,
      assistedByPlayerNumber: ev.assistedByPlayerNumber !== undefined ? Number(ev.assistedByPlayerNumber) : undefined,
      isOpponentAction: isOpponent,
      opponentPlayerNumber: ev.opponentPlayerNumber !== undefined ? Number(ev.opponentPlayerNumber) : undefined,
      playersOnCourtIds: Array.isArray(ev.playersOnCourtIds) ? ev.playersOnCourtIds.map(String) : [],
      scoreSnapshot: ev.scoreSnapshot && typeof ev.scoreSnapshot === 'object'
        ? { home: Number(ev.scoreSnapshot.home || 0), away: Number(ev.scoreSnapshot.away || 0) }
        : ev.score && typeof ev.score === 'object'
        ? { home: Number(ev.score.home || 0), away: Number(ev.score.away || 0) }
        : undefined,
      shotLocation,
      basketOrigin: ev.basketOrigin as any,
    };
  });

  // Safe numerical scores (with fallback calculation from events, nested objects, string scores, & Pinety scoreUs/scoreThem)
  const stringScorePair =
    parseScoreStringPair(raw.marcador).home !== undefined
      ? parseScoreStringPair(raw.marcador)
      : parseScoreStringPair(raw.resultado).home !== undefined
      ? parseScoreStringPair(raw.resultado)
      : parseScoreStringPair(raw.score);

  let homeScore = Number(
    raw.homeScore ??
    raw.scoreHome ??
    raw.scoreUs ??
    raw.pointsHome ??
    raw.puntosLocal ??
    (raw.homeTeam && typeof raw.homeTeam === 'object' ? raw.homeTeam.score ?? raw.homeTeam.puntos : undefined) ??
    (raw.home && typeof raw.home === 'object' ? raw.home.score ?? raw.home.puntos : undefined) ??
    (raw.local && typeof raw.local === 'object' ? raw.local.score ?? raw.local.puntos : undefined) ??
    (raw.score && typeof raw.score === 'object' ? raw.score.home ?? raw.score.local : undefined) ??
    (raw.marcador && typeof raw.marcador === 'object' ? raw.marcador.local ?? raw.marcador.home : undefined) ??
    stringScorePair.home
  );
  let awayScore = Number(
    raw.awayScore ??
    raw.scoreAway ??
    raw.scoreThem ??
    raw.pointsAway ??
    raw.puntosVisitante ??
    (raw.awayTeam && typeof raw.awayTeam === 'object' ? raw.awayTeam.score ?? raw.awayTeam.puntos : undefined) ??
    (raw.away && typeof raw.away === 'object' ? raw.away.score ?? raw.away.puntos : undefined) ??
    (raw.visitante && typeof raw.visitante === 'object' ? raw.visitante.score ?? raw.visitante.puntos : undefined) ??
    (raw.score && typeof raw.score === 'object' ? raw.score.away ?? raw.score.visitante : undefined) ??
    (raw.marcador && typeof raw.marcador === 'object' ? raw.marcador.visitante ?? raw.marcador.away : undefined) ??
    stringScorePair.away
  );

  // If score is NaN or 0 but we have events with points, calculate score from events
  if ((isNaN(homeScore) || homeScore === 0) && (isNaN(awayScore) || awayScore === 0) && events.length > 0) {
    const calcHome = events.filter(e => !e.isOpponentAction).reduce((acc, e) => acc + (e.pointsAdded || 0), 0);
    const calcAway = events.filter(e => e.isOpponentAction).reduce((acc, e) => acc + (e.pointsAdded || 0), 0);
    if (calcHome > 0 || calcAway > 0) {
      homeScore = calcHome;
      awayScore = calcAway;
    }
  }

  homeScore = Math.max(0, Number(homeScore) || 0);
  awayScore = Math.max(0, Number(awayScore) || 0);

  // Status determination
  let status: 'setup' | 'live' | 'finished' = 'finished';
  if (raw.status === 'live' || raw.status === 'setup' || raw.status === 'finished') {
    status = raw.status;
  } else if (homeScore === 0 && awayScore === 0 && events.length === 0) {
    status = 'setup';
  }

  const currentQuarter = Math.max(1, Number(raw.currentQuarter || raw.quarter || (status === 'finished' ? 4 : 1)));
  const currentSecondsRemaining = Number.isFinite(Number(raw.currentSecondsRemaining))
    ? Math.max(0, Number(raw.currentSecondsRemaining))
    : (status === 'finished' ? 0 : 600);
  const isClockRunning = Boolean(raw.isClockRunning && status === 'live');

  // Players / Roster mapping
  const rawPlayers = Array.isArray(raw.players)
    ? raw.players
    : Array.isArray(raw.roster)
    ? raw.roster
    : Array.isArray(raw.homePlayers)
    ? raw.homePlayers
    : Array.isArray(raw.jugadores)
    ? raw.jugadores
    : Array.isArray(raw.stats)
    ? raw.stats
    : Array.isArray(raw.boxscore)
    ? raw.boxscore
    : Array.isArray(raw.estadisticas)
    ? raw.estadisticas
    : Array.isArray(raw.homeTeam?.players)
    ? raw.homeTeam.players
    : Array.isArray(raw.local?.jugadores)
    ? raw.local.jugadores
    : [];

  const foulOutLimit = Number.isFinite(Number(raw.settings?.foulOutLimit)) ? Number(raw.settings.foulOutLimit) : 5;

  let players: Player[] = rawPlayers.map((p: any, idx: number) => {
    const pNumber = Number.isFinite(Number(p.number ?? p.dorsal ?? p.jerseyNumber))
      ? Number(p.number ?? p.dorsal ?? p.jerseyNumber)
      : idx + 4;
    const pId = String(p.id || p.playerId || `p-${id}-${pNumber}`);
    const name = String(p.name || p.playerName || p.nombre || `Jugador #${pNumber}`).trim();
    const position = ['B', 'E', 'A', 'AP', 'P'].includes(p.position) ? p.position : 'B';
    const foulsCount = Math.max(0, Number.isFinite(Number(p.foulsCount ?? p.fouls ?? p.faltas)) ? Number(p.foulsCount ?? p.fouls ?? p.faltas) : 0);
    const minValueRaw = p.minutes ?? p.minutos ?? p.playingTime;
    const minAsNumeric =
      typeof minValueRaw === 'number'
        ? minValueRaw
        : typeof minValueRaw === 'string' && /^\d+(\.\d+)?$/.test(minValueRaw.trim())
        ? Number(minValueRaw.trim())
        : undefined;
    const rawMinutes =
      p.minutesPlayedSeconds ??
      p.secondsPlayed ??
      (minAsNumeric !== undefined ? Math.round(minAsNumeric * 60) : minValueRaw);
    const minutesPlayedSeconds = parsePlayerMinutesPlayedSeconds(rawMinutes, p.quarterSeconds);
    const quarterSeconds = parsePlayerQuarterSeconds(p.quarterSeconds, minutesPlayedSeconds);

    return {
      id: pId,
      name,
      number: pNumber,
      position,
      starter: Boolean(p.starter ?? p.isStarter ?? p.titular ?? (idx < 5)),
      onCourt: Boolean(p.onCourt ?? p.isOnCourt ?? p.enPista ?? (idx < 5)),
      foulsCount,
      isFouledOut: Boolean(p.isFouledOut ?? (foulsCount >= foulOutLimit)),
      minutesPlayedSeconds,
      quarterSeconds,
    };
  });

  // If JSON came from summary format (e.g. Coach Pinety export with points/rebounds/fouls per player and no events array),
  // synthesize accurate PlayEvent items so boxscore, scoreboard and court reflect all numbers.
  if (events.length === 0 && rawPlayers.length > 0) {
    let evIdx = 0;
    const baseTs = Date.now();
    let synHomeScore = 0;
    let synAwayScore = 0;
    rawPlayers.forEach((rp: any, idx: number) => {
      const targetPlayer = players[idx];
      if (!targetPlayer) return;
      const pts = Math.max(0, Number(rp.points ?? rp.puntos ?? 0) || 0);
      const twos = Math.floor(pts / 2);
      const ones = pts % 2;
      const rebs = Math.max(0, Number(rp.rebounds ?? rp.rebotes ?? 0) || 0);
      const fls = Math.max(0, Number(rp.fouls ?? rp.faltas ?? rp.foulsCount ?? 0) || 0);

      for (let i = 0; i < twos; i++) {
        synHomeScore += 2;
        events.push({
          id: `ev-${id}-syn-${evIdx++}`,
          gameId: id,
          timestamp: baseTs + evIdx * 1000,
          quarter: 1,
          gameSeconds: 500,
          gameTimeFormatted: '08:20',
          playerId: targetPlayer.id,
          playerNumber: targetPlayer.number,
          playerName: targetPlayer.name,
          actionType: '2PM',
          actionLabel: 'Tiro de 2 Metido',
          pointsAdded: 2,
          isOpponentAction: false,
          scoreSnapshot: { home: synHomeScore, away: synAwayScore },
        });
      }
      if (ones === 1) {
        synHomeScore += 1;
        events.push({
          id: `ev-${id}-syn-${evIdx++}`,
          gameId: id,
          timestamp: baseTs + evIdx * 1000,
          quarter: 1,
          gameSeconds: 480,
          gameTimeFormatted: '08:00',
          playerId: targetPlayer.id,
          playerNumber: targetPlayer.number,
          playerName: targetPlayer.name,
          actionType: 'FTM',
          actionLabel: 'Tiro Libre Anotado',
          pointsAdded: 1,
          isOpponentAction: false,
          scoreSnapshot: { home: synHomeScore, away: synAwayScore },
        });
      }
      for (let i = 0; i < rebs; i++) {
        events.push({
          id: `ev-${id}-syn-${evIdx++}`,
          gameId: id,
          timestamp: baseTs + evIdx * 1000,
          quarter: 1,
          gameSeconds: 450,
          gameTimeFormatted: '07:30',
          playerId: targetPlayer.id,
          playerNumber: targetPlayer.number,
          playerName: targetPlayer.name,
          actionType: 'DREB',
          actionLabel: 'Rebote Defensivo',
          pointsAdded: 0,
          isOpponentAction: false,
          scoreSnapshot: { home: synHomeScore, away: synAwayScore },
        });
      }
      for (let i = 0; i < fls; i++) {
        events.push({
          id: `ev-${id}-syn-${evIdx++}`,
          gameId: id,
          timestamp: baseTs + evIdx * 1000,
          quarter: 1,
          gameSeconds: 420,
          gameTimeFormatted: '07:00',
          playerId: targetPlayer.id,
          playerNumber: targetPlayer.number,
          playerName: targetPlayer.name,
          actionType: 'PF',
          actionLabel: 'Falta Personal',
          pointsAdded: 0,
          isOpponentAction: false,
          scoreSnapshot: { home: synHomeScore, away: synAwayScore },
        });
      }
    });

    if (awayScore > 0) {
      const oppTwos = Math.floor(awayScore / 2);
      const oppOnes = awayScore % 2;
      for (let i = 0; i < oppTwos; i++) {
        synAwayScore += 2;
        events.push({
          id: `ev-${id}-syn-${evIdx++}`,
          gameId: id,
          timestamp: baseTs + evIdx * 1000,
          quarter: 1,
          gameSeconds: 400,
          gameTimeFormatted: '06:40',
          actionType: 'OPP_2P',
          actionLabel: '+2 Canasta Rival',
          pointsAdded: 2,
          isOpponentAction: true,
          scoreSnapshot: { home: synHomeScore, away: synAwayScore },
        });
      }
      if (oppOnes === 1) {
        synAwayScore += 1;
        events.push({
          id: `ev-${id}-syn-${evIdx++}`,
          gameId: id,
          timestamp: baseTs + evIdx * 1000,
          quarter: 1,
          gameSeconds: 390,
          gameTimeFormatted: '06:30',
          actionType: 'OPP_1P',
          actionLabel: '+1 Tiro Libre Rival',
          pointsAdded: 1,
          isOpponentAction: true,
          scoreSnapshot: { home: synHomeScore, away: synAwayScore },
        });
      }
    }

    if (homeScore === 0 && synHomeScore > 0) homeScore = synHomeScore;
    if (awayScore === 0 && synAwayScore > 0) awayScore = synAwayScore;
    if (status === 'setup' && (homeScore > 0 || awayScore > 0 || events.length > 0)) {
      status = 'finished';
    }
  }

  // If players list was empty, extract players from recorded events or generate default 5
  if (players.length === 0) {
    const extractedMap = new Map<string, { id: string; name: string; number: number }>();
    if (events.length > 0) {
      events.forEach((ev: any) => {
        if (!ev.isOpponentAction && (ev.playerId || ev.playerName || ev.playerNumber !== undefined)) {
          const pnum = ev.playerNumber !== undefined ? Number(ev.playerNumber) : extractedMap.size + 4;
          const pid = String(ev.playerId || `p-${id}-${pnum}`);
          if (!extractedMap.has(pid)) {
            extractedMap.set(pid, {
              id: pid,
              name: String(ev.playerName || `Jugador #${pnum}`).trim(),
              number: pnum,
            });
          }
        }
      });
    }

    if (extractedMap.size > 0) {
      Array.from(extractedMap.values()).forEach((ep, i) => {
        players.push({
          id: ep.id,
          name: ep.name,
          number: ep.number,
          position: 'B',
          starter: i < 5,
          onCourt: i < 5,
          foulsCount: 0,
          isFouledOut: false,
          minutesPlayedSeconds: 0,
          quarterSeconds: {},
        });
      });
    } else {
      for (let i = 1; i <= 5; i++) {
        players.push({
          id: `p-${id}-${i}`,
          name: `Jugador ${i}`,
          number: i * 2,
          position: 'B',
          starter: true,
          onCourt: true,
          foulsCount: 0,
          isFouledOut: false,
          minutesPlayedSeconds: 0,
          quarterSeconds: {},
        });
      }
    }
  }

  // Ensure events without playerId (or mismatched ID) resolve to matching player by dorsal or name
  if (players.length > 0 && events.length > 0) {
    const playerById = new Map(players.map(p => [p.id, p]));
    const playerByNum = new Map(players.map(p => [p.number, p]));
    const playerByName = new Map(players.map(p => [p.name.trim().toLowerCase(), p]));

    events.forEach(ev => {
      if (ev.isOpponentAction) return;
      if (!ev.playerId || !playerById.has(ev.playerId)) {
        const matched =
          (ev.playerNumber !== undefined ? playerByNum.get(ev.playerNumber) : undefined) ||
          (ev.playerName ? playerByName.get(ev.playerName.trim().toLowerCase()) : undefined);
        if (matched) {
          ev.playerId = matched.id;
          if (ev.playerNumber === undefined) ev.playerNumber = matched.number;
          if (!ev.playerName) ev.playerName = matched.name;
        }
      }
    });

    // Sync foulsCount from PF events if player.foulsCount was omitted/0 in the JSON
    players = players.map(p => {
      const pfCount = events.filter(e => !e.isOpponentAction && e.playerId === p.id && e.actionType === 'PF').length;
      if (pfCount > p.foulsCount) {
        return {
          ...p,
          foulsCount: pfCount,
          isFouledOut: p.isFouledOut || pfCount >= foulOutLimit,
        };
      }
      return p;
    });
  }

  // Ensure exactly 5 players are on court
  if (players.length >= 5) {
    players = ensureFivePlayersOnCourt(players, foulOutLimit);
  }

  // Quarter scores mapping
  let quarterScores: any[] = [];
  if (Array.isArray(raw.quarterScores) && raw.quarterScores.length > 0) {
    quarterScores = raw.quarterScores.map((qs: any, i: number) => ({
      quarter: Number(qs.quarter || i + 1),
      quarterLabel: qs.quarterLabel || `${i + 1}C`,
      home: Number(qs.home || 0),
      away: Number(qs.away || 0),
    }));
  } else {
    const qCount = Math.max(4, currentQuarter);
    quarterScores = Array.from({ length: qCount }, (_, i) => ({
      quarter: i + 1,
      quarterLabel: `${i + 1}C`,
      home: 0,
      away: 0,
    }));
    if (events.length > 0) {
      events.forEach(ev => {
        const qIdx = Math.max(0, Math.min(qCount - 1, (ev.quarter || 1) - 1));
        if (ev.isOpponentAction) {
          quarterScores[qIdx].away += ev.pointsAdded || 0;
        } else {
          quarterScores[qIdx].home += ev.pointsAdded || 0;
        }
      });
    } else {
      quarterScores[0].home = homeScore;
      quarterScores[0].away = awayScore;
    }
  }

  // Settings
  const settings = {
    quarterDurationMinutes: Number(raw.settings?.quarterDurationMinutes || 10),
    totalQuarters: Number(raw.settings?.totalQuarters || 4),
    foulOutLimit: Number(raw.settings?.foulOutLimit || 5),
    bonusFoulsLimit: Number(raw.settings?.bonusFoulsLimit || 5),
    soundEnabled: Boolean(raw.settings?.soundEnabled ?? true),
    vibrationEnabled: Boolean(raw.settings?.vibrationEnabled ?? true),
    assistPromptEnabled: Boolean(raw.settings?.assistPromptEnabled ?? true),
    courtMode: Boolean(raw.settings?.courtMode ?? false),
    timingMode: (raw.settings?.timingMode as any) || 'fiba_stop',
    shotClockEnabled: Boolean(raw.settings?.shotClockEnabled ?? true),
    shotClockDurationSeconds: Number(raw.settings?.shotClockDurationSeconds || 24),
    shotClockOffensiveReboundSeconds: Number(raw.settings?.shotClockOffensiveReboundSeconds || 14),
    shotChartAutoOpen: (raw.settings?.shotChartAutoOpen as any) || 'all',
    autoResetShotClockOnOreb: Boolean(raw.settings?.autoResetShotClockOnOreb ?? true),
    keepScreenAwake: Boolean(raw.settings?.keepScreenAwake ?? true),
  };

  return {
    id,
    title,
    date,
    category,
    teamId,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 2000) : undefined,
    homeTeamName: homeName,
    awayTeamName: awayName,
    homeTeamLogo: raw.homeTeamLogo || '🏀',
    awayTeamLogo: raw.awayTeamLogo || '🛡️',
    homeTeamColor: raw.homeTeamColor || '#f97316',
    awayTeamColor: raw.awayTeamColor || '#2563eb',
    homeScore,
    awayScore,
    currentQuarter,
    currentSecondsRemaining,
    isClockRunning,
    homeTimeouts: Number(raw.homeTimeouts ?? 3),
    awayTimeouts: Number(raw.awayTimeouts ?? 3),
    homeQuarterFouls: Number(raw.homeQuarterFouls ?? 0),
    awayQuarterFouls: Number(raw.awayQuarterFouls ?? 0),
    status,
    settings,
    players,
    awayPlayers: Array.isArray(raw.awayPlayers) ? raw.awayPlayers : undefined,
    events,
    quarterScores,
    shotClockSeconds: Number(raw.shotClockSeconds ?? 24),
    isShotClockRunning: Boolean(raw.isShotClockRunning),
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

/**
 * Normalizes all matches and teams from any JSON import bundle, object, or array.
 * Robustly parses single matches, nested games, Spanish/English structures, and full backup files.
 */
export function extractAndNormalizeGamesFromImport(parsed: any): {
  matches: Game[];
  teams: TeamProfile[];
} {
  if (!parsed) return { matches: [], teams: [] };

  // If parsed is a JSON string, try to parse it
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return { matches: [], teams: [] };
    }
  }

  let rawMatches: any[] = [];
  let rawTeams: any[] = [];

  const pushCollectionValues = (val: any, target: any[]) => {
    if (!val) return;
    if (Array.isArray(val)) {
      target.push(...val);
    } else if (typeof val === 'object') {
      Object.values(val).forEach(entry => {
        if (entry && typeof entry === 'object') target.push(entry);
      });
    }
  };

  const inspectObject = (obj: any, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 4) return;

    // Check matches / games arrays or ID-keyed object dictionaries (like server_sync_db.json)
    pushCollectionValues(obj.matches, rawMatches);
    pushCollectionValues(obj.games, rawMatches);
    pushCollectionValues(obj.partidos, rawMatches);
    pushCollectionValues(obj.encuentros, rawMatches);
    pushCollectionValues(obj.historial, rawMatches);
    pushCollectionValues(obj.library, rawMatches);
    pushCollectionValues(obj.items, rawMatches);

    // Check single match wrappers
    if (obj.currentGame && typeof obj.currentGame === 'object') rawMatches.push(obj.currentGame);
    if (obj.activeMatch && typeof obj.activeMatch === 'object') rawMatches.push(obj.activeMatch);
    if (obj.game && typeof obj.game === 'object') rawMatches.push(obj.game);
    if (obj.partido && typeof obj.partido === 'object') rawMatches.push(obj.partido);
    if (obj.match && typeof obj.match === 'object') rawMatches.push(obj.match);

    // Check teams arrays or dictionaries
    pushCollectionValues(obj.teams, rawTeams);
    pushCollectionValues(obj.equipos, rawTeams);
    if (obj.team && typeof obj.team === 'object' && (obj.team.roster || obj.team.plantilla || obj.team.name || obj.team.nombre)) {
      rawTeams.push(obj.team);
    }
    if (obj.equipo && typeof obj.equipo === 'object' && (obj.equipo.roster || obj.equipo.plantilla || obj.equipo.name || obj.equipo.nombre)) {
      rawTeams.push(obj.equipo);
    }

    // If obj itself looks like a single match:
    const looksLikeGame = Boolean(
      obj.homeTeamName ||
      obj.awayTeamName ||
      obj.homeTeam ||
      obj.awayTeam ||
      obj.equipoLocal ||
      obj.equipoVisitante ||
      obj.local ||
      obj.visitante ||
      obj.rival ||
      obj.opponent ||
      obj.events ||
      obj.plays ||
      obj.jugadas ||
      obj.acciones ||
      obj.quarterScores ||
      obj.awayPlayers ||
      obj.homeScore !== undefined ||
      obj.awayScore !== undefined ||
      obj.scoreUs !== undefined ||
      obj.scoreThem !== undefined ||
      obj.puntosLocal !== undefined ||
      obj.puntosVisitante !== undefined ||
      obj.currentQuarter !== undefined ||
      obj.marcador ||
      obj.resultado ||
      (Array.isArray(obj.players) && (obj.rival || obj.opponent || obj.category || obj.categoria || obj.date || obj.fecha)) ||
      (obj.title && typeof obj.title === 'string' && (obj.title.includes('vs') || obj.title.includes('VS') || obj.title.includes(' - ') || obj.title.includes('Jornada') || obj.title.includes('Partido')))
    );

    // If it looks like a team (has roster or plantilla, name or nombre, but NOT a game):
    const looksLikeTeam = Boolean(
      (obj.roster || obj.plantilla) && (obj.name || obj.nombre) && !looksLikeGame
    );

    if (looksLikeTeam) {
      rawTeams.push(obj);
    } else if (looksLikeGame && rawMatches.length === 0) {
      rawMatches.push(obj);
    } else if (looksLikeGame && obj.id && !obj.matches && !obj.games) {
      rawMatches.push(obj);
    }

    // Recurse into common nested envelope keys if nothing found yet or nested containers exist
    for (const key of ['data', 'payload', 'backup', 'export', 'body', 'result', 'datos']) {
      if (obj[key] && typeof obj[key] === 'object') {
        inspectObject(obj[key], depth + 1);
      }
    }
  };

  if (Array.isArray(parsed)) {
    parsed.forEach(item => {
      if (item && typeof item === 'object') {
        const looksLikeTeam = Boolean(
          (item.roster || item.plantilla) && (item.name || item.nombre) && !item.homeTeamName && !item.local && !item.events
        );
        if (looksLikeTeam) {
          rawTeams.push(item);
        } else {
          rawMatches.push(item);
        }
      }
    });
  } else if (parsed && typeof parsed === 'object') {
    inspectObject(parsed);
  }

  // Deduplicate rawMatches by id, preferring the richest/newest copy if duplicated (e.g. matches[] + currentGame)
  const validMatchMap = new Map<string, Game>();

  rawMatches.forEach(rm => {
    if (!rm || typeof rm !== 'object') return;
    const normalized = validateAndNormalizeGame(rm);
    if (normalized && !DEMO_GAME_IDS.has(normalized.id)) {
      removeDeletedTombstone(normalized.id);
      const existing = validMatchMap.get(normalized.id);
      if (!existing) {
        validMatchMap.set(normalized.id, normalized);
      } else {
        const existingScore = (existing.events?.length || 0) * 1000 + (existing.homeScore || 0) + (existing.awayScore || 0);
        const incomingScore = (normalized.events?.length || 0) * 1000 + (normalized.homeScore || 0) + (normalized.awayScore || 0);
        const existingTs = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
        const incomingTs = normalized.updatedAt ? new Date(normalized.updatedAt).getTime() : 0;
        if (incomingScore > existingScore || (incomingScore === existingScore && incomingTs >= existingTs)) {
          validMatchMap.set(normalized.id, normalized);
        }
      }
    }
  });

  const validMatches: Game[] = Array.from(validMatchMap.values());

  const validTeams: TeamProfile[] = [];
  const seenTeamIds = new Set<string>();

  rawTeams.forEach((rt: any, idx: number) => {
    if (rt && typeof rt === 'object') {
      const id = String(rt.id || `team-${Date.now()}-${idx}`);
      if (seenTeamIds.has(id)) return;
      seenTeamIds.add(id);

      const name = String(rt.name || rt.nombre || `Equipo ${idx + 1}`).trim();
      const rawRoster = Array.isArray(rt.roster) ? rt.roster : Array.isArray(rt.plantilla) ? rt.plantilla : Array.isArray(rt.jugadores) ? rt.jugadores : [];
      const roster: Player[] = rawRoster.map((p: any, pIdx: number) => {
        const rawMinutes = p.minutesPlayedSeconds ?? p.minutos ?? p.minutes;
        const minutesPlayedSeconds = parsePlayerMinutesPlayedSeconds(rawMinutes, p.quarterSeconds);
        const quarterSeconds = parsePlayerQuarterSeconds(p.quarterSeconds, minutesPlayedSeconds);
        return {
          id: String(p.id || `p-${id}-${p.number ?? p.dorsal ?? pIdx + 4}`),
          name: String(p.name || p.nombre || `Jugador ${pIdx + 1}`).trim(),
          number: Number.isFinite(Number(p.number ?? p.dorsal)) ? Number(p.number ?? p.dorsal) : pIdx + 4,
          position: ['B', 'E', 'A', 'AP', 'P'].includes(p.position) ? p.position : 'B',
          starter: Boolean(p.starter ?? p.titular ?? (pIdx < 5)),
          onCourt: Boolean(p.onCourt ?? p.enPista ?? (pIdx < 5)),
          foulsCount: Math.max(0, Number(p.foulsCount || p.faltas || 0)),
          isFouledOut: Boolean(p.isFouledOut),
          minutesPlayedSeconds,
          quarterSeconds,
        };
      });

      validTeams.push({
        id,
        name,
        category: rt.category ? String(rt.category).trim() : (rt.categoria ? String(rt.categoria).trim() : undefined),
        season: rt.season ? String(rt.season).trim() : (rt.temporada ? String(rt.temporada).trim() : '2025/2026'),
        primaryColor: rt.primaryColor || rt.color || '#f97316',
        logo: rt.logo || '🏀',
        roster,
        updatedAt: rt.updatedAt || new Date().toISOString(),
      });
    }
  });

  return { matches: validMatches, teams: validTeams };
}

/**
 * Picks the best match from an imported JSON payload to load immediately on the court/scoreboard.
 */
export function pickBestMatchFromImport(
  parsed: any,
  incomingMatches: Game[],
  updatedMatches: Game[]
): Game | null {
  if (!incomingMatches || incomingMatches.length === 0) return null;

  const resolvedImported = incomingMatches.map(
    im => updatedMatches.find(m => m.id === im.id) || im
  );

  // Explicit single-match wrappers (not an empty currentGame inside a multi-match backup)
  const explicitMatchCandidate =
    parsed?.game ||
    parsed?.partido ||
    parsed?.match ||
    parsed?.data?.game ||
    parsed?.data?.partido ||
    parsed?.data?.match;

  const explicitId = explicitMatchCandidate?.id || explicitMatchCandidate?.gameId || explicitMatchCandidate?.matchId;
  if (explicitId) {
    const found = resolvedImported.find(m => m.id === explicitId);
    if (found) return found;
  }

  // Only prioritize currentGame if it actually has recorded plays/points or is the only match
  const currentGameCand = parsed?.currentGame || parsed?.activeMatch || parsed?.data?.currentGame;
  const currentGameId = currentGameCand?.id || currentGameCand?.gameId;
  if (currentGameId) {
    const foundCurrent = resolvedImported.find(m => m.id === currentGameId);
    if (
      foundCurrent &&
      ((foundCurrent.events?.length || 0) > 0 || (foundCurrent.homeScore || 0) > 0 || (foundCurrent.awayScore || 0) > 0)
    ) {
      return foundCurrent;
    }
  }

  if (resolvedImported.length === 1) {
    return resolvedImported[0];
  }

  // Prefer live match with data, otherwise richest match (events -> score -> updatedAt)
  return (
    [...resolvedImported].sort((a, b) => {
      const aLiveBonus = a.status === 'live' && ((a.events?.length || 0) > 0 || a.homeScore > 0 || a.awayScore > 0) ? 1 : 0;
      const bLiveBonus = b.status === 'live' && ((b.events?.length || 0) > 0 || b.homeScore > 0 || b.awayScore > 0) ? 1 : 0;
      if (aLiveBonus !== bLiveBonus) return bLiveBonus - aLiveBonus;

      const evDiff = (b.events?.length || 0) - (a.events?.length || 0);
      if (evDiff !== 0) return evDiff;

      const scoreDiff = (b.homeScore + b.awayScore) - (a.homeScore + a.awayScore);
      if (scoreDiff !== 0) return scoreDiff;

      const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return timeB - timeA;
    })[0] || resolvedImported[0]
  );
}

/**
 * Merges newly imported matches with existing library matches without deleting existing user data,
 * cleans tombstones, updates registered teams, and saves to storage.
 */
export function mergeAndSaveImportedGames(
  incomingMatches: Game[],
  existingLibrary?: Game[]
): Game[] {
  // 1. Remove tombstones for all incoming matches
  incomingMatches.forEach(m => {
    if (m.id) removeDeletedTombstone(m.id);
  });

  // 2. Load existing non-demo matches
  const base = existingLibrary && existingLibrary.length > 0
    ? existingLibrary.filter(g => !isDemoGame(g))
    : getSavedGamesFromStorage().filter(g => !isDemoGame(g));

  // 3. Merge: incoming matches replace existing matches with the same ID; new matches get added
  const matchMap = new Map<string, Game>();
  base.forEach(g => matchMap.set(g.id, g));
  incomingMatches.forEach(g => matchMap.set(g.id, g));

  const merged = Array.from(matchMap.values());

  // 4. Save to localStorage
  saveGamesToStorage(merged);

  return merged;
}

/**
 * Purges the 3 initial seed matches from storage, Server DB, and Cloud
 * so they never pollute or overwrite user-imported matches.
 */
export function purgeCuratedInitialGames(): void {
  const current = getSavedGamesFromStorage();
  const filtered = current.filter(g => !CURATED_INITIAL_GAME_IDS.has(g.id));
  saveGamesToStorage(filtered);

  CURATED_INITIAL_GAME_IDS.forEach(id => {
    deleteMatchFromCloud(id).catch(() => {});
    fetch('/api/sync/match/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matchId: id }),
    }).catch(() => {});
  });
}

export function isDemoGame(game: Partial<Game>): boolean {
  if (!game) return true;
  if (game.id && DEMO_GAME_IDS.has(game.id)) return true;
  if (game.id && game.id.startsWith('game-sample-')) return true;

  // Only filter legacy demo fixtures if they have NO real recorded stats/events
  const hasRealActivity =
    (Array.isArray(game.events) && game.events.length > 0) ||
    (game.homeScore || 0) > 0 ||
    (game.awayScore || 0) > 0;
  if (hasRealActivity) return false;

  const away = (game.awayTeamName || '').trim().toLowerCase();
  const home = (game.homeTeamName || '').trim().toLowerCase();
  if (
    away.includes('cb leones') ||
    away.includes('basket titanes') ||
    home.includes('cb leones') ||
    home.includes('basket titanes')
  ) {
    return true;
  }
  return false;
}

export function isAllowedOfficialOrUserGame(game: Partial<Game>): boolean {
  if (!game) return false;
  if (isDemoGame(game)) return false;
  return true;
}

/**
 * 3 Official Curated Matches requested by the Master User in category 'Infantil A'
 */
export function getCuratedBrafaInfantilMatches(baseGame?: Game): Game[] {
  const settings = baseGame?.settings || {
    quarterDurationMinutes: 10,
    totalQuarters: 4,
    foulOutLimit: 5,
    bonusFoulsLimit: 5,
    soundEnabled: true,
    vibrationEnabled: true,
    assistPromptEnabled: true,
    courtMode: false,
  };

  const defaultBrafaPlayers = [
    { id: 'p-7', number: 7, name: 'Marcos R.', position: 'B' as const, starter: true, onCourt: true, foulsCount: 1, isFouledOut: false, minutesPlayedSeconds: 1200, quarterSeconds: {} },
    { id: 'p-11', number: 11, name: 'Javier S.', position: 'E' as const, starter: true, onCourt: true, foulsCount: 2, isFouledOut: false, minutesPlayedSeconds: 1150, quarterSeconds: {} },
    { id: 'p-23', number: 23, name: 'Alejandro G.', position: 'A' as const, starter: true, onCourt: true, foulsCount: 0, isFouledOut: false, minutesPlayedSeconds: 1300, quarterSeconds: {} },
    { id: 'p-15', number: 15, name: 'Pablo M.', position: 'AP' as const, starter: true, onCourt: true, foulsCount: 3, isFouledOut: false, minutesPlayedSeconds: 1100, quarterSeconds: {} },
    { id: 'p-33', number: 33, name: 'David T.', position: 'P' as const, starter: true, onCourt: true, foulsCount: 2, isFouledOut: false, minutesPlayedSeconds: 1050, quarterSeconds: {} },
    { id: 'p-4', number: 4, name: 'Lucas V.', position: 'B' as const, starter: false, onCourt: false, foulsCount: 1, isFouledOut: false, minutesPlayedSeconds: 600, quarterSeconds: {} },
    { id: 'p-9', number: 9, name: 'Carlos N.', position: 'E' as const, starter: false, onCourt: false, foulsCount: 0, isFouledOut: false, minutesPlayedSeconds: 550, quarterSeconds: {} },
    { id: 'p-13', number: 13, name: 'Hugo B.', position: 'A' as const, starter: false, onCourt: false, foulsCount: 1, isFouledOut: false, minutesPlayedSeconds: 500, quarterSeconds: {} },
    { id: 'p-30', number: 30, name: 'Adrián L.', position: 'AP' as const, starter: false, onCourt: false, foulsCount: 0, isFouledOut: false, minutesPlayedSeconds: 450, quarterSeconds: {} },
    { id: 'p-77', number: 77, name: 'Daniel K.', position: 'P' as const, starter: false, onCourt: false, foulsCount: 1, isFouledOut: false, minutesPlayedSeconds: 400, quarterSeconds: {} },
  ];

  // 1. Brafa vs Gaudí (Infantil A)
  const matchGaudi: Game = {
    id: 'game-brafa-gaudi',
    title: 'Jornada 1 - Infantil A',
    category: 'Infantil A',
    date: '2026-09-06',
    homeTeamName: 'CB Brafa',
    awayTeamName: 'CB Gaudí',
    homeTeamLogo: 'preset:ball',
    awayTeamLogo: 'preset:shield',
    homeTeamColor: '#f97316',
    awayTeamColor: '#2563eb',
    homeScore: 68,
    awayScore: 54,
    currentQuarter: 4,
    currentSecondsRemaining: 0,
    isClockRunning: false,
    homeTimeouts: 2,
    awayTimeouts: 3,
    homeQuarterFouls: 2,
    awayQuarterFouls: 4,
    status: 'finished',
    settings,
    players: defaultBrafaPlayers,
    events: [
      {
        id: 'ev-bg-1',
        gameId: 'game-brafa-gaudi',
        timestamp: Date.now() - 86400000 * 12,
        quarter: 1,
        gameSeconds: 570,
        gameTimeFormatted: '09:30',
        playerId: 'p-23',
        playerNumber: 23,
        playerName: 'Alejandro G.',
        actionType: '3PM',
        actionLabel: 'Triple Anotado',
        pointsAdded: 3,
        isOpponentAction: false,
        basketOrigin: 'jugada',
        shotLocation: { x: 80, y: 75, zone: 'top3', made: true, points: 3 },
        scoreSnapshot: { home: 3, away: 0 },
      },
      {
        id: 'ev-bg-2',
        gameId: 'game-brafa-gaudi',
        timestamp: Date.now() - 86400000 * 12,
        quarter: 1,
        gameSeconds: 520,
        gameTimeFormatted: '08:40',
        playerId: 'p-7',
        playerNumber: 7,
        playerName: 'Marcos R.',
        actionType: '2PM',
        actionLabel: 'Tiro de 2 Metido',
        pointsAdded: 2,
        isOpponentAction: false,
        basketOrigin: 'recuperacion',
        shotLocation: { x: 50, y: 30, zone: 'paint', made: true, points: 2 },
        scoreSnapshot: { home: 5, away: 0 },
      },
      {
        id: 'ev-bg-3',
        gameId: 'game-brafa-gaudi',
        timestamp: Date.now() - 86400000 * 12,
        quarter: 2,
        gameSeconds: 380,
        gameTimeFormatted: '06:20',
        playerId: 'p-33',
        playerNumber: 33,
        playerName: 'David T.',
        actionType: '2PM',
        actionLabel: 'Tiro de 2 Metido',
        pointsAdded: 2,
        isOpponentAction: false,
        basketOrigin: 'rebote_ofensivo',
        shotLocation: { x: 52, y: 22, zone: 'paint', made: true, points: 2 },
        scoreSnapshot: { home: 24, away: 18 },
      },
      {
        id: 'ev-bg-4',
        gameId: 'game-brafa-gaudi',
        timestamp: Date.now() - 86400000 * 12,
        quarter: 3,
        gameSeconds: 240,
        gameTimeFormatted: '04:00',
        actionType: 'OPP_2P',
        actionLabel: '+2 Canasta Rival',
        pointsAdded: 2,
        isOpponentAction: true,
        basketOrigin: 'recuperacion',
        shotLocation: { x: 48, y: 25, zone: 'paint', made: true, points: 2 },
        scoreSnapshot: { home: 44, away: 36 },
      },
    ],
    quarterScores: [
      { quarter: 1, quarterLabel: '1C', home: 18, away: 12 },
      { quarter: 2, quarterLabel: '2C', home: 16, away: 15 },
      { quarter: 3, quarterLabel: '3C', home: 17, away: 14 },
      { quarter: 4, quarterLabel: '4C', home: 17, away: 13 },
    ],
  };

  // 2. Brafa vs BAM (Infantil A)
  const matchBam: Game = {
    id: 'game-brafa-bam',
    title: 'Jornada 2 - Infantil A',
    category: 'Infantil A',
    date: '2026-09-13',
    homeTeamName: 'CB Brafa',
    awayTeamName: 'BAM Bàsquet',
    homeTeamLogo: 'preset:ball',
    awayTeamLogo: 'preset:flame',
    homeTeamColor: '#f97316',
    awayTeamColor: '#dc2626',
    homeScore: 62,
    awayScore: 59,
    currentQuarter: 4,
    currentSecondsRemaining: 0,
    isClockRunning: false,
    homeTimeouts: 3,
    awayTimeouts: 2,
    homeQuarterFouls: 4,
    awayQuarterFouls: 3,
    status: 'finished',
    settings,
    players: defaultBrafaPlayers,
    events: [
      {
        id: 'ev-bb-1',
        gameId: 'game-brafa-bam',
        timestamp: Date.now() - 86400000 * 5,
        quarter: 1,
        gameSeconds: 560,
        gameTimeFormatted: '09:20',
        playerId: 'p-11',
        playerNumber: 11,
        playerName: 'Javier S.',
        actionType: '3PM',
        actionLabel: 'Triple Anotado',
        pointsAdded: 3,
        isOpponentAction: false,
        basketOrigin: 'jugada',
        shotLocation: { x: 22, y: 70, zone: 'top3', made: true, points: 3 },
        scoreSnapshot: { home: 3, away: 2 },
      },
      {
        id: 'ev-bb-2',
        gameId: 'game-brafa-bam',
        timestamp: Date.now() - 86400000 * 5,
        quarter: 4,
        gameSeconds: 15,
        gameTimeFormatted: '00:15',
        playerId: 'p-7',
        playerNumber: 7,
        playerName: 'Marcos R.',
        actionType: 'FTM',
        actionLabel: 'Tiro Libre Anotado',
        pointsAdded: 1,
        isOpponentAction: false,
        scoreSnapshot: { home: 62, away: 59 },
      },
    ],
    quarterScores: [
      { quarter: 1, quarterLabel: '1C', home: 14, away: 16 },
      { quarter: 2, quarterLabel: '2C', home: 16, away: 14 },
      { quarter: 3, quarterLabel: '3C', home: 15, away: 14 },
      { quarter: 4, quarterLabel: '4C', home: 17, away: 15 },
    ],
  };

  // 3. Brafa vs UBSA (Infantil A)
  const matchUbsa: Game = {
    id: 'game-brafa-ubsa',
    title: 'Jornada 3 - Infantil A',
    category: 'Infantil A',
    date: '2026-09-18',
    homeTeamName: 'CB Brafa',
    awayTeamName: 'UBSA Sant Adrià',
    homeTeamLogo: 'preset:ball',
    awayTeamLogo: 'preset:shield',
    homeTeamColor: '#f97316',
    awayTeamColor: '#059669',
    homeScore: 71,
    awayScore: 65,
    currentQuarter: 4,
    currentSecondsRemaining: 0,
    isClockRunning: false,
    homeTimeouts: 2,
    awayTimeouts: 3,
    homeQuarterFouls: 3,
    awayQuarterFouls: 4,
    status: 'finished',
    settings,
    players: defaultBrafaPlayers,
    events: [
      {
        id: 'ev-bu-1',
        gameId: 'game-brafa-ubsa',
        timestamp: Date.now() - 86400000 * 1,
        quarter: 1,
        gameSeconds: 580,
        gameTimeFormatted: '09:40',
        playerId: 'p-23',
        playerNumber: 23,
        playerName: 'Alejandro G.',
        actionType: '2PM',
        actionLabel: 'Tiro de 2 Metido',
        pointsAdded: 2,
        isOpponentAction: false,
        basketOrigin: 'penetracion',
        shotLocation: { x: 50, y: 28, zone: 'paint', made: true, points: 2 },
        scoreSnapshot: { home: 2, away: 0 },
      },
      {
        id: 'ev-bu-2',
        gameId: 'game-brafa-ubsa',
        timestamp: Date.now() - 86400000 * 1,
        quarter: 4,
        gameSeconds: 45,
        gameTimeFormatted: '00:45',
        playerId: 'p-15',
        playerNumber: 15,
        playerName: 'Pablo M.',
        actionType: '2PM',
        actionLabel: 'Tiro de 2 Metido',
        pointsAdded: 2,
        isOpponentAction: false,
        basketOrigin: 'rebote_ofensivo',
        shotLocation: { x: 49, y: 20, zone: 'paint', made: true, points: 2 },
        scoreSnapshot: { home: 71, away: 65 },
      },
    ],
    quarterScores: [
      { quarter: 1, quarterLabel: '1C', home: 20, away: 15 },
      { quarter: 2, quarterLabel: '2C', home: 18, away: 17 },
      { quarter: 3, quarterLabel: '3C', home: 16, away: 18 },
      { quarter: 4, quarterLabel: '4C', home: 17, away: 15 },
    ],
  };

  return [matchUbsa, matchBam, matchGaudi];
}

let cachedLibraryGames: Game[] | null = null;
let pendingLibraryWriteTimer: ReturnType<typeof setTimeout> | null = null;
let pendingLibraryGamesToWrite: Game[] | null = null;
let lastSafetyBackupWriteAt = 0;
let isIdbLibraryHydrated = false;
let idbLibraryHydrationPromise: Promise<Game[]> | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === LIBRARY_STORAGE_KEY || e.key === TOMBSTONES_STORAGE_KEY) {
      cachedLibraryGames = null;
    }
  });
}

function buildCompactBootMirror(cleanGames: Game[]): Game[] {
  if (cleanGames.length <= 6) return cleanGames;
  return [...cleanGames]
    .sort((a, b) => {
      const tA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const tB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return tB - tA;
    })
    .slice(0, 6);
}

export async function saveSafetyBackupAsync(games: Game[]): Promise<void> {
  const cleanGames = games.filter(g => !isDemoGame(g));
  if (isIndexedDBSupported()) {
    const ok = await idbSet(IDB_KEYS.GAMES_BACKUP_SAFETY, cleanGames);
    if (ok) {
      try {
        localStorage.removeItem('basketstats_matches_backup_safety');
      } catch {}
      return;
    }
  }
  try {
    localStorage.setItem('basketstats_matches_backup_safety', JSON.stringify(buildCompactBootMirror(cleanGames)));
  } catch {}
}

function writeLibraryToStorage(cleanGames: Game[], includeSafetyBackup: boolean): void {
  const now = Date.now();
  const shouldWriteSafety = includeSafetyBackup || now - lastSafetyBackupWriteAt > 30000;

  if (isIndexedDBSupported()) {
    const persistToIdb = async () => {
      // Wait for boot hydration before writing full library so we never overwrite older IDB matches
      if (!isIdbLibraryHydrated) {
        await hydrateLibraryFromIndexedDB();
        // Merge cleanGames on top of whatever was hydrated
        const map = new Map<string, Game>();
        (cachedLibraryGames || []).forEach(g => map.set(g.id, g));
        cleanGames.forEach(g => {
          const ex = map.get(g.id);
          map.set(g.id, ex ? resolveFreshestMatch(g, ex) : g);
        });
        const merged = Array.from(map.values()).filter(g => !isDemoGame(g));
        cachedLibraryGames = merged;
        await idbSet(IDB_KEYS.GAMES_LIBRARY, merged);
        if (shouldWriteSafety) {
          lastSafetyBackupWriteAt = Date.now();
          await idbSet(IDB_KEYS.GAMES_BACKUP_SAFETY, merged);
        }
        return;
      }

      const ok = await idbSet(IDB_KEYS.GAMES_LIBRARY, cleanGames);
      if (ok) {
        if (shouldWriteSafety) {
          lastSafetyBackupWriteAt = Date.now();
          await idbSet(IDB_KEYS.GAMES_BACKUP_SAFETY, cleanGames);
        }
        try {
          localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(buildCompactBootMirror(cleanGames)));
          localStorage.setItem(LIBRARY_INITIALIZED_KEY, 'true');
          localStorage.removeItem('basketstats_matches_backup_safety');
        } catch {}
      }
    };
    void persistToIdb();
    return;
  }

  try {
    const serialized = JSON.stringify(cleanGames);
    localStorage.setItem(LIBRARY_STORAGE_KEY, serialized);
    localStorage.setItem(LIBRARY_INITIALIZED_KEY, 'true');
    if (shouldWriteSafety) {
      localStorage.setItem('basketstats_matches_backup_safety', serialized);
      lastSafetyBackupWriteAt = now;
    }
  } catch (e) {
    console.error('Error saving games library to storage:', e);
  }
}

export async function hydrateLibraryFromIndexedDB(): Promise<Game[]> {
  if (idbLibraryHydrationPromise) return idbLibraryHydrationPromise;

  idbLibraryHydrationPromise = (async () => {
    try {
      const syncLocal = getSavedGamesFromStorage();
      if (!isIndexedDBSupported()) {
        isIdbLibraryHydrated = true;
        return syncLocal;
      }

      const [idbMain, idbSafety] = await Promise.all([
        idbGet<Game[]>(IDB_KEYS.GAMES_LIBRARY),
        idbGet<Game[]>(IDB_KEYS.GAMES_BACKUP_SAFETY),
      ]);

      let legacySafety: Game[] = [];
      try {
        const rawSafety = localStorage.getItem('basketstats_matches_backup_safety');
        if (rawSafety) {
          const parsed = JSON.parse(rawSafety);
          if (Array.isArray(parsed)) legacySafety = parsed;
        }
      } catch {}

      const tombstones = new Set(getDeletedTombstones());
      const mergedMap = new Map<string, Game>();

      const ingest = (list: Game[] | null | undefined) => {
        if (!Array.isArray(list)) return;
        list.forEach((g) => {
          if (!g || !g.id || tombstones.has(g.id) || !isAllowedOfficialOrUserGame(g)) return;
          const existing = mergedMap.get(g.id);
          if (!existing) {
            mergedMap.set(g.id, g);
          } else {
            mergedMap.set(g.id, resolveFreshestMatch(existing, g));
          }
        });
      };

      ingest(idbSafety);
      ingest(legacySafety);
      ingest(idbMain);
      ingest(syncLocal);
      if (cachedLibraryGames) {
        ingest(cachedLibraryGames);
      }

      const merged = Array.from(mergedMap.values()).filter(g => !isDemoGame(g));
      cachedLibraryGames = merged;
      isIdbLibraryHydrated = true;

      const savedOk = await idbSet(IDB_KEYS.GAMES_LIBRARY, merged);
      if (savedOk) {
        await idbSet(IDB_KEYS.GAMES_BACKUP_SAFETY, merged);
        lastSafetyBackupWriteAt = Date.now();
        try {
          // Shrink localStorage footprint to compact recent boot cache and drop duplicate 3.7MB backup
          localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(buildCompactBootMirror(merged)));
          localStorage.setItem(LIBRARY_INITIALIZED_KEY, 'true');
          localStorage.removeItem('basketstats_matches_backup_safety');
        } catch {}
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('basketstats-library-updated', { detail: { updated: merged } })
        );
      }
      return [...merged];
    } catch {
      isIdbLibraryHydrated = true;
      return getSavedGamesFromStorage();
    }
  })();

  return idbLibraryHydrationPromise;
}

export function flushPendingLibraryStorageWrite(): void {
  if (pendingLibraryWriteTimer) {
    clearTimeout(pendingLibraryWriteTimer);
    pendingLibraryWriteTimer = null;
  }
  if (pendingLibraryGamesToWrite) {
    const toWrite = pendingLibraryGamesToWrite;
    pendingLibraryGamesToWrite = null;
    writeLibraryToStorage(toWrite, true);
  }
}

export function getSavedGamesFromStorage(): Game[] {
  // If explicitly requested fresh slate (for new subscribers / clean shared links)
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('fresh') === '1' || params.get('clean') === '1') {
      return [];
    }
  }

  if (cachedLibraryGames !== null) {
    return [...cachedLibraryGames];
  }

  const ensureSeniorMatchPresent = (list: Game[]): Game[] => {
    try {
      const tombstones = new Set(getDeletedTombstones());
      const alreadySeeded = localStorage.getItem(SENIOR_MATCH_SEEDED_KEY) === 'true';
      const existing = list.find(g => g.id === BRAFA_VS_TURO_SENIOR_GAME.id);
      const isEmptyStub =
        existing &&
        (existing.events?.length || 0) === 0 &&
        (existing.homeScore || 0) === 0 &&
        (existing.awayScore || 0) === 0;

      if (!tombstones.has(BRAFA_VS_TURO_SENIOR_GAME.id) && ((!alreadySeeded && !existing) || isEmptyStub)) {
        const filtered = list.filter(g => g.id !== BRAFA_VS_TURO_SENIOR_GAME.id);
        const updated = [BRAFA_VS_TURO_SENIOR_GAME, ...filtered];
        localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(buildCompactBootMirror(updated)));
        localStorage.setItem(SENIOR_MATCH_SEEDED_KEY, 'true');
        return updated;
      }
      if (existing && !isEmptyStub && !alreadySeeded) {
        localStorage.setItem(SENIOR_MATCH_SEEDED_KEY, 'true');
      }
    } catch {}
    return list;
  };

  // Non-master users / subscribers always start with an empty match list until they play/record matches
  if (!isMasterAdmin()) {
    try {
      const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
      if (!raw) {
        cachedLibraryGames = ensureSeniorMatchPresent([]);
        return [...cachedLibraryGames];
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const tombstones = new Set(getDeletedTombstones());
        const clean = parsed.filter(g => isAllowedOfficialOrUserGame(g) && !tombstones.has(g.id));
        cachedLibraryGames = ensureSeniorMatchPresent(clean);
        return [...cachedLibraryGames];
      }
    } catch {
      return [];
    }
    cachedLibraryGames = ensureSeniorMatchPresent([]);
    return [...cachedLibraryGames];
  }

  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (raw === null) {
      // First time initialization for Master user only if not initialized before
      const isInit = localStorage.getItem(LIBRARY_INITIALIZED_KEY);
      if (!isInit) {
        const curated = ensureSeniorMatchPresent(getCuratedBrafaInfantilMatches());
        localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(curated));
        localStorage.setItem(LIBRARY_INITIALIZED_KEY, 'true');
        cachedLibraryGames = curated;
        return [...cachedLibraryGames];
      }
      cachedLibraryGames = ensureSeniorMatchPresent([]);
      return [...cachedLibraryGames];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      // Filter out any deleted tombstones or demo mock games
      const tombstones = new Set(getDeletedTombstones());
      const cleanGames = parsed.filter(g => isAllowedOfficialOrUserGame(g) && !tombstones.has(g.id));
      if (cleanGames.length !== parsed.length) {
        localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(buildCompactBootMirror(cleanGames)));
      }
      cachedLibraryGames = ensureSeniorMatchPresent(cleanGames);
      return [...cachedLibraryGames];
    }
    cachedLibraryGames = ensureSeniorMatchPresent([]);
    return [...cachedLibraryGames];
  } catch (e) {
    console.error('Error loading games library from storage:', e);
    return [];
  }
}

export function purgeAllGamesFromLibrary(): Game[] {
  const current = getSavedGamesFromStorage();
  current.forEach(g => {
    if (g.id) {
      addDeletedTombstone(g.id);
      deleteMatchFromCloud(g.id);
      try {
        fetch('/api/sync/match/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ matchId: g.id }),
        }).catch(() => {});
      } catch {}
    }
  });
  if (pendingLibraryWriteTimer) {
    clearTimeout(pendingLibraryWriteTimer);
    pendingLibraryWriteTimer = null;
  }
  pendingLibraryGamesToWrite = null;
  cachedLibraryGames = [];
  isIdbLibraryHydrated = true;
  if (isIndexedDBSupported()) {
    void idbSet(IDB_KEYS.GAMES_LIBRARY, []);
    void idbSet(IDB_KEYS.GAMES_BACKUP_SAFETY, []);
  }
  try {
    localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify([]));
    localStorage.setItem(LIBRARY_INITIALIZED_KEY, 'true');
    localStorage.removeItem('basketstats_matches_backup_safety');
  } catch {}
  return [];
}

export function saveGamesToStorage(
  games: Game[],
  options: { defer?: boolean; includeSafetyBackup?: boolean } = {}
): void {
  try {
    const cleanGames = games.filter(g => !isDemoGame(g));
    cachedLibraryGames = cleanGames;

    if (options.defer && typeof window !== 'undefined') {
      pendingLibraryGamesToWrite = cleanGames;
      if (!pendingLibraryWriteTimer) {
        pendingLibraryWriteTimer = setTimeout(() => {
          pendingLibraryWriteTimer = null;
          const toWrite = pendingLibraryGamesToWrite;
          pendingLibraryGamesToWrite = null;
          if (!toWrite) return;
          writeLibraryToStorage(toWrite, Boolean(options.includeSafetyBackup));
        }, 1200);
      }
      return;
    }

    if (pendingLibraryWriteTimer) {
      clearTimeout(pendingLibraryWriteTimer);
      pendingLibraryWriteTimer = null;
    }
    pendingLibraryGamesToWrite = null;
    writeLibraryToStorage(cleanGames, options.includeSafetyBackup !== false);
  } catch (e) {
    console.error('Error saving games library to storage:', e);
  }
}

export const saveAllGamesToStorage = saveGamesToStorage;

export function resolveGameTeamAssignment(game: Game): Game {
  const gameToSave: Game = {
    ...game,
    updatedAt: game.updatedAt || new Date().toISOString(),
  };

  if (!gameToSave.category || !gameToSave.category.trim()) {
    gameToSave.category = getGameCategory(gameToSave);
  }

  try {
    const raw =
      localStorage.getItem('basketstats_registered_teams_v2') ||
      localStorage.getItem('basketstats_teams_v1');
    const activeTeamId = localStorage.getItem('basketstats_active_team_id_v2') || undefined;
    if (raw) {
      const teams: TeamProfile[] = JSON.parse(raw);
      if (Array.isArray(teams) && teams.length > 0) {
        const hasValidRegisteredTeam = Boolean(
          gameToSave.teamId && teams.some(t => t.id === gameToSave.teamId)
        );
        if (!hasValidRegisteredTeam) {
          const resolved = resolveOwningTeamForGame(gameToSave, teams, activeTeamId);
          if (resolved) {
            gameToSave.teamId = resolved.id;
            if (!gameToSave.category?.trim() && resolved.category) {
              gameToSave.category = resolved.category;
            }
            if (!gameToSave.homeTeamLogo && resolved.logo) {
              gameToSave.homeTeamLogo = resolved.logo;
            }
            if (!gameToSave.homeTeamColor && resolved.primaryColor) {
              gameToSave.homeTeamColor = resolved.primaryColor;
            }
            if (
              !gameToSave.homeTeamName ||
              gameToSave.homeTeamName.trim().toLowerCase() === 'local' ||
              gameToSave.homeTeamName.trim().toLowerCase() === 'equipo local'
            ) {
              gameToSave.homeTeamName = resolved.name;
            }
          }
        }
      }
    }
  } catch {}

  return gameToSave;
}

export function resolveFreshestMatch(primary: Game, secondary?: Game | null): Game {
  if (!secondary || !secondary.id || !primary.id || secondary.id.toLowerCase() !== primary.id.toLowerCase()) {
    return primary;
  }

  const pUpdated = primary.updatedAt ? new Date(primary.updatedAt).getTime() : 0;
  const sUpdated = secondary.updatedAt ? new Date(secondary.updatedAt).getTime() : 0;

  if (sUpdated > pUpdated && pUpdated > 0) {
    return secondary;
  }
  if (pUpdated > sUpdated && sUpdated > 0) {
    return primary;
  }

  if (secondary.status === 'finished' && primary.status !== 'finished') {
    return secondary;
  }
  if (primary.status === 'finished' && secondary.status !== 'finished') {
    return primary;
  }

  const pEvents = primary.events?.length || 0;
  const sEvents = secondary.events?.length || 0;
  if (sEvents !== pEvents) {
    return sEvents > pEvents ? secondary : primary;
  }

  const pScore = (primary.homeScore || 0) + (primary.awayScore || 0);
  const sScore = (secondary.homeScore || 0) + (secondary.awayScore || 0);
  if (sScore !== pScore) {
    return sScore > pScore ? secondary : primary;
  }

  const pMins = (primary.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
  const sMins = (secondary.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
  if (sMins !== pMins) {
    return sMins > pMins ? secondary : primary;
  }

  if ((secondary.currentQuarter || 1) !== (primary.currentQuarter || 1)) {
    return (secondary.currentQuarter || 1) > (primary.currentQuarter || 1) ? secondary : primary;
  }

  return secondary.currentSecondsRemaining < primary.currentSecondsRemaining ? secondary : primary;
}

export function upsertLibraryMatchSyncOnly(game: Game): void {
  if (!game || !game.id || isDemoGame(game)) return;
  try {
    const resolved = resolveGameTeamAssignment(game);
    const library = getSavedGamesFromStorage();
    const idx = library.findIndex(g => g.id === resolved.id);
    let updated: Game[];
    if (idx >= 0) {
      updated = [...library];
      updated[idx] = resolved;
    } else {
      updated = [resolved, ...library];
    }
    const isFinished = resolved.status === 'finished';
    saveGamesToStorage(updated, { defer: !isFinished, includeSafetyBackup: isFinished });
    saveSnapshotToVault(resolved);
  } catch {}
}

/**
 * Recovers any finished (or recorded) matches that might be stranded only in the snapshot vault
 * (and not tombstoned as deleted) directly into the main library and their corresponding team.
 */
export function recoverFinishedVaultMatchesToLibrary(): Game[] {
  try {
    const snapshots = getVaultSnapshots();
    if (!snapshots || snapshots.length === 0) {
      return getSavedGamesFromStorage();
    }

    const tombstones = new Set(getDeletedTombstones());
    const library = getSavedGamesFromStorage();
    const libMap = new Map<string, Game>(library.map(g => [g.id, g]));
    let changed = false;

    snapshots.forEach(snap => {
      const g = snap?.gameData;
      if (!g || !g.id || isDemoGame(g) || tombstones.has(g.id)) return;
      const snapMinutes = (g.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
      const hasFinishedOrStats =
        g.status === 'finished' ||
        (Array.isArray(g.events) && g.events.length > 0) ||
        (g.homeScore || 0) > 0 ||
        (g.awayScore || 0) > 0 ||
        snapMinutes > 0;
      if (!hasFinishedOrStats) return;

      const resolved = resolveGameTeamAssignment(g);
      const existing = libMap.get(resolved.id);
      if (!existing) {
        libMap.set(resolved.id, resolved);
        changed = true;
      } else {
        const snapEvents = resolved.events?.length || 0;
        const exEvents = existing.events?.length || 0;
        const snapUpdated = resolved.updatedAt ? new Date(resolved.updatedAt).getTime() : 0;
        const exUpdated = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
        const exMinutes = (existing.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
        const isEmptyExisting =
          exEvents === 0 && (existing.homeScore || 0) === 0 && (existing.awayScore || 0) === 0 && exMinutes === 0;

        if (isEmptyExisting) {
          libMap.set(resolved.id, resolved);
          changed = true;
        } else if (
          resolved.status === 'finished' &&
          existing.status !== 'finished' &&
          snapEvents >= exEvents &&
          (!exUpdated || snapUpdated >= exUpdated)
        ) {
          libMap.set(resolved.id, resolved);
          changed = true;
        } else if (snapUpdated > exUpdated && (snapEvents > exEvents || snapMinutes > exMinutes)) {
          libMap.set(resolved.id, resolved);
          changed = true;
        }
      }
    });

    if (changed) {
      const merged = Array.from(libMap.values());
      saveGamesToStorage(merged);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('basketstats-library-updated', { detail: { updated: merged } }));
      }
      return merged;
    }
    return library;
  } catch {
    return getSavedGamesFromStorage();
  }
}

export function saveOrUpdateGameInLibrary(game: Game): Game[] {
  // Do not save demo or empty unplayed placeholder games
  if (isDemoGame(game)) {
    return getSavedGamesFromStorage();
  }
  const gameToSave = resolveGameTeamAssignment(game);
  // If match was explicitly saved/closed, ensure it isn't blocked by an old tombstone
  if (gameToSave.id) {
    removeDeletedTombstone(gameToSave.id);
  }
  const library = getSavedGamesFromStorage();
  const index = library.findIndex(g => g.id === gameToSave.id);
  let updated: Game[];
  if (index >= 0) {
    updated = [...library];
    updated[index] = gameToSave;
  } else {
    updated = [gameToSave, ...library];
  }
  const isFinished = gameToSave.status === 'finished';
  saveGamesToStorage(updated, { defer: !isFinished, includeSafetyBackup: isFinished });
  saveSnapshotToVault(gameToSave);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('basketstats-library-updated', {
        detail: { updated, savedGame: gameToSave },
      })
    );
    import('../lib/syncEngine')
      .then(({ syncEngine }) => {
        syncEngine.saveAndSyncMatch(gameToSave, { immediate: true, skipLocalLibrarySave: true });
      })
      .catch(() => {
        syncMatchToCloud(gameToSave);
      });
  } else {
    syncMatchToCloud(gameToSave);
  }

  // Automatically sync match & stats with Coach Pinety when match is finished
  if (gameToSave.status === 'finished') {
    import('./pinetySync')
      .then(({ sendMatchToCoachPinety }) => {
        sendMatchToCoachPinety(gameToSave, { isAutomatic: true }).catch(() => {});
      })
      .catch(() => {});
  }

  return updated;
}

export const saveGameToLibrary = saveOrUpdateGameInLibrary;

export const TRASH_STORAGE_KEY = 'basketstats_trash_games_v1';
export const TOMBSTONES_STORAGE_KEY = 'basketstats_deleted_tombstones_v1';

export function getTrashedGamesFromStorage(): Game[] {
  try {
    const raw = localStorage.getItem(TRASH_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    console.error('Error reading trashed games from storage:', e);
    return [];
  }
}

export function saveTrashedGamesToStorage(trashed: Game[]): void {
  try {
    localStorage.setItem(TRASH_STORAGE_KEY, JSON.stringify(trashed));
  } catch (e) {
    console.error('Error saving trashed games to storage:', e);
  }
}

export function getDeletedTombstones(): string[] {
  try {
    const raw = localStorage.getItem(TOMBSTONES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addDeletedTombstone(gameId: string): void {
  try {
    const current = getDeletedTombstones();
    if (!current.includes(gameId)) {
      localStorage.setItem(TOMBSTONES_STORAGE_KEY, JSON.stringify([...current, gameId]));
    }
  } catch {}
}

export function removeDeletedTombstone(gameId: string): void {
  try {
    const current = getDeletedTombstones().filter(id => id !== gameId);
    localStorage.setItem(TOMBSTONES_STORAGE_KEY, JSON.stringify(current));
  } catch {}
}

export function deleteGameFromLibrary(gameId: string): Game[] {
  const library = getSavedGamesFromStorage();
  const gameToDelete = library.find(g => g.id === gameId);
  const updated = library.filter(g => g.id !== gameId);

  saveGamesToStorage(updated, { defer: false, includeSafetyBackup: true });

  // Move to trash so it can be restored if needed
  if (gameToDelete) {
    const trashed = getTrashedGamesFromStorage().filter(g => g.id !== gameId);
    saveTrashedGamesToStorage([{ ...gameToDelete, deletedAt: new Date().toISOString() as any }, ...trashed]);
  }

  // Add tombstone so it never resurrects from cloud / server sync
  addDeletedTombstone(gameId);

  // Notify server & cloud to remove
  try {
    fetch(`/api/sync/match/${encodeURIComponent(gameId)}`, {
      method: 'DELETE',
    }).catch(() => {});
    fetch('/api/sync/match/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matchId: gameId }),
    }).catch(() => {});
  } catch {}

  deleteMatchFromCloud(gameId);
  return updated;
}

export function restoreGameFromTrash(gameId: string): { updatedLibrary: Game[]; restoredGame: Game | null } {
  const trashed = getTrashedGamesFromStorage();
  const gameToRestore = trashed.find(g => g.id === gameId);
  const remainingTrash = trashed.filter(g => g.id !== gameId);
  saveTrashedGamesToStorage(remainingTrash);

  // Remove from tombstones so it can sync again
  removeDeletedTombstone(gameId);

  if (!gameToRestore) {
    return { updatedLibrary: getSavedGamesFromStorage(), restoredGame: null };
  }

  const cleanGame = { ...gameToRestore };
  delete (cleanGame as any).deletedAt;

  const library = getSavedGamesFromStorage();
  const updatedLibrary = [cleanGame, ...library.filter(g => g.id !== gameId)];
  saveGamesToStorage(updatedLibrary);

  // Resync to cloud and server
  syncMatchToCloud(cleanGame);
  try {
    fetch('/api/sync/match', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match: cleanGame }),
    }).catch(() => {});
  } catch {}

  return { updatedLibrary, restoredGame: cleanGame };
}

export function permanentlyDeleteFromTrash(gameId: string): Game[] {
  const trashed = getTrashedGamesFromStorage().filter(g => g.id !== gameId);
  saveTrashedGamesToStorage(trashed);
  addDeletedTombstone(gameId);
  deleteMatchFromCloud(gameId);
  return trashed;
}

export function clearAllGamesFromLibrary(): Game[] {
  const library = getSavedGamesFromStorage();
  if (pendingLibraryWriteTimer) {
    clearTimeout(pendingLibraryWriteTimer);
    pendingLibraryWriteTimer = null;
  }
  pendingLibraryGamesToWrite = null;
  cachedLibraryGames = [];
  isIdbLibraryHydrated = true;
  if (isIndexedDBSupported()) {
    void idbSet(IDB_KEYS.GAMES_LIBRARY, []);
    void idbSet(IDB_KEYS.GAMES_BACKUP_SAFETY, []);
  }
  try {
    localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify([]));
    localStorage.setItem(LIBRARY_INITIALIZED_KEY, 'true');
    localStorage.removeItem('basketstats_matches_backup_safety');
  } catch (e) {
    console.error('Error clearing library:', e);
  }
  library.forEach(g => {
    addDeletedTombstone(g.id);
    deleteMatchFromCloud(g.id);
  });
  return [];
}

export function mergeCloudMatches(cloudMatches: Game[]): Game[] {
  const tombstones = getDeletedTombstones();
  const cleanCloudMatches = cloudMatches.filter(m => {
    if (tombstones.includes(m.id)) {
      return false;
    }
    if (isDemoGame(m)) {
      deleteMatchFromCloud(m.id);
      return false;
    }
    return true;
  });

  const localMatches = getSavedGamesFromStorage();
  const hasUserMatches = localMatches.some(lm => !CURATED_INITIAL_GAME_IDS.has(lm.id));
  const localHasCurated = new Set(localMatches.filter(lm => CURATED_INITIAL_GAME_IDS.has(lm.id)).map(lm => lm.id));

  const mergedMap = new Map<string, Game>();
  localMatches.forEach(m => mergedMap.set(m.id, m));
  cleanCloudMatches.forEach(m => {
    // If the user has recorded or imported real matches, do not resurrect missing initial curated matches
    if (hasUserMatches && CURATED_INITIAL_GAME_IDS.has(m.id) && !localHasCurated.has(m.id)) {
      return;
    }
    const existing = mergedMap.get(m.id);
    // Protect games against data regression: Never replace a game that has more events/data with an empty or fewer-events game!
    if (existing) {
      const isSpectatorDevice = getDeviceRole() === 'spectator' || getDeviceRole() === 'monitor';
      const localEvents = existing.events?.length || 0;
      const cloudEvents = m.events?.length || 0;
      const cloudUpdated = m.updatedAt ? new Date(m.updatedAt).getTime() : 0;
      const localUpdated = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;

      // On spectator / monitor devices, always pick the strictly freshest cloud/server state
      if (isSpectatorDevice) {
        mergedMap.set(m.id, resolveFreshestMatch(existing, m));
      } else if (localEvents > cloudEvents) {
        // ABSOLUTE ANTI-REGRESSION: Never discard a local match with more recorded plays/quarters!
        mergedMap.set(m.id, existing);
      } else if (cloudEvents > localEvents) {
        mergedMap.set(m.id, m);
      } else {
        // Equal event count: finished status takes precedence over live
        if (existing.status === 'finished' && m.status !== 'finished') {
          mergedMap.set(m.id, existing);
        } else if (m.status === 'finished' && existing.status !== 'finished') {
          mergedMap.set(m.id, m);
        } else {
          // Equal status: pick one with higher score, more minutes played, or strictly newer timestamp
          const localScore = (existing.homeScore || 0) + (existing.awayScore || 0);
          const cloudScore = (m.homeScore || 0) + (m.awayScore || 0);
          const localMins = (existing.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
          const cloudMins = (m.players || []).reduce((acc, p) => acc + (p.minutesPlayedSeconds || 0), 0);
          if (cloudScore > localScore) {
            mergedMap.set(m.id, m);
          } else if (localScore > cloudScore) {
            mergedMap.set(m.id, existing);
          } else if (localMins > cloudMins) {
            mergedMap.set(m.id, existing);
          } else if (cloudMins > localMins) {
            mergedMap.set(m.id, m);
          } else if (cloudUpdated > localUpdated && localUpdated > 0) {
            mergedMap.set(m.id, m);
          } else {
            // Preserve local recorder copy by default on ties so un-synced local edits never regress
            mergedMap.set(m.id, existing);
          }
        }
      }
    } else {
      mergedMap.set(m.id, m);
    }
  });

  const merged = Array.from(mergedMap.values()).filter(m => !isDemoGame(m));
  saveGamesToStorage(merged, { defer: false, includeSafetyBackup: true });
  return merged;
}

export async function syncMatchesFromCloud(): Promise<Game[]> {
  const incomingMatches: Game[] = [];

  // 1. Fetch from Express Server database (/api/sync/all) with 8s timeout
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    const res = await fetch('/api/sync/all', { signal: controller.signal });
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.matches) && data.matches.length > 0) {
        incomingMatches.push(...data.matches);
      }
    }
  } catch (err) {
    console.warn('Sync matches from server note (offline or timeout):', err);
  }

  // 2. Fetch from Firebase Firestore (bounded by 6s timeout)
  try {
    const cloudMatches = await fetchAllMatchesFromCloud();
    if (Array.isArray(cloudMatches) && cloudMatches.length > 0) {
      incomingMatches.push(...cloudMatches);
    }
  } catch (err) {
    console.warn('Sync matches from Firestore note:', err);
  }

  if (incomingMatches.length > 0) {
    return mergeCloudMatches(incomingMatches);
  }
  return getSavedGamesFromStorage();
}

/**
 * Helper to get or infer the category for any game
 */
export function getGameCategory(game: Game): string {
  if (game.category && game.category.trim()) return game.category.trim();
  try {
    const raw = localStorage.getItem('basketstats_registered_teams_v2') || localStorage.getItem('basketstats_teams_v1');
    if (raw) {
      const teams = JSON.parse(raw);
      if (Array.isArray(teams)) {
        if (game.teamId) {
          const t = teams.find(team => team.id === game.teamId);
          if (t?.category && t.category.trim()) return t.category.trim();
        }
        if (game.homeTeamName) {
          const matchingTeams = teams.filter(
            team => team.name?.toLowerCase().trim() === game.homeTeamName?.toLowerCase().trim()
          );
          if (matchingTeams.length === 1) {
            if (matchingTeams[0].category && matchingTeams[0].category.trim()) {
              return matchingTeams[0].category.trim();
            }
          } else if (matchingTeams.length > 1) {
            const gameText = `${game.title || ''} ${game.homeTeamName || ''} ${game.category || ''}`.toLowerCase();
            const byFamily = matchingTeams.find(t => {
              const catLower = (t.category || '').toLowerCase();
              return catLower && gameText.includes(catLower);
            });
            if (byFamily?.category && byFamily.category.trim()) {
              return byFamily.category.trim();
            }
          }
        }
      }
    }
  } catch {}
  return 'Senior Masculino';
}

/**
 * Extract all unique categories present in a list of games and registered teams
 */
export function getAllCategoriesFromGames(games: Game[]): string[] {
  const map = new Map<string, string>(); // lowercase -> display string

  // Read teams from storage as well
  try {
    const raw = localStorage.getItem('basketstats_registered_teams_v2') || localStorage.getItem('basketstats_teams_v1');
    if (raw) {
      const teams = JSON.parse(raw);
      if (Array.isArray(teams)) {
        teams.forEach(t => {
          if (t.category && t.category.trim()) {
            const cat = t.category.trim();
            if (!map.has(cat.toLowerCase())) {
              map.set(cat.toLowerCase(), cat);
            }
          }
        });
      }
    }
  } catch {}

  games.forEach(g => {
    const cat = getGameCategory(g);
    if (cat && cat.trim() && !map.has(cat.toLowerCase().trim())) {
      map.set(cat.toLowerCase().trim(), cat.trim());
    }
  });

  if (map.size === 0) {
    map.set('senior masculino', 'Senior Masculino');
  }

  return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * Calculates aggregated season and multi-match stats for an entire set of games,
 * optionally filtered by category.
 */
export function calculateSeasonStats(
  allGames: Game[],
  filterCategory?: string
): SeasonAggregatedStats {
  const games = filterCategory && filterCategory !== 'ALL'
    ? allGames.filter(g => getGameCategory(g).toLowerCase().trim() === filterCategory.toLowerCase().trim())
    : allGames;

  if (!games || games.length === 0) {
    return {
      totalGames: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      streak: '-',
      pointsScoredTotal: 0,
      pointsScoredAvg: 0,
      pointsConcededTotal: 0,
      pointsConcededAvg: 0,
      pointDiffTotal: 0,
      pointDiffAvg: 0,
      twoPointsMade: 0,
      twoPointsAttempted: 0,
      twoPointsPercentage: 0,
      threePointsMade: 0,
      threePointsAttempted: 0,
      threePointsPercentage: 0,
      freeThrowsMade: 0,
      freeThrowsAttempted: 0,
      freeThrowsPercentage: 0,
      fieldGoalsMade: 0,
      fieldGoalsAttempted: 0,
      fieldGoalsPercentage: 0,
      offensiveRebounds: 0,
      defensiveRebounds: 0,
      totalRebounds: 0,
      reboundsAvg: 0,
      assists: 0,
      assistsAvg: 0,
      steals: 0,
      stealsAvg: 0,
      turnovers: 0,
      turnoversAvg: 0,
      astToRatio: 0,
      blocks: 0,
      foulsPersonal: 0,
      foulsDrawn: 0,
      efficiencyAvg: 0,
      playersAccumulated: [],
    };
  }

  let wins = 0;
  let losses = 0;
  let pointsScoredTotal = 0;
  let pointsConcededTotal = 0;

  let twoPointsMade = 0;
  let twoPointsAttempted = 0;
  let threePointsMade = 0;
  let threePointsAttempted = 0;
  let freeThrowsMade = 0;
  let freeThrowsAttempted = 0;

  let offensiveRebounds = 0;
  let defensiveRebounds = 0;
  let totalRebounds = 0;
  let assists = 0;
  let steals = 0;
  let turnovers = 0;
  let blocks = 0;
  let foulsPersonal = 0;
  let foulsDrawn = 0;
  let efficiencyTotal = 0;

  const playerStatsMap = new Map<string, PlayerAccumulatedStats>();

  // Streak tracking (sorted by date/timestamp)
  let streakType: 'W' | 'L' | null = null;
  let streakCount = 0;

  games.forEach((game, gIdx) => {
    const isWin = game.homeScore > game.awayScore;
    if (isWin) wins++;
    else losses++;

    if (gIdx === 0) {
      streakType = isWin ? 'W' : 'L';
      streakCount = 1;
    } else if (streakType === (isWin ? 'W' : 'L')) {
      streakCount++;
    }

    pointsScoredTotal += game.homeScore;
    pointsConcededTotal += game.awayScore;

    const teamBox = calculateTeamStats(game.players, game.events, game.homeTeamName);
    twoPointsMade += teamBox.twoPointsMade;
    twoPointsAttempted += teamBox.twoPointsAttempted;
    threePointsMade += teamBox.threePointsMade;
    threePointsAttempted += teamBox.threePointsAttempted;
    freeThrowsMade += teamBox.freeThrowsMade;
    freeThrowsAttempted += teamBox.freeThrowsAttempted;

    offensiveRebounds += teamBox.offensiveRebounds;
    defensiveRebounds += teamBox.defensiveRebounds;
    totalRebounds += teamBox.totalRebounds;
    assists += teamBox.assists;
    steals += teamBox.steals;
    turnovers += teamBox.turnovers;
    blocks += teamBox.blocks;
    foulsPersonal += teamBox.foulsPersonal;
    foulsDrawn += teamBox.foulsDrawn;
    efficiencyTotal += teamBox.efficiency;

    // Per-player aggregation
    game.players.forEach(p => {
      const pBox = calculatePlayerStats(p, game.events);
      const key = p.id ? p.id : `num_${p.number}_${p.name.toLowerCase().trim()}`;
      
      const existing = playerStatsMap.get(key) || {
        playerId: p.id || key,
        playerNumber: p.number,
        playerName: p.name,
        position: p.position,
        gamesPlayed: 0,
        pointsTotal: 0,
        pointsAvg: 0,
        twoPointsMade: 0,
        twoPointsAttempted: 0,
        twoPointsPercentage: 0,
        threePointsMade: 0,
        threePointsAttempted: 0,
        threePointsPercentage: 0,
        freeThrowsMade: 0,
        freeThrowsAttempted: 0,
        freeThrowsPercentage: 0,
        fieldGoalsMade: 0,
        fieldGoalsAttempted: 0,
        fieldGoalsPercentage: 0,
        offensiveRebounds: 0,
        defensiveRebounds: 0,
        totalRebounds: 0,
        reboundsAvg: 0,
        assists: 0,
        assistsAvg: 0,
        steals: 0,
        stealsAvg: 0,
        turnovers: 0,
        turnoversAvg: 0,
        blocks: 0,
        blocksReceived: 0,
        foulsPersonal: 0,
        foulsDrawn: 0,
        efficiencyTotal: 0,
        efficiencyAvg: 0,
        plusMinusTotal: 0,
        minutesPlayedTotalSeconds: 0,
        minutesAvg: '00:00',
      };

      if (p.name && existing.playerName !== p.name && !p.name.startsWith('Jugador #')) {
        existing.playerName = p.name;
      }
      if (p.position) {
        existing.position = p.position;
      }

      existing.gamesPlayed += 1;
      existing.minutesPlayedTotalSeconds = (existing.minutesPlayedTotalSeconds || 0) + (p.minutesPlayedSeconds || 0);
      existing.pointsTotal += pBox.points;
      existing.twoPointsMade += pBox.twoPointsMade;
      existing.twoPointsAttempted += pBox.twoPointsAttempted;
      existing.threePointsMade += pBox.threePointsMade;
      existing.threePointsAttempted += pBox.threePointsAttempted;
      existing.freeThrowsMade += pBox.freeThrowsMade;
      existing.freeThrowsAttempted += pBox.freeThrowsAttempted;
      existing.fieldGoalsMade += pBox.fieldGoalsMade;
      existing.fieldGoalsAttempted += pBox.fieldGoalsAttempted;
      existing.offensiveRebounds += pBox.offensiveRebounds;
      existing.defensiveRebounds += pBox.defensiveRebounds;
      existing.totalRebounds += pBox.totalRebounds;
      existing.assists += pBox.assists;
      existing.steals += pBox.steals;
      existing.turnovers += pBox.turnovers;
      existing.blocks += pBox.blocks;
      existing.blocksReceived += pBox.blocksReceived;
      existing.foulsPersonal += pBox.foulsPersonal;
      existing.foulsDrawn += pBox.foulsDrawn;
      existing.efficiencyTotal += pBox.efficiency;
      existing.plusMinusTotal += pBox.plusMinus;

      // Track categories and teams
      if (!existing.categories) existing.categories = [];
      const gameCat = getGameCategory(game);
      if (gameCat && !existing.categories.includes(gameCat)) {
        existing.categories.push(gameCat);
      }

      if (!existing.teamNames) existing.teamNames = [];
      if (game.homeTeamName && !existing.teamNames.includes(game.homeTeamName)) {
        existing.teamNames.push(game.homeTeamName);
      }

      // Track individual match log
      if (!existing.matchLog) existing.matchLog = [];
      existing.matchLog.push({
        gameId: game.id,
        date: game.date,
        opponent: game.awayTeamName,
        points: pBox.points,
        twoPointsMade: pBox.twoPointsMade,
        twoPointsAttempted: pBox.twoPointsAttempted,
        threePointsMade: pBox.threePointsMade,
        threePointsAttempted: pBox.threePointsAttempted,
        freeThrowsMade: pBox.freeThrowsMade,
        freeThrowsAttempted: pBox.freeThrowsAttempted,
        rebounds: pBox.totalRebounds,
        assists: pBox.assists,
        steals: pBox.steals,
        turnovers: pBox.turnovers,
        blocks: pBox.blocks,
        fouls: pBox.foulsPersonal,
        efficiency: pBox.efficiency,
        plusMinus: pBox.plusMinus,
        minutes: pBox.minutesPlayedFormatted,
        result: isWin ? 'W' : 'L',
      });

      playerStatsMap.set(key, existing);
    });
  });

  const totalGames = games.length;
  const winRate = totalGames > 0 ? Math.round((wins / totalGames) * 100) : 0;
  const streak = streakType ? `${streakCount}${streakType === 'W' ? 'V' : 'D'}` : '-';

  // Finalize averages and shooting percentages for all players
  const playersAccumulated: PlayerAccumulatedStats[] = Array.from(playerStatsMap.values()).map(p => {
    const gp = Math.max(1, p.gamesPlayed);
    const fgMade = p.twoPointsMade + p.threePointsMade;
    const fgAtt = p.twoPointsAttempted + p.threePointsAttempted;

    return {
      ...p,
      pointsAvg: Number((p.pointsTotal / gp).toFixed(1)),
      twoPointsPercentage: p.twoPointsAttempted > 0 ? Math.round((p.twoPointsMade / p.twoPointsAttempted) * 100) : 0,
      threePointsPercentage: p.threePointsAttempted > 0 ? Math.round((p.threePointsMade / p.threePointsAttempted) * 100) : 0,
      freeThrowsPercentage: p.freeThrowsAttempted > 0 ? Math.round((p.freeThrowsMade / p.freeThrowsAttempted) * 100) : 0,
      fieldGoalsMade: fgMade,
      fieldGoalsAttempted: fgAtt,
      fieldGoalsPercentage: fgAtt > 0 ? Math.round((fgMade / fgAtt) * 100) : 0,
      reboundsAvg: Number((p.totalRebounds / gp).toFixed(1)),
      assistsAvg: Number((p.assists / gp).toFixed(1)),
      stealsAvg: Number((p.steals / gp).toFixed(1)),
      turnoversAvg: Number((p.turnovers / gp).toFixed(1)),
      efficiencyAvg: Number((p.efficiencyTotal / gp).toFixed(1)),
      minutesAvg: formatMinutesPlayed(Math.round((p.minutesPlayedTotalSeconds || 0) / gp)),
    };
  });

  // Sort players by total points, then efficiency
  playersAccumulated.sort((a, b) => b.pointsTotal - a.pointsTotal || b.efficiencyAvg - a.efficiencyAvg);

  // Deduplicate and ensure each player in the accumulated list has a strictly unique playerId
  const seenPlayerIds = new Set<string>();
  playersAccumulated.forEach((p, idx) => {
    if (!p.playerId || seenPlayerIds.has(p.playerId)) {
      p.playerId = `${p.playerId || 'p'}-${p.playerNumber}-${idx}`;
    }
    seenPlayerIds.add(p.playerId);
  });

  const fgMadeTotal = twoPointsMade + threePointsMade;
  const fgAttTotal = twoPointsAttempted + threePointsAttempted;

  return {
    totalGames,
    wins,
    losses,
    winRate,
    streak,
    pointsScoredTotal,
    pointsScoredAvg: Number((pointsScoredTotal / totalGames).toFixed(1)),
    pointsConcededTotal,
    pointsConcededAvg: Number((pointsConcededTotal / totalGames).toFixed(1)),
    pointDiffTotal: pointsScoredTotal - pointsConcededTotal,
    pointDiffAvg: Number(((pointsScoredTotal - pointsConcededTotal) / totalGames).toFixed(1)),
    twoPointsMade,
    twoPointsAttempted,
    twoPointsPercentage: twoPointsAttempted > 0 ? Math.round((twoPointsMade / twoPointsAttempted) * 100) : 0,
    threePointsMade,
    threePointsAttempted,
    threePointsPercentage: threePointsAttempted > 0 ? Math.round((threePointsMade / threePointsAttempted) * 100) : 0,
    freeThrowsMade,
    freeThrowsAttempted,
    freeThrowsPercentage: freeThrowsAttempted > 0 ? Math.round((freeThrowsMade / freeThrowsAttempted) * 100) : 0,
    fieldGoalsMade: fgMadeTotal,
    fieldGoalsAttempted: fgAttTotal,
    fieldGoalsPercentage: fgAttTotal > 0 ? Math.round((fgMadeTotal / fgAttTotal) * 100) : 0,
    offensiveRebounds,
    defensiveRebounds,
    totalRebounds,
    reboundsAvg: Number((totalRebounds / totalGames).toFixed(1)),
    assists,
    assistsAvg: Number((assists / totalGames).toFixed(1)),
    steals,
    stealsAvg: Number((steals / totalGames).toFixed(1)),
    turnovers,
    turnoversAvg: Number((turnovers / totalGames).toFixed(1)),
    astToRatio: turnovers > 0 ? Number((assists / turnovers).toFixed(2)) : assists,
    blocks,
    foulsPersonal,
    foulsDrawn,
    efficiencyAvg: Number((efficiencyTotal / totalGames).toFixed(1)),
    playersAccumulated,
  };
}

/**
 * Export all games and season totals to CSV format
 */
export function exportSeasonToCSV(games: Game[], seasonStats: SeasonAggregatedStats): string {
  const rows: string[] = [];

  rows.push('=== BASKETSTATS PRO - VOLCADO GLOBAL DE TEMPORADA ===');
  rows.push(`Fecha de exportación:;${new Date().toLocaleDateString('es-ES')}`);
  rows.push(`Total de Partidos:;${seasonStats.totalGames}`);
  rows.push(`Balance (V-D):;${seasonStats.wins} - ${seasonStats.losses} (${seasonStats.winRate}%)`);
  rows.push(`Puntos a favor (Total/Media):;${seasonStats.pointsScoredTotal};${seasonStats.pointsScoredAvg} pts/partido`);
  rows.push(`Puntos en contra (Total/Media):;${seasonStats.pointsConcededTotal};${seasonStats.pointsConcededAvg} pts/partido`);
  rows.push(`Diferencial:;${seasonStats.pointDiffTotal > 0 ? '+' : ''}${seasonStats.pointDiffTotal}`);
  rows.push(`Acierto T2:;${seasonStats.twoPointsMade}/${seasonStats.twoPointsAttempted};${seasonStats.twoPointsPercentage}%`);
  rows.push(`Acierto T3:;${seasonStats.threePointsMade}/${seasonStats.threePointsAttempted};${seasonStats.threePointsPercentage}%`);
  rows.push(`Acierto TL:;${seasonStats.freeThrowsMade}/${seasonStats.freeThrowsAttempted};${seasonStats.freeThrowsPercentage}%`);
  rows.push(`Rebotes (Of/Def/Tot):;${seasonStats.offensiveRebounds};${seasonStats.defensiveRebounds};${seasonStats.totalRebounds} (Media: ${seasonStats.reboundsAvg})`);
  rows.push(`Asistencias:;${seasonStats.assists};Media: ${seasonStats.assistsAvg}`);
  rows.push(`Pérdidas:;${seasonStats.turnovers};Media: ${seasonStats.turnoversAvg};Ratio AST/TO: ${seasonStats.astToRatio}`);
  rows.push('');

  rows.push('=== ESTADÍSTICAS ACUMULADAS POR JUGADOR ===');
  rows.push('#;Nombre;Pos;Partidos;Puntos Tot;Pts Media;T2M;T2A;%T2;T3M;T3A;%T3;TLM;TLA;%TL;RO;RD;RT;Reb Media;AST;AST Media;ROB;PER;PER Media;TAP;Faltas;FR;Val Tot;Val Media;+/-');

  seasonStats.playersAccumulated.forEach(p => {
    rows.push(
      [
        p.playerNumber,
        `"${p.playerName}"`,
        p.position,
        p.gamesPlayed,
        p.pointsTotal,
        p.pointsAvg,
        p.twoPointsMade,
        p.twoPointsAttempted,
        `${p.twoPointsPercentage}%`,
        p.threePointsMade,
        p.threePointsAttempted,
        `${p.threePointsPercentage}%`,
        p.freeThrowsMade,
        p.freeThrowsAttempted,
        `${p.freeThrowsPercentage}%`,
        p.offensiveRebounds,
        p.defensiveRebounds,
        p.totalRebounds,
        p.reboundsAvg,
        p.assists,
        p.assistsAvg,
        p.steals,
        p.turnovers,
        p.turnoversAvg,
        p.blocks,
        p.foulsPersonal,
        p.foulsDrawn,
        p.efficiencyTotal,
        p.efficiencyAvg,
        p.plusMinusTotal,
      ].join(';')
    );
  });

  rows.push('');
  rows.push('=== HISTORIAL DE PARTIDOS DISPUTADOS ===');
  rows.push('Fecha;Local;Visitante;Resultado;Score Local;Score Visitante;Eventos Registrados');

  games.forEach(g => {
    const res = g.homeScore > g.awayScore ? 'VICTORIA' : 'DERROTA';
    rows.push(
      [
        g.date,
        `"${g.homeTeamName}"`,
        `"${g.awayTeamName}"`,
        res,
        g.homeScore,
        g.awayScore,
        g.events.length,
      ].join(';')
    );
  });

  return rows.join('\n');
}

/**
 * Generate official matches for a fresh season library (Brafa vs Gaudí, BAM, and UBSA in Infantil A)
 */
export function generateSampleSeasonLibrary(currentGame: Game): Game[] {
  const curated = getCuratedBrafaInfantilMatches(currentGame);
  if (currentGame.status !== 'finished' && currentGame.events.length === 0) {
    return curated;
  }
  return [currentGame, ...curated];
}
