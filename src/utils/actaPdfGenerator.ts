import { jsPDF } from 'jspdf';
import { Game, PlayerBoxScore } from '../types';
import { calculatePlayerStats, calculateTeamStats } from './statsCalculator';
import { getShotCoordinates } from '../components/PlayerShotMap';

export interface OfficialActaPdfOptions {
  showMinutes?: boolean;
  includeCoachNotesAndPeriodCharts?: boolean;
  coachNotes?: string;
}

function encodeUtf8ToBase64(str: string): string {
  try {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  } catch {
    return btoa(unescape(encodeURIComponent(str)));
  }
}

function buildEmbeddedActaKeywords(game: Game, coachNotesText: string): string {
  try {
    const compactPayload = {
      ...game,
      homeTeamLogo: game.homeTeamLogo && game.homeTeamLogo.length <= 200 ? game.homeTeamLogo : undefined,
      awayTeamLogo: game.awayTeamLogo && game.awayTeamLogo.length <= 200 ? game.awayTeamLogo : undefined,
      notes: coachNotesText || game.notes || '',
      status: game.status || 'finished',
    };
    const b64 = encodeUtf8ToBase64(JSON.stringify(compactPayload));
    return `BasketStats PRO Acta Oficial BSPRO_ACTA_V1:${b64}:END_BSPRO_ACTA`;
  } catch {
    return 'BasketStats PRO Acta Oficial';
  }
}

/**
 * Generates an official, beautifully structured FIBA/FEB-compliant PDF match sheet (Acta Oficial)
 * using pure vector rendering in jsPDF for 100% reliable mobile downloading and sharing.
 */
export function generateOfficialActaPdf(game: Game, options?: OfficialActaPdfOptions): jsPDF {
  const showMinutes = Boolean(options?.showMinutes);
  const includeCoachReport = Boolean(options?.includeCoachNotesAndPeriodCharts);
  const coachNotesText = (options?.coachNotes !== undefined ? options.coachNotes : game.notes) || '';
  const periodSummaries = buildPeriodSummaries(game);
  const coachPagesCount = includeCoachReport ? Math.max(1, Math.ceil(periodSummaries.length / 4)) : 0;
  const totalPages = 2 + coachPagesCount;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  try {
    doc.setProperties({
      title: `Acta Oficial - ${game.homeTeamName} vs ${game.awayTeamName}`,
      subject: `BasketStats PRO ${game.date || ''}`,
      creator: 'BasketStats Live',
      keywords: buildEmbeddedActaKeywords(game, coachNotesText),
    });
  } catch {}

  const playerStatsList = game.players.map(p =>
    calculatePlayerStats(p, game.events)
  );
  const teamStats = calculateTeamStats(game.players, game.events, game.homeTeamName);

  const pageWidth = doc.internal.pageSize.getWidth();
  let y = 14;

  // 1. TOP BANNER / HEADER
  doc.setFillColor(20, 24, 33);
  doc.rect(10, y, pageWidth - 20, 24, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('ACTA OFICIAL DE PARTIDO • FEDERACIÓN DE BALONCESTO', pageWidth / 2, y + 8, { align: 'center' });

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(220, 220, 220);
  const subheader = `Categoría: ${game.category || 'Oficial'}  |  Fecha: ${game.date}  |  Estado: ${game.status === 'finished' ? 'FINALIZADO' : 'EN JUEGO'}${showMinutes ? '  |  CON MINUTOS JUGADOS' : ''}`;
  doc.text(subheader, pageWidth / 2, y + 15, { align: 'center' });

  doc.setFontSize(8);
  doc.setTextColor(249, 115, 22);
  doc.text(showMinutes ? 'CERTIFICACIÓN CON CONTROL DE MINUTOS JUGADOS • BASKETSTATS PRO' : 'CERTIFICACIÓN Y ESTADÍSTICA DIGITALIZADA • BASKETSTATS PRO', pageWidth / 2, y + 20, { align: 'center' });

  y += 28;

  // 2. TEAMS & FINAL SCORE BOARD
  doc.setFillColor(245, 247, 250);
  doc.setDrawColor(200, 205, 215);
  doc.setLineWidth(0.4);
  doc.roundedRect(10, y, pageWidth - 20, 22, 2, 2, 'FD');

  // Home Team
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(234, 88, 12);
  doc.text(game.homeTeamName || 'EQUIPO LOCAL', 20, y + 9);
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  doc.text(String(game.homeScore), 20, y + 18);

  // VS
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(120, 120, 120);
  doc.text('VS', pageWidth / 2, y + 12, { align: 'center' });

  // Away Team
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(37, 99, 235);
  doc.text(game.awayTeamName || 'EQUIPO VISITANTE', pageWidth - 20, y + 9, { align: 'right' });
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  doc.text(String(game.awayScore), pageWidth - 20, y + 18, { align: 'right' });

  y += 26;

  // 3. QUARTER BREAKDOWN TABLE
  doc.setFillColor(240, 242, 245);
  doc.rect(10, y, pageWidth - 20, 6, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(50, 50, 50);
  doc.text('PARCIALES POR CUARTOS', 14, y + 4.5);

  y += 8;
  const colWidth = (pageWidth - 20) / Math.max(5, game.quarterScores.length + 1);
  
  // Headers
  doc.setFontSize(7.5);
  doc.setTextColor(100, 100, 100);
  doc.text('EQUIPO', 14, y);
  game.quarterScores.forEach((qs, i) => {
    doc.text(qs.quarterLabel, 14 + (i + 1) * colWidth, y, { align: 'center' });
  });

  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(234, 88, 12);
  doc.text(game.homeTeamName.slice(0, 18), 14, y);
  game.quarterScores.forEach((qs, i) => {
    doc.setTextColor(15, 23, 42);
    doc.text(String(qs.home), 14 + (i + 1) * colWidth, y, { align: 'center' });
  });

  y += 4;
  doc.setTextColor(37, 99, 235);
  doc.text(game.awayTeamName.slice(0, 18), 14, y);
  game.quarterScores.forEach((qs, i) => {
    doc.setTextColor(15, 23, 42);
    doc.text(String(qs.away), 14 + (i + 1) * colWidth, y, { align: 'center' });
  });

  y += 8;

  // 4. PLAYER BOX SCORE TABLE (ESTADÍSTICAS OFICIALES)
  doc.setFillColor(20, 24, 33);
  doc.rect(10, y, pageWidth - 20, 6, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(`PLANTILLA Y ESTADÍSTICAS${showMinutes ? ' (CON MINUTOS JUGADOS)' : ''}: ${game.homeTeamName.toUpperCase()}`, 14, y + 4.2);

  y += 8;

  // Table Column Headers
  const tableHeaders = showMinutes
    ? [
        { label: 'Nº', x: 12, align: 'left' },
        { label: 'JUGADOR', x: 19, align: 'left' },
        { label: 'MIN', x: 55, align: 'center' },
        { label: '5I', x: 65, align: 'center' },
        { label: 'PTS', x: 73, align: 'center' },
        { label: 'T2', x: 84, align: 'center' },
        { label: 'T3', x: 97, align: 'center' },
        { label: 'TL', x: 110, align: 'center' },
        { label: 'REB', x: 123, align: 'center' },
        { label: 'AST', x: 135, align: 'center' },
        { label: 'ROB', x: 145, align: 'center' },
        { label: 'PER', x: 155, align: 'center' },
        { label: 'TAP', x: 165, align: 'center' },
        { label: 'FALTAS', x: 178, align: 'center' },
        { label: 'VAL', x: 194, align: 'center' },
      ]
    : [
        { label: 'Nº', x: 12, align: 'left' },
        { label: 'JUGADOR', x: 20, align: 'left' },
        { label: '5I', x: 62, align: 'center' },
        { label: 'PTS', x: 70, align: 'center' },
        { label: 'T2', x: 82, align: 'center' },
        { label: 'T3', x: 96, align: 'center' },
        { label: 'TL', x: 110, align: 'center' },
        { label: 'REB', x: 124, align: 'center' },
        { label: 'AST', x: 136, align: 'center' },
        { label: 'ROB', x: 146, align: 'center' },
        { label: 'PER', x: 156, align: 'center' },
        { label: 'TAP', x: 166, align: 'center' },
        { label: 'FALTAS', x: 178, align: 'center' },
        { label: 'VAL', x: 194, align: 'center' },
      ];

  doc.setFillColor(235, 238, 243);
  doc.rect(10, y - 2, pageWidth - 20, 5, 'F');
  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(70, 75, 85);
  tableHeaders.forEach(h => {
    doc.text(h.label, h.x, y + 1.5, { align: (h.align as any) || 'left' });
  });

  y += 5.5;

  // Render player rows
  playerStatsList.forEach((p, idx) => {
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(10, y - 2.5, pageWidth - 20, 5, 'F');
    }

    doc.setFontSize(7);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(`#${p.player.number}`, 12, y + 1);

    doc.setFont('helvetica', 'normal');
    if (showMinutes) {
      doc.text(p.player.name.slice(0, 19), 19, y + 1);

      // Dedicated Minutes column
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(234, 88, 12);
      doc.text(p.minutesPlayedFormatted || '00:00', 55, y + 1, { align: 'center' });
      doc.setTextColor(15, 23, 42);

      doc.setFont('helvetica', 'normal');
      doc.text(p.player.starter ? '★' : '-', 65, y + 1, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.text(String(p.points), 73, y + 1, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.text(`${p.twoPointsMade}/${p.twoPointsAttempted}`, 84, y + 1, { align: 'center' });
      doc.text(`${p.threePointsMade}/${p.threePointsAttempted}`, 97, y + 1, { align: 'center' });
      doc.text(`${p.freeThrowsMade}/${p.freeThrowsAttempted}`, 110, y + 1, { align: 'center' });

      doc.text(String(p.totalRebounds), 123, y + 1, { align: 'center' });
      doc.text(String(p.assists), 135, y + 1, { align: 'center' });
      doc.text(String(p.steals), 145, y + 1, { align: 'center' });
      doc.text(String(p.turnovers), 155, y + 1, { align: 'center' });
      doc.text(String(p.blocks), 165, y + 1, { align: 'center' });
    } else {
      doc.text(p.player.name.slice(0, 24), 20, y + 1);
      doc.text(p.player.starter ? '★' : '-', 62, y + 1, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.text(String(p.points), 70, y + 1, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.text(`${p.twoPointsMade}/${p.twoPointsAttempted}`, 82, y + 1, { align: 'center' });
      doc.text(`${p.threePointsMade}/${p.threePointsAttempted}`, 96, y + 1, { align: 'center' });
      doc.text(`${p.freeThrowsMade}/${p.freeThrowsAttempted}`, 110, y + 1, { align: 'center' });

      doc.text(String(p.totalRebounds), 124, y + 1, { align: 'center' });
      doc.text(String(p.assists), 136, y + 1, { align: 'center' });
      doc.text(String(p.steals), 146, y + 1, { align: 'center' });
      doc.text(String(p.turnovers), 156, y + 1, { align: 'center' });
      doc.text(String(p.blocks), 166, y + 1, { align: 'center' });
    }

    // Fouls representation: discreet vector circles (no encoding error, not oversized)
    const foulsCount = Math.min(5, Math.max(0, p.foulsPersonal || 0));
    const startX = 173.2;
    const dotSpacing = 2.4;
    for (let f = 1; f <= 5; f++) {
      const cx = startX + (f - 1) * dotSpacing;
      const cy = y - 0.2;
      if (f <= foulsCount) {
        doc.setFillColor(p.foulsPersonal >= 5 ? 220 : 185, p.foulsPersonal >= 5 ? 38 : 28, 28);
        doc.circle(cx, cy, 0.55, 'F');
      } else {
        doc.setDrawColor(200, 205, 215);
        doc.setLineWidth(0.15);
        doc.circle(cx, cy, 0.55, 'S');
      }
    }

    // Valuation
    doc.setFontSize(7);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(p.efficiency >= 10 ? 16 : 80, p.efficiency >= 10 ? 140 : 80, 40);
    doc.text(String(p.efficiency), 194, y + 1, { align: 'center' });

    y += 5;
  });

  // Totals row
  y += 1;
  doc.setFillColor(230, 235, 245);
  doc.rect(10, y - 2.5, pageWidth - 20, 5.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(15, 23, 42);
  doc.text('TOTALES EQUIPO', showMinutes ? 19 : 20, y + 1.2);
  if (showMinutes) {
    const totalMinutesSecs = playerStatsList.reduce((acc, p) => acc + (p.player.minutesPlayedSeconds || 0), 0);
    const totalMinM = Math.floor(totalMinutesSecs / 60);
    doc.setTextColor(234, 88, 12);
    doc.text(`${totalMinM}'`, 55, y + 1.2, { align: 'center' });
    doc.setTextColor(15, 23, 42);
    doc.text(String(teamStats.points), 73, y + 1.2, { align: 'center' });
    doc.text(`${teamStats.twoPointsMade}/${teamStats.twoPointsAttempted}`, 84, y + 1.2, { align: 'center' });
    doc.text(`${teamStats.threePointsMade}/${teamStats.threePointsAttempted}`, 97, y + 1.2, { align: 'center' });
    doc.text(`${teamStats.freeThrowsMade}/${teamStats.freeThrowsAttempted}`, 110, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.totalRebounds), 123, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.assists), 135, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.steals), 145, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.turnovers), 155, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.blocks), 165, y + 1.2, { align: 'center' });
  } else {
    doc.text(String(teamStats.points), 70, y + 1.2, { align: 'center' });
    doc.text(`${teamStats.twoPointsMade}/${teamStats.twoPointsAttempted}`, 82, y + 1.2, { align: 'center' });
    doc.text(`${teamStats.threePointsMade}/${teamStats.threePointsAttempted}`, 96, y + 1.2, { align: 'center' });
    doc.text(`${teamStats.freeThrowsMade}/${teamStats.freeThrowsAttempted}`, 110, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.totalRebounds), 124, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.assists), 136, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.steals), 146, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.turnovers), 156, y + 1.2, { align: 'center' });
    doc.text(String(teamStats.blocks), 166, y + 1.2, { align: 'center' });
  }
  doc.text(`${teamStats.foulsPersonal || 0}F`, 178, y + 1.2, { align: 'center' });
  doc.text(String(teamStats.efficiency), 194, y + 1.2, { align: 'center' });

  y += 7;

  // 4b. RESUMEN GRÁFICO DEL RENDIMIENTO DEL EQUIPO (PORCENTAJES DE TIRO GLOBALES)
  y = renderTeamShootingSummaryBlock(doc, y, pageWidth, teamStats);

  // 5. OPPONENT SCOUTING & SUMMARY
  doc.setFillColor(240, 242, 245);
  doc.rect(10, y, pageWidth - 20, 5, 'F');
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(50, 50, 50);
  doc.text(`DESGLOSE RIVAL: ${game.awayTeamName.toUpperCase()} (${game.awayScore} PTS)`, 14, y + 3.5);

  y += 8;
  const oppScoring = game.events.filter(e => e.isOpponentAction && e.pointsAdded > 0);
  const oppMap = new Map<string, number>();
  oppScoring.forEach(e => {
    const k = e.opponentPlayerNumber ? `#${e.opponentPlayerNumber}` : 'Equipo/General';
    oppMap.set(k, (oppMap.get(k) || 0) + e.pointsAdded);
  });

  const oppList = Array.from(oppMap.entries()).sort((a, b) => b[1] - a[1]);
  doc.setFontSize(7);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(60, 60, 60);

  if (oppList.length > 0) {
    const oppSummaryStr = oppList.map(([dorsal, pts]) => `${dorsal}: ${pts} pts`).join('  |  ');
    doc.text(oppSummaryStr.slice(0, 110), 14, y);
  } else {
    doc.text('Anotación registrada en marcador general.', 14, y);
  }

  y += 12;

  // 6. OFFICIAL SIGNATURES & VERIFICATION
  doc.setDrawColor(180, 185, 195);
  doc.setLineWidth(0.3);
  doc.line(10, y, pageWidth - 10, y);

  y += 8;
  doc.setFontSize(7);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 100, 100);

  const sigCol = (pageWidth - 20) / 3;

  doc.text('ÁRBITRO PRINCIPAL', 14, y);
  doc.line(14, y + 10, 14 + sigCol - 8, y + 10);
  doc.text('Firma y Licencia', 14, y + 14);

  doc.text('ANOTADOR / OFICIAL DE MESA', 14 + sigCol, y);
  doc.line(14 + sigCol, y + 10, 14 + sigCol * 2 - 8, y + 10);
  doc.text('Firma y Licencia', 14 + sigCol, y + 14);

  doc.text('ENTRENADOR PRINCIPAL', 14 + sigCol * 2, y);
  doc.line(14 + sigCol * 2, y + 10, pageWidth - 14, y + 10);
  doc.text('Conforme Acta Digital', 14 + sigCol * 2, y + 14);

  // Footer stamp
  y += 22;
  doc.setFontSize(6.5);
  doc.setTextColor(140, 140, 140);
  doc.text(`Generado automáticamente por BasketStats PRO el ${new Date().toLocaleString('es-ES')} | ID: ${game.id} | Pág. 1 de ${totalPages}`, pageWidth / 2, y, { align: 'center' });

  // =========================================================================
  // PAGE 2: MAPA Y CARTA DE TIROS DEL EQUIPO (METIDOS Y FALLADOS)
  // =========================================================================
  doc.addPage('a4', 'portrait');
  renderTeamShotChartPage(doc, game, teamStats, 2, totalPages);

  // =========================================================================
  // PAGE 3+: REPORTE DEL ENTRENADOR (NOTAS + GRÁFICOS DE TIRO POR PERIODO)
  // =========================================================================
  if (includeCoachReport) {
    renderCoachNotesAndPeriodShotChartsPages(
      doc,
      game,
      coachNotesText,
      periodSummaries,
      3,
      totalPages
    );
  }

  return doc;
}

/**
 * Renders a comprehensive vector graphical summary of team shooting performance
 * (percentages, visual progress bars, and point distribution chart) on the generated PDF document.
 */
function renderTeamShootingSummaryBlock(doc: jsPDF, startY: number, pageWidth: number, teamStats: any): number {
  let y = startY;

  // 1. Header Banner
  doc.setFillColor(20, 24, 33);
  doc.rect(10, y, pageWidth - 20, 5, 'F');
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text('RESUMEN GRÁFICO DEL RENDIMIENTO DEL EQUIPO • PORCENTAJES DE TIRO Y EFICACIA', 14, y + 3.5);

  y += 6.5;

  // 2. 4 Graphical Cards with Progress Bars
  const cardW = (pageWidth - 20 - 3 * 2.5) / 4;
  const cards = [
    {
      title: 'TIROS DE 2 (T2)',
      ratio: `${teamStats.twoPointsMade}/${teamStats.twoPointsAttempted}`,
      pct: teamStats.twoPointsPercentage || 0,
      color: [37, 99, 235], // Blue
      lightColor: [219, 234, 254],
    },
    {
      title: 'TRIPLES (T3)',
      ratio: `${teamStats.threePointsMade}/${teamStats.threePointsAttempted}`,
      pct: teamStats.threePointsPercentage || 0,
      color: [16, 185, 129], // Emerald
      lightColor: [209, 250, 229],
    },
    {
      title: 'TIROS LIBRES (TL)',
      ratio: `${teamStats.freeThrowsMade}/${teamStats.freeThrowsAttempted}`,
      pct: teamStats.freeThrowsPercentage || 0,
      color: [245, 158, 11], // Amber
      lightColor: [254, 243, 199],
    },
    {
      title: 'TC GLOBAL (CAMPO)',
      ratio: `${teamStats.fieldGoalsMade}/${teamStats.fieldGoalsAttempted}`,
      pct: teamStats.fieldGoalsPercentage || 0,
      color: [234, 88, 12], // Orange
      lightColor: [255, 237, 213],
      extra: `eFG: ${teamStats.effectiveFieldGoalPercentage || 0}%`,
    },
  ];

  const cardH = 13.5;
  cards.forEach((c, idx) => {
    const cx = 10 + idx * (cardW + 2.5);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(215, 222, 232);
    doc.setLineWidth(0.25);
    doc.roundedRect(cx, y, cardW, cardH, 1.2, 1.2, 'FD');

    // Title
    doc.setFontSize(5.8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(80, 90, 105);
    doc.text(c.title, cx + cardW / 2, y + 3.2, { align: 'center' });

    // Ratio & Percentage
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(c.color[0], c.color[1], c.color[2]);
    doc.text(`${c.ratio} • ${c.pct}%`, cx + cardW / 2, y + 7.2, { align: 'center' });

    // Graphical Progress Bar Track & Fill
    const barW = cardW - 4;
    const barH = 2;
    const barX = cx + 2;
    const barY = y + 8.8;

    doc.setFillColor(c.lightColor[0], c.lightColor[1], c.lightColor[2]);
    doc.roundedRect(barX, barY, barW, barH, 0.6, 0.6, 'F');

    const fillWidth = Math.max(0.5, (barW * Math.min(100, Math.max(0, c.pct))) / 100);
    doc.setFillColor(c.color[0], c.color[1], c.color[2]);
    doc.roundedRect(barX, barY, fillWidth, barH, 0.6, 0.6, 'F');

    // Extra subtitle (eFG% on total)
    if (c.extra) {
      doc.setFontSize(5);
      doc.setTextColor(120, 130, 145);
      doc.text(c.extra, cx + cardW / 2, y + 12.3, { align: 'center' });
    }
  });

  y += cardH + 2.2;

  // 3. Point Origin Distribution Chart (Segmented Horizontal Bar)
  const ptsT2 = (teamStats.twoPointsMade || 0) * 2;
  const ptsT3 = (teamStats.threePointsMade || 0) * 3;
  const ptsTL = teamStats.freeThrowsMade || 0;
  const totalScoredPts = Math.max(1, ptsT2 + ptsT3 + ptsTL);

  const pctT2 = Math.round((ptsT2 / totalScoredPts) * 100);
  const pctT3 = Math.round((ptsT3 / totalScoredPts) * 100);
  const pctTL = Math.max(0, 100 - pctT2 - pctT3);

  const distBarW = pageWidth - 20;
  const distBarH = 3;
  const distBarX = 10;
  const distBarY = y;

  const wT2 = (distBarW * (ptsT2 / totalScoredPts));
  const wT3 = (distBarW * (ptsT3 / totalScoredPts));
  const wTL = distBarW - wT2 - wT3;

  // Draw segments
  let segX = distBarX;
  if (wT2 > 0) {
    doc.setFillColor(37, 99, 235);
    doc.rect(segX, distBarY, wT2, distBarH, 'F');
    segX += wT2;
  }
  if (wT3 > 0) {
    doc.setFillColor(16, 185, 129);
    doc.rect(segX, distBarY, wT3, distBarH, 'F');
    segX += wT3;
  }
  if (wTL > 0) {
    doc.setFillColor(245, 158, 11);
    doc.rect(segX, distBarY, wTL, distBarH, 'F');
  }

  // Border outline on the whole segmented bar
  doc.setDrawColor(180, 190, 205);
  doc.setLineWidth(0.2);
  doc.roundedRect(distBarX, distBarY, distBarW, distBarH, 0.6, 0.6, 'S');

  y += distBarH + 2.5;

  // Distribution Legend & Advanced Metrics Line
  doc.setFontSize(5.5);
  doc.setFont('helvetica', 'bold');

  // Legend T2
  doc.setFillColor(37, 99, 235);
  doc.circle(13, y, 0.9, 'F');
  doc.setTextColor(30, 41, 59);
  doc.text(`Puntos T2: ${ptsT2}p (${pctT2}%)`, 15.5, y + 0.7);

  // Legend T3
  doc.setFillColor(16, 185, 129);
  doc.circle(58, y, 0.9, 'F');
  doc.text(`Puntos T3: ${ptsT3}p (${pctT3}%)`, 60.5, y + 0.7);

  // Legend TL
  doc.setFillColor(245, 158, 11);
  doc.circle(104, y, 0.9, 'F');
  doc.text(`Puntos TL: ${ptsTL}p (${pctTL}%)`, 106.5, y + 0.7);

  // Advanced TS & eFG badges on the right
  doc.setTextColor(100, 116, 139);
  doc.setFont('helvetica', 'normal');
  doc.text(`eFG: ${teamStats.effectiveFieldGoalPercentage || 0}%  |  TS: ${teamStats.trueShootingPercentage || 0}%`, pageWidth - 14, y + 0.7, { align: 'right' });

  y += 5.5;
  return y;
}

/**
 * Renders the official FIBA Team Shot Chart on Page 2 with vector graphics
 */
function renderTeamShotChartPage(doc: jsPDF, game: Game, teamStats: any, pageNum = 2, totalPages = 2) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let y = 14;

  // 1. TOP HEADER BANNER
  doc.setFillColor(20, 24, 33);
  doc.rect(10, y, pageWidth - 20, 24, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('CARTA Y MAPA DE TIROS DEL EQUIPO • ANÁLISIS DE EFECTIVIDAD', pageWidth / 2, y + 8, { align: 'center' });

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(220, 220, 220);
  const subheader = `${game.homeTeamName} vs ${game.awayTeamName}  |  Fecha: ${game.date}  |  Resultado: ${game.homeScore} - ${game.awayScore}`;
  doc.text(subheader, pageWidth / 2, y + 15, { align: 'center' });

  doc.setFontSize(7.5);
  doc.setTextColor(249, 115, 22);
  doc.text('REGISTRO OFICIAL DE LANZAMIENTOS: METIDOS (VERDE) Y FALLADOS (ROJO)', pageWidth / 2, y + 20, { align: 'center' });

  y += 28;

  // 2. TEAM SHOOTING METRICS (4 BOXES WITH GRAPHICAL PROGRESS BARS)
  const boxW = (pageWidth - 20 - 3 * 3) / 4;
  const metrics = [
    { label: 'TIROS DE CAMPO', val: `${teamStats.fieldGoalsMade}/${teamStats.fieldGoalsAttempted}`, pct: `${teamStats.fieldGoalsPercentage}%`, pctNum: teamStats.fieldGoalsPercentage || 0, color: [234, 88, 12], lightColor: [255, 237, 213] },
    { label: 'TIROS DE 2 (T2)', val: `${teamStats.twoPointsMade}/${teamStats.twoPointsAttempted}`, pct: `${teamStats.twoPointsPercentage}%`, pctNum: teamStats.twoPointsPercentage || 0, color: [37, 99, 235], lightColor: [219, 234, 254] },
    { label: 'TRIPLES (T3)', val: `${teamStats.threePointsMade}/${teamStats.threePointsAttempted}`, pct: `${teamStats.threePointsPercentage}%`, pctNum: teamStats.threePointsPercentage || 0, color: [16, 185, 129], lightColor: [209, 250, 229] },
    { label: 'TIROS LIBRES (TL)', val: `${teamStats.freeThrowsMade}/${teamStats.freeThrowsAttempted}`, pct: `${teamStats.freeThrowsPercentage}%`, pctNum: teamStats.freeThrowsPercentage || 0, color: [245, 158, 11], lightColor: [254, 243, 199] },
  ];

  metrics.forEach((m, idx) => {
    const bx = 10 + idx * (boxW + 3);
    doc.setFillColor(245, 247, 250);
    doc.setDrawColor(200, 205, 215);
    doc.setLineWidth(0.3);
    doc.roundedRect(bx, y, boxW, 16, 1.5, 1.5, 'FD');

    doc.setFontSize(6.2);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(100, 100, 100);
    doc.text(m.label, bx + boxW / 2, y + 4.2, { align: 'center' });

    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(m.color[0], m.color[1], m.color[2]);
    doc.text(`${m.val}  (${m.pct})`, bx + boxW / 2, y + 9.5, { align: 'center' });

    // Vector graphical progress bar
    const barW = boxW - 6;
    const barH = 2;
    const barX = bx + 3;
    const barY = y + 11.8;

    doc.setFillColor(m.lightColor[0], m.lightColor[1], m.lightColor[2]);
    doc.roundedRect(barX, barY, barW, barH, 0.6, 0.6, 'F');

    const fillW = Math.max(0.5, (barW * Math.min(100, Math.max(0, m.pctNum))) / 100);
    doc.setFillColor(m.color[0], m.color[1], m.color[2]);
    doc.roundedRect(barX, barY, fillW, barH, 0.6, 0.6, 'F');
  });

  y += 20;

  // 3. BASKETBALL HALF-COURT (OFFICIAL FIBA PROPORTIONS)
  const courtW = 106; // mm
  const courtH = (courtW * 93.3) / 100; // ~98.9 mm
  const courtX = (pageWidth - courtW) / 2;
  const courtY = y;

  // Background and Court Border (Parquet Floor)
  doc.setFillColor(236, 219, 189); // Natural FIBA Parquet tone
  doc.setDrawColor(160, 130, 95);
  doc.setLineWidth(0.4);
  doc.roundedRect(courtX, courtY, courtW, courtH, 2, 2, 'FD');

  // Parquet wood slats (subtle hardwood floor planks)
  doc.setDrawColor(226, 208, 178);
  doc.setLineWidth(0.12);
  for (let py = courtY + 4; py < courtY + courtH; py += 4.2) {
    doc.line(courtX + 0.8, py, courtX + courtW - 0.8, py);
  }

  // Half-court line
  doc.setDrawColor(120, 95, 70);
  doc.line(courtX, courtY + (89.3 / 93.3) * courtH, courtX + courtW, courtY + (89.3 / 93.3) * courtH);

  // Center circle arc at half court
  const centerRadius = (12 / 100) * courtW;
  const halfCourtY = courtY + (89.3 / 93.3) * courtH;
  for (let a = 180; a < 360; a += 10) {
    const r1 = (a * Math.PI) / 180;
    const r2 = ((a + 10) * Math.PI) / 180;
    doc.line(
      courtX + courtW / 2 + centerRadius * Math.cos(r1),
      halfCourtY + centerRadius * Math.sin(r1),
      courtX + courtW / 2 + centerRadius * Math.cos(r2),
      halfCourtY + centerRadius * Math.sin(r2)
    );
  }

  // Paint / Key Area (Contrasting wood stain)
  const paintW = (32.6 / 100) * courtW;
  const paintH = (38.6 / 93.3) * courtH;
  const paintX = courtX + (33.7 / 100) * courtW;
  const paintY = courtY + (2 / 93.3) * courtH;
  doc.setFillColor(218, 192, 154); // Contrasting parquet key stain
  doc.setDrawColor(160, 130, 95);
  doc.rect(paintX, paintY, paintW, paintH, 'FD');

  // Free Throw Circle
  const ftCx = courtX + courtW / 2;
  const ftCy = courtY + (40.6 / 93.3) * courtH;
  const ftRadius = (12 / 100) * courtW;
  doc.setDrawColor(120, 95, 70);
  doc.circle(ftCx, ftCy, ftRadius, 'S');

  // 3-Point Line
  doc.setDrawColor(234, 88, 12);
  doc.setLineWidth(0.4);
  const left3pX = courtX + (8 / 100) * courtW;
  const right3pX = courtX + (92 / 100) * courtW;
  const cornerY = courtY + (28 / 93.3) * courtH;
  doc.line(left3pX, courtY + (2 / 93.3) * courtH, left3pX, cornerY);
  doc.line(right3pX, courtY + (2 / 93.3) * courtH, right3pX, cornerY);

  // 3-Point Arc
  const hoopX = courtX + courtW / 2;
  const hoopY = courtY + (11 / 93.3) * courtH;
  const arcR = (43.5 / 100) * courtW;
  const maxAngleDeg = 68;
  const angleStep = 4;
  for (let ang = -maxAngleDeg; ang < maxAngleDeg; ang += angleStep) {
    const r1 = (ang * Math.PI) / 180;
    const r2 = ((ang + angleStep) * Math.PI) / 180;
    const x1 = hoopX + arcR * Math.sin(r1);
    const y1 = hoopY + arcR * Math.cos(r1);
    const x2 = hoopX + arcR * Math.sin(r2);
    const y2 = hoopY + arcR * Math.cos(r2);
    doc.line(x1, y1, x2, y2);
  }

  // Backboard and Rim
  doc.setDrawColor(30, 41, 59);
  doc.setLineWidth(0.8);
  doc.line(courtX + (40 / 100) * courtW, courtY + (8 / 93.3) * courtH, courtX + (60 / 100) * courtW, courtY + (8 / 93.3) * courtH);

  doc.setDrawColor(234, 88, 12);
  doc.setLineWidth(0.5);
  doc.circle(hoopX, hoopY, (2.6 / 100) * courtW, 'S');

  // Zone text markers
  doc.setFontSize(5.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(180, 190, 205);
  doc.text('ZONA DE PINTURA', hoopX, courtY + (23 / 93.3) * courtH, { align: 'center' });
  doc.text('MEDIA DISTANCIA', hoopX, courtY + (56 / 93.3) * courtH, { align: 'center' });
  doc.setTextColor(249, 115, 22);
  doc.text('ZONA DE TRIPLE (6.75m)', hoopX, courtY + (76 / 93.3) * courtH, { align: 'center' });

  // 4. PLOT SHOTS ON COURT
  const teamShots = game.events.filter(e => ['2PM', '2PA', '3PM', '3PA'].includes(e.actionType));
  const madeShots = teamShots.filter(e => ['2PM', '3PM'].includes(e.actionType));
  const missedShots = teamShots.filter(e => ['2PA', '3PA'].includes(e.actionType));

  teamShots.forEach((shot, sIdx) => {
    const coords = getShotCoordinates(shot, sIdx);
    const smX = courtX + (coords.x / 100) * courtW;
    const smY = courtY + (coords.y / 93.3) * courtH;
    const isMade = ['2PM', '3PM'].includes(shot.actionType);

    if (isMade) {
      // Emerald filled circle with player number or check
      doc.setFillColor(16, 185, 129);
      doc.setDrawColor(6, 78, 59);
      doc.setLineWidth(0.25);
      doc.circle(smX, smY, 2.2, 'FD');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(4);
      doc.setFont('helvetica', 'bold');
      const label = shot.playerNumber !== undefined ? String(shot.playerNumber) : (shot.actionType === '3PM' ? '3' : '2');
      doc.text(label, smX, smY + 0.7, { align: 'center' });
    } else {
      // Red X marker
      doc.setDrawColor(220, 38, 38);
      doc.setLineWidth(0.65);
      doc.line(smX - 1.5, smY - 1.5, smX + 1.5, smY + 1.5);
      doc.line(smX - 1.5, smY + 1.5, smX + 1.5, smY - 1.5);
    }
  });

  y += courtH + 4;

  // 5. LEGEND & ZONE BREAKDOWN (2 BOXES SIDE BY SIDE)
  const legW = (pageWidth - 20 - 4) / 2;
  // Left: Legend
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(220, 225, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(10, y, legW, 16, 1.5, 1.5, 'FD');

  // Legend icons
  doc.setFillColor(16, 185, 129);
  doc.circle(16, y + 5, 2, 'F');
  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`Tiros Convertidos (Metidos): ${madeShots.length}`, 22, y + 6);

  doc.setDrawColor(220, 38, 38);
  doc.setLineWidth(0.65);
  doc.line(14, y + 10.5, 18, y + 13.5);
  doc.line(14, y + 13.5, 18, y + 10.5);
  doc.text(`Tiros Fallados: ${missedShots.length}`, 22, y + 12.5);

  // Right: Zone stats breakdown
  const paintShots = teamShots.filter(s => {
    const c = getShotCoordinates(s);
    return c.y <= 38 && c.x >= 33 && c.x <= 67;
  });
  const paintMade = paintShots.filter(s => ['2PM', '3PM'].includes(s.actionType)).length;
  const paintPct = paintShots.length > 0 ? Math.round((paintMade / paintShots.length) * 100) : 0;

  const threeShots = teamShots.filter(s => ['3PM', '3PA'].includes(s.actionType));
  const threeMade = threeShots.filter(s => s.actionType === '3PM').length;
  const threePct = threeShots.length > 0 ? Math.round((threeMade / threeShots.length) * 100) : 0;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(220, 225, 235);
  doc.roundedRect(14 + legW, y, legW, 16, 1.5, 1.5, 'FD');

  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(100, 100, 100);
  doc.text('EFECTIVIDAD POR ZONAS', 14 + legW + 4, y + 4.5);

  doc.setTextColor(15, 23, 42);
  doc.text(`En Pintura: ${paintMade}/${paintShots.length} (${paintPct}%)`, 14 + legW + 4, y + 9.5);
  doc.text(`Zona Triple: ${threeMade}/${threeShots.length} (${threePct}%)`, 14 + legW + 4, y + 13.5);

  y += 20;

  // 6. PLAYER SHOOTING DETAIL TABLE
  doc.setFillColor(240, 242, 245);
  doc.rect(10, y, pageWidth - 20, 5, 'F');
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(50, 50, 50);
  doc.text('DESGLOSE DE TIRO INDIVIDUAL POR JUGADOR', 14, y + 3.5);

  y += 6;
  // Table columns
  const pColDorsal = 14;
  const pColName = 24;
  const pColT2 = 80;
  const pColT3 = 110;
  const pColTC = 140;
  const pColTL = 168;
  const pColPts = pageWidth - 14;

  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(100, 100, 100);
  doc.text('#', pColDorsal, y);
  doc.text('JUGADOR', pColName, y);
  doc.text('T2 (M/A %)', pColT2, y, { align: 'center' });
  doc.text('T3 (M/A %)', pColT3, y, { align: 'center' });
  doc.text('TC TOTAL (M/A %)', pColTC, y, { align: 'center' });
  doc.text('TL (M/A %)', pColTL, y, { align: 'center' });
  doc.text('PTS', pColPts, y, { align: 'right' });

  y += 2;
  doc.setDrawColor(200, 205, 215);
  doc.setLineWidth(0.2);
  doc.line(10, y, pageWidth - 10, y);
  y += 3.5;

  const playerStatsList = game.players.map(p => calculatePlayerStats(p, game.events));
  playerStatsList.forEach((ps, idx) => {
    if (y > pageHeight - 16) return; // safeguard page overflow
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(10, y - 2.5, pageWidth - 20, 4, 'F');
    }

    doc.setFontSize(6.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(234, 88, 12);
    doc.text(String(ps.player.number), pColDorsal, y);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(20, 20, 20);
    doc.text(ps.player.name.slice(0, 22), pColName, y);

    // T2
    doc.text(`${ps.twoPointsMade}/${ps.twoPointsAttempted} (${ps.twoPointsPercentage}%)`, pColT2, y, { align: 'center' });
    // T3
    doc.text(`${ps.threePointsMade}/${ps.threePointsAttempted} (${ps.threePointsPercentage}%)`, pColT3, y, { align: 'center' });
    // TC
    doc.setFont('helvetica', 'bold');
    doc.text(`${ps.twoPointsMade + ps.threePointsMade}/${ps.twoPointsAttempted + ps.threePointsAttempted} (${ps.fieldGoalsPercentage}%)`, pColTC, y, { align: 'center' });
    // TL
    doc.setFont('helvetica', 'normal');
    doc.text(`${ps.freeThrowsMade}/${ps.freeThrowsAttempted} (${ps.freeThrowsPercentage}%)`, pColTL, y, { align: 'center' });
    // PTS
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(234, 88, 12);
    doc.text(String(ps.points), pColPts, y, { align: 'right' });

    y += 4;
  });

  // Footer on page 2
  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(140, 140, 140);
  doc.text(`Página ${pageNum} de ${totalPages} • BasketStats PRO Carta de Tiro Oficial • Generado: ${new Date().toLocaleString('es-ES')}`, pageWidth / 2, pageHeight - 8, { align: 'center' });
}

export interface PeriodShootingSummary {
  quarter: number;
  label: string;
  title: string;
  homePoints: number;
  awayPoints: number;
  twoMade: number;
  twoAtt: number;
  twoPct: number;
  threeMade: number;
  threeAtt: number;
  threePct: number;
  ftMade: number;
  ftAtt: number;
  ftPct: number;
  fgMade: number;
  fgAtt: number;
  fgPct: number;
  paintMade: number;
  paintAtt: number;
  shots: any[];
}

export function buildPeriodSummaries(game: Game): PeriodShootingSummary[] {
  const events = game.events || [];
  const maxEventQ = events.reduce((max, e) => Math.max(max, Number(e.quarter || 1)), 1);
  const totalQ = Math.max(
    game.settings?.totalQuarters || 4,
    game.currentQuarter || 1,
    game.quarterScores?.length || 0,
    maxEventQ
  );

  const periods: PeriodShootingSummary[] = [];
  for (let q = 1; q <= totalQ; q++) {
    const qs = (game.quarterScores || []).find(item => item.quarter === q);
    const label = qs?.quarterLabel || (q <= 4 ? `${q}C` : `PR${q - 4}`);
    const title = q <= 4 ? `${q}º CUARTO (${label})` : `PRÓRROGA ${q - 4} (${label})`;
    const qEvents = events.filter(e => (e.quarter || 1) === q);

    const twoMade = qEvents.filter(e => !e.isOpponentAction && e.actionType === '2PM').length;
    const twoMissed = qEvents.filter(e => !e.isOpponentAction && e.actionType === '2PA').length;
    const twoAtt = twoMade + twoMissed;

    const threeMade = qEvents.filter(e => !e.isOpponentAction && e.actionType === '3PM').length;
    const threeMissed = qEvents.filter(e => !e.isOpponentAction && e.actionType === '3PA').length;
    const threeAtt = threeMade + threeMissed;

    const ftMade = qEvents.filter(e => !e.isOpponentAction && e.actionType === 'FTM').length;
    const ftMissed = qEvents.filter(e => !e.isOpponentAction && e.actionType === 'FTA').length;
    const ftAtt = ftMade + ftMissed;

    const fgMade = twoMade + threeMade;
    const fgAtt = twoAtt + threeAtt;

    const shots = qEvents.filter(e => !e.isOpponentAction && ['2PM', '2PA', '3PM', '3PA'].includes(e.actionType));
    const paintShots = shots.filter(s => {
      const c = getShotCoordinates(s);
      return c.y <= 38 && c.x >= 33 && c.x <= 67;
    });
    const paintMade = paintShots.filter(s => ['2PM', '3PM'].includes(s.actionType)).length;

    const eventHomePts = qEvents.filter(e => !e.isOpponentAction).reduce((s, e) => s + (e.pointsAdded || 0), 0);
    const eventAwayPts = qEvents.filter(e => e.isOpponentAction).reduce((s, e) => s + (e.pointsAdded || 0), 0);

    const homePoints = qs && (qs.home > 0 || eventHomePts === 0) ? qs.home : eventHomePts;
    const awayPoints = qs && (qs.away > 0 || eventAwayPts === 0) ? qs.away : eventAwayPts;

    periods.push({
      quarter: q,
      label,
      title,
      homePoints,
      awayPoints,
      twoMade,
      twoAtt,
      twoPct: twoAtt > 0 ? Math.round((twoMade / twoAtt) * 100) : 0,
      threeMade,
      threeAtt,
      threePct: threeAtt > 0 ? Math.round((threeMade / threeAtt) * 100) : 0,
      ftMade,
      ftAtt,
      ftPct: ftAtt > 0 ? Math.round((ftMade / ftAtt) * 100) : 0,
      fgMade,
      fgAtt,
      fgPct: fgAtt > 0 ? Math.round((fgMade / fgAtt) * 100) : 0,
      paintMade,
      paintAtt: paintShots.length,
      shots,
    });
  }

  return periods;
}

function drawMiniFibaShotCourt(
  doc: jsPDF,
  courtX: number,
  courtY: number,
  courtW: number,
  shots: any[]
): number {
  const courtH = (courtW * 93.3) / 100;

  // Hardwood floor background
  doc.setFillColor(238, 222, 194);
  doc.setDrawColor(160, 130, 95);
  doc.setLineWidth(0.3);
  doc.roundedRect(courtX, courtY, courtW, courtH, 1.2, 1.2, 'FD');

  // Subtle floor planks
  doc.setDrawColor(228, 211, 182);
  doc.setLineWidth(0.1);
  for (let py = courtY + 3; py < courtY + courtH; py += 3.5) {
    doc.line(courtX + 0.6, py, courtX + courtW - 0.6, py);
  }

  // Paint area
  const paintW = (32.6 / 100) * courtW;
  const paintH = (38.6 / 93.3) * courtH;
  const paintX = courtX + (33.7 / 100) * courtW;
  const paintY = courtY + (2 / 93.3) * courtH;
  doc.setFillColor(220, 194, 158);
  doc.setDrawColor(150, 120, 88);
  doc.setLineWidth(0.2);
  doc.rect(paintX, paintY, paintW, paintH, 'FD');

  // Free throw circle
  doc.setDrawColor(130, 102, 74);
  doc.circle(courtX + courtW / 2, courtY + (40.6 / 93.3) * courtH, (12 / 100) * courtW, 'S');

  // 3-Point line & arc
  doc.setDrawColor(234, 88, 12);
  doc.setLineWidth(0.3);
  const left3pX = courtX + (8 / 100) * courtW;
  const right3pX = courtX + (92 / 100) * courtW;
  const cornerY = courtY + (28 / 93.3) * courtH;
  doc.line(left3pX, courtY + (2 / 93.3) * courtH, left3pX, cornerY);
  doc.line(right3pX, courtY + (2 / 93.3) * courtH, right3pX, cornerY);

  const hoopX = courtX + courtW / 2;
  const hoopY = courtY + (11 / 93.3) * courtH;
  const arcR = (43.5 / 100) * courtW;
  for (let ang = -68; ang < 68; ang += 6) {
    const r1 = (ang * Math.PI) / 180;
    const r2 = ((ang + 6) * Math.PI) / 180;
    doc.line(
      hoopX + arcR * Math.sin(r1),
      hoopY + arcR * Math.cos(r1),
      hoopX + arcR * Math.sin(r2),
      hoopY + arcR * Math.cos(r2)
    );
  }

  // Backboard & rim
  doc.setDrawColor(30, 41, 59);
  doc.setLineWidth(0.45);
  doc.line(courtX + (40 / 100) * courtW, courtY + (8 / 93.3) * courtH, courtX + (60 / 100) * courtW, courtY + (8 / 93.3) * courtH);
  doc.setDrawColor(234, 88, 12);
  doc.setLineWidth(0.35);
  doc.circle(hoopX, hoopY, Math.max(0.7, (2.6 / 100) * courtW), 'S');

  if (shots.length === 0) {
    doc.setFontSize(5.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(120, 105, 85);
    doc.text('Sin tiros de campo', courtX + courtW / 2, courtY + courtH * 0.62, { align: 'center' });
    return courtH;
  }

  shots.forEach((shot, sIdx) => {
    const coords = getShotCoordinates(shot, sIdx);
    const smX = courtX + (coords.x / 100) * courtW;
    const smY = courtY + (coords.y / 93.3) * courtH;
    const isMade = ['2PM', '3PM'].includes(shot.actionType);

    if (isMade) {
      doc.setFillColor(16, 185, 129);
      doc.setDrawColor(6, 78, 59);
      doc.setLineWidth(0.2);
      doc.circle(smX, smY, 1.35, 'FD');
      if (shot.playerNumber !== undefined) {
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(3.2);
        doc.setFont('helvetica', 'bold');
        doc.text(String(shot.playerNumber), smX, smY + 0.55, { align: 'center' });
      }
    } else {
      doc.setDrawColor(220, 38, 38);
      doc.setLineWidth(0.45);
      doc.line(smX - 1.0, smY - 1.0, smX + 1.0, smY + 1.0);
      doc.line(smX - 1.0, smY + 1.0, smX + 1.0, smY - 1.0);
    }
  });

  return courtH;
}

function renderCoachNotesAndPeriodShotChartsPages(
  doc: jsPDF,
  game: Game,
  coachNotes: string,
  periods: PeriodShootingSummary[],
  startPageNum: number,
  totalPages: number
) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const totalChunks = Math.max(1, Math.ceil(periods.length / 4));

  for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
    doc.addPage('a4', 'portrait');
    const pageNum = startPageNum + chunkIdx;
    const chunkPeriods = periods.slice(chunkIdx * 4, (chunkIdx + 1) * 4);
    let y = 14;

    // 1. TOP BANNER
    doc.setFillColor(20, 24, 33);
    doc.rect(10, y, pageWidth - 20, 22, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text(
      chunkIdx === 0
        ? 'INFORME DEL ENTRENADOR • NOTAS Y TIROS POR PERIODO'
        : 'INFORME DEL ENTRENADOR • GRÁFICOS DE TIRO (CONTINUACIÓN)',
      pageWidth / 2,
      y + 8,
      { align: 'center' }
    );

    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(220, 220, 220);
    doc.text(
      `${game.homeTeamName} vs ${game.awayTeamName}  |  Categoría: ${game.category || 'Oficial'}  |  Fecha: ${game.date}  |  Marcador: ${game.homeScore} - ${game.awayScore}`,
      pageWidth / 2,
      y + 14.5,
      { align: 'center' }
    );

    doc.setFontSize(7.5);
    doc.setTextColor(249, 115, 22);
    doc.text('VALORACIÓN TÁCTICA DEL CUERPO TÉCNICO Y EFECTIVIDAD POR CUARTOS', pageWidth / 2, y + 19.5, { align: 'center' });

    y += 26;

    // 2. COACH NOTES SECTION (on first report page)
    if (chunkIdx === 0) {
      doc.setFillColor(30, 41, 59);
      doc.rect(10, y, pageWidth - 20, 5.5, 'F');
      doc.setFontSize(8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(255, 255, 255);
      doc.text('NOTAS DEL ENTRENADOR', 14, y + 3.9);
      doc.setFontSize(6.5);
      doc.setTextColor(203, 213, 225);
      doc.text(`Partido: ${game.homeTeamName} vs ${game.awayTeamName}`, pageWidth - 14, y + 3.9, { align: 'right' });

      y += 6.5;

      const trimmedNotes = coachNotes.trim();
      const maxTextWidth = pageWidth - 28;
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'normal');
      const wrappedLines: string[] = trimmedNotes ? doc.splitTextToSize(trimmedNotes, maxTextWidth) : [];
      const visibleLines = wrappedLines.slice(0, 10);
      const lineHeight = 4.3;
      const boxHeight = trimmedNotes
        ? Math.max(26, Math.min(52, visibleLines.length * lineHeight + 8))
        : 28;

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(195, 205, 220);
      doc.setLineWidth(0.35);
      doc.roundedRect(10, y, pageWidth - 20, boxHeight, 1.5, 1.5, 'FD');

      if (trimmedNotes) {
        doc.setTextColor(15, 23, 42);
        visibleLines.forEach((line, i) => {
          doc.text(line, 14, y + 5.8 + i * lineHeight);
        });
      } else {
        doc.setFontSize(7.5);
        doc.setTextColor(120, 130, 145);
        doc.text(
          'Sin observaciones escritas. Espacio reservado para notas tácticas, ajustes y comentarios del entrenador:',
          14,
          y + 5.5
        );
        doc.setDrawColor(220, 226, 235);
        doc.setLineWidth(0.2);
        for (let r = 1; r <= 3; r++) {
          const lineY = y + 6 + r * 6;
          doc.line(14, lineY, pageWidth - 14, lineY);
        }
      }

      y += boxHeight + 5;
    }

    // 3. PERIOD SHOT CHARTS HEADER
    doc.setFillColor(20, 24, 33);
    doc.rect(10, y, pageWidth - 20, 5.5, 'F');
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(255, 255, 255);
    doc.text('GRÁFICOS DE TIRO RESUMIDOS POR CADA PERIODO', 14, y + 3.9);
    doc.setFontSize(6.5);
    doc.setTextColor(249, 115, 22);
    doc.text('Metidos (Verde)  •  Fallados (Rojo X)  •  T2 / T3 / TL / TC%', pageWidth - 14, y + 3.9, { align: 'right' });

    y += 8;

    // 4. 2x2 GRID OF PERIOD CARDS
    const colGap = 4;
    const rowGap = 4;
    const cardW = (pageWidth - 20 - colGap) / 2;
    const reservedBottom = chunkIdx === totalChunks - 1 ? 26 : 16;
    const availableH = pageHeight - reservedBottom - y;
    const rowsInChunk = chunkPeriods.length > 2 ? 2 : 1;
    const cardH = Math.min(86, Math.max(64, (availableH - (rowsInChunk - 1) * rowGap) / rowsInChunk));

    chunkPeriods.forEach((p, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = 10 + col * (cardW + colGap);
      const cy = y + row * (cardH + rowGap);

      // Card Frame
      doc.setFillColor(250, 251, 253);
      doc.setDrawColor(205, 213, 225);
      doc.setLineWidth(0.3);
      doc.roundedRect(cx, cy, cardW, cardH, 1.5, 1.5, 'FD');

      // Card Header Bar
      doc.setFillColor(30, 41, 59);
      doc.rect(cx, cy, cardW, 6.5, 'F');
      doc.setFontSize(7);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(255, 255, 255);
      doc.text(p.title, cx + 3, cy + 4.4);

      doc.setFontSize(6.8);
      doc.setTextColor(251, 191, 36);
      doc.text(`Parcial: ${p.homePoints} - ${p.awayPoints}`, cx + cardW - 3, cy + 4.4, { align: 'right' });

      // Mini Shot Court on the Left
      const courtMaxH = cardH - 12;
      const courtW = Math.min(44, (courtMaxH * 100) / 93.3);
      const courtX = cx + 2.5;
      const courtY = cy + 8.5;
      drawMiniFibaShotCourt(doc, courtX, courtY, courtW, p.shots);

      // Right Column: Shooting Metrics & Progress Bars
      const statsX = courtX + courtW + 3;
      const statsW = cx + cardW - statsX - 2.5;
      let sy = cy + 10.5;

      // Highlight Pill: Period Field Goal % & Points
      doc.setFillColor(239, 246, 255);
      doc.setDrawColor(191, 219, 254);
      doc.setLineWidth(0.2);
      doc.roundedRect(statsX, sy - 2, statsW, 9.5, 1, 1, 'FD');

      doc.setFontSize(6);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 64, 175);
      doc.text('TC DEL PERIODO', statsX + 2, sy + 1.4);
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(`${p.fgMade}/${p.fgAtt} (${p.fgPct}%)`, statsX + 2, sy + 5.7);

      doc.setFontSize(7.5);
      doc.setTextColor(234, 88, 12);
      doc.text(`${p.homePoints} PTS`, statsX + statsW - 2, sy + 5.5, { align: 'right' });

      sy += 11.5;

      const bars = [
        {
          label: 'T2 (2 Pts)',
          val: `${p.twoMade}/${p.twoAtt}`,
          pct: p.twoPct,
          color: [37, 99, 235] as [number, number, number],
          track: [219, 234, 254] as [number, number, number],
        },
        {
          label: 'T3 (Triples)',
          val: `${p.threeMade}/${p.threeAtt}`,
          pct: p.threePct,
          color: [16, 185, 129] as [number, number, number],
          track: [209, 250, 229] as [number, number, number],
        },
        {
          label: 'TL (Libres)',
          val: `${p.ftMade}/${p.ftAtt}`,
          pct: p.ftPct,
          color: [245, 158, 11] as [number, number, number],
          track: [254, 243, 199] as [number, number, number],
        },
      ];

      const barStep = cardH >= 74 ? 11.2 : 9.6;
      bars.forEach(b => {
        doc.setFontSize(6);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(71, 85, 105);
        doc.text(b.label, statsX, sy);

        doc.setTextColor(b.color[0], b.color[1], b.color[2]);
        doc.text(`${b.val} (${b.pct}%)`, statsX + statsW, sy, { align: 'right' });

        const trackY = sy + 1.6;
        doc.setFillColor(b.track[0], b.track[1], b.track[2]);
        doc.roundedRect(statsX, trackY, statsW, 2.2, 0.6, 0.6, 'F');

        if (b.pct > 0) {
          const fillW = Math.max(1.2, (statsW * Math.min(100, b.pct)) / 100);
          doc.setFillColor(b.color[0], b.color[1], b.color[2]);
          doc.roundedRect(statsX, trackY, fillW, 2.2, 0.6, 0.6, 'F');
        }
        sy += barStep;
      });

      // Zone breakdown footer inside card
      sy += 1;
      doc.setDrawColor(226, 232, 240);
      doc.line(statsX, sy - 2, statsX + statsW, sy - 2);
      doc.setFontSize(5.7);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(51, 65, 85);
      const paintPct = p.paintAtt > 0 ? Math.round((p.paintMade / p.paintAtt) * 100) : 0;
      doc.text(`Pintura: ${p.paintMade}/${p.paintAtt} (${paintPct}%)`, statsX, sy + 1.5);
      doc.text(`Tiros mapa: ${p.shots.length}`, statsX + statsW, sy + 1.5, { align: 'right' });
    });

    // 5. COMPARATIVE EVOLUTION STRIP AT BOTTOM OF LAST COACH REPORT PAGE
    if (chunkIdx === totalChunks - 1) {
      const stripY = pageHeight - 23;
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.25);
      doc.roundedRect(10, stripY, pageWidth - 20, 10, 1.2, 1.2, 'FD');

      doc.setFontSize(6.2);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 41, 59);
      doc.text('EVOLUCIÓN POR PERIODO:', 13, stripY + 4);

      const summaryLine = periods
        .map(p => `${p.label}: ${p.homePoints}-${p.awayPoints} | TC ${p.fgMade}/${p.fgAtt} (${p.fgPct}%)`)
        .join('   •   ');
      doc.setFontSize(6);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(summaryLine.slice(0, 125), 13, stripY + 7.8);
    }

    // Footer
    doc.setFontSize(6.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(140, 140, 140);
    doc.text(
      `Página ${pageNum} de ${totalPages} • BasketStats PRO Informe Técnico del Entrenador • Generado: ${new Date().toLocaleString('es-ES')}`,
      pageWidth / 2,
      pageHeight - 8,
      { align: 'center' }
    );
  }
}

/**
 * Downloads the official Acta PDF directly to device (works seamlessly on iOS Safari, Android Chrome, and Desktop)
 */
export function downloadActaPdf(game: Game, options?: OfficialActaPdfOptions) {
  const doc = generateOfficialActaPdf(game, options);
  const prefix = options?.includeCoachNotesAndPeriodCharts
    ? options?.showMinutes
      ? 'Reporte_Entrenador_Minutos_'
      : 'Reporte_Entrenador_'
    : options?.showMinutes
      ? 'Acta_Con_Minutos_'
      : 'Acta_';
  const fileName = `${prefix}${game.homeTeamName.replace(/\s+/g, '_')}_vs_${game.awayTeamName.replace(/\s+/g, '_')}_${game.date.replace(/\//g, '-')}.pdf`;
  
  // Use Blob download method for maximum mobile compatibility
  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);
  }, 1500);
}

/**
 * Shares the official Acta PDF using native mobile share sheet (WhatsApp, Telegram, AirDrop, Mail, Save)
 */
export async function shareActaPdf(game: Game, options?: OfficialActaPdfOptions): Promise<{ success: boolean; method: 'native' | 'whatsapp_fallback' | 'download_fallback' }> {
  const doc = generateOfficialActaPdf(game, options);
  const prefix = options?.includeCoachNotesAndPeriodCharts
    ? options?.showMinutes
      ? 'Reporte_Entrenador_Minutos_'
      : 'Reporte_Entrenador_'
    : options?.showMinutes
      ? 'Acta_Con_Minutos_'
      : 'Acta_';
  const fileName = `${prefix}${game.homeTeamName.replace(/\s+/g, '_')}_vs_${game.awayTeamName.replace(/\s+/g, '_')}_${game.date.replace(/\//g, '-')}.pdf`;
  const blob = doc.output('blob');
  const file = new File([blob], fileName, { type: 'application/pdf' });

  // 1. Try native Web Share API with file support (Android & iOS)
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        title: `${options?.includeCoachNotesAndPeriodCharts ? 'Reporte Técnico Acta Oficial' : 'Acta Oficial'}${options?.showMinutes ? ' (con minutos)' : ''}: ${game.homeTeamName} vs ${game.awayTeamName}`,
        text: `Adjunto el ${options?.includeCoachNotesAndPeriodCharts ? 'reporte PDF oficial con notas del entrenador y gráficos por periodo ' : 'acta oficial '}${options?.showMinutes ? '(con minutos jugados) ' : ''}del partido ${game.homeTeamName} ${game.homeScore} - ${game.awayScore} ${game.awayTeamName} (${game.date}).`,
        files: [file],
      });
      return { success: true, method: 'native' };
    } catch (err: any) {
      if (err.name === 'AbortError') {
        return { success: true, method: 'native' };
      }
      console.warn('Native file share failed or canceled, falling back to download:', err);
    }
  }

  // 2. Fallback: Download file directly so user has the PDF file
  downloadActaPdf(game, options);
  return { success: true, method: 'download_fallback' };
}
