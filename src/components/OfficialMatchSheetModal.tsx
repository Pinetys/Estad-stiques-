import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Game, PlayerBoxScore } from '../types';
import { calculatePlayerStats, calculateTeamStats, formatMinutesPlayed } from '../utils/statsCalculator';
import { parsePlayerMinutesPlayedSeconds } from '../utils/libraryUtils';
import { buildPeriodSummaries, downloadActaPdf, shareActaPdf } from '../utils/actaPdfGenerator';
import { playSound, triggerHaptic } from '../utils/soundHaptics';
import { PlayerShotMap, getShotCoordinates } from './PlayerShotMap';
import {
  FileText,
  Printer,
  X,
  Clock,
  Download,
  Share2,
  Check,
  MessageCircle,
  ClipboardList,
  PenLine,
} from 'lucide-react';

interface OfficialMatchSheetModalProps {
  game: Game;
  onClose: () => void;
  onUpdateCoachNotes?: (notes: string) => void;
}

export const OfficialMatchSheetModal: React.FC<OfficialMatchSheetModalProps> = ({
  game,
  onClose,
  onUpdateCoachNotes,
}) => {
  const printRef = useRef<HTMLDivElement>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [showMinutes, setShowMinutes] = useState<boolean>(false);
  const [includeCoachReport, setIncludeCoachReport] = useState<boolean>(true);
  const [coachNotes, setCoachNotes] = useState<string>(game.notes || '');
  const [notesSavedToast, setNotesSavedToast] = useState<boolean>(false);

  useEffect(() => {
    setCoachNotes(game.notes || '');
  }, [game.id]);

  const handleCoachNotesChange = (value: string) => {
    const trimmedMax = value.slice(0, 2000);
    setCoachNotes(trimmedMax);
    onUpdateCoachNotes?.(trimmedMax);
    setNotesSavedToast(true);
    setTimeout(() => setNotesSavedToast(false), 1800);
  };

  const periodSummaries = useMemo(() => buildPeriodSummaries(game), [game]);

  const playerStatsList: PlayerBoxScore[] = game.players.map(p =>
    calculatePlayerStats(p, game.events)
  );
  const teamStats = calculateTeamStats(game.players, game.events, game.homeTeamName);
  const totalTeamMinutesSeconds = game.players.reduce(
    (sum, p) => sum + parsePlayerMinutesPlayedSeconds(p.minutesPlayedSeconds, p.quarterSeconds),
    0
  );

  // Opponent scoring breakdown from events
  const opponentEvents = game.events.filter(e => e.isOpponentAction && e.pointsAdded > 0);
  const opponentScorersMap = new Map<string, { points: number; count: number }>();
  opponentEvents.forEach(e => {
    const key = e.opponentPlayerNumber ? `#${e.opponentPlayerNumber}` : 'General / Sin dorsal';
    const current = opponentScorersMap.get(key) || { points: 0, count: 0 };
    opponentScorersMap.set(key, {
      points: current.points + e.pointsAdded,
      count: current.count + 1,
    });
  });
  const opponentScorers = Array.from(opponentScorersMap.entries()).sort(
    (a, b) => b[1].points - a[1].points
  );

  // Running Score generator for the official sheet (up to 120 points)
  // Build a running sequence from scoring events
  const scoringEvents = [...game.events]
    .filter(e => e.pointsAdded > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  const handlePrint = () => {
    window.print();
  };

  const handlePrintWithMinutes = () => {
    setShowMinutes(true);
    setTimeout(() => {
      window.print();
    }, 250);
  };

  const handleDownloadPdf = () => {
    try {
      setIsExporting(true);
      downloadActaPdf(game, {
        showMinutes: false,
        includeCoachNotesAndPeriodCharts: includeCoachReport,
        coachNotes,
      });
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setToastMessage('¡Acta en PDF descargada con éxito!');
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('Error downloading PDF:', err);
      setToastMessage('Error al generar el PDF. Inténtalo de nuevo.');
      setTimeout(() => setToastMessage(null), 3000);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadPdfWithMinutes = () => {
    try {
      setIsExporting(true);
      downloadActaPdf(game, {
        showMinutes: true,
        includeCoachNotesAndPeriodCharts: includeCoachReport,
        coachNotes,
      });
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setToastMessage('¡Acta con minutos jugados descargada!');
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('Error downloading PDF with minutes:', err);
      setToastMessage('Error al generar el PDF. Inténtalo de nuevo.');
      setTimeout(() => setToastMessage(null), 3000);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadCoachReportPdf = () => {
    try {
      setIsExporting(true);
      setIncludeCoachReport(true);
      downloadActaPdf(game, {
        showMinutes,
        includeCoachNotesAndPeriodCharts: true,
        coachNotes,
      });
      playSound('score', game.settings.soundEnabled);
      triggerHaptic('medium', game.settings.vibrationEnabled);
      setToastMessage('¡Reporte PDF con Notas y Tiros por Periodo generado!');
      setTimeout(() => setToastMessage(null), 3200);
    } catch (err) {
      console.error('Error downloading coach report PDF:', err);
      setToastMessage('Error al generar el reporte PDF. Inténtalo de nuevo.');
      setTimeout(() => setToastMessage(null), 3000);
    } finally {
      setIsExporting(false);
    }
  };

  const handleSharePdf = async () => {
    try {
      setIsExporting(true);
      playSound('click', game.settings.soundEnabled);
      triggerHaptic('light', game.settings.vibrationEnabled);
      const res = await shareActaPdf(game, {
        showMinutes: false,
        includeCoachNotesAndPeriodCharts: includeCoachReport,
        coachNotes,
      });
      if (res.method === 'download_fallback') {
        setToastMessage('PDF descargado para adjuntar en tu app favorita.');
      } else {
        setToastMessage('¡Acta compartida con éxito!');
      }
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('Error sharing PDF:', err);
      handleDownloadPdf();
    } finally {
      setIsExporting(false);
    }
  };

  const handleSharePdfWithMinutes = async () => {
    try {
      setIsExporting(true);
      playSound('click', game.settings.soundEnabled);
      triggerHaptic('light', game.settings.vibrationEnabled);
      const res = await shareActaPdf(game, {
        showMinutes: true,
        includeCoachNotesAndPeriodCharts: includeCoachReport,
        coachNotes,
      });
      if (res.method === 'download_fallback') {
        setToastMessage('PDF con minutos descargado.');
      } else {
        setToastMessage('¡Acta con minutos compartida con éxito!');
      }
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('Error sharing PDF with minutes:', err);
      handleDownloadPdfWithMinutes();
    } finally {
      setIsExporting(false);
    }
  };

  const handleWhatsAppShare = () => {
    const text = `🏀 *ACTA OFICIAL FIBA* - ${game.homeTeamName} vs ${game.awayTeamName}\n📅 Fecha: ${game.date} | Categoría: ${game.category || 'Oficial'}\n\n🏆 *Resultado Final*: ${game.homeTeamName} ${game.homeScore} - ${game.awayScore} ${game.awayTeamName}\n\nGenerado con BasketStats PRO`;
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
  };

  return (
    <div
      id="official-match-sheet-modal"
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 overflow-y-auto animate-in fade-in"
      onClick={onClose}
    >
      <div
        className="bg-[#14161B] border border-gray-700 rounded-2xl max-w-4xl w-full p-3 sm:p-5 shadow-2xl space-y-3 my-auto animate-in zoom-in-95 max-h-[96vh] flex flex-col relative"
        onClick={e => e.stopPropagation()}
      >
        {/* Toast notification banner */}
        {toastMessage && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-50 bg-emerald-600 text-white font-mono font-bold text-xs px-4 py-2 rounded-full shadow-2xl flex items-center gap-2 border border-emerald-400 animate-in fade-in slide-in-from-top-2">
            <Check className="w-4 h-4" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* Header with actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-gray-800 gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-950/80 border border-blue-500/40 text-blue-400 rounded-xl shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white uppercase tracking-wider flex items-center gap-2">
                <span>Acta Oficial de Partido</span>
                <span className="text-[10px] bg-blue-500/20 text-blue-300 border border-blue-500/40 px-2 py-0.5 rounded-full font-mono">
                  FIBA / FEB Format
                </span>
              </h2>
              <p className="text-xs text-gray-400 font-mono">
                Documento oficial maquetado en PDF de alta resolución
              </p>
            </div>
          </div>

          {/* Action Buttons: Mobile & Tablet Optimized */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Toggle show minutes */}
            <button
              type="button"
              onClick={() => setShowMinutes(!showMinutes)}
              className={`px-2.5 py-2 rounded-xl text-xs font-mono font-bold border transition flex items-center gap-1.5 active:scale-95 ${
                showMinutes
                  ? 'bg-amber-500/25 border-amber-400 text-amber-300 shadow-sm shadow-amber-500/20'
                  : 'bg-neutral-800 border-neutral-700 text-neutral-300 hover:text-white'
              }`}
              title="Mostrar u ocultar los minutos jugados en el acta"
            >
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              <span>Minutos: {showMinutes ? 'ACTIVO' : 'NO'}</span>
            </button>

            {/* Toggle Coach Notes & Period Shot Charts */}
            <button
              type="button"
              onClick={() => setIncludeCoachReport(!includeCoachReport)}
              className={`px-2.5 py-2 rounded-xl text-xs font-mono font-bold border transition flex items-center gap-1.5 active:scale-95 ${
                includeCoachReport
                  ? 'bg-indigo-500/25 border-indigo-400 text-indigo-200 shadow-sm shadow-indigo-500/20'
                  : 'bg-neutral-800 border-neutral-700 text-neutral-300 hover:text-white'
              }`}
              title="Incluir Notas del entrenador y Gráficos de tiro por cada periodo en vista previa, envío y PDF"
            >
              <ClipboardList className="w-3.5 h-3.5 text-indigo-300" />
              <span>Notas + Periodos: {includeCoachReport ? 'SÍ' : 'NO'}</span>
            </button>

            {/* Print Official Acta WITH MINUTES */}
            <button
              type="button"
              onClick={handlePrintWithMinutes}
              className="px-3 py-2 bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 active:from-amber-700 active:to-orange-700 text-white rounded-xl text-xs font-black font-mono shadow-md flex items-center gap-1.5 transition active:scale-95 border border-amber-400"
              title="Imprimir Acta Oficial reflejando los minutos jugados de cada jugador"
            >
              <Printer className="w-4 h-4 text-amber-200" />
              <span>IMPRIMIR ACTA CON MINUTOS</span>
            </button>

            {/* Dedicated Coach Report PDF (Acta + Notas + Tiros por Periodo) */}
            <button
              type="button"
              onClick={handleDownloadCoachReportPdf}
              disabled={isExporting}
              className="px-3 py-2 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 active:from-indigo-700 active:to-violet-700 text-white rounded-xl text-xs font-black font-mono shadow-md flex items-center gap-1.5 transition active:scale-95 border border-indigo-400"
              title="Generar reporte PDF completo del acta oficial con Notas del entrenador y gráficos de tiro resumidos por cada periodo"
            >
              <ClipboardList className="w-3.5 h-3.5 text-indigo-200" />
              <span>PDF REPORTE ENTRENADOR</span>
            </button>

            {/* Primary: Download PDF */}
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isExporting}
              className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white rounded-xl text-xs font-black font-mono shadow-md flex items-center gap-1.5 transition active:scale-95 border border-emerald-400"
              title="Descargar archivo PDF al móvil o tablet"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF ESTÁNDAR</span>
            </button>

            {/* Download PDF with Minutes */}
            <button
              type="button"
              onClick={handleDownloadPdfWithMinutes}
              disabled={isExporting}
              className="px-3 py-2 bg-neutral-800 hover:bg-neutral-700 active:bg-neutral-900 text-amber-300 rounded-xl text-xs font-black font-mono shadow-md flex items-center gap-1.5 transition active:scale-95 border border-amber-500/50"
              title="Descargar Acta en PDF con los minutos de cada jugador"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              <span>PDF MINUTOS</span>
            </button>

            {/* Primary: Native Share PDF */}
            <button
              type="button"
              onClick={showMinutes ? handleSharePdfWithMinutes : handleSharePdf}
              disabled={isExporting}
              className="px-3 py-2 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white rounded-xl text-xs font-black font-mono shadow-md flex items-center gap-1.5 transition active:scale-95 border border-blue-400"
              title="Compartir o enviar archivo PDF por WhatsApp, Telegram, etc."
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>ENVIAR</span>
            </button>

            {/* WhatsApp Text */}
            <button
              type="button"
              onClick={handleWhatsAppShare}
              className="p-2 bg-green-700 hover:bg-green-600 text-white rounded-xl text-xs font-bold transition active:scale-95"
              title="Enviar resumen por WhatsApp"
            >
              <MessageCircle className="w-4 h-4 fill-white" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-gray-300 transition ml-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Coach Notes Interactive Editor (non-print bar) */}
        <div className="bg-neutral-950/75 border border-indigo-500/35 rounded-xl p-2.5 sm:p-3 space-y-1.5 shrink-0 print:hidden">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="official-sheet-coach-notes"
              className="text-xs font-bold font-mono uppercase tracking-wider text-indigo-200 flex items-center gap-1.5"
            >
              <PenLine className="w-3.5 h-3.5 text-indigo-400" />
              <span>Notas del Entrenador (se incluyen en el reporte PDF)</span>
            </label>
            <div className="flex items-center gap-2 text-[10px] font-mono">
              {notesSavedToast && (
                <span className="text-emerald-400 font-bold">✓ Guardado en partido</span>
              )}
              <span className="text-neutral-400">{coachNotes.length}/2000</span>
            </div>
          </div>
          <textarea
            id="official-sheet-coach-notes"
            value={coachNotes}
            onChange={e => handleCoachNotesChange(e.target.value)}
            rows={2}
            placeholder="Escribe observaciones tácticas, valoración defensiva, ajustes de rotaciones o conclusiones post-partido para el reporte PDF..."
            className="w-full rounded-lg bg-neutral-900 border border-neutral-700 focus:border-indigo-400 focus:outline-none px-3 py-2 text-xs text-white placeholder:text-neutral-500 resize-y min-h-[54px] max-h-[140px]"
          />
        </div>

        {/* Printable Paper Canvas */}
        <div className="overflow-y-auto flex-1 p-2 bg-neutral-900 rounded-xl">
          <div
            ref={printRef}
            id="printable-official-acta"
            className="bg-white text-black p-6 sm:p-8 rounded shadow-lg max-w-3xl mx-auto space-y-4 font-sans text-xs print:p-0 print:m-0 print:shadow-none print:w-full"
            style={{ minHeight: '840px' }}
          >
            {/* Acta Header */}
            <div className="border-b-2 border-black pb-3">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-[10px] font-black uppercase tracking-widest text-neutral-600 font-mono">
                    FEDERACIÓN DE BALONCESTO • ACTA OFICIAL DE PARTIDO
                  </div>
                  <h1 className="text-xl font-black uppercase tracking-tight text-black mt-0.5">
                    {game.homeTeamName} vs {game.awayTeamName}
                  </h1>
                </div>
                <div className="text-right font-mono text-[11px]">
                  <div className="font-bold">PARTIDO Nº: {game.id.slice(0, 8).toUpperCase()}</div>
                  <div className="text-neutral-600">Fecha: {game.date}</div>
                  <div className="text-neutral-600">Pabellón: {game.location || 'Polideportivo Municipal'}</div>
                </div>
              </div>

              {/* Match Final Result Banner */}
              <div className="mt-3 bg-neutral-100 border border-neutral-300 rounded p-2 flex items-center justify-around font-mono">
                <div className="text-center">
                  <div className="text-[10px] font-bold text-neutral-600 uppercase">EQUIPO A (LOCAL)</div>
                  <div className="text-lg font-black">{game.homeTeamName}</div>
                  <div className="text-2xl font-black text-black">{game.homeScore}</div>
                </div>

                <div className="text-center px-4">
                  <div className="text-xs font-bold text-neutral-500 uppercase">TANTEO FINAL</div>
                  <div className="text-sm font-bold text-neutral-700">
                    {game.status === 'finished' ? 'FINALIZADO' : 'EN DISPUTA'}
                  </div>
                </div>

                <div className="text-center">
                  <div className="text-[10px] font-bold text-neutral-600 uppercase">EQUIPO B (VISITANTE)</div>
                  <div className="text-lg font-black">{game.awayTeamName}</div>
                  <div className="text-2xl font-black text-black">{game.awayScore}</div>
                </div>
              </div>

              {/* Parciales por cuarto */}
              <div className="mt-2 flex flex-wrap gap-1 text-center font-mono text-[10px]">
                {game.quarterScores.map(q => (
                  <div key={q.quarter} className="flex-1 min-w-[55px] bg-neutral-50 border border-neutral-300 p-1 rounded">
                    <div className="font-bold text-neutral-600">{q.quarterLabel}</div>
                    <div className="font-black text-xs">
                      {q.home} - {q.away}
                    </div>
                  </div>
                ))}
                <div className="flex-1 min-w-[70px] bg-neutral-200 border border-neutral-400 p-1 rounded font-bold">
                  <div className="text-neutral-700">FALTAS EQ.</div>
                  <div className="text-xs font-black">
                    {game.homeQuarterFouls} - {game.awayQuarterFouls}
                  </div>
                </div>
              </div>
            </div>

            {/* Equipo A Roster & Fouls Table */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="font-black uppercase tracking-wider text-xs">
                  EQUIPO A: {game.homeTeamName} (Plantilla y Faltas Oficiales)
                </span>
                <span className="text-[10px] font-mono text-neutral-600">
                  Tiempos Muertos restantes: {game.homeTimeouts}/3
                </span>
              </div>

              <table className="w-full border-collapse border border-neutral-400 text-[10px] font-mono">
                <thead>
                  <tr className="bg-neutral-200 text-neutral-800 font-bold border-b border-neutral-400">
                    <th className="border border-neutral-300 p-1 text-center w-8">Nº</th>
                    <th className="border border-neutral-300 p-1 text-left">Jugador / Licencia</th>
                    <th className="border border-neutral-300 p-1 text-center w-10">Pos</th>
                    {showMinutes && (
                      <th className="border border-neutral-300 p-1 text-center w-12 bg-amber-100 text-amber-900 font-black">
                        MIN
                      </th>
                    )}
                    <th className="border border-neutral-300 p-1 text-center" colSpan={5}>
                      Faltas Personales (1 2 3 4 5)
                    </th>
                    <th className="border border-neutral-300 p-1 text-center w-12">T2</th>
                    <th className="border border-neutral-300 p-1 text-center w-12">T3</th>
                    <th className="border border-neutral-300 p-1 text-center w-12">TL</th>
                    <th className="border border-neutral-300 p-1 text-center w-12 bg-neutral-300">PTS</th>
                    <th className="border border-neutral-300 p-1 text-center w-10">VAL</th>
                    <th className="border border-neutral-300 p-1 text-center w-10">+/-</th>
                  </tr>
                </thead>
                <tbody>
                  {playerStatsList.map((p, idx) => {
                    const fouls = p.foulsPersonal;
                    return (
                      <tr
                        key={p.player.id}
                        className={idx % 2 === 0 ? 'bg-white' : 'bg-neutral-50'}
                      >
                        <td className="border border-neutral-300 p-1 text-center font-black">
                          #{p.player.number}
                        </td>
                        <td className="border border-neutral-300 p-1 font-bold">
                          {p.player.name} {p.player.starter ? '(Inicial)' : ''}
                        </td>
                        <td className="border border-neutral-300 p-1 text-center text-neutral-600">
                          {p.player.position}
                        </td>
                        {showMinutes && (
                          <td className="border border-neutral-300 p-1 text-center font-bold text-amber-900 bg-amber-50">
                            {p.minutesPlayedFormatted}
                          </td>
                        )}
                        {/* 5 Fouls Slots */}
                        {[1, 2, 3, 4, 5].map(slot => (
                          <td
                            key={slot}
                            className={`border border-neutral-300 p-1 text-center font-bold w-6 ${
                              slot <= fouls ? 'bg-rose-100 text-rose-800 font-black' : 'text-neutral-300'
                            }`}
                          >
                            {slot <= fouls ? (slot === 5 ? '5*' : 'P') : '•'}
                          </td>
                        ))}
                        <td className="border border-neutral-300 p-1 text-center">
                          {p.twoPointsMade}/{p.twoPointsAttempted}
                        </td>
                        <td className="border border-neutral-300 p-1 text-center">
                          {p.threePointsMade}/{p.threePointsAttempted}
                        </td>
                        <td className="border border-neutral-300 p-1 text-center">
                          {p.freeThrowsMade}/{p.freeThrowsAttempted}
                        </td>
                        <td className="border border-neutral-300 p-1 text-center font-black bg-neutral-100 text-xs">
                          {p.points}
                        </td>
                        <td className="border border-neutral-300 p-1 text-center font-bold">
                          {p.efficiency}
                        </td>
                        <td className="border border-neutral-300 p-1 text-center font-bold">
                          {p.plusMinus > 0 ? `+${p.plusMinus}` : p.plusMinus}
                        </td>
                      </tr>
                    );
                  })}
                  {/* Totals Row */}
                  <tr className="bg-neutral-200 font-black border-t-2 border-neutral-400">
                    <td colSpan={3} className="border border-neutral-300 p-1 text-right">
                      TOTALES EQUIPO:
                    </td>
                    {showMinutes && (
                      <td className="border border-neutral-300 p-1 text-center font-bold text-amber-900 bg-amber-100">
                        {formatMinutesPlayed(totalTeamMinutesSeconds)}
                      </td>
                    )}
                    <td colSpan={5} className="border border-neutral-300 p-1 text-center">
                      {teamStats.foulsPersonal} Faltas
                    </td>
                    <td className="border border-neutral-300 p-1 text-center">
                      {teamStats.twoPointsMade}/{teamStats.twoPointsAttempted}
                    </td>
                    <td className="border border-neutral-300 p-1 text-center">
                      {teamStats.threePointsMade}/{teamStats.threePointsAttempted}
                    </td>
                    <td className="border border-neutral-300 p-1 text-center">
                      {teamStats.freeThrowsMade}/{teamStats.freeThrowsAttempted}
                    </td>
                    <td className="border border-neutral-300 p-1 text-center text-sm bg-neutral-300">
                      {teamStats.points}
                    </td>
                    <td className="border border-neutral-300 p-1 text-center">
                      {teamStats.efficiency}
                    </td>
                    <td className="border border-neutral-300 p-1 text-center">
                      {game.homeScore - game.awayScore > 0
                        ? `+${game.homeScore - game.awayScore}`
                        : game.homeScore - game.awayScore}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Equipo B Summary (Scouting de Anotadores Oponentes) */}
            <div className="bg-neutral-50 border border-neutral-300 rounded p-2.5 font-mono text-[10px]">
              <div className="font-black text-xs uppercase mb-1 flex items-center justify-between">
                <span>EQUIPO B: {game.awayTeamName} (Anotación Registrada)</span>
                <span className="text-neutral-600">Total: {game.awayScore} puntos</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-1">
                {opponentScorers.length > 0 ? (
                  opponentScorers.map(([scorer, data]) => (
                    <div
                      key={scorer}
                      className="bg-white border border-neutral-300 p-1.5 rounded flex items-center justify-between"
                    >
                      <span className="font-bold text-neutral-800">{scorer}:</span>
                      <span className="font-black text-neutral-900">{data.points} pts</span>
                    </div>
                  ))
                ) : (
                  <div className="col-span-4 text-neutral-500 text-center py-1">
                    Puntos totales del visitante: {game.awayScore} pts
                  </div>
                )}
              </div>
            </div>

            {/* Métricas Avanzadas FIBA (Ritmo, TS%, Eficiencia) */}
            <div className="grid grid-cols-4 gap-2 text-center font-mono text-[10px] bg-neutral-100 p-2 rounded border border-neutral-300">
              <div>
                <div className="text-neutral-600 font-bold">POSESIONES EST.</div>
                <div className="text-sm font-black">{teamStats.possessions}</div>
              </div>
              <div>
                <div className="text-neutral-600 font-bold">OFF. RATING</div>
                <div className="text-sm font-black">{teamStats.offensiveRating}</div>
              </div>
              <div>
                <div className="text-neutral-600 font-bold">DEF. RATING</div>
                <div className="text-sm font-black">{teamStats.defensiveRating}</div>
              </div>
              <div>
                <div className="text-neutral-600 font-bold">TRUE SHOOTING (TS%)</div>
                <div className="text-sm font-black">{teamStats.trueShootingPercentage}%</div>
              </div>
            </div>

            {/* Official Signatures Grid */}
            <div className="pt-4 border-t-2 border-neutral-300 font-mono text-[10px]">
              <div className="grid grid-cols-4 gap-4 text-center">
                <div className="border-t border-black pt-1">
                  <div className="font-bold">Anotador Oficial</div>
                  <div className="text-neutral-500 text-[9px] mt-4">(Firma)</div>
                </div>
                <div className="border-t border-black pt-1">
                  <div className="font-bold">Cronometrador / 24s</div>
                  <div className="text-neutral-500 text-[9px] mt-4">(Firma)</div>
                </div>
                <div className="border-t border-black pt-1">
                  <div className="font-bold">Capitán {game.homeTeamName}</div>
                  <div className="text-neutral-500 text-[9px] mt-4">(Firma)</div>
                </div>
                <div className="border-t border-black pt-1">
                  <div className="font-bold">Árbitro Principal</div>
                  <div className="text-neutral-500 text-[9px] mt-4">(Firma)</div>
                </div>
              </div>
            </div>

            {/* 7. OFFICIAL TEAM SHOT CHART (MAPA DE TIROS DEL EQUIPO) - PRINT & PDF */}
            <div className="pt-6 border-t-2 border-black space-y-3 print:break-before-page">
              <div className="flex items-center justify-between border-b-2 border-black pb-2">
                <div>
                  <div className="text-[10px] font-black uppercase tracking-wider text-neutral-600 font-mono">
                    ESTADÍSTICA GRÁFICA • CARTA Y MAPA DE TIROS
                  </div>
                  <h2 className="text-base sm:text-lg font-black uppercase tracking-tight text-neutral-900">
                    MAPA DE TIROS METIDOS Y FALLADOS — {game.homeTeamName}
                  </h2>
                </div>
                <div className="text-right font-mono text-[10px]">
                  <span className="font-bold text-neutral-900">
                    Efectividad: {teamStats.fieldGoalsPercentage}% TC ({teamStats.fieldGoalsMade}/{teamStats.fieldGoalsAttempted})
                  </span>
                  <div className="text-neutral-600">
                    T2: {teamStats.twoPointsPercentage}% | T3: {teamStats.threePointsPercentage}% | TL: {teamStats.freeThrowsPercentage}%
                  </div>
                </div>
              </div>

              {/* Shot Map Component with Light Theme for high-contrast crisp printing */}
              <div className="bg-neutral-50 p-2 sm:p-3 rounded-lg border border-neutral-300">
                <PlayerShotMap
                  shots={game.events.filter(e => ['2PM', '2PA', '3PM', '3PA'].includes(e.actionType))}
                  theme="light"
                  title={`Carta de Tiros Colectiva: ${game.homeTeamName}`}
                />
              </div>
            </div>

            {/* 8. COACH NOTES & PERIOD-BY-PERIOD SHOT SUMMARY REPORT */}
            {includeCoachReport && (
              <div className="pt-6 border-t-2 border-black space-y-4 print:break-before-page">
                {/* Coach Notes */}
                <div className="space-y-1.5">
                  <div className="bg-neutral-900 text-white px-3 py-1.5 rounded-t font-mono text-[10px] font-black uppercase tracking-wider flex items-center justify-between">
                    <span>Notas del Entrenador</span>
                    <span className="text-neutral-300 font-normal">
                      {game.homeTeamName} vs {game.awayTeamName}
                    </span>
                  </div>
                  <div className="border border-neutral-400 rounded-b p-3 bg-neutral-50 text-xs text-neutral-900 whitespace-pre-wrap min-h-[58px]">
                    {coachNotes.trim() ? (
                      coachNotes.trim()
                    ) : (
                      <div className="text-neutral-400 italic space-y-2">
                        <p>Sin observaciones escritas. Espacio reservado para notas del entrenador:</p>
                        <div className="border-b border-neutral-300 pt-2" />
                        <div className="border-b border-neutral-300 pt-2" />
                      </div>
                    )}
                  </div>
                </div>

                {/* Per-period Shot Charts & Shooting Breakdown */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between border-b-2 border-black pb-1.5">
                    <div>
                      <div className="text-[10px] font-black uppercase tracking-wider text-neutral-600 font-mono">
                        DESGLOSE POR CUARTOS • EFECTIVIDAD Y MAPA EN PISTA
                      </div>
                      <h3 className="text-sm sm:text-base font-black uppercase tracking-tight text-neutral-900">
                        GRÁFICOS DE TIRO RESUMIDOS POR CADA PERIODO
                      </h3>
                    </div>
                    <div className="text-[9px] font-mono text-neutral-600 text-right">
                      <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1" />Metido
                      <span className="mx-1.5">•</span>
                      <span className="text-red-600 font-black mr-1">×</span>Fallado
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {periodSummaries.map(p => (
                      <div
                        key={p.quarter}
                        className="border border-neutral-300 rounded-lg overflow-hidden bg-white shadow-sm"
                      >
                        <div className="bg-neutral-800 text-white px-2.5 py-1.5 flex items-center justify-between font-mono text-[10px] font-bold">
                          <span>{p.title}</span>
                          <span className="text-amber-300">
                            Parcial: {p.homePoints} - {p.awayPoints}
                          </span>
                        </div>
                        <div className="p-2.5 grid grid-cols-12 gap-2.5 items-center">
                          {/* Mini FIBA Half-Court SVG */}
                          <div className="col-span-5">
                            <svg
                              viewBox="0 0 100 93.3"
                              className="w-full h-auto rounded border border-amber-700/40 bg-[#eedec2]"
                            >
                              <rect x="33.7" y="2" width="32.6" height="38.6" fill="#dcc29e" stroke="#967858" strokeWidth="0.6" />
                              <circle cx="50" cy="40.6" r="12" fill="none" stroke="#82664a" strokeWidth="0.6" />
                              <line x1="8" y1="2" x2="8" y2="28" stroke="#ea580c" strokeWidth="0.8" />
                              <line x1="92" y1="2" x2="92" y2="28" stroke="#ea580c" strokeWidth="0.8" />
                              <path
                                d="M 8 28 A 43.5 43.5 0 0 0 92 28"
                                fill="none"
                                stroke="#ea580c"
                                strokeWidth="0.8"
                              />
                              <line x1="40" y1="8" x2="60" y2="8" stroke="#1e293b" strokeWidth="1.2" />
                              <circle cx="50" cy="11" r="2.6" fill="none" stroke="#ea580c" strokeWidth="0.9" />
                              {p.shots.map((shot, sIdx) => {
                                const c = getShotCoordinates(shot, sIdx);
                                const isMade = ['2PM', '3PM'].includes(shot.actionType);
                                if (isMade) {
                                  return (
                                    <g key={shot.id || sIdx}>
                                      <circle cx={c.x} cy={c.y} r="3" fill="#10b981" stroke="#064e3b" strokeWidth="0.6" />
                                      {shot.playerNumber !== undefined && (
                                        <text
                                          x={c.x}
                                          y={c.y + 1.1}
                                          textAnchor="middle"
                                          fontSize="3.4"
                                          fontWeight="bold"
                                          fill="#ffffff"
                                        >
                                          {shot.playerNumber}
                                        </text>
                                      )}
                                    </g>
                                  );
                                }
                                return (
                                  <g key={shot.id || sIdx} stroke="#dc2626" strokeWidth="1.1">
                                    <line x1={c.x - 2.2} y1={c.y - 2.2} x2={c.x + 2.2} y2={c.y + 2.2} />
                                    <line x1={c.x - 2.2} y1={c.y + 2.2} x2={c.x + 2.2} y2={c.y - 2.2} />
                                  </g>
                                );
                              })}
                              {p.shots.length === 0 && (
                                <text
                                  x="50"
                                  y="58"
                                  textAnchor="middle"
                                  fontSize="6"
                                  fill="#786955"
                                >
                                  Sin tiros
                                </text>
                              )}
                            </svg>
                          </div>

                          {/* Period Shooting Bars */}
                          <div className="col-span-7 space-y-1.5 font-mono text-[9px]">
                            <div className="bg-blue-50 border border-blue-200 rounded px-2 py-1 flex items-center justify-between">
                              <span className="font-bold text-blue-800">TC: {p.fgMade}/{p.fgAtt} ({p.fgPct}%)</span>
                              <span className="font-black text-orange-600">{p.homePoints} PTS</span>
                            </div>
                            {[
                              { label: 'T2', val: `${p.twoMade}/${p.twoAtt}`, pct: p.twoPct, bar: 'bg-blue-600', track: 'bg-blue-100', txt: 'text-blue-700' },
                              { label: 'T3', val: `${p.threeMade}/${p.threeAtt}`, pct: p.threePct, bar: 'bg-emerald-600', track: 'bg-emerald-100', txt: 'text-emerald-700' },
                              { label: 'TL', val: `${p.ftMade}/${p.ftAtt}`, pct: p.ftPct, bar: 'bg-amber-500', track: 'bg-amber-100', txt: 'text-amber-700' },
                            ].map(row => (
                              <div key={row.label} className="space-y-0.5">
                                <div className="flex items-center justify-between font-bold">
                                  <span className="text-neutral-700">{row.label}</span>
                                  <span className={row.txt}>{row.val} ({row.pct}%)</span>
                                </div>
                                <div className={`w-full h-1.5 rounded-full overflow-hidden ${row.track}`}>
                                  <div
                                    className={`h-full rounded-full ${row.bar}`}
                                    style={{ width: `${Math.min(100, Math.max(0, row.pct))}%` }}
                                  />
                                </div>
                              </div>
                            ))}
                            <div className="pt-0.5 border-t border-neutral-200 flex items-center justify-between text-[8.5px] text-neutral-600 font-bold">
                              <span>Pintura: {p.paintMade}/{p.paintAtt}</span>
                              <span>Mapa: {p.shots.length} tiros</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Footer watermark */}
            <div className="text-[9px] text-neutral-400 font-mono text-center pt-2">
              Generado con BasketStats Live • Sistema Oficial de Estadística y Scouting de Baloncesto
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between pt-2 border-t border-gray-800 shrink-0 font-mono text-xs">
          <span className="text-gray-400">
            Formato oficial A4 optimizado para descarga e impresión.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-lg flex items-center gap-1.5 shadow transition"
            >
              <Printer className="w-4 h-4" />
              <span>Imprimir / Guardar PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-gray-300 font-bold rounded-lg transition"
            >
              Cerrar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
