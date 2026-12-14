import {
  CompetitionTier,
  CompetitionType,
  EventType,
  MatchStatus,
  NewsCategory,
  PlayerPosition,
  QualificationZone,
  type Competition,
  type CompetitionMatchGroup,
  type MatchDetailResponse,
  type MatchEvent,
  type MatchLineups,
  type MatchSummary,
  type NewsArticle,
  type NewsCategoryType,
  type NewsListResponse,
  type Player,
  type PlayerPositionType,
  type ProbabilityTick,
  type SearchResponse,
  type SearchResult,
  type StandingRow,
  type StandingsResponse,
  type Team,
  type TeamEloEntry,
} from '@footstats/shared-types';
import {
  reconcileMatchLineupsWithSquads,
  type CompetitionFixture,
  type CompetitionWithMeta,
  type MomentumTick,
  type PlayerMatchEventLog,
  type PlayerProfileResponse,
  type TeamProfileResponse,
  type TeamRecentMatch,
} from '@/lib/api';

const NOW_ISO = '2026-12-14T19:45:00.000Z';

function makeCompetition(
  id: string,
  name: string,
  shortName: string,
  code: string,
  displayOrder: number,
  type: (typeof CompetitionType)[keyof typeof CompetitionType] = CompetitionType.LEAGUE,
  countryName = 'Europe',
): CompetitionWithMeta {
  return {
    id,
    name,
    shortName,
    code,
    countryId: null,
    tier: CompetitionTier.TIER_1,
    type,
    logoUrl: null,
    isActive: true,
    displayOrder,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    countryName,
    countryFlag: null,
  };
}

function makeTeam(
  id: string,
  name: string,
  shortName: string,
  code: string,
  currentElo: number,
  managerName: string,
  countryName: string,
  venueName: string,
  venueCity: string,
  venueCapacity: number,
  foundedYear: number,
  marketValueEur: number,
): Team & {
  countryName: string;
  venueName: string;
  venueCity: string;
  venueCapacity: number;
} {
  return {
    id,
    name,
    shortName,
    code,
    countryId: null,
    venueId: null,
    logoUrl: null,
    foundedYear,
    managerName,
    managerPhotoUrl: null,
    currentElo,
    marketValueEur,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    countryName,
    venueName,
    venueCity,
    venueCapacity,
  };
}

function makePlayer(
  id: string,
  teamId: string,
  name: string,
  shortName: string,
  position: PlayerPositionType,
  shirtNumber: number,
  dateOfBirth: string,
  nationalityName: string,
  marketValueEur: number,
  preferredFoot: 'LEFT' | 'RIGHT' | 'BOTH' = 'RIGHT',
): Player & { nationalityName: string } {
  return {
    id,
    name,
    shortName,
    displayName: name,
    dateOfBirth,
    nationalityId: null,
    currentTeamId: teamId,
    position,
    shirtNumber,
    heightCm: position === PlayerPosition.GK ? 190 : 181,
    weightKg: 76,
    preferredFoot,
    photoUrl: null,
    marketValueEur,
    isActive: true,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    nationalityName,
  };
}

export const DEMO_COMPETITIONS = {
  ucl: makeCompetition(
    'comp-ucl',
    'UEFA Champions League',
    'Champions League',
    'UCL',
    1,
    CompetitionType.CUP,
    'Europe',
  ),
  epl: makeCompetition('comp-epl', 'Premier League', 'Premier League', 'EPL', 2, CompetitionType.LEAGUE, 'England'),
  laliga: makeCompetition('comp-laliga', 'La Liga', 'La Liga', 'LAL', 3, CompetitionType.LEAGUE, 'Spain'),
};

export const DEMO_COMPETITIONS_LIST: CompetitionWithMeta[] = Object.values(DEMO_COMPETITIONS);

export const DEMO_TEAMS = {
  arsenal: makeTeam('team-ars', 'Arsenal', 'Arsenal', 'ARS', 1948, 'Mikel Arteta', 'England', 'Emirates Stadium', 'London', 60704, 1886, 1_160_000_000),
  realMadrid: makeTeam('team-rma', 'Real Madrid', 'Real Madrid', 'RMA', 1982, 'Carlo Ancelotti', 'Spain', 'Santiago Bernabéu', 'Madrid', 81044, 1902, 1_360_000_000),
  liverpool: makeTeam('team-liv', 'Liverpool', 'Liverpool', 'LIV', 1961, 'Arne Slot', 'England', 'Anfield', 'Liverpool', 61276, 1892, 980_000_000),
  manCity: makeTeam('team-mci', 'Manchester City', 'Man City', 'MCI', 1974, 'Pep Guardiola', 'England', 'Etihad Stadium', 'Manchester', 53400, 1880, 1_260_000_000),
  barcelona: makeTeam('team-bar', 'FC Barcelona', 'Barcelona', 'BAR', 1955, 'Hansi Flick', 'Spain', 'Estadi Olímpic', 'Barcelona', 55926, 1899, 1_020_000_000),
  inter: makeTeam('team-int', 'Inter Milan', 'Inter', 'INT', 1936, 'Simone Inzaghi', 'Italy', 'San Siro', 'Milan', 75817, 1908, 690_000_000),
  bayern: makeTeam('team-bay', 'Bayern Munich', 'Bayern', 'BAY', 1966, 'Vincent Kompany', 'Germany', 'Allianz Arena', 'Munich', 75024, 1900, 940_000_000),
  atletico: makeTeam('team-atm', 'Atlético Madrid', 'Atlético', 'ATM', 1889, 'Diego Simeone', 'Spain', 'Cívitas Metropolitano', 'Madrid', 70460, 1903, 520_000_000),
};

export const DEMO_SQUADS: Record<string, Array<Player & { nationalityName: string }>> = {
  'team-ars': [
    makePlayer('player-ars-raya', 'team-ars', 'David Raya', 'D. Raya', PlayerPosition.GK, 22, '1995-09-15', 'Spain', 40_000_000),
    makePlayer('player-ars-white', 'team-ars', 'Ben White', 'B. White', PlayerPosition.RB, 4, '1997-10-08', 'England', 55_000_000),
    makePlayer('player-ars-saliba', 'team-ars', 'William Saliba', 'W. Saliba', PlayerPosition.CB, 2, '2001-03-24', 'France', 80_000_000),
    makePlayer('player-ars-gabriel', 'team-ars', 'Gabriel Magalhães', 'Gabriel', PlayerPosition.CB, 6, '1997-12-19', 'Brazil', 75_000_000, 'LEFT'),
    makePlayer('player-ars-timber', 'team-ars', 'Jurriën Timber', 'J. Timber', PlayerPosition.LB, 12, '2001-06-17', 'Netherlands', 45_000_000),
    makePlayer('player-ars-rice', 'team-ars', 'Declan Rice', 'D. Rice', PlayerPosition.CDM, 41, '1999-01-14', 'England', 120_000_000),
    makePlayer('player-ars-odegaard', 'team-ars', 'Martin Ødegaard', 'M. Ødegaard', PlayerPosition.CAM, 8, '1998-12-17', 'Norway', 110_000_000, 'LEFT'),
    makePlayer('player-ars-merino', 'team-ars', 'Mikel Merino', 'M. Merino', PlayerPosition.CM, 23, '1996-06-22', 'Spain', 50_000_000, 'LEFT'),
    makePlayer('player-ars-saka', 'team-ars', 'Bukayo Saka', 'B. Saka', PlayerPosition.RW, 7, '2001-09-05', 'England', 150_000_000, 'LEFT'),
    makePlayer('player-ars-havertz', 'team-ars', 'Kai Havertz', 'K. Havertz', PlayerPosition.ST, 29, '1999-06-11', 'Germany', 75_000_000, 'LEFT'),
    makePlayer('player-ars-martinelli', 'team-ars', 'Gabriel Martinelli', 'G. Martinelli', PlayerPosition.LW, 11, '2001-06-18', 'Brazil', 60_000_000),
    makePlayer('player-ars-trossard', 'team-ars', 'Leandro Trossard', 'L. Trossard', PlayerPosition.LW, 19, '1994-12-04', 'Belgium', 35_000_000, 'BOTH'),
  ],
  'team-rma': [
    makePlayer('player-rma-courtois', 'team-rma', 'Thibaut Courtois', 'T. Courtois', PlayerPosition.GK, 1, '1992-05-11', 'Belgium', 25_000_000, 'LEFT'),
    makePlayer('player-rma-valverde', 'team-rma', 'Federico Valverde', 'F. Valverde', PlayerPosition.RB, 8, '1998-07-22', 'Uruguay', 130_000_000),
    makePlayer('player-rma-rudiger', 'team-rma', 'Antonio Rüdiger', 'A. Rüdiger', PlayerPosition.CB, 22, '1993-03-03', 'Germany', 25_000_000),
    makePlayer('player-rma-asencio', 'team-rma', 'Raúl Asencio', 'R. Asencio', PlayerPosition.CB, 35, '2003-02-13', 'Spain', 30_000_000),
    makePlayer('player-rma-mendy', 'team-rma', 'Ferland Mendy', 'F. Mendy', PlayerPosition.LB, 23, '1995-06-08', 'France', 22_000_000, 'LEFT'),
    makePlayer('player-rma-tchouameni', 'team-rma', 'Aurélien Tchouaméni', 'A. Tchouaméni', PlayerPosition.CDM, 14, '2000-01-27', 'France', 100_000_000),
    makePlayer('player-rma-camavinga', 'team-rma', 'Eduardo Camavinga', 'E. Camavinga', PlayerPosition.CM, 6, '2002-11-10', 'France', 100_000_000, 'LEFT'),
    makePlayer('player-rma-bellingham', 'team-rma', 'Jude Bellingham', 'J. Bellingham', PlayerPosition.CAM, 5, '2003-06-29', 'England', 180_000_000),
    makePlayer('player-rma-rodrygo', 'team-rma', 'Rodrygo Goes', 'Rodrygo', PlayerPosition.RW, 11, '2001-01-09', 'Brazil', 110_000_000),
    makePlayer('player-rma-mbappe', 'team-rma', 'Kylian Mbappé', 'K. Mbappé', PlayerPosition.ST, 9, '1998-12-20', 'France', 180_000_000),
    makePlayer('player-rma-vinicius', 'team-rma', 'Vinícius Júnior', 'Vinícius Jr', PlayerPosition.LW, 7, '2000-07-12', 'Brazil', 200_000_000),
    makePlayer('player-rma-modric', 'team-rma', 'Luka Modrić', 'L. Modrić', PlayerPosition.CM, 10, '1985-09-09', 'Croatia', 6_000_000),
  ],
  'team-liv': [
    makePlayer('player-liv-alisson', 'team-liv', 'Alisson Becker', 'Alisson', PlayerPosition.GK, 1, '1992-10-02', 'Brazil', 28_000_000),
    makePlayer('player-liv-taa', 'team-liv', 'Trent Alexander-Arnold', 'Alexander-Arnold', PlayerPosition.RB, 66, '1998-10-07', 'England', 75_000_000),
    makePlayer('player-liv-konate', 'team-liv', 'Ibrahima Konaté', 'I. Konaté', PlayerPosition.CB, 5, '1999-05-25', 'France', 50_000_000),
    makePlayer('player-liv-vandijk', 'team-liv', 'Virgil van Dijk', 'V. van Dijk', PlayerPosition.CB, 4, '1991-07-08', 'Netherlands', 30_000_000),
    makePlayer('player-liv-robertson', 'team-liv', 'Andy Robertson', 'A. Robertson', PlayerPosition.LB, 26, '1994-03-11', 'Scotland', 30_000_000, 'LEFT'),
    makePlayer('player-liv-gravenberch', 'team-liv', 'Ryan Gravenberch', 'R. Gravenberch', PlayerPosition.CDM, 38, '2002-05-16', 'Netherlands', 55_000_000),
    makePlayer('player-liv-macallister', 'team-liv', 'Alexis Mac Allister', 'A. Mac Allister', PlayerPosition.CM, 10, '1998-12-24', 'Argentina', 80_000_000),
    makePlayer('player-liv-szoboszlai', 'team-liv', 'Dominik Szoboszlai', 'D. Szoboszlai', PlayerPosition.CAM, 8, '2000-10-25', 'Hungary', 75_000_000),
    makePlayer('player-liv-salah', 'team-liv', 'Mohamed Salah', 'M. Salah', PlayerPosition.RW, 11, '1992-06-15', 'Egypt', 55_000_000, 'LEFT'),
    makePlayer('player-liv-jota', 'team-liv', 'Diogo Jota', 'D. Jota', PlayerPosition.ST, 20, '1996-12-04', 'Portugal', 50_000_000, 'BOTH'),
    makePlayer('player-liv-diaz', 'team-liv', 'Luis Díaz', 'L. Díaz', PlayerPosition.LW, 7, '1997-01-13', 'Colombia', 85_000_000),
  ],
  'team-mci': [
    makePlayer('player-mci-ederson', 'team-mci', 'Ederson Moraes', 'Ederson', PlayerPosition.GK, 31, '1993-08-17', 'Brazil', 35_000_000, 'LEFT'),
    makePlayer('player-mci-walker', 'team-mci', 'Kyle Walker', 'K. Walker', PlayerPosition.RB, 2, '1990-05-28', 'England', 13_000_000),
    makePlayer('player-mci-dias', 'team-mci', 'Rúben Dias', 'R. Dias', PlayerPosition.CB, 3, '1997-05-14', 'Portugal', 80_000_000),
    makePlayer('player-mci-akanji', 'team-mci', 'Manuel Akanji', 'M. Akanji', PlayerPosition.CB, 25, '1995-07-19', 'Switzerland', 45_000_000),
    makePlayer('player-mci-gvardiol', 'team-mci', 'Joško Gvardiol', 'J. Gvardiol', PlayerPosition.LB, 24, '2002-01-23', 'Croatia', 75_000_000, 'LEFT'),
    makePlayer('player-mci-rodri', 'team-mci', 'Rodrigo Hernández', 'Rodri', PlayerPosition.CDM, 16, '1996-06-22', 'Spain', 130_000_000),
    makePlayer('player-mci-kdb', 'team-mci', 'Kevin De Bruyne', 'K. De Bruyne', PlayerPosition.CAM, 17, '1991-06-28', 'Belgium', 45_000_000),
    makePlayer('player-mci-silva', 'team-mci', 'Bernardo Silva', 'B. Silva', PlayerPosition.CM, 20, '1994-08-10', 'Portugal', 70_000_000, 'LEFT'),
    makePlayer('player-mci-foden', 'team-mci', 'Phil Foden', 'P. Foden', PlayerPosition.RW, 47, '2000-05-28', 'England', 140_000_000, 'LEFT'),
    makePlayer('player-mci-haaland', 'team-mci', 'Erling Haaland', 'E. Haaland', PlayerPosition.ST, 9, '2000-07-21', 'Norway', 200_000_000, 'LEFT'),
    makePlayer('player-mci-doku', 'team-mci', 'Jérémy Doku', 'J. Doku', PlayerPosition.LW, 11, '2002-05-27', 'Belgium', 65_000_000),
  ],
  'team-bar': [
    makePlayer('player-bar-pena', 'team-bar', 'Iñaki Peña', 'I. Peña', PlayerPosition.GK, 13, '1999-03-02', 'Spain', 10_000_000),
    makePlayer('player-bar-kounde', 'team-bar', 'Jules Koundé', 'J. Koundé', PlayerPosition.RB, 23, '1998-11-12', 'France', 60_000_000),
    makePlayer('player-bar-cubarsi', 'team-bar', 'Pau Cubarsí', 'P. Cubarsí', PlayerPosition.CB, 2, '2007-01-22', 'Spain', 70_000_000),
    makePlayer('player-bar-martinez', 'team-bar', 'Iñigo Martínez', 'I. Martínez', PlayerPosition.CB, 5, '1991-05-17', 'Spain', 8_000_000, 'LEFT'),
    makePlayer('player-bar-balde', 'team-bar', 'Alejandro Balde', 'A. Balde', PlayerPosition.LB, 3, '2003-10-18', 'Spain', 50_000_000, 'LEFT'),
    makePlayer('player-bar-casado', 'team-bar', 'Marc Casadó', 'M. Casadó', PlayerPosition.CDM, 17, '2003-09-14', 'Spain', 30_000_000),
    makePlayer('player-bar-pedri', 'team-bar', 'Pedri González', 'Pedri', PlayerPosition.CM, 8, '2002-11-25', 'Spain', 100_000_000),
    makePlayer('player-bar-olmo', 'team-bar', 'Dani Olmo', 'D. Olmo', PlayerPosition.CAM, 20, '1998-05-07', 'Spain', 60_000_000),
    makePlayer('player-bar-yamal', 'team-bar', 'Lamine Yamal', 'L. Yamal', PlayerPosition.RW, 19, '2007-07-13', 'Spain', 180_000_000, 'LEFT'),
    makePlayer('player-bar-lewandowski', 'team-bar', 'Robert Lewandowski', 'R. Lewandowski', PlayerPosition.ST, 9, '1988-08-21', 'Poland', 15_000_000),
    makePlayer('player-bar-raphinha', 'team-bar', 'Raphinha Belloli', 'Raphinha', PlayerPosition.LW, 11, '1996-12-14', 'Brazil', 80_000_000, 'LEFT'),
  ],
  'team-int': [
    makePlayer('player-int-sommer', 'team-int', 'Yann Sommer', 'Y. Sommer', PlayerPosition.GK, 1, '1988-12-17', 'Switzerland', 5_000_000),
    makePlayer('player-int-pavard', 'team-int', 'Benjamin Pavard', 'B. Pavard', PlayerPosition.CB, 28, '1996-03-28', 'France', 40_000_000),
    makePlayer('player-int-acerbi', 'team-int', 'Francesco Acerbi', 'F. Acerbi', PlayerPosition.CB, 15, '1988-02-10', 'Italy', 4_000_000, 'LEFT'),
    makePlayer('player-int-bastoni', 'team-int', 'Alessandro Bastoni', 'A. Bastoni', PlayerPosition.CB, 95, '1999-04-13', 'Italy', 75_000_000, 'LEFT'),
    makePlayer('player-int-dumfries', 'team-int', 'Denzel Dumfries', 'D. Dumfries', PlayerPosition.RWB, 2, '1996-04-18', 'Netherlands', 24_000_000),
    makePlayer('player-int-dimarco', 'team-int', 'Federico Dimarco', 'F. Dimarco', PlayerPosition.LWB, 32, '1997-11-10', 'Italy', 60_000_000, 'LEFT'),
    makePlayer('player-int-calhanoglu', 'team-int', 'Hakan Çalhanoğlu', 'H. Çalhanoğlu', PlayerPosition.CDM, 20, '1994-02-08', 'Turkey', 45_000_000),
    makePlayer('player-int-barella', 'team-int', 'Nicolò Barella', 'N. Barella', PlayerPosition.CM, 23, '1997-02-07', 'Italy', 80_000_000),
    makePlayer('player-int-mkhitaryan', 'team-int', 'Henrikh Mkhitaryan', 'H. Mkhitaryan', PlayerPosition.CM, 22, '1989-01-21', 'Armenia', 6_000_000, 'BOTH'),
    makePlayer('player-int-lautaro', 'team-int', 'Lautaro Martínez', 'L. Martínez', PlayerPosition.ST, 10, '1997-08-22', 'Argentina', 100_000_000),
    makePlayer('player-int-thuram', 'team-int', 'Marcus Thuram', 'M. Thuram', PlayerPosition.ST, 9, '1997-08-06', 'France', 75_000_000),
  ],
  'team-bay': [
    makePlayer('player-bay-neuer', 'team-bay', 'Manuel Neuer', 'M. Neuer', PlayerPosition.GK, 1, '1986-03-27', 'Germany', 4_000_000),
    makePlayer('player-bay-laimer', 'team-bay', 'Konrad Laimer', 'K. Laimer', PlayerPosition.RB, 27, '1997-05-27', 'Austria', 30_000_000),
    makePlayer('player-bay-upamecano', 'team-bay', 'Dayot Upamecano', 'D. Upamecano', PlayerPosition.CB, 2, '1998-10-27', 'France', 50_000_000),
    makePlayer('player-bay-kim', 'team-bay', 'Kim Min-jae', 'M. Kim', PlayerPosition.CB, 3, '1996-11-15', 'South Korea', 45_000_000),
    makePlayer('player-bay-davies', 'team-bay', 'Alphonso Davies', 'A. Davies', PlayerPosition.LB, 19, '2000-11-02', 'Canada', 50_000_000, 'LEFT'),
    makePlayer('player-bay-kimmich', 'team-bay', 'Joshua Kimmich', 'J. Kimmich', PlayerPosition.CDM, 6, '1995-02-08', 'Germany', 50_000_000),
    makePlayer('player-bay-pavlovic', 'team-bay', 'Aleksandar Pavlović', 'A. Pavlović', PlayerPosition.CM, 45, '2004-05-03', 'Germany', 50_000_000),
    makePlayer('player-bay-musiala', 'team-bay', 'Jamal Musiala', 'J. Musiala', PlayerPosition.CAM, 42, '2003-02-26', 'Germany', 140_000_000),
    makePlayer('player-bay-olise', 'team-bay', 'Michael Olise', 'M. Olise', PlayerPosition.RW, 17, '2001-12-12', 'France', 65_000_000, 'LEFT'),
    makePlayer('player-bay-kane', 'team-bay', 'Harry Kane', 'H. Kane', PlayerPosition.ST, 9, '1993-07-28', 'England', 100_000_000),
    makePlayer('player-bay-sane', 'team-bay', 'Leroy Sané', 'L. Sané', PlayerPosition.LW, 10, '1996-01-11', 'Germany', 45_000_000, 'LEFT'),
  ],
  'team-atm': [
    makePlayer('player-atm-oblak', 'team-atm', 'Jan Oblak', 'J. Oblak', PlayerPosition.GK, 13, '1993-01-07', 'Slovenia', 28_000_000),
    makePlayer('player-atm-llorente', 'team-atm', 'Marcos Llorente', 'M. Llorente', PlayerPosition.RB, 14, '1995-01-30', 'Spain', 30_000_000),
    makePlayer('player-atm-gimenez', 'team-atm', 'José María Giménez', 'J. Giménez', PlayerPosition.CB, 2, '1995-01-20', 'Uruguay', 22_000_000),
    makePlayer('player-atm-lenormand', 'team-atm', 'Robin Le Normand', 'R. Le Normand', PlayerPosition.CB, 24, '1996-11-11', 'Spain', 40_000_000),
    makePlayer('player-atm-galani', 'team-atm', 'Javi Galán', 'J. Galán', PlayerPosition.LB, 21, '1994-11-19', 'Spain', 7_000_000, 'LEFT'),
    makePlayer('player-atm-barrios', 'team-atm', 'Pablo Barrios', 'P. Barrios', PlayerPosition.CDM, 8, '2003-06-15', 'Spain', 50_000_000),
    makePlayer('player-atm-depaul', 'team-atm', 'Rodrigo De Paul', 'R. De Paul', PlayerPosition.CM, 5, '1994-05-24', 'Argentina', 30_000_000),
    makePlayer('player-atm-koke', 'team-atm', 'Koke Resurrección', 'Koke', PlayerPosition.CM, 6, '1992-01-08', 'Spain', 12_000_000),
    makePlayer('player-atm-simeone', 'team-atm', 'Giuliano Simeone', 'G. Simeone', PlayerPosition.RW, 22, '2002-12-18', 'Argentina', 20_000_000),
    makePlayer('player-atm-alvarez', 'team-atm', 'Julián Álvarez', 'J. Álvarez', PlayerPosition.ST, 19, '2000-01-31', 'Argentina', 80_000_000),
    makePlayer('player-atm-griezmann', 'team-atm', 'Antoine Griezmann', 'A. Griezmann', PlayerPosition.CF, 7, '1991-03-21', 'France', 25_000_000, 'LEFT'),
  ],
};

export const DEMO_COMPETITION_GROUPS: CompetitionMatchGroup[] = [
  {
    competition: DEMO_COMPETITIONS.ucl,
    matches: [
      {
        id: 'demo-ucl-ars-rma',
        competitionId: DEMO_COMPETITIONS.ucl.id,
        homeTeam: {
          id: DEMO_TEAMS.arsenal.id,
          name: DEMO_TEAMS.arsenal.name,
          shortName: DEMO_TEAMS.arsenal.shortName,
          logoUrl: null,
        },
        awayTeam: {
          id: DEMO_TEAMS.realMadrid.id,
          name: DEMO_TEAMS.realMadrid.name,
          shortName: DEMO_TEAMS.realMadrid.shortName,
          logoUrl: null,
        },
        kickoffAt: '2026-12-14T19:45:00.000Z',
        status: MatchStatus.SECOND_HALF,
        minute: 68,
        addedTime: 0,
        homeScore: 2,
        awayScore: 1,
        homeHtScore: 1,
        awayHtScore: 1,
        homePenScore: null,
        awayPenScore: null,
        predictions: { homeWin: 0.64, draw: 0.22, awayWin: 0.14 },
        recentEvents: [
          {
            eventType: EventType.GOAL,
            minute: 61,
            addedTime: 0,
            playerName: 'Bukayo Saka',
            isHome: true,
          },
          {
            eventType: EventType.YELLOW_CARD,
            minute: 54,
            addedTime: 0,
            playerName: 'Aurélien Tchouaméni',
            isHome: false,
          },
        ],
      },
      {
        id: 'demo-ucl-bay-int',
        competitionId: DEMO_COMPETITIONS.ucl.id,
        homeTeam: {
          id: DEMO_TEAMS.bayern.id,
          name: DEMO_TEAMS.bayern.name,
          shortName: DEMO_TEAMS.bayern.shortName,
          logoUrl: null,
        },
        awayTeam: {
          id: DEMO_TEAMS.inter.id,
          name: DEMO_TEAMS.inter.name,
          shortName: DEMO_TEAMS.inter.shortName,
          logoUrl: null,
        },
        kickoffAt: '2026-12-14T19:45:00.000Z',
        status: MatchStatus.SECOND_HALF,
        minute: 74,
        addedTime: 0,
        homeScore: 1,
        awayScore: 1,
        homeHtScore: 1,
        awayHtScore: 0,
        homePenScore: null,
        awayPenScore: null,
        predictions: { homeWin: 0.44, draw: 0.34, awayWin: 0.22 },
        recentEvents: [
          {
            eventType: EventType.GOAL,
            minute: 66,
            addedTime: 0,
            playerName: 'Lautaro Martínez',
            isHome: false,
          },
        ],
      },
    ],
  },
  {
    competition: DEMO_COMPETITIONS.epl,
    matches: [
      {
        id: 'demo-epl-liv-mci',
        competitionId: DEMO_COMPETITIONS.epl.id,
        homeTeam: {
          id: DEMO_TEAMS.liverpool.id,
          name: DEMO_TEAMS.liverpool.name,
          shortName: DEMO_TEAMS.liverpool.shortName,
          logoUrl: null,
        },
        awayTeam: {
          id: DEMO_TEAMS.manCity.id,
          name: DEMO_TEAMS.manCity.name,
          shortName: DEMO_TEAMS.manCity.shortName,
          logoUrl: null,
        },
        kickoffAt: '2026-12-14T19:30:00.000Z',
        status: MatchStatus.FIRST_HALF,
        minute: 41,
        addedTime: 2,
        homeScore: 1,
        awayScore: 0,
        homeHtScore: null,
        awayHtScore: null,
        homePenScore: null,
        awayPenScore: null,
        predictions: { homeWin: 0.57, draw: 0.24, awayWin: 0.19 },
        recentEvents: [
          {
            eventType: EventType.GOAL,
            minute: 29,
            addedTime: 0,
            playerName: 'Mohamed Salah',
            isHome: true,
          },
        ],
      },
    ],
  },
  {
    competition: DEMO_COMPETITIONS.laliga,
    matches: [
      {
        id: 'demo-lal-bar-atm',
        competitionId: DEMO_COMPETITIONS.laliga.id,
        homeTeam: {
          id: DEMO_TEAMS.barcelona.id,
          name: DEMO_TEAMS.barcelona.name,
          shortName: DEMO_TEAMS.barcelona.shortName,
          logoUrl: null,
        },
        awayTeam: {
          id: DEMO_TEAMS.atletico.id,
          name: DEMO_TEAMS.atletico.name,
          shortName: DEMO_TEAMS.atletico.shortName,
          logoUrl: null,
        },
        kickoffAt: '2026-12-14T20:00:00.000Z',
        status: MatchStatus.FULL_TIME,
        minute: 90,
        addedTime: 4,
        homeScore: 3,
        awayScore: 2,
        homeHtScore: 1,
        awayHtScore: 1,
        homePenScore: null,
        awayPenScore: null,
        predictions: { homeWin: 0.99, draw: 0.01, awayWin: 0.0 },
        recentEvents: [
          {
            eventType: EventType.GOAL,
            minute: 87,
            addedTime: 0,
            playerName: 'Lamine Yamal',
            isHome: true,
          },
        ],
      },
    ],
  },
];

function findDemoMatchSummary(matchId: string): {
  summary: MatchSummary;
  competition: Competition;
} {
  for (const group of DEMO_COMPETITION_GROUPS) {
    const found = group.matches.find((m) => m.id === matchId);
    if (found) {
      return { summary: found, competition: group.competition };
    }
  }
  return {
    summary: DEMO_COMPETITION_GROUPS[0].matches[0],
    competition: DEMO_COMPETITION_GROUPS[0].competition,
  };
}

export function getDemoMatchDetail(matchId: string): MatchDetailResponse {
  const { summary, competition } = findDemoMatchSummary(matchId);
  const homeTeamObj =
    Object.values(DEMO_TEAMS).find((t) => t.id === summary.homeTeam.id) ?? DEMO_TEAMS.arsenal;
  const awayTeamObj =
    Object.values(DEMO_TEAMS).find((t) => t.id === summary.awayTeam.id) ?? DEMO_TEAMS.realMadrid;

  const homeSquad = DEMO_SQUADS[homeTeamObj.id] ?? DEMO_SQUADS['team-ars'];
  const awaySquad = DEMO_SQUADS[awayTeamObj.id] ?? DEMO_SQUADS['team-rma'];

  const homeAttacker = homeSquad[8] ?? homeSquad[homeSquad.length - 1];
  const homePlaymaker = homeSquad[6] ?? homeSquad[5];
  const awayStriker = awaySquad[9] ?? awaySquad[awaySquad.length - 1];
  const awayMid = awaySquad[7] ?? awaySquad[6];
  const awayDm = awaySquad[5] ?? awaySquad[4];

  const events: MatchEvent[] = [
    {
      id: `${matchId}-ev-1`,
      matchId,
      eventType: EventType.GOAL,
      minute: 18,
      addedTime: 0,
      period: '1H',
      playerId: homeAttacker.id,
      playerName: homeAttacker.name,
      relatedPlayerId: homePlaymaker.id,
      relatedPlayerName: homePlaymaker.name,
      teamId: homeTeamObj.id,
      isHome: true,
      detail: { bodyPart: 'Left Foot', situation: 'Open Play', xg: 0.41, shotX: 88, shotY: 44 },
      homeScoreAtEvent: 1,
      awayScoreAtEvent: 0,
      sortOrder: 1,
      createdAt: NOW_ISO,
    },
    ...(summary.awayScore > 0
      ? [
          {
            id: `${matchId}-ev-2`,
            matchId,
            eventType: EventType.GOAL,
            minute: 37,
            addedTime: 0,
            period: '1H',
            playerId: awayStriker.id,
            playerName: awayStriker.name,
            relatedPlayerId: awayMid.id,
            relatedPlayerName: awayMid.name,
            teamId: awayTeamObj.id,
            isHome: false,
            detail: { bodyPart: 'Right Foot', situation: 'Fast Break', xg: 0.36, shotX: 14, shotY: 56 },
            homeScoreAtEvent: 1,
            awayScoreAtEvent: 1,
            sortOrder: 2,
            createdAt: NOW_ISO,
          },
        ]
      : []),
    {
      id: `${matchId}-ev-3`,
      matchId,
      eventType: EventType.YELLOW_CARD,
      minute: 54,
      addedTime: 0,
      period: '2H',
      playerId: awayDm.id,
      playerName: awayDm.name,
      relatedPlayerId: null,
      relatedPlayerName: null,
      teamId: awayTeamObj.id,
      isHome: false,
      detail: { reason: 'Tactical foul on counter-attack' },
      homeScoreAtEvent: 1,
      awayScoreAtEvent: summary.awayScore > 0 ? 1 : 0,
      sortOrder: 3,
      createdAt: NOW_ISO,
    },
    ...(summary.homeScore > 1
      ? [
          {
            id: `${matchId}-ev-4`,
            matchId,
            eventType: EventType.GOAL,
            minute: 61,
            addedTime: 0,
            period: '2H',
            playerId: homePlaymaker.id,
            playerName: homePlaymaker.name,
            relatedPlayerId: homeAttacker.id,
            relatedPlayerName: homeAttacker.name,
            teamId: homeTeamObj.id,
            isHome: true,
            detail: { bodyPart: 'Left Foot', situation: 'Cut-inside Curl', xg: 0.29, shotX: 84, shotY: 64 },
            homeScoreAtEvent: summary.homeScore,
            awayScoreAtEvent: summary.awayScore,
            sortOrder: 4,
            createdAt: NOW_ISO,
          },
        ]
      : []),
  ];

  const lineups: MatchLineups | null = reconcileMatchLineupsWithSquads(
    null,
    homeSquad,
    awaySquad,
    homeTeamObj.managerName,
    awayTeamObj.managerName,
    events,
  );

  const probabilityTicks: ProbabilityTick[] = [
    { time: '00', matchId, minute: 0, homeWinProb: 0.46, drawProb: 0.26, awayWinProb: 0.28, homeXgLive: 0.0, awayXgLive: 0.0, triggerEvent: 'KICKOFF', modelVersion: 'dc-v2.1' },
    { time: '10', matchId, minute: 10, homeWinProb: 0.49, drawProb: 0.26, awayWinProb: 0.25, homeXgLive: 0.22, awayXgLive: 0.09, triggerEvent: null, modelVersion: 'dc-v2.1' },
    { time: '18', matchId, minute: 18, homeWinProb: 0.67, drawProb: 0.20, awayWinProb: 0.13, homeXgLive: 0.68, awayXgLive: 0.14, triggerEvent: 'GOAL', modelVersion: 'dc-v2.1' },
    { time: '30', matchId, minute: 30, homeWinProb: 0.62, drawProb: 0.23, awayWinProb: 0.15, homeXgLive: 0.89, awayXgLive: 0.31, triggerEvent: null, modelVersion: 'dc-v2.1' },
    { time: '37', matchId, minute: 37, homeWinProb: 0.43, drawProb: 0.29, awayWinProb: 0.28, homeXgLive: 0.94, awayXgLive: 0.72, triggerEvent: 'GOAL', modelVersion: 'dc-v2.1' },
    { time: '45', matchId, minute: 45, homeWinProb: 0.44, drawProb: 0.30, awayWinProb: 0.26, homeXgLive: 1.12, awayXgLive: 0.81, triggerEvent: 'HT', modelVersion: 'dc-v2.1' },
    { time: '55', matchId, minute: 55, homeWinProb: 0.48, drawProb: 0.29, awayWinProb: 0.23, homeXgLive: 1.44, awayXgLive: 0.92, triggerEvent: 'YELLOW_CARD', modelVersion: 'dc-v2.1' },
    { time: '61', matchId, minute: 61, homeWinProb: 0.69, drawProb: 0.20, awayWinProb: 0.11, homeXgLive: 1.81, awayXgLive: 0.98, triggerEvent: 'GOAL', modelVersion: 'dc-v2.1' },
    { time: '68', matchId, minute: summary.minute ?? 68, homeWinProb: summary.predictions?.homeWin ?? 0.64, drawProb: summary.predictions?.draw ?? 0.22, awayWinProb: summary.predictions?.awayWin ?? 0.14, homeXgLive: 1.98, awayXgLive: 1.11, triggerEvent: null, modelVersion: 'dc-v2.1' },
  ];

  return {
    match: {
      id: matchId,
      competitionId: competition.id,
      competition,
      seasonId: 'season-2026',
      matchday: 6,
      roundName: 'League Phase • MD 6',
      homeTeamId: homeTeamObj.id,
      homeTeam: homeTeamObj,
      awayTeamId: awayTeamObj.id,
      awayTeam: awayTeamObj,
      venueId: 'venue-1',
      venue: {
        id: 'venue-1',
        name: homeTeamObj.venueName,
        city: homeTeamObj.venueCity,
        countryId: null,
        capacity: homeTeamObj.venueCapacity,
        surface: 'Hybrid Grass',
        latitude: null,
        longitude: null,
        imageUrl: null,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
      refereeName: 'Clément Turpin',
      kickoffAt: summary.kickoffAt,
      timezone: 'UTC',
      status: summary.status,
      minute: summary.minute,
      addedTime: summary.addedTime,
      period: summary.status,
      homeScore: summary.homeScore,
      awayScore: summary.awayScore,
      homeHtScore: summary.homeHtScore,
      awayHtScore: summary.awayHtScore,
      homeFtScore: null,
      awayFtScore: null,
      homeEtScore: null,
      awayEtScore: null,
      homePenScore: summary.homePenScore,
      awayPenScore: summary.awayPenScore,
      homeAggScore: null,
      awayAggScore: null,
      attendance: Math.round(homeTeamObj.venueCapacity * 0.98),
      pitchCondition: 'Pristine / Fast',
      weather: { tempC: 9, condition: 'Clear Floodlit Night', windKmh: 11, humidity: 68 },
      lineups,
      stats: {
        home: {
          possession: 56,
          xg: 1.98,
          xgot: 2.24,
          totalShots: 14,
          shotsOnTarget: 6,
          shotsInsideBox: 10,
          shotsOutsideBox: 4,
          bigChancesCreated: 3,
          bigChancesMissed: 1,
          cornerKicks: 7,
          totalPasses: 468,
          passAccuracy: 89,
          crosses: 16,
          fouls: 8,
          offsides: 2,
          yellowCards: 1,
          redCards: 0,
          saves: 3,
          ppda: 8.4,
        },
        away: {
          possession: 44,
          xg: 1.11,
          xgot: 1.29,
          totalShots: 9,
          shotsOnTarget: 4,
          shotsInsideBox: 6,
          shotsOutsideBox: 3,
          bigChancesCreated: 2,
          bigChancesMissed: 1,
          cornerKicks: 4,
          totalPasses: 371,
          passAccuracy: 85,
          crosses: 9,
          fouls: 11,
          offsides: 3,
          yellowCards: 2,
          redCards: 0,
          saves: 4,
          ppda: 11.7,
        },
      },
      xgTimeline: [],
      predictions: {
        preMatch: {
          homeWin: 0.46,
          draw: 0.26,
          awayWin: 0.28,
          lambdaHome: 1.72,
          lambdaAway: 1.31,
          over25: 0.58,
          btts: 0.56,
          scorelineMatrix: [],
          mostLikelyScoreline: [2, 1],
          modelVersion: 'dixon-coles-v2.1',
          calculatedAt: NOW_ISO,
        },
        live: {
          homeWin: summary.predictions?.homeWin ?? 0.64,
          draw: summary.predictions?.draw ?? 0.22,
          awayWin: summary.predictions?.awayWin ?? 0.14,
          updatedAt: NOW_ISO,
          triggerEvent: 'GOAL',
        },
      },
      providerIds: { mock: matchId },
      stateHash: null,
      stateVersion: 14,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    },
    events,
    standings: null,
    h2h: null,
    probabilityTicks,
  };
}

export function getDemoMomentumTicks(matchId: string): MomentumTick[] {
  const series: Array<[number, number, number, number, number]> = [
    [5, 58, 42, 61, 39],
    [10, 64, 36, 65, 35],
    [15, 71, 29, 68, 32],
    [20, 82, 18, 72, 28],
    [25, 62, 38, 59, 41],
    [30, 44, 56, 46, 54],
    [35, 34, 66, 38, 62],
    [40, 29, 71, 35, 65],
    [45, 48, 52, 49, 51],
    [50, 59, 41, 57, 43],
    [55, 69, 31, 66, 34],
    [60, 86, 14, 75, 25],
    [65, 74, 26, 68, 32],
    [68, 67, 33, 63, 37],
  ];

  return series.map(([minute, momentumHome, momentumAway, pressureHome, pressureAway]) => ({
    time: `${minute}`,
    matchId,
    minute,
    momentumHome,
    momentumAway,
    pressureHome,
    pressureAway,
    dominantTeam:
      momentumHome - momentumAway > 8
        ? 'home'
        : momentumAway - momentumHome > 8
          ? 'away'
          : 'balanced',
  }));
}

export function getDemoStandings(competitionId: string): StandingsResponse {
  const competition =
    DEMO_COMPETITIONS_LIST.find((c) => c.id === competitionId) ?? DEMO_COMPETITIONS.epl;

  const teamsPool =
    competition.id === 'comp-laliga'
      ? [DEMO_TEAMS.barcelona, DEMO_TEAMS.realMadrid, DEMO_TEAMS.atletico]
      : competition.id === 'comp-ucl'
        ? [
            DEMO_TEAMS.liverpool,
            DEMO_TEAMS.barcelona,
            DEMO_TEAMS.arsenal,
            DEMO_TEAMS.inter,
            DEMO_TEAMS.bayern,
            DEMO_TEAMS.realMadrid,
            DEMO_TEAMS.manCity,
            DEMO_TEAMS.atletico,
          ]
        : [DEMO_TEAMS.liverpool, DEMO_TEAMS.arsenal, DEMO_TEAMS.manCity];

  const rows: StandingRow[] = teamsPool.map((team, idx) => {
    const played = 15;
    const won = Math.max(4, 11 - idx);
    const drawn = idx % 3 === 0 ? 3 : 2;
    const lost = Math.max(0, played - won - drawn);
    const gf = 32 - idx * 3;
    const ga = 11 + idx * 2;
    return {
      id: `${competition.id}-st-${team.id}`,
      competitionId: competition.id,
      seasonId: 'season-2026',
      groupName: null,
      teamId: team.id,
      team,
      position: idx + 1,
      played,
      won,
      drawn,
      lost,
      goalsFor: gf,
      goalsAgainst: ga,
      goalDifference: gf - ga,
      points: won * 3 + drawn,
      form: idx === 0 ? 'WWWDW' : idx === 1 ? 'WWDLW' : idx % 2 === 0 ? 'WDWWL' : 'WLWDL',
      qualificationStatus:
        idx < 4
          ? QualificationZone.UCL_GROUP
          : idx === 4
            ? QualificationZone.UEL_GROUP
            : QualificationZone.NONE,
      livePositionDelta: idx === 0 ? 1 : 0,
      isLive: true,
      updatedAt: NOW_ISO,
    };
  });

  return {
    competition,
    seasonName: '2025/26',
    groups: [{ groupName: null, rows }],
  };
}

export function getDemoCompetitionFixtures(competitionId: string): CompetitionFixture[] {
  const group =
    DEMO_COMPETITION_GROUPS.find((g) => g.competition.id === competitionId) ??
    DEMO_COMPETITION_GROUPS[0];
  return group.matches.map((m, idx) => ({
    ...m,
    matchday: 16,
    roundName: `Matchday 16 • Fixture ${idx + 1}`,
  }));
}

export function getDemoTeamProfile(teamId: string): TeamProfileResponse {
  const team =
    Object.values(DEMO_TEAMS).find((t) => t.id === teamId) ?? DEMO_TEAMS.arsenal;
  const squad = DEMO_SQUADS[team.id] ?? DEMO_SQUADS['team-ars'];

  const recentMatches: TeamRecentMatch[] = [
    {
      id: 'demo-ucl-ars-rma',
      kickoffAt: '2026-12-10T20:00:00.000Z',
      status: MatchStatus.FULL_TIME,
      homeScore: 2,
      awayScore: 1,
      homeTeamName: team.name,
      homeShortName: team.shortName,
      homeLogoUrl: null,
      awayTeamName: DEMO_TEAMS.inter.name,
      awayShortName: DEMO_TEAMS.inter.shortName,
      awayLogoUrl: null,
      competitionName: 'UEFA Champions League',
      competitionShortName: 'UCL',
    },
    {
      id: 'demo-epl-liv-mci',
      kickoffAt: '2026-12-06T16:30:00.000Z',
      status: MatchStatus.FULL_TIME,
      homeScore: 1,
      awayScore: 1,
      homeTeamName: DEMO_TEAMS.manCity.name,
      homeShortName: DEMO_TEAMS.manCity.shortName,
      homeLogoUrl: null,
      awayTeamName: team.name,
      awayShortName: team.shortName,
      awayLogoUrl: null,
      competitionName: 'Premier League',
      competitionShortName: 'EPL',
    },
    {
      id: 'demo-lal-bar-atm',
      kickoffAt: '2026-11-30T19:45:00.000Z',
      status: MatchStatus.FULL_TIME,
      homeScore: 3,
      awayScore: 0,
      homeTeamName: team.name,
      homeShortName: team.shortName,
      homeLogoUrl: null,
      awayTeamName: DEMO_TEAMS.atletico.name,
      awayShortName: DEMO_TEAMS.atletico.shortName,
      awayLogoUrl: null,
      competitionName: 'UEFA Champions League',
      competitionShortName: 'UCL',
    },
  ];

  const baseElo = team.currentElo;
  const eloHistory: TeamEloEntry[] = [
    { id: `${team.id}-e1`, teamId: team.id, date: '2026-10-15', elo: baseElo - 28, eloDelta: -6, matchId: null },
    { id: `${team.id}-e2`, teamId: team.id, date: '2026-11-01', elo: baseElo - 16, eloDelta: 12, matchId: null },
    { id: `${team.id}-e3`, teamId: team.id, date: '2026-11-18', elo: baseElo - 19, eloDelta: -3, matchId: null },
    { id: `${team.id}-e4`, teamId: team.id, date: '2026-11-30', elo: baseElo - 7, eloDelta: 12, matchId: null },
    { id: `${team.id}-e5`, teamId: team.id, date: '2026-12-10', elo: baseElo, eloDelta: 7, matchId: null },
  ];

  return {
    ...team,
    squad,
    recentMatches,
    eloHistory,
  };
}

export function getDemoPlayerProfile(playerId: string): PlayerProfileResponse {
  const allPlayers = Object.values(DEMO_SQUADS).flat();
  const found = allPlayers.find((p) => p.id === playerId) ?? DEMO_SQUADS['team-ars'][8];
  const club =
    Object.values(DEMO_TEAMS).find((t) => t.id === found.currentTeamId) ?? DEMO_TEAMS.arsenal;

  const recentEvents: PlayerMatchEventLog[] = [
    {
      id: `${found.id}-ev-1`,
      matchId: 'demo-ucl-ars-rma',
      eventType: EventType.GOAL,
      minute: 61,
      addedTime: 0,
      period: '2H',
      playerId: found.id,
      playerName: found.name,
      relatedPlayerId: null,
      relatedPlayerName: null,
      teamId: club.id,
      isHome: true,
      detail: { xg: 0.38, bodyPart: 'Left Foot', situation: 'Open Play' },
      homeScoreAtEvent: 2,
      awayScoreAtEvent: 1,
      sortOrder: 1,
      createdAt: NOW_ISO,
      kickoffAt: '2026-12-14T19:45:00.000Z',
      homeTeamName: club.name,
      awayTeamName: DEMO_TEAMS.realMadrid.name,
      competitionShort: 'UCL',
    },
    {
      id: `${found.id}-ev-2`,
      matchId: 'demo-epl-liv-mci',
      eventType: EventType.YELLOW_CARD,
      minute: 72,
      addedTime: 0,
      period: '2H',
      playerId: found.id,
      playerName: found.name,
      relatedPlayerId: null,
      relatedPlayerName: null,
      teamId: club.id,
      isHome: false,
      detail: { reason: 'Tactical foul' },
      homeScoreAtEvent: 1,
      awayScoreAtEvent: 1,
      sortOrder: 2,
      createdAt: NOW_ISO,
      kickoffAt: '2026-12-08T16:30:00.000Z',
      homeTeamName: DEMO_TEAMS.manCity.name,
      awayTeamName: club.name,
      competitionShort: 'EPL',
    },
  ];

  return {
    player: {
      ...found,
      nationalityName: found.nationalityName,
      nationalityFlag: null,
      teamName: club.name,
      teamShortName: club.shortName,
      teamLogoUrl: null,
    },
    recentEvents,
  };
}

const DEMO_NEWS_ARTICLES: NewsArticle[] = [
  {
    id: 'news-1',
    sourceName: 'FootStats Tactical Desk',
    sourceUrl: 'https://footstats.local/intel/dixon-coles-ucl',
    sourceTier: 1,
    title: 'Dixon-Coles Live Win Curve Signals High-Press Dominance in Champions League Tie',
    summary:
      'Exponential 20-minute territorial pressure models highlight sustained final-third entries and elevated xGOT efficiency across both flanks.',
    content: null,
    thumbnailUrl: null,
    author: 'FootStats Analytics',
    publishedAt: '2026-12-14T18:30:00.000Z',
    category: NewsCategory.TACTICS,
    canonicalStoryId: null,
    taggedCompetitionIds: ['comp-ucl'],
    taggedTeamIds: ['team-ars', 'team-rma'],
    taggedPlayerIds: ['player-ars-saka'],
    isPublished: true,
    createdAt: NOW_ISO,
  },
  {
    id: 'news-2',
    sourceName: 'Premier League Wire',
    sourceUrl: 'https://footstats.local/intel/epl-title-elo',
    sourceTier: 1,
    title: 'Title Race ELO Spread Tightens Ahead of Anfield Heavyweight Clash',
    summary:
      'Updated post-match ELO projections separate Liverpool, Arsenal, and Manchester City by fewer than 26 rating points entering the festive run.',
    content: null,
    thumbnailUrl: null,
    author: 'Opta Telemetry Feed',
    publishedAt: '2026-12-14T16:15:00.000Z',
    category: NewsCategory.BREAKING,
    canonicalStoryId: null,
    taggedCompetitionIds: ['comp-epl'],
    taggedTeamIds: ['team-liv', 'team-mci', 'team-ars'],
    taggedPlayerIds: ['player-liv-salah', 'player-mci-haaland'],
    isPublished: true,
    createdAt: NOW_ISO,
  },
  {
    id: 'news-3',
    sourceName: 'Iberian Football Report',
    sourceUrl: 'https://footstats.local/intel/yamal-barca-report',
    sourceTier: 2,
    title: 'Lamine Yamal Inspires Late Five-Goal Thriller Victory at Estadi Olímpic',
    summary:
      'An 87th-minute curler pushed Barcelona past Atlético Madrid in a match totaling 4.35 combined expected goals.',
    content: null,
    thumbnailUrl: null,
    author: 'Elena Morales',
    publishedAt: '2026-12-14T14:00:00.000Z',
    category: NewsCategory.MATCH_REPORTS,
    canonicalStoryId: null,
    taggedCompetitionIds: ['comp-laliga'],
    taggedTeamIds: ['team-bar', 'team-atm'],
    taggedPlayerIds: ['player-bar-yamal'],
    isPublished: true,
    createdAt: NOW_ISO,
  },
];

export function getDemoNewsList(params?: {
  competitionId?: string;
  category?: NewsCategoryType;
}): NewsListResponse {
  const filtered = DEMO_NEWS_ARTICLES.filter((a) => {
    if (params?.competitionId && !a.taggedCompetitionIds.includes(params.competitionId)) {
      return false;
    }
    if (params?.category && a.category !== params.category) {
      return false;
    }
    return true;
  });

  return {
    success: true,
    data: filtered,
    meta: {
      page: 1,
      perPage: 20,
      total: filtered.length,
      totalPages: 1,
    },
  };
}

export function searchDemoCatalog(q: string): SearchResponse {
  const query = q.trim().toLowerCase();
  if (query.length < 2) {
    return { query: q, results: [], total: 0, processingTimeMs: 1 };
  }

  const results: SearchResult[] = [];

  for (const comp of DEMO_COMPETITIONS_LIST) {
    if (
      comp.name.toLowerCase().includes(query) ||
      (comp.shortName?.toLowerCase().includes(query) ?? false) ||
      (comp.code?.toLowerCase().includes(query) ?? false)
    ) {
      results.push({
        type: 'COMPETITION',
        id: comp.id,
        name: comp.name,
        subtitle: comp.shortName || comp.code,
        imageUrl: comp.logoUrl,
        score: 0.92,
      });
    }
  }

  for (const team of Object.values(DEMO_TEAMS)) {
    if (
      team.name.toLowerCase().includes(query) ||
      (team.shortName?.toLowerCase().includes(query) ?? false) ||
      (team.code?.toLowerCase().includes(query) ?? false)
    ) {
      results.push({
        type: 'TEAM',
        id: team.id,
        name: team.name,
        subtitle: team.shortName || team.code,
        imageUrl: team.logoUrl,
        score: 0.89,
      });
    }
  }

  for (const player of Object.values(DEMO_SQUADS).flat()) {
    if (
      player.name.toLowerCase().includes(query) ||
      (player.shortName?.toLowerCase().includes(query) ?? false)
    ) {
      results.push({
        type: 'PLAYER',
        id: player.id,
        name: player.name,
        subtitle: `${player.position ?? 'PLY'} • #${player.shirtNumber ?? '-'}`,
        imageUrl: player.photoUrl,
        score: 0.85,
      });
    }
  }

  return {
    query: q,
    results: results.slice(0, 20),
    total: results.length,
    processingTimeMs: 4,
  };
}
