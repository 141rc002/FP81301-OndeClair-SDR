import { STATION_QTH } from '../types/sdr';

export interface DxccEntity {
  name: string;
  lat: number;
  lon: number;
}

export interface CallsignDxInfo {
  callsign: string;
  country: string;
  grid?: string;
  distanceKm: number;
  distanceExact: boolean;
}

// Prefix -> DXCC Entity (French names) with approximate geographic center (lat, lon)
// Matched longest-prefix first so specific territories (FP, EA8, KL7, KH6, VO, etc.) win.
const DXCC_PREFIXES: [string, string, number, number][] = [
  // Saint-Pierre-et-Miquelon & French Overseas
  ['FP', 'Saint-Pierre-et-Miquelon', 46.78, -56.18],
  ['FG', 'Guadeloupe', 16.25, -61.55],
  ['FM', 'Martinique', 14.64, -61.02],
  ['FY', 'Guyane française', 4.93, -52.33],
  ['FR', 'La Réunion', -21.11, 55.53],
  ['FH', 'Mayotte', -12.83, 45.17],
  ['FK', 'Nouvelle-Calédonie', -22.27, 166.45],
  ['FO', 'Polynésie française', -17.65, -149.42],
  ['FS', 'Saint-Martin', 18.07, -63.05],
  ['FJ', 'Saint-Barthélemy', 17.9, -62.83],
  ['FT', 'Terres australes (TAAF)', -49.35, 70.22],
  ['FW', 'Wallis-et-Futuna', -13.3, -176.2],
  ['TO', 'France (Outre-Mer)', 14.64, -61.02],
  ['TX', 'France (Outre-Mer / Pacifique)', -22.27, 166.45],

  // France métropolitaine
  ['F', 'France', 46.6, 2.3],
  ['TM', 'France', 46.6, 2.3],
  ['HW', 'France', 46.6, 2.3],
  ['HX', 'France', 46.6, 2.3],
  ['HY', 'France', 46.6, 2.3],
  ['TK', 'Corse (France)', 42.04, 9.01],

  // Canada (with NL/Atlantic & provinces)
  ['VO1', 'Canada (Terre-Neuve)', 47.56, -52.71],
  ['VO2', 'Canada (Labrador)', 53.3, -60.3],
  ['VO', 'Canada (T.-N.-L.)', 48.5, -55.5],
  ['VE1', 'Canada (Nouvelle-Écosse)', 44.65, -63.57],
  ['VE9', 'Canada (Nouveau-Brunswick)', 45.96, -66.64],
  ['VY2', 'Canada (Île-du-Prince-Édouard)', 46.24, -63.13],
  ['VE2', 'Canada (Québec)', 46.81, -71.21],
  ['VA2', 'Canada (Québec)', 45.5, -73.57],
  ['VE3', 'Canada (Ontario)', 43.65, -79.38],
  ['VA3', 'Canada (Ontario)', 43.65, -79.38],
  ['VE4', 'Canada (Manitoba)', 49.9, -97.14],
  ['VE5', 'Canada (Saskatchewan)', 50.45, -104.62],
  ['VE6', 'Canada (Alberta)', 51.05, -114.07],
  ['VE7', 'Canada (Colombie-Brit.)', 49.28, -123.12],
  ['VA7', 'Canada (Colombie-Brit.)', 49.28, -123.12],
  ['VE8', 'Canada (T.-N.-O.)', 62.45, -114.37],
  ['VY1', 'Canada (Yukon)', 60.72, -135.05],
  ['VY0', 'Canada (Nunavut)', 63.75, -68.52],
  ['CY0', 'Île de Sable (Canada)', 43.93, -59.91],
  ['CY9', 'Île Saint-Paul (Canada)', 47.2, -60.15],
  ['VE', 'Canada', 45.42, -75.7],
  ['VA', 'Canada', 45.42, -75.7],
  ['VB', 'Canada', 45.42, -75.7],
  ['VC', 'Canada', 45.42, -75.7],
  ['VD', 'Canada', 45.42, -75.7],
  ['VF', 'Canada', 45.42, -75.7],
  ['VG', 'Canada', 45.42, -75.7],
  ['VX', 'Canada', 45.42, -75.7],
  ['VY', 'Canada', 45.42, -75.7],
  ['XK', 'Canada', 45.42, -75.7],
  ['CF', 'Canada', 45.42, -75.7],
  ['CG', 'Canada', 45.42, -75.7],
  ['CH', 'Canada', 45.42, -75.7],
  ['CI', 'Canada', 45.42, -75.7],
  ['CJ', 'Canada', 45.42, -75.7],
  ['CK', 'Canada', 45.42, -75.7],

  // United States & Territories
  ['KH6', 'Hawaï (États-Unis)', 21.3, -157.86],
  ['AH6', 'Hawaï (États-Unis)', 21.3, -157.86],
  ['NH6', 'Hawaï (États-Unis)', 21.3, -157.86],
  ['WH6', 'Hawaï (États-Unis)', 21.3, -157.86],
  ['KL', 'Alaska (États-Unis)', 61.22, -149.9],
  ['AL', 'Alaska (États-Unis)', 61.22, -149.9],
  ['NL', 'Alaska (États-Unis)', 61.22, -149.9],
  ['WL', 'Alaska (États-Unis)', 61.22, -149.9],
  ['KP4', 'Porto Rico', 18.47, -66.11],
  ['NP4', 'Porto Rico', 18.47, -66.11],
  ['WP4', 'Porto Rico', 18.47, -66.11],
  ['KP2', 'Îles Vierges US', 18.34, -64.93],
  ['NP2', 'Îles Vierges US', 18.34, -64.93],
  ['WP2', 'Îles Vierges US', 18.34, -64.93],
  ['KH2', 'Guam', 13.44, 144.79],
  ['AH2', 'Guam', 13.44, 144.79],
  ['W', 'États-Unis', 39.8, -86.2],
  ['K', 'États-Unis', 39.8, -86.2],
  ['N', 'États-Unis', 39.8, -86.2],
  ['AA', 'États-Unis', 39.8, -86.2],
  ['AB', 'États-Unis', 39.8, -86.2],
  ['AC', 'États-Unis', 39.8, -86.2],
  ['AD', 'États-Unis', 39.8, -86.2],
  ['AE', 'États-Unis', 39.8, -86.2],
  ['AF', 'États-Unis', 39.8, -86.2],
  ['AG', 'États-Unis', 39.8, -86.2],
  ['AI', 'États-Unis', 39.8, -86.2],
  ['AJ', 'États-Unis', 39.8, -86.2],
  ['AK', 'États-Unis', 39.8, -86.2],

  // UK & Dependencies
  ['GM', 'Écosse (Royaume-Uni)', 55.95, -3.19],
  ['GW', 'Pays de Galles', 51.48, -3.18],
  ['GI', 'Irlande du Nord', 54.6, -5.93],
  ['GD', 'Île de Man', 54.24, -4.55],
  ['GJ', 'Jersey', 49.21, -2.13],
  ['GU', 'Guernesey', 49.45, -2.54],
  ['G', 'Angleterre (R.-U.)', 52.2, -1.5],
  ['M', 'Angleterre (R.-U.)', 52.2, -1.5],
  ['2E', 'Angleterre (R.-U.)', 52.2, -1.5],
  ['2M', 'Écosse (Royaume-Uni)', 55.95, -3.19],
  ['2W', 'Pays de Galles', 51.48, -3.18],
  ['2I', 'Irlande du Nord', 54.6, -5.93],
  ['EI', 'Irlande', 53.35, -6.26],
  ['EJ', 'Irlande', 53.35, -6.26],

  // Western & Southern Europe
  ['EA8', 'Îles Canaries', 28.1, -15.4],
  ['EB8', 'Îles Canaries', 28.1, -15.4],
  ['EC8', 'Îles Canaries', 28.1, -15.4],
  ['ED8', 'Îles Canaries', 28.1, -15.4],
  ['EA6', 'Îles Baléares', 39.57, 2.65],
  ['EA9', 'Ceuta & Melilla', 35.89, -5.32],
  ['EA', 'Espagne', 40.42, -3.7],
  ['EB', 'Espagne', 40.42, -3.7],
  ['EC', 'Espagne', 40.42, -3.7],
  ['ED', 'Espagne', 40.42, -3.7],
  ['EE', 'Espagne', 40.42, -3.7],
  ['EF', 'Espagne', 40.42, -3.7],
  ['EG', 'Espagne', 40.42, -3.7],
  ['EH', 'Espagne', 40.42, -3.7],
  ['CT3', 'Madère (Portugal)', 32.65, -16.91],
  ['CU', 'Açores (Portugal)', 37.74, -25.67],
  ['CT', 'Portugal', 38.72, -9.14],
  ['CS', 'Portugal', 38.72, -9.14],
  ['CR', 'Portugal', 38.72, -9.14],
  ['C3', 'Andorre', 42.51, 1.52],
  ['3A', 'Monaco', 43.73, 7.42],
  ['DA', 'Allemagne', 51.16, 10.45],
  ['DB', 'Allemagne', 51.16, 10.45],
  ['DC', 'Allemagne', 51.16, 10.45],
  ['DD', 'Allemagne', 51.16, 10.45],
  ['DE', 'Allemagne', 51.16, 10.45],
  ['DF', 'Allemagne', 51.16, 10.45],
  ['DG', 'Allemagne', 51.16, 10.45],
  ['DH', 'Allemagne', 51.16, 10.45],
  ['DI', 'Allemagne', 51.16, 10.45],
  ['DJ', 'Allemagne', 51.16, 10.45],
  ['DK', 'Allemagne', 51.16, 10.45],
  ['DL', 'Allemagne', 51.16, 10.45],
  ['DM', 'Allemagne', 51.16, 10.45],
  ['DN', 'Allemagne', 51.16, 10.45],
  ['DO', 'Allemagne', 51.16, 10.45],
  ['DP0', 'Antarctique (Allemagne)', -70.65, -8.26],
  ['DP', 'Allemagne', 51.16, 10.45],
  ['DQ', 'Allemagne', 51.16, 10.45],
  ['DR', 'Allemagne', 51.16, 10.45],
  ['ON', 'Belgique', 50.85, 4.35],
  ['OO', 'Belgique', 50.85, 4.35],
  ['OP', 'Belgique', 50.85, 4.35],
  ['OQ', 'Belgique', 50.85, 4.35],
  ['OR', 'Belgique', 50.85, 4.35],
  ['OS', 'Belgique', 50.85, 4.35],
  ['OT', 'Belgique', 50.85, 4.35],
  ['LX', 'Luxembourg', 49.61, 6.13],
  ['PA', 'Pays-Bas', 52.37, 4.9],
  ['PB', 'Pays-Bas', 52.37, 4.9],
  ['PC', 'Pays-Bas', 52.37, 4.9],
  ['PD', 'Pays-Bas', 52.37, 4.9],
  ['PE', 'Pays-Bas', 52.37, 4.9],
  ['PF', 'Pays-Bas', 52.37, 4.9],
  ['PG', 'Pays-Bas', 52.37, 4.9],
  ['PH', 'Pays-Bas', 52.37, 4.9],
  ['PI', 'Pays-Bas', 52.37, 4.9],
  ['HB0', 'Liechtenstein', 47.14, 9.52],
  ['HB', 'Suisse', 46.95, 7.45],
  ['HE', 'Suisse', 46.95, 7.45],
  ['OE', 'Autriche', 48.21, 16.37],
  ['IS0', 'Sardaigne (Italie)', 40.12, 9.01],
  ['IT9', 'Sicile (Italie)', 37.6, 14.01],
  ['I', 'Italie', 41.9, 12.5],
  ['IK', 'Italie', 41.9, 12.5],
  ['IU', 'Italie', 41.9, 12.5],
  ['IW', 'Italie', 41.9, 12.5],
  ['IZ', 'Italie', 41.9, 12.5],
  ['HV', 'Vatican', 41.9, 12.45],
  ['T7', 'Saint-Marin', 43.94, 12.46],
  ['9H', 'Malte', 35.9, 14.51],

  // Nordic & Atlantic
  ['OX', 'Groenland', 64.18, -51.72],
  ['OY', 'Îles Féroé', 62.01, -6.77],
  ['OZ', 'Danemark', 55.68, 12.57],
  ['OU', 'Danemark', 55.68, 12.57],
  ['OV', 'Danemark', 55.68, 12.57],
  ['5P', 'Danemark', 55.68, 12.57],
  ['5Q', 'Danemark', 55.68, 12.57],
  ['TF', 'Islande', 64.15, -21.94],
  ['JW', 'Svalbard', 78.22, 15.63],
  ['JX', 'Jan Mayen', 70.98, -8.49],
  ['LA', 'Norvège', 59.91, 10.75],
  ['LB', 'Norvège', 59.91, 10.75],
  ['LC', 'Norvège', 59.91, 10.75],
  ['LD', 'Norvège', 59.91, 10.75],
  ['LN', 'Norvège', 59.91, 10.75],
  ['SM', 'Suède', 59.33, 18.07],
  ['SA', 'Suède', 59.33, 18.07],
  ['SB', 'Suède', 59.33, 18.07],
  ['SC', 'Suède', 59.33, 18.07],
  ['SD', 'Suède', 59.33, 18.07],
  ['SE', 'Suède', 59.33, 18.07],
  ['SF', 'Suède', 59.33, 18.07],
  ['SG', 'Suède', 59.33, 18.07],
  ['SH', 'Suède', 59.33, 18.07],
  ['SI', 'Suède', 59.33, 18.07],
  ['SJ', 'Suède', 59.33, 18.07],
  ['SK', 'Suède', 59.33, 18.07],
  ['SL', 'Suède', 59.33, 18.07],
  ['7S', 'Suède', 59.33, 18.07],
  ['8S', 'Suède', 59.33, 18.07],
  ['OH0', 'Îles Åland', 60.1, 19.93],
  ['OH', 'Finlande', 60.17, 24.94],
  ['OF', 'Finlande', 60.17, 24.94],
  ['OG', 'Finlande', 60.17, 24.94],
  ['OI', 'Finlande', 60.17, 24.94],

  // Central & Eastern Europe
  ['SP', 'Pologne', 52.23, 21.01],
  ['SN', 'Pologne', 52.23, 21.01],
  ['SO', 'Pologne', 52.23, 21.01],
  ['SQ', 'Pologne', 52.23, 21.01],
  ['SR', 'Pologne', 52.23, 21.01],
  ['3Z', 'Pologne', 52.23, 21.01],
  ['HF', 'Pologne', 52.23, 21.01],
  ['OK', 'Tchéquie', 50.08, 14.44],
  ['OL', 'Tchéquie', 50.08, 14.44],
  ['OM', 'Slovaquie', 48.15, 17.11],
  ['HA', 'Hongrie', 47.5, 19.04],
  ['HG', 'Hongrie', 47.5, 19.04],
  ['YO', 'Roumanie', 44.43, 26.1],
  ['YP', 'Roumanie', 44.43, 26.1],
  ['YQ', 'Roumanie', 44.43, 26.1],
  ['YR', 'Roumanie', 44.43, 26.1],
  ['LZ', 'Bulgarie', 42.7, 23.32],
  ['SV', 'Grèce', 37.98, 23.73],
  ['SW', 'Grèce', 37.98, 23.73],
  ['SX', 'Grèce', 37.98, 23.73],
  ['SY', 'Grèce', 37.98, 23.73],
  ['SZ', 'Grèce', 37.98, 23.73],
  ['J4', 'Grèce', 37.98, 23.73],
  ['9A', 'Croatie', 45.81, 15.98],
  ['S5', 'Slovénie', 46.05, 14.51],
  ['YU', 'Serbie', 44.82, 20.46],
  ['YT', 'Serbie', 44.82, 20.46],
  ['E7', 'Bosnie-Herzégovine', 43.86, 18.41],
  ['4O', 'Monténégro', 42.44, 19.26],
  ['Z3', 'Macédoine du Nord', 42.0, 21.43],
  ['ZA', 'Albanie', 41.33, 19.82],
  ['Z6', 'Kosovo', 42.66, 21.17],
  ['5B', 'Chypre', 35.19, 33.38],
  ['ES', 'Estonie', 59.44, 24.75],
  ['YL', 'Lettonie', 56.95, 24.11],
  ['LY', 'Lituanie', 54.69, 25.28],
  ['ER', 'Moldavie', 47.01, 28.86],
  ['EU', 'Biélorussie', 53.9, 27.57],
  ['EV', 'Biélorussie', 53.9, 27.57],
  ['EW', 'Biélorussie', 53.9, 27.57],
  ['UR', 'Ukraine', 50.45, 30.52],
  ['US', 'Ukraine', 50.45, 30.52],
  ['UT', 'Ukraine', 50.45, 30.52],
  ['UU', 'Ukraine', 50.45, 30.52],
  ['UV', 'Ukraine', 50.45, 30.52],
  ['UW', 'Ukraine', 50.45, 30.52],
  ['UX', 'Ukraine', 50.45, 30.52],
  ['UY', 'Ukraine', 50.45, 30.52],
  ['UZ', 'Ukraine', 50.45, 30.52],
  ['EM', 'Ukraine', 50.45, 30.52],
  ['EN', 'Ukraine', 50.45, 30.52],
  ['EO', 'Ukraine', 50.45, 30.52],
  ['UA2', 'Kaliningrad (Russie)', 54.71, 20.51],
  ['RA2', 'Kaliningrad (Russie)', 54.71, 20.51],
  ['UA9', 'Russie (Asie)', 55.0, 82.93],
  ['RA9', 'Russie (Asie)', 55.0, 82.93],
  ['UA0', 'Russie (Asie)', 56.0, 105.0],
  ['RA0', 'Russie (Asie)', 56.0, 105.0],
  ['R', 'Russie (Europe)', 55.75, 37.62],
  ['U', 'Russie (Europe)', 55.75, 37.62],
  ['RA', 'Russie (Europe)', 55.75, 37.62],
  ['UA', 'Russie (Europe)', 55.75, 37.62],
  ['UB', 'Russie (Europe)', 55.75, 37.62],
  ['UC', 'Russie (Europe)', 55.75, 37.62],
  ['UD', 'Russie (Europe)', 55.75, 37.62],
  ['UE', 'Russie (Europe)', 55.75, 37.62],
  ['UF', 'Russie (Europe)', 55.75, 37.62],
  ['UG', 'Russie (Europe)', 55.75, 37.62],
  ['TA', 'Turquie', 39.93, 32.86],
  ['TB', 'Turquie', 39.93, 32.86],
  ['TC', 'Turquie', 39.93, 32.86],
  ['YM', 'Turquie', 39.93, 32.86],

  // Middle East & Africa
  ['4X', 'Israël', 32.08, 34.78],
  ['4Z', 'Israël', 32.08, 34.78],
  ['HZ', 'Arabie saoudite', 24.71, 46.67],
  ['7Z', 'Arabie saoudite', 24.71, 46.67],
  ['A6', 'Émirats arabes unis', 24.45, 54.37],
  ['A7', 'Qatar', 25.29, 51.53],
  ['A4', 'Oman', 23.59, 58.38],
  ['9K', 'Koweït', 29.38, 47.99],
  ['JY', 'Jordanie', 31.95, 35.93],
  ['OD', 'Liban', 33.89, 35.5],
  ['CN', 'Maroc', 33.97, -6.85],
  ['5C', 'Maroc', 33.97, -6.85],
  ['7T', 'Algérie', 36.75, 3.04],
  ['7U', 'Algérie', 36.75, 3.04],
  ['7V', 'Algérie', 36.75, 3.04],
  ['7W', 'Algérie', 36.75, 3.04],
  ['7X', 'Algérie', 36.75, 3.04],
  ['7Y', 'Algérie', 36.75, 3.04],
  ['3V', 'Tunisie', 36.81, 10.18],
  ['SU', 'Égypte', 30.04, 31.24],
  ['D4', 'Cap-Vert', 14.93, -23.51],
  ['6W', 'Sénégal', 14.72, -17.47],
  ['TU', 'Côte d’Ivoire', 5.36, -4.01],
  ['ZS', 'Afrique du Sud', -26.2, 28.05],
  ['ZR', 'Afrique du Sud', -26.2, 28.05],
  ['ZT', 'Afrique du Sud', -26.2, 28.05],
  ['ZU', 'Afrique du Sud', -26.2, 28.05],
  ['5Z', 'Kenya', -1.29, 36.82],
  ['3B8', 'Île Maurice', -20.16, 57.5],
  ['S7', 'Seychelles', -4.62, 55.45],

  // Asia & Oceania
  ['JA', 'Japon', 35.68, 139.69],
  ['JB', 'Japon', 35.68, 139.69],
  ['JC', 'Japon', 35.68, 139.69],
  ['JD', 'Japon', 35.68, 139.69],
  ['JE', 'Japon', 35.68, 139.69],
  ['JF', 'Japon', 35.68, 139.69],
  ['JG', 'Japon', 35.68, 139.69],
  ['JH', 'Japon', 35.68, 139.69],
  ['JI', 'Japon', 35.68, 139.69],
  ['JJ', 'Japon', 35.68, 139.69],
  ['JK', 'Japon', 35.68, 139.69],
  ['JL', 'Japon', 35.68, 139.69],
  ['JM', 'Japon', 35.68, 139.69],
  ['JN', 'Japon', 35.68, 139.69],
  ['JO', 'Japon', 35.68, 139.69],
  ['JP', 'Japon', 35.68, 139.69],
  ['JQ', 'Japon', 35.68, 139.69],
  ['JR', 'Japon', 35.68, 139.69],
  ['JS', 'Japon', 35.68, 139.69],
  ['7J', 'Japon', 35.68, 139.69],
  ['7K', 'Japon', 35.68, 139.69],
  ['7L', 'Japon', 35.68, 139.69],
  ['7M', 'Japon', 35.68, 139.69],
  ['7N', 'Japon', 35.68, 139.69],
  ['8J', 'Japon', 35.68, 139.69],
  ['8N', 'Japon', 35.68, 139.69],
  ['HL', 'Corée du Sud', 37.57, 126.98],
  ['DS', 'Corée du Sud', 37.57, 126.98],
  ['DT', 'Corée du Sud', 37.57, 126.98],
  ['6K', 'Corée du Sud', 37.57, 126.98],
  ['BV', 'Taïwan', 25.03, 121.57],
  ['BM', 'Taïwan', 25.03, 121.57],
  ['BX', 'Taïwan', 25.03, 121.57],
  ['VR', 'Hong Kong', 22.32, 114.17],
  ['BA', 'Chine', 39.9, 116.4],
  ['BD', 'Chine', 39.9, 116.4],
  ['BG', 'Chine', 39.9, 116.4],
  ['BH', 'Chine', 39.9, 116.4],
  ['BI', 'Chine', 39.9, 116.4],
  ['BL', 'Chine', 39.9, 116.4],
  ['BR', 'Chine', 39.9, 116.4],
  ['BT', 'Chine', 39.9, 116.4],
  ['BY', 'Chine', 39.9, 116.4],
  ['BZ', 'Chine', 39.9, 116.4],
  ['B', 'Chine', 39.9, 116.4],
  ['VU', 'Inde', 28.61, 77.21],
  ['HS', 'Thaïlande', 13.76, 100.5],
  ['E2', 'Thaïlande', 13.76, 100.5],
  ['9V', 'Singapour', 1.35, 103.82],
  ['9M', 'Malaisie', 3.14, 101.69],
  ['YB', 'Indonésie', -6.21, 106.85],
  ['YC', 'Indonésie', -6.21, 106.85],
  ['YD', 'Indonésie', -6.21, 106.85],
  ['YE', 'Indonésie', -6.21, 106.85],
  ['YF', 'Indonésie', -6.21, 106.85],
  ['YG', 'Indonésie', -6.21, 106.85],
  ['YH', 'Indonésie', -6.21, 106.85],
  ['DU', 'Philippines', 14.6, 120.98],
  ['DV', 'Philippines', 14.6, 120.98],
  ['DW', 'Philippines', 14.6, 120.98],
  ['DX', 'Philippines', 14.6, 120.98],
  ['4F', 'Philippines', 14.6, 120.98],
  ['3W', 'Viêt Nam', 21.03, 105.85],
  ['XV', 'Viêt Nam', 21.03, 105.85],
  ['UN', 'Kazakhstan', 51.17, 71.47],
  ['UP', 'Kazakhstan', 51.17, 71.47],
  ['UQ', 'Kazakhstan', 51.17, 71.47],
  ['VK', 'Australie', -33.87, 151.21],
  ['AX', 'Australie', -33.87, 151.21],
  ['ZL', 'Nouvelle-Zélande', -41.29, 174.78],
  ['ZM', 'Nouvelle-Zélande', -41.29, 174.78],

  // Latin America & Caribbean
  ['VP9', 'Bermudes', 32.3, -64.78],
  ['C6', 'Bahamas', 25.04, -77.35],
  ['CM', 'Cuba', 23.11, -82.37],
  ['CO', 'Cuba', 23.11, -82.37],
  ['CL', 'Cuba', 23.11, -82.37],
  ['T4', 'Cuba', 23.11, -82.37],
  ['HI', 'Rép. dominicaine', 18.49, -69.93],
  ['HH', 'Haïti', 18.54, -72.34],
  ['6Y', 'Jamaïque', 18.0, -76.79],
  ['ZF', 'Îles Caïmans', 19.31, -81.25],
  ['8P', 'Barbade', 13.19, -59.54],
  ['9Y', 'Trinité-et-Tobago', 10.69, -61.22],
  ['PJ', 'Curaçao / Antilles NL', 12.17, -68.99],
  ['P4', 'Aruba', 12.52, -69.97],
  ['XE', 'Mexique', 19.43, -99.13],
  ['XA', 'Mexique', 19.43, -99.13],
  ['XB', 'Mexique', 19.43, -99.13],
  ['XC', 'Mexique', 19.43, -99.13],
  ['XD', 'Mexique', 19.43, -99.13],
  ['XF', 'Mexique', 19.43, -99.13],
  ['TI', 'Costa Rica', 9.93, -84.09],
  ['HP', 'Panama', 8.98, -79.52],
  ['HK', 'Colombie', 4.71, -74.07],
  ['HJ', 'Colombie', 4.71, -74.07],
  ['5J', 'Colombie', 4.71, -74.07],
  ['YV', 'Venezuela', 10.48, -66.9],
  ['YW', 'Venezuela', 10.48, -66.9],
  ['YX', 'Venezuela', 10.48, -66.9],
  ['YY', 'Venezuela', 10.48, -66.9],
  ['HC', 'Équateur', -0.18, -78.47],
  ['OA', 'Pérou', -12.05, -77.04],
  ['CP', 'Bolivie', -16.5, -68.15],
  ['ZP', 'Paraguay', -25.26, -57.58],
  ['CX', 'Uruguay', -34.9, -56.16],
  ['CE', 'Chili', -33.45, -70.67],
  ['CA', 'Chili', -33.45, -70.67],
  ['CB', 'Chili', -33.45, -70.67],
  ['CD', 'Chili', -33.45, -70.67],
  ['XQ', 'Chili', -33.45, -70.67],
  ['LU', 'Argentine', -34.6, -58.38],
  ['LV', 'Argentine', -34.6, -58.38],
  ['LW', 'Argentine', -34.6, -58.38],
  ['AY', 'Argentine', -34.6, -58.38],
  ['AZ', 'Argentine', -34.6, -58.38],
  ['PY', 'Brésil', -15.79, -47.88],
  ['PP', 'Brésil', -15.79, -47.88],
  ['PQ', 'Brésil', -15.79, -47.88],
  ['PR', 'Brésil', -15.79, -47.88],
  ['PS', 'Brésil', -15.79, -47.88],
  ['PT', 'Brésil', -15.79, -47.88],
  ['PU', 'Brésil', -15.79, -47.88],
  ['PV', 'Brésil', -15.79, -47.88],
  ['PW', 'Brésil', -15.79, -47.88],
  ['PX', 'Brésil', -15.79, -47.88],
  ['ZV', 'Brésil', -15.79, -47.88],
  ['ZZ', 'Brésil', -15.79, -47.88],
  ['KC4', 'Antarctique', -77.85, 166.67],
];

// Sort longest prefix first for unambiguous greedy DXCC matching
const SORTED_DXCC = [...DXCC_PREFIXES].sort((a, b) => b[0].length - a[0].length);

const PORTABLE_MODIFIERS = new Set(['P', 'M', 'MM', 'AM', 'QRP', 'LH', 'A', 'B', 'R', 'T', 'KT']);

export function maidenheadToLatLon(grid: string): { lat: number; lon: number } | null {
  const g = grid.trim().toUpperCase();
  if (!/^[A-R]{2}[0-9]{2}([A-X]{2})?$/.test(g)) return null;
  if (g === 'RR73') return null;

  const f0 = g.charCodeAt(0) - 65;
  const f1 = g.charCodeAt(1) - 65;
  const d0 = g.charCodeAt(2) - 48;
  const d1 = g.charCodeAt(3) - 48;

  let lon = f0 * 20 - 180 + d0 * 2;
  let lat = f1 * 10 - 90 + d1 * 1;

  if (g.length === 6) {
    const s0 = g.charCodeAt(4) - 65;
    const s1 = g.charCodeAt(5) - 65;
    lon += (s0 + 0.5) * (2 / 24);
    lat += (s1 + 0.5) * (1 / 24);
  } else {
    lon += 1.0;
    lat += 0.5;
  }

  return { lat, lon };
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export function lookupDxccEntity(rawCallsign: string): DxccEntity | null {
  const cleaned = rawCallsign.replace(/[<>]/g, '').trim().toUpperCase();
  if (!cleaned || cleaned === '...') return null;

  let target = cleaned;
  if (cleaned.includes('/')) {
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const p0 = parts[0];
      const p1 = parts[1];
      if (PORTABLE_MODIFIERS.has(p1) || /^[0-9]$/.test(p1)) {
        // e.g. F4ABC/P, W1AW/QRP, K1JT/2
        target = p0;
      } else if (p1.length < p0.length && p1.length <= 4) {
        // e.g. W1AW/KH6, F4ABC/EA8
        target = p1;
      } else if (p0.length < p1.length && p0.length <= 4) {
        // e.g. EA8/F4ABC, DL/F4ABC, FP/W1AW
        target = p0;
      } else if (/\d$/.test(p1) && !/\d$/.test(p0)) {
        // e.g. W1AW/KP4 (same length, suffix ends with prefix digit)
        target = p1;
      } else {
        target = p0;
      }
    }
  }

  for (const [prefix, name, lat, lon] of SORTED_DXCC) {
    if (target.startsWith(prefix)) {
      return { name, lat, lon };
    }
  }
  return null;
}

function isCallsignToken(tok: string): boolean {
  const c = tok.replace(/[<>]/g, '').toUpperCase();
  if (c === 'CQ' || c === 'DE' || c === 'QRZ' || c === 'TEST' || c === 'DX' || c === 'POTA' || c === 'SOTA') {
    return false;
  }
  if (c === 'RRR' || c === 'RR73' || c === '73' || /^[R]?[+-]\d{2}$/.test(c)) {
    return false;
  }
  return /[A-Z]/.test(c) && /\d/.test(c) && c.length >= 3;
}

function extractMaidenheadToken(tok: string): string | null {
  const c = tok.trim().toUpperCase();
  if (c === 'RR73') return null;
  if (/^[A-R]{2}[0-9]{2}$/.test(c)) return c;
  return null;
}

/**
 * Extracts transmitting station callsign, DXCC country name, and distance (km)
 * from decoded FT8, FT4, or WSPR frames relative to STATION_QTH (Saint-Pierre-et-Miquelon).
 */
export function resolveWeakSignalDxInfo(
  mode: 'FT8' | 'FT4' | 'WSPR',
  message: string,
  gridCache?: Map<string, string>
): CallsignDxInfo | null {
  const tokens = message.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;

  let txCall = '';
  let grid: string | undefined;

  if (mode === 'WSPR') {
    // Format: CALLSIGN GRID XXdBm (YW)
    txCall = tokens[0].replace(/[<>]/g, '').toUpperCase();
    const g = extractMaidenheadToken(tokens[1]);
    if (g) grid = g;
  } else {
    // FT8 / FT4 formats:
    //  - CQ FP8DX GN16  |  CQ DX EA8BM IL18  |  CQ TEST VE9AA FN75
    //  - VO1HP W1AW FN31  |  VE1XYZ FP8DX R-11  |  F6KOP VO1HP RR73
    const first = tokens[0].toUpperCase();
    if (first === 'CQ') {
      // Find first callsign token after CQ [modifier]
      for (let i = 1; i < tokens.length; i++) {
        if (!txCall && isCallsignToken(tokens[i])) {
          txCall = tokens[i].replace(/[<>]/g, '').toUpperCase();
        } else if (txCall) {
          const g = extractMaidenheadToken(tokens[i]);
          if (g) {
            grid = g;
            break;
          }
        }
      }
    } else if (tokens.length >= 2) {
      // Standard QSO: tokens[0] = To, tokens[1] = From (transmitting station)
      if (isCallsignToken(tokens[1])) {
        txCall = tokens[1].replace(/[<>]/g, '').toUpperCase();
      } else if (isCallsignToken(tokens[0])) {
        txCall = tokens[0].replace(/[<>]/g, '').toUpperCase();
      }
      if (tokens.length >= 3) {
        const g = extractMaidenheadToken(tokens[tokens.length - 1]);
        if (g) grid = g;
      }
    }
  }

  if (!txCall) return null;

  if (grid && gridCache) {
    gridCache.set(txCall, grid);
  } else if (!grid && gridCache) {
    grid = gridCache.get(txCall);
  }

  const entity = lookupDxccEntity(txCall);
  const gridCoords = grid ? maidenheadToLatLon(grid) : null;

  if (gridCoords) {
    return {
      callsign: txCall,
      country: entity?.name ?? 'Pays inconnu',
      grid,
      distanceKm: haversineKm(STATION_QTH.lat, STATION_QTH.lon, gridCoords.lat, gridCoords.lon),
      distanceExact: true,
    };
  }

  if (entity) {
    return {
      callsign: txCall,
      country: entity.name,
      distanceKm: haversineKm(STATION_QTH.lat, STATION_QTH.lon, entity.lat, entity.lon),
      distanceExact: false,
    };
  }

  return null;
}
