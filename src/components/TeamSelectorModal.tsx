import React, { useState, useMemo } from 'react';
import { TeamProfile, Player, Game } from '../types';
import { TeamLogoDisplay, TeamLogoPickerModal } from './TeamLogoPicker';
import { playSound, triggerHaptic } from '../utils/soundHaptics';
import { getTeamMatches } from '../utils/teamStorage';
import {
  Shield,
  Plus,
  Trash2,
  Edit2,
  Users,
  Trophy,
  Check,
  X,
  Camera,
  ArrowRight,
  Star,
  Clock,
  Filter,
} from 'lucide-react';

interface TeamSelectorModalProps {
  teams: TeamProfile[];
  activeTeamId: string;
  currentGame?: Game;
  libraryGames?: Game[];
  onSelectTeam: (teamId: string) => void;
  onSaveTeam: (team: TeamProfile) => void;
  onDeleteTeam: (teamId: string) => void;
  onClose: () => void;
  onDeleteGame?: (deletedGameId: string) => void;
  onLoadGame?: (game: Game) => void;
}

export const TeamSelectorModal: React.FC<TeamSelectorModalProps> = ({
  teams,
  activeTeamId,
  currentGame,
  libraryGames,
  onSelectTeam,
  onSaveTeam,
  onDeleteTeam,
  onClose,
  onDeleteGame,
  onLoadGame,
}) => {
  const [editingTeam, setEditingTeam] = useState<TeamProfile | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [logoPickerOpen, setLogoPickerOpen] = useState(false);
  const [formActiveTab, setFormActiveTab] = useState<'roster' | 'club'>('roster');
  const [filterPendingOnly, setFilterPendingOnly] = useState(false);
  const [selectedTeamForMatches, setSelectedTeamForMatches] = useState<TeamProfile | null>(null);
  const [matchesVersion, setMatchesVersion] = useState(0);
  const [teamToDelete, setTeamToDelete] = useState<TeamProfile | null>(null);
  const [matchToDelete, setMatchToDelete] = useState<Game | null>(null);

  // Helper to determine pending or live (unfinished) matches for each team
  const getTeamPendingMatches = (teamId: string) => {
    const matches = getTeamMatches(teamId, libraryGames);
    const pending = matches.filter(m => m.status !== 'finished');
    const team = teams.find(t => t.id === teamId);
    if (
      currentGame &&
      currentGame.status !== 'finished' &&
      (currentGame.teamId === teamId || (team && currentGame.homeTeamName?.trim().toLowerCase() === team.name?.trim().toLowerCase()))
    ) {
      if (!pending.some(m => m.id === currentGame.id)) {
        pending.push(currentGame);
      }
    }
    return pending;
  };

  const teamsWithPendingMatches = useMemo(() => {
    return teams.filter(t => getTeamPendingMatches(t.id).length > 0);
  }, [teams, currentGame]);

  const displayedTeams = filterPendingOnly ? teamsWithPendingMatches : teams;

  // Form State
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formSeason, setFormSeason] = useState('2025/2026');
  const [formColor, setFormColor] = useState('#f97316');
  const [formLogo, setFormLogo] = useState<string | undefined>('🏀');
  const [formRoster, setFormRoster] = useState<Player[]>([]);
  const [numberDrafts, setNumberDrafts] = useState<Record<string, string>>({});

  // Open edit modal
  const handleOpenEdit = (team: TeamProfile, e?: React.MouseEvent, defaultTab: 'roster' | 'club' = 'roster') => {
    if (e) e.stopPropagation();
    setEditingTeam(team);
    setIsCreatingNew(false);
    setFormActiveTab(defaultTab);
    setFormName(team.name);
    setFormCategory(team.category || '');
    setFormSeason(team.season || '2025/2026');
    setFormColor(team.primaryColor || '#f97316');
    setFormLogo(team.logo || '🏀');
    setFormRoster([...team.roster]);

    const initialDrafts: Record<string, string> = {};
    team.roster.forEach(p => {
      initialDrafts[p.id] = String(p.number);
    });
    setNumberDrafts(initialDrafts);
  };

  // Open create modal
  const handleOpenCreate = () => {
    setIsCreatingNew(true);
    setEditingTeam(null);
    setFormActiveTab('roster');
    setFormName('');
    setFormCategory('');
    setFormSeason('2025/2026');
    setFormColor('#f97316');
    setFormLogo('🏀');
    const uid = Math.random().toString(36).substring(2, 7);
    const initialRoster: Player[] = [
      { id: `p-${Date.now()}-${uid}-1`, name: 'Base Titular', number: 4, position: 'B', starter: true, onCourt: true, foulsCount: 0, isFouledOut: false },
      { id: `p-${Date.now()}-${uid}-2`, name: 'Escolta', number: 7, position: 'E', starter: true, onCourt: true, foulsCount: 0, isFouledOut: false },
      { id: `p-${Date.now()}-${uid}-3`, name: 'Alero', number: 10, position: 'A', starter: true, onCourt: true, foulsCount: 0, isFouledOut: false },
      { id: `p-${Date.now()}-${uid}-4`, name: 'Ala-Pívot', number: 13, position: 'AP', starter: true, onCourt: true, foulsCount: 0, isFouledOut: false },
      { id: `p-${Date.now()}-${uid}-5`, name: 'Pívot Titular', number: 15, position: 'P', starter: true, onCourt: true, foulsCount: 0, isFouledOut: false },
      { id: `p-${Date.now()}-${uid}-6`, name: 'Sexto Hombre', number: 21, position: 'E', starter: false, onCourt: false, foulsCount: 0, isFouledOut: false },
      { id: `p-${Date.now()}-${uid}-7`, name: 'Pívot Suplente', number: 33, position: 'P', starter: false, onCourt: false, foulsCount: 0, isFouledOut: false },
    ];
    setFormRoster(initialRoster);

    const initialDrafts: Record<string, string> = {};
    initialRoster.forEach(p => {
      initialDrafts[p.id] = String(p.number);
    });
    setNumberDrafts(initialDrafts);
  };

  // Save changes
  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      alert('Por favor introduce un nombre para el equipo.');
      setFormActiveTab('club');
      return;
    }

    const processedRoster = formRoster.map(p => {
      const draft = numberDrafts[p.id];
      const parsed = draft !== undefined && draft !== '' ? parseInt(draft, 10) : p.number;
      return {
        ...p,
        number: isNaN(parsed) ? 0 : Math.max(0, Math.min(99, parsed)),
        name: p.name.trim() || `Jugador #${p.number}`,
      };
    });

    let finalRoster = processedRoster.length > 0 ? processedRoster : editingTeam?.roster || [];
    if (finalRoster.length >= 5) {
      let starterCount = finalRoster.filter(p => p.starter || p.onCourt).length;
      if (starterCount < 5) {
        let needed = 5 - starterCount;
        finalRoster = finalRoster.map(p => {
          if (!p.starter && !p.onCourt && needed > 0) {
            needed--;
            return { ...p, starter: true, onCourt: true };
          }
          return p;
        });
      }
    }

    const teamToSave: TeamProfile = {
      id: editingTeam ? editingTeam.id : `team-${Date.now()}`,
      name: formName.trim(),
      category: formCategory.trim() || 'Principal',
      season: formSeason.trim() || '2025/2026',
      primaryColor: formColor,
      logo: formLogo,
      roster: finalRoster,
      createdAt: editingTeam?.createdAt || new Date().toISOString(),
    };

    onSaveTeam(teamToSave);
    setEditingTeam(null);
    setIsCreatingNew(false);
  };

  // Add player to form roster
  const handleAddPlayerToForm = () => {
    const newId = `p-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`;
    const currentNumbers = formRoster.map(p => {
      const draft = numberDrafts[p.id];
      return draft !== undefined && draft !== '' ? parseInt(draft, 10) : p.number;
    }).filter(n => !isNaN(n));
    const nextNum = currentNumbers.length > 0 ? Math.max(...currentNumbers) + 1 : 4;

    const newPlayer: Player = {
      id: newId,
      name: `Jugador #${nextNum}`,
      number: nextNum,
      position: 'E',
      starter: formRoster.filter(p => p.starter || p.onCourt).length < 5,
      onCourt: formRoster.filter(p => p.starter || p.onCourt).length < 5,
      foulsCount: 0,
      isFouledOut: false,
    };

    setFormRoster([...formRoster, newPlayer]);
    setNumberDrafts(prev => ({ ...prev, [newId]: String(nextNum) }));
  };

  // Remove player from form roster
  const handleRemovePlayerFromForm = (pId: string) => {
    if (formRoster.length <= 5) {
      alert('Un equipo debe tener al menos 5 jugadores para el quinteto inicial.');
      return;
    }
    setFormRoster(formRoster.filter(p => p.id !== pId));
    setNumberDrafts(prev => {
      const copy = { ...prev };
      delete copy[pId];
      return copy;
    });
  };

  // Sort roster by jersey number
  const handleSortRosterByNumber = () => {
    const sorted = [...formRoster].sort((a, b) => {
      const numA = parseInt(numberDrafts[a.id] ?? String(a.number), 10) || 0;
      const numB = parseInt(numberDrafts[b.id] ?? String(b.number), 10) || 0;
      return numA - numB;
    });
    setFormRoster(sorted);
  };

  const startersCount = formRoster.filter(p => p.starter || p.onCourt).length;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 animate-in fade-in overflow-y-auto overscroll-contain">
      <div className="bg-[#12141a] border border-orange-500/50 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col my-auto max-h-[92dvh]">
        {/* Modal Top Header */}
        <div className="p-4 bg-gradient-to-r from-[#181b24] to-[#12141a] border-b border-gray-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-600/20 border border-orange-500/40 text-orange-400 flex items-center justify-center">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-white uppercase tracking-wide flex items-center gap-2">
                <span>Mis Equipos & Clubes</span>
                <span className="text-xs font-mono bg-orange-600/30 text-orange-300 px-2 py-0.5 rounded border border-orange-500/40">
                  {teams.length} Equipos
                </span>
              </h2>
              <p className="text-xs text-gray-400">
                Selecciona el equipo activo para registrar estadísticas independientes
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-full font-mono transition"
            title="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-5 overflow-y-auto grow space-y-4">
          {!editingTeam && !isCreatingNew ? (
            <>
              {/* Quick Filter Bar for Pending / All Teams */}
              <div className="flex items-center justify-between flex-wrap gap-2 pb-1 bg-[#161820] p-2.5 rounded-xl border border-gray-800">
                <div className="flex items-center gap-1.5 text-xs font-mono flex-wrap">
                  <span className="text-gray-400 font-bold flex items-center gap-1">
                    <Filter className="w-3.5 h-3.5 text-orange-400" />
                    <span>Filtrar:</span>
                  </span>
                  <button
                    type="button"
                    id="filter-all-teams-btn"
                    onClick={() => {
                      playSound('click', true);
                      setFilterPendingOnly(false);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold font-mono transition flex items-center gap-1 ${
                      !filterPendingOnly
                        ? 'bg-orange-600 text-white shadow-sm'
                        : 'bg-neutral-800 text-gray-400 hover:text-white'
                    }`}
                  >
                    <span>Todos ({teams.length})</span>
                  </button>
                  <button
                    type="button"
                    id="filter-pending-teams-btn"
                    onClick={() => {
                      playSound('click', true);
                      setFilterPendingOnly(prev => !prev);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold font-mono transition flex items-center gap-1.5 border active:scale-95 ${
                      filterPendingOnly
                        ? 'bg-amber-500/25 text-amber-300 border-amber-500/70 shadow-sm ring-1 ring-amber-500/40'
                        : 'bg-neutral-800/80 text-gray-300 border-neutral-700 hover:text-amber-300 hover:border-amber-500/50'
                    }`}
                    title="Filtrar solo aquellos equipos que tengan partidos pendientes o sin finalizar"
                  >
                    <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Partidos pendientes ({teamsWithPendingMatches.length})</span>
                  </button>
                </div>

                {filterPendingOnly && (
                  <span className="text-[11px] font-mono text-amber-300 bg-amber-950/60 border border-amber-600/40 px-2 py-0.5 rounded-full">
                    {teamsWithPendingMatches.length} de {teams.length} con partidos activos
                  </span>
                )}
              </div>

              {/* Empty state when filtering */}
              {displayedTeams.length === 0 ? (
                <div className="bg-[#161820] border border-gray-800 rounded-xl p-8 text-center space-y-2.5">
                  <div className="w-12 h-12 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400">
                    <Clock className="w-6 h-6" />
                  </div>
                  <h4 className="font-black text-gray-200 text-sm">
                    No hay equipos con partidos pendientes o sin finalizar
                  </h4>
                  <p className="text-xs text-gray-400 max-w-sm mx-auto">
                    Todos los partidos registrados están finalizados o aún no has iniciado partidos con estos equipos.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      playSound('click', true);
                      setFilterPendingOnly(false);
                    }}
                    className="mt-2 px-3.5 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-orange-400 hover:text-orange-300 rounded-lg text-xs font-mono font-bold border border-gray-700 transition"
                  >
                    Ver todos los equipos ({teams.length})
                  </button>
                </div>
              ) : (
                /* Teams List */
                <div className="grid grid-cols-1 gap-2.5">
                  {displayedTeams.map(team => {
                    const isActive = team.id === activeTeamId;
                    const matches = getTeamMatches(team.id);
                    const finishedMatches = matches.filter(m => m.status === 'finished');
                    const pendingMatches = getTeamPendingMatches(team.id);
                    const tName = team.name.toLowerCase().trim();
                    const isTeamHome = (m: Game) => {
                      const homeMatches = (m.homeTeamName || '').toLowerCase().trim() === tName;
                      const awayMatches = (m.awayTeamName || '').toLowerCase().trim() === tName;
                      if (homeMatches) return true;
                      if (awayMatches) return false;
                      return m.teamId === team.id;
                    };
                    const wins = finishedMatches.filter(m => {
                      const isH = isTeamHome(m);
                      return (isH ? m.homeScore : m.awayScore) > (isH ? m.awayScore : m.homeScore);
                    }).length;
                    const losses = finishedMatches.filter(m => {
                      const isH = isTeamHome(m);
                      return (isH ? m.homeScore : m.awayScore) < (isH ? m.awayScore : m.homeScore);
                    }).length;

                    return (
                      <div
                        key={team.id}
                        onClick={() => {
                          playSound('click', true);
                          triggerHaptic('medium', true);
                          onSelectTeam(team.id);
                          onClose();
                        }}
                        className={`p-3.5 rounded-xl border transition cursor-pointer flex items-center justify-between gap-3 group active:scale-[0.99] ${
                          isActive
                            ? 'bg-gradient-to-r from-orange-950/60 to-[#181c26] border-orange-500 shadow-lg ring-1 ring-orange-500/50'
                            : 'bg-[#161820] hover:bg-[#1c202a] border-gray-800 hover:border-gray-700'
                        }`}
                      >
                        {/* Left: Logo & Info */}
                        <div className="flex items-center gap-3">
                          <div className="shrink-0">
                            <TeamLogoDisplay logo={team.logo} teamName={team.name} size="md" />
                          </div>

                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="font-extrabold text-sm sm:text-base text-white group-hover:text-orange-400 transition">
                                {team.name}
                              </h3>
                              {isActive && (
                                <span className="px-2 py-0.5 bg-orange-600 text-white font-mono font-bold text-[10px] uppercase rounded-full shadow">
                                  Activo
                                </span>
                              )}
                              {pendingMatches.length > 0 && (
                                <span className="px-2 py-0.5 bg-amber-500/20 border border-amber-500/40 text-amber-300 font-mono font-bold text-[10px] rounded-full flex items-center gap-1 shadow-xs">
                                  <Clock className="w-2.5 h-2.5 text-amber-400 animate-pulse" />
                                  <span>
                                    {pendingMatches.length} {pendingMatches.length === 1 ? 'partido pendiente' : 'partidos pendientes'}
                                  </span>
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2 text-xs text-gray-400 font-mono flex-wrap">
                              <span className="text-orange-400 font-semibold">{team.category || 'Senior'}</span>
                              <span>•</span>
                              <span>{team.season || '2025/2026'}</span>
                              <span>•</span>
                              <span className="flex items-center gap-1">
                                <Users className="w-3 h-3 text-gray-400" />
                                {team.roster.length} jug.
                              </span>
                            </div>

                            {/* Stats Pill */}
                            <div className="text-[11px] font-mono text-gray-400 pt-0.5 flex items-center gap-2 flex-wrap">
                              <span className="text-emerald-400 font-bold">{wins}V</span> -{' '}
                              <span className="text-rose-400 font-bold">{losses}D</span>
                              <span className="text-gray-500">({matches.length} partidos)</span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Actions */}
                        <div className="flex items-center gap-1.5 shrink-0" onClick={e => e.stopPropagation()}>
                          <button
                            onClick={e => {
                              e.stopPropagation();
                              setSelectedTeamForMatches(team);
                            }}
                            className="px-2.5 py-1.5 bg-[#102550] hover:bg-[#16356e] text-cyan-300 hover:text-cyan-200 rounded-lg border border-cyan-500/40 transition text-xs font-mono font-bold flex items-center gap-1.5 shadow-sm"
                            title="Ver y eliminar partidos de este equipo"
                          >
                            <Trophy className="w-3.5 h-3.5 text-amber-400" />
                            <span className="hidden xs:inline">Partidos</span>
                            <span className="text-[10px] bg-cyan-950 px-1.5 py-0.2 rounded font-mono text-cyan-300">
                              {matches.length}
                            </span>
                          </button>

                          <button
                            onClick={e => handleOpenEdit(team, e, 'roster')}
                            className="px-2.5 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-orange-400 hover:text-orange-300 rounded-lg border border-gray-700 transition text-xs font-mono font-bold flex items-center gap-1.5 shadow-sm"
                            title="Editar jugadores y dorsales de este equipo"
                          >
                            <Users className="w-3.5 h-3.5 text-orange-400" />
                            <span className="hidden sm:inline">Plantilla</span>
                          </button>

                          <button
                            onClick={e => handleOpenEdit(team, e, 'club')}
                            className="p-2 bg-neutral-800 hover:bg-neutral-700 text-gray-300 hover:text-white rounded-lg border border-gray-700 transition"
                            title="Editar datos del club"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>

                          {teams.length > 1 && (
                            <button
                              onClick={e => {
                                e.stopPropagation();
                                setTeamToDelete(team);
                              }}
                              className="p-2 bg-rose-950/60 hover:bg-rose-900 text-rose-300 rounded-lg border border-rose-800/80 transition"
                              title="Eliminar equipo"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}

                          <button
                            onClick={() => {
                              playSound('click', true);
                              triggerHaptic('medium', true);
                              onSelectTeam(team.id);
                              onClose();
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold font-mono uppercase flex items-center gap-1 transition ${
                              isActive
                                ? 'bg-orange-600 text-white'
                                : 'bg-neutral-800 text-gray-300 hover:bg-orange-600 hover:text-white'
                            }`}
                          >
                            <span>{isActive ? 'Seleccionado' : 'Usar'}</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Add Team Button */}
              <button
                onClick={handleOpenCreate}
                className="w-full py-3 bg-gradient-to-r from-orange-600/20 to-amber-600/20 hover:from-orange-600/30 hover:to-amber-600/30 border border-orange-500/50 rounded-xl text-orange-300 font-extrabold text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow transition active:scale-[0.99]"
              >
                <Plus className="w-4 h-4 text-orange-400" />
                <span>Crear Nuevo Equipo / Categoría</span>
              </button>
            </>
          ) : (
            /* CREATE OR EDIT TEAM FORM */
            <form onSubmit={handleSaveForm} className="space-y-3">
              {/* Tabs header */}
              <div className="flex border-b border-gray-800 bg-[#161820] rounded-t-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setFormActiveTab('roster')}
                  className={`flex-1 py-2.5 px-3 text-xs font-bold font-mono uppercase tracking-wider flex items-center justify-center gap-1.5 border-b-2 transition ${
                    formActiveTab === 'roster'
                      ? 'border-orange-500 text-orange-400 bg-orange-950/30'
                      : 'border-transparent text-gray-400 hover:text-gray-200'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Plantilla ({formRoster.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFormActiveTab('club')}
                  className={`flex-1 py-2.5 px-3 text-xs font-bold font-mono uppercase tracking-wider flex items-center justify-center gap-1.5 border-b-2 transition ${
                    formActiveTab === 'club'
                      ? 'border-orange-500 text-orange-400 bg-orange-950/30'
                      : 'border-transparent text-gray-400 hover:text-gray-200'
                  }`}
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>Datos del Club</span>
                </button>
              </div>

              {formActiveTab === 'roster' ? (
                /* TAB 1: ROSTER EDITING */
                <div className="bg-[#161820] p-3.5 rounded-b-xl border border-t-0 border-gray-800 space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono text-gray-300">
                        Titulares en pista: <strong className="text-orange-400">{startersCount}/5</strong>
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSortRosterByNumber}
                        className="px-2.5 py-1 bg-neutral-800 hover:bg-neutral-700 text-gray-300 hover:text-orange-400 rounded text-[10px] font-mono font-bold border border-gray-700 transition"
                        title="Ordenar jugadores por número de dorsal"
                      >
                        🔢 Ordenar por #
                      </button>

                      <button
                        type="button"
                        onClick={handleAddPlayerToForm}
                        className="px-2.5 py-1 bg-orange-600 hover:bg-orange-500 text-white rounded text-[10px] font-mono font-bold flex items-center gap-1 shadow transition"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Añadir Jugador</span>
                      </button>
                    </div>
                  </div>

                  <p className="text-[11px] text-gray-400">
                    Cambia el número de dorsal escribiendo en la casilla o toca ⭐ para elegir los 5 titulares iniciales:
                  </p>

                  {/* Player rows */}
                  <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {formRoster.map((player, idx) => (
                      <div
                        key={`${player.id}-${idx}`}
                        className={`flex items-center gap-1.5 p-1.5 rounded-lg border text-xs transition ${
                          player.starter || player.onCourt
                            ? 'bg-[#0d0e12] border-orange-500/50'
                            : 'bg-[#0d0e12]/70 border-gray-800'
                        }`}
                      >
                        {/* Starter button */}
                        <button
                          type="button"
                          onClick={() => {
                            const isCurrentlyStarter = player.starter || player.onCourt;
                            if (!isCurrentlyStarter && startersCount >= 5) {
                              alert('Ya hay 5 titulares seleccionados para el quinteto inicial. Desmarca uno primero.');
                              return;
                            }
                            setFormRoster(formRoster.map((p, i) => (i === idx ? { ...p, starter: !isCurrentlyStarter, onCourt: !isCurrentlyStarter } : p)));
                          }}
                          className={`p-1 rounded transition shrink-0 ${
                            player.starter || player.onCourt
                              ? 'text-orange-400 bg-orange-950/80 border border-orange-500/50'
                              : 'text-gray-600 hover:text-gray-400 bg-neutral-900 border border-gray-800'
                          }`}
                          title={player.starter || player.onCourt ? 'Titular activo' : 'Marcar como titular'}
                        >
                          <Star className={`w-3.5 h-3.5 ${player.starter || player.onCourt ? 'fill-orange-400' : ''}`} />
                        </button>

                        {/* Jersey Number */}
                        <div className="relative shrink-0">
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            value={numberDrafts[player.id] !== undefined ? numberDrafts[player.id] : String(player.number)}
                            onChange={e => {
                              const cleaned = e.target.value.replace(/\D/g, '').slice(0, 3);
                              setNumberDrafts(prev => ({ ...prev, [player.id]: cleaned }));
                              const parsed = parseInt(cleaned, 10);
                              const val = isNaN(parsed) ? 0 : Math.min(99, parsed);
                              setFormRoster(prev => prev.map((p, i) => (i === idx ? { ...p, number: val } : p)));
                            }}
                            className="w-14 bg-neutral-950 border border-amber-500/60 focus:border-amber-400 rounded-lg px-1.5 py-1 font-scoreboard font-black text-amber-400 text-center text-sm focus:outline-none focus:ring-1 focus:ring-amber-500"
                            placeholder="#"
                            title="Dorsal (0-99)"
                          />
                        </div>

                        {/* Player Name */}
                        <input
                          type="text"
                          value={player.name}
                          onChange={e => {
                            const val = e.target.value;
                            setFormRoster(formRoster.map((p, i) => (i === idx ? { ...p, name: val } : p)));
                          }}
                          placeholder="Nombre"
                          className="grow min-w-0 bg-neutral-950 border border-gray-700 focus:border-orange-500 rounded-lg px-2 py-1 text-white font-semibold text-xs focus:outline-none"
                        />

                        {/* Position */}
                        <select
                          value={player.position}
                          onChange={e => {
                            const val = e.target.value as any;
                            setFormRoster(formRoster.map((p, i) => (i === idx ? { ...p, position: val } : p)));
                          }}
                          className="w-16 sm:w-20 shrink-0 bg-neutral-950 border border-gray-700 rounded-lg px-1 py-1 font-mono text-gray-300 text-xs focus:outline-none"
                        >
                          <option value="B">Base (B)</option>
                          <option value="E">Escolta (E)</option>
                          <option value="A">Alero (A)</option>
                          <option value="AP">Ala-Pívot (AP)</option>
                          <option value="P">Pívot (P)</option>
                        </select>

                        {/* Delete player */}
                        <button
                          type="button"
                          onClick={() => handleRemovePlayerFromForm(player.id)}
                          className="p-1.5 text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 rounded transition shrink-0"
                          title="Eliminar jugador"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                /* TAB 2: CLUB DATA */
                <div className="bg-[#161820] p-3.5 rounded-b-xl border border-t-0 border-gray-800 space-y-3">
                  <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-orange-400">
                    {isCreatingNew ? 'Datos del Nuevo Equipo' : `Editar: ${editingTeam?.name}`}
                  </h3>

                  {/* Team Name and Logo */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2 space-y-1">
                      <label className="text-[10px] uppercase font-mono font-bold text-gray-300 block">
                        Nombre del Club / Equipo:
                      </label>
                      <input
                        type="text"
                        value={formName}
                        onChange={e => setFormName(e.target.value)}
                        placeholder="Ej. CB Triunfo Senior"
                        required
                        className="w-full bg-[#0d0e12] border border-gray-700 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-orange-500"
                      />
                    </div>

                    {/* Logo / Badge */}
                    <div className="space-y-1">
                      <label className="text-[10px] uppercase font-mono font-bold text-gray-300 block">
                        Escudo / Logo:
                      </label>
                      <div className="flex items-center gap-2">
                        <div
                          onClick={() => setLogoPickerOpen(true)}
                          className="cursor-pointer hover:opacity-80 transition shrink-0"
                          title="Cambiar escudo o foto"
                        >
                          <TeamLogoDisplay logo={formLogo} teamName={formName || 'Equipo'} size="md" />
                        </div>
                        <button
                          type="button"
                          onClick={() => setLogoPickerOpen(true)}
                          className="px-2.5 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-gray-200 text-[10px] font-mono font-semibold rounded border border-gray-700 flex items-center gap-1"
                        >
                          <Camera className="w-3 h-3 text-orange-400" />
                          <span>Cambiar</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Category & Season */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] uppercase font-mono font-bold text-gray-300 block">
                        Categoría:
                      </label>
                      <input
                        type="text"
                        value={formCategory}
                        onChange={e => setFormCategory(e.target.value)}
                        placeholder="Ej. Senior Masc, Cadete Fem, etc."
                        className="w-full bg-[#0d0e12] border border-gray-700 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-orange-500"
                      />
                      {/* Fast Category Chips */}
                      <div className="flex flex-wrap gap-1 pt-1">
                        {[
                          'Senior Masc',
                          'Senior Fem',
                          'Junior Masc',
                          'Junior Fem',
                          'Cadete Masc',
                          'Cadete Fem',
                          'Infantil',
                          'Minibasket',
                        ].map(cat => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setFormCategory(cat)}
                            className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold transition border ${
                              formCategory.toLowerCase() === cat.toLowerCase()
                                ? 'bg-orange-600 text-white border-orange-500'
                                : 'bg-neutral-800 hover:bg-neutral-700 text-gray-300 border-gray-700'
                            }`}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] uppercase font-mono font-bold text-gray-300 block">
                        Temporada:
                      </label>
                      <input
                        type="text"
                        value={formSeason}
                        onChange={e => setFormSeason(e.target.value)}
                        placeholder="2025/2026"
                        className="w-full bg-[#0d0e12] border border-gray-700 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-orange-500"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Form Buttons */}
              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingTeam(null);
                    setIsCreatingNew(false);
                  }}
                  className="w-1/3 py-2.5 bg-neutral-800 hover:bg-neutral-700 text-gray-300 font-mono font-bold text-xs uppercase rounded-lg border border-gray-700"
                >
                  Cancelar
                </button>

                <button
                  type="submit"
                  className="w-2/3 py-2.5 bg-orange-600 hover:bg-orange-500 text-white font-extrabold text-xs uppercase rounded-lg shadow-lg flex items-center justify-center gap-2"
                >
                  <Check className="w-4 h-4" />
                  <span>{isCreatingNew ? 'Guardar y Activar Equipo' : 'Guardar Cambios'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Logo Picker Sub-modal */}
      {logoPickerOpen && (
        <TeamLogoPickerModal
          teamName={formName || 'Mi Equipo'}
          currentLogo={formLogo}
          onSaveLogo={logo => {
            setFormLogo(logo);
            setLogoPickerOpen(false);
          }}
          onClose={() => setLogoPickerOpen(false)}
        />
      )}

      {/* Selected Team Matches Sub-Modal */}
      {selectedTeamForMatches && (
        <div className="fixed inset-0 z-60 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 overflow-y-auto overscroll-contain animate-in fade-in">
          <div className="bg-[#0B1C3D] border border-cyan-500/50 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col my-auto max-h-[90dvh]">
            <div className="p-4 bg-gradient-to-r from-[#102550] to-[#0B1C3D] border-b border-[#203a70] flex items-center justify-between">
              <div className="flex items-center gap-3">
                <TeamLogoDisplay logo={selectedTeamForMatches.logo} teamName={selectedTeamForMatches.name} size="sm" />
                <div>
                  <h3 className="text-base sm:text-lg font-black text-white uppercase tracking-wide flex items-center gap-2">
                    <span>Partidos de {selectedTeamForMatches.name}</span>
                    {selectedTeamForMatches.category && (
                      <span className="text-xs font-mono bg-orange-600/30 text-orange-300 px-2 py-0.5 rounded border border-orange-500/40">
                        {selectedTeamForMatches.category}
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-slate-400">
                    Historial de partidos y gestión de eliminación sincronizada con la nube
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedTeamForMatches(null)}
                className="p-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-full font-mono transition"
                title="Cerrar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Sub-header stats */}
            {(() => {
              const teamMatches = getTeamMatches(selectedTeamForMatches.id, libraryGames);
              const tName = selectedTeamForMatches.name.toLowerCase().trim();
              const isSelectedTeamHome = (m: Game) => {
                const homeMatches = (m.homeTeamName || '').toLowerCase().trim() === tName;
                const awayMatches = (m.awayTeamName || '').toLowerCase().trim() === tName;
                if (homeMatches) return true;
                if (awayMatches) return false;
                return m.teamId === selectedTeamForMatches.id;
              };
              const finishedMatches = teamMatches.filter(m => m.status === 'finished');
              const wins = finishedMatches.filter(m => {
                const isH = isSelectedTeamHome(m);
                return (isH ? m.homeScore : m.awayScore) > (isH ? m.awayScore : m.homeScore);
              }).length;
              const losses = finishedMatches.filter(m => {
                const isH = isSelectedTeamHome(m);
                return (isH ? m.homeScore : m.awayScore) < (isH ? m.awayScore : m.homeScore);
              }).length;

              return (
                <>
                  <div className="px-4 py-2.5 bg-[#0E224A] border-b border-[#203a70] flex items-center justify-between text-xs font-mono text-slate-300">
                    <div className="flex items-center gap-2">
                      <span>Total:</span>
                      <strong className="text-white font-bold">{teamMatches.length} partidos</strong>
                      <span>•</span>
                      <span className="text-emerald-400 font-bold">{wins}V</span>
                      <span>-</span>
                      <span className="text-rose-400 font-bold">{losses}D</span>
                    </div>
                  </div>

                  <div className="p-4 overflow-y-auto space-y-2.5 grow">
                    {teamMatches.length === 0 ? (
                      <div className="text-center py-10 text-slate-400 space-y-2">
                        <Trophy className="w-10 h-10 mx-auto text-slate-600" />
                        <p className="text-sm font-bold text-slate-300">No hay partidos registrados para este equipo</p>
                        <p className="text-xs text-slate-500">Los partidos que juegues con este equipo aparecerán aquí automáticamente.</p>
                      </div>
                    ) : (
                      teamMatches.map(match => {
                        const isHome = isSelectedTeamHome(match);
                        const myScore = isHome ? match.homeScore : match.awayScore;
                        const oppScore = isHome ? match.awayScore : match.homeScore;
                        const oppName = isHome ? match.awayTeamName : match.homeTeamName;
                        const isFinished = match.status === 'finished';
                        const isWin = isFinished && myScore > oppScore;
                        const isTie = isFinished && myScore === oppScore;

                        return (
                          <div
                            key={match.id}
                            className="p-3 rounded-xl bg-[#0E224A] border border-[#203a70] hover:border-cyan-500/50 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                                    !isFinished
                                      ? 'bg-amber-950/80 text-amber-300 border border-amber-500/40'
                                      : isWin
                                      ? 'bg-emerald-950/80 text-emerald-300 border border-emerald-600/40'
                                      : isTie
                                      ? 'bg-[#071328] text-slate-300 border border-[#203a70]'
                                      : 'bg-rose-950/80 text-rose-300 border border-rose-600/40'
                                  }`}
                                >
                                  {!isFinished ? 'En Juego' : isWin ? 'Victoria' : isTie ? 'Empate' : 'Derrota'}
                                </span>
                                <span className="text-xs font-bold text-white">vs {oppName}</span>
                                <span className="text-xs font-mono font-bold text-orange-400 bg-neutral-900 px-2 py-0.5 rounded border border-gray-800">
                                  {match.homeScore} - {match.awayScore}
                                </span>
                              </div>

                              <div className="flex items-center gap-3 text-[11px] font-mono text-gray-400 flex-wrap">
                                <span>Fecha: {match.date}</span>
                                <span>{match.events?.length || 0} acciones</span>
                                {match.category && <span>Cat: {match.category}</span>}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {onLoadGame && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTeamForMatches(null);
                                    onSelectTeam(selectedTeamForMatches.id);
                                    onLoadGame(match);
                                    onClose();
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-orange-600/20 hover:bg-orange-600/30 text-orange-300 border border-orange-500/40 text-xs font-bold font-mono transition flex items-center gap-1 active:scale-95"
                                  title="Cargar y abrir este partido"
                                >
                                  <span>Cargar</span>
                                </button>
                              )}

                              {onDeleteGame && (
                                <button
                                  type="button"
                                  onClick={() => setMatchToDelete(match)}
                                  className="p-1.5 rounded-lg bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/80 transition active:scale-95 flex items-center gap-1 text-xs font-mono font-bold"
                                  title="Eliminar partido"
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                                  <span className="hidden sm:inline">Eliminar</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Confirmation Modal: Delete Team */}
      {teamToDelete && (
        <div
          className="fixed inset-0 z-60 bg-[#071228]/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain animate-in fade-in"
          onClick={() => setTeamToDelete(null)}
        >
          <div
            className="bg-[#0B1C3D] border-2 border-rose-500/60 rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto overscroll-contain my-auto p-5 shadow-2xl space-y-4 animate-in zoom-in-95 text-[#FFFDF7]"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-rose-400">
              <div className="w-10 h-10 rounded-xl bg-rose-950/80 border border-rose-600/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">¿Eliminar Equipo?</h3>
                <p className="text-[11px] text-gray-400">Se eliminará de todos tus dispositivos y la nube</p>
              </div>
            </div>

            <div className="p-3 bg-[#071228]/70 border border-rose-900/40 rounded-xl text-xs space-y-1">
              <p className="font-bold text-white text-sm">{teamToDelete.name}</p>
              <p className="text-[11px] text-slate-300">Categoría: {teamToDelete.category || 'General'}</p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTeamToDelete(null)}
                className="px-3.5 py-2 bg-[#0E224A] hover:bg-[#16356E] text-slate-200 rounded-lg text-xs font-bold font-mono border border-[#203a70] transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = teamToDelete.id;
                  setTeamToDelete(null);
                  playSound('click', true);
                  triggerHaptic('medium', true);
                  onDeleteTeam(id);
                }}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold font-mono shadow-md flex items-center gap-1.5 transition active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Sí, Eliminar Equipo</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Delete Match */}
      {matchToDelete && (
        <div
          className="fixed inset-0 z-60 bg-[#071228]/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto overscroll-contain animate-in fade-in"
          onClick={() => setMatchToDelete(null)}
        >
          <div
            className="bg-[#0B1C3D] border-2 border-rose-500/60 rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto overscroll-contain my-auto p-5 shadow-2xl space-y-4 animate-in zoom-in-95 text-[#FFFDF7]"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-rose-400">
              <div className="w-10 h-10 rounded-xl bg-rose-950/80 border border-rose-600/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">¿Eliminar Partido?</h3>
                <p className="text-[11px] text-gray-400">Esta acción no se puede deshacer</p>
              </div>
            </div>

            <div className="p-3 bg-[#071228]/70 border border-rose-900/40 rounded-xl text-xs space-y-1">
              <p className="font-bold text-white text-sm">
                {matchToDelete.homeTeamName || 'Local'} ({matchToDelete.homeScore ?? 0}) vs {matchToDelete.awayTeamName || 'Visitante'} ({matchToDelete.awayScore ?? 0})
              </p>
              <p className="text-[11px] text-slate-300">
                {matchToDelete.title || 'Partido'} · {matchToDelete.date || ''}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setMatchToDelete(null)}
                className="px-3.5 py-2 bg-[#0E224A] hover:bg-[#16356E] text-slate-200 rounded-lg text-xs font-bold font-mono border border-[#203a70] transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = matchToDelete.id;
                  setMatchToDelete(null);
                  onDeleteGame?.(id);
                  setMatchesVersion(v => v + 1);
                  playSound('click', true);
                  triggerHaptic('medium', true);
                }}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold font-mono shadow-md flex items-center gap-1.5 transition active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Sí, Eliminar Partido</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
