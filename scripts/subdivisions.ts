/**
 * Matches Natural Earth admin-1 regions to the ISO 3166-2 subdivision codes that GeoGuessr map
 * makers publish their location counts under.
 *
 * Most codes match directly. The rest differ for one of three reasons, handled here:
 *   - the country renamed or renumbered its subdivisions after Natural Earth's snapshot
 *     (Poland, Czechia, Guatemala, Estonia, Norway's 2020 and 2024 counties, ...);
 *   - subdivisions were split or merged (Kazakhstan 2022, Ghana 2018, Vietnam 2025, Kenya's
 *     counties inside the old provinces, Nepal's provinces across the old zones, ...);
 *   - the map counts a coarser level than Natural Earth draws (Spanish autonomous
 *     communities, Italian regions, Philippine regions, Sri Lankan provinces, the UK's nations).
 *
 * A region can map to several codes and a code to several regions; build-geodata joins them into
 * groups and shares each group's count between its regions by coverage.
 */

/** Natural Earth code -> current ISO codes it covers (in whole or in part). */
const ALIASES: Record<string, string[]> = {
  // Poland: letter codes in Natural Earth, numeric in the map data.
  'PL-DS': ['PL-02'], 'PL-KP': ['PL-04'], 'PL-LU': ['PL-06'], 'PL-LB': ['PL-08'], 'PL-LD': ['PL-10'], 'PL-MA': ['PL-12'],
  'PL-MZ': ['PL-14'], 'PL-OP': ['PL-16'], 'PL-PK': ['PL-18'], 'PL-PD': ['PL-20'], 'PL-PM': ['PL-22'], 'PL-SL': ['PL-24'],
  'PL-SK': ['PL-26'], 'PL-WN': ['PL-28'], 'PL-WP': ['PL-30'], 'PL-ZP': ['PL-32'],
  // Czechia: letters -> numbers.
  'CZ-PR': ['CZ-10'], 'CZ-ST': ['CZ-20'], 'CZ-JC': ['CZ-31'], 'CZ-PL': ['CZ-32'], 'CZ-KA': ['CZ-41'], 'CZ-US': ['CZ-42'],
  'CZ-LI': ['CZ-51'], 'CZ-KR': ['CZ-52'], 'CZ-PA': ['CZ-53'], 'CZ-VY': ['CZ-63'], 'CZ-JM': ['CZ-64'], 'CZ-OL': ['CZ-71'],
  'CZ-ZL': ['CZ-72'], 'CZ-MO': ['CZ-80'],
  // Guatemala: letters -> numbers.
  'GT-GU': ['GT-01'], 'GT-PR': ['GT-02'], 'GT-SA': ['GT-03'], 'GT-CM': ['GT-04'], 'GT-ES': ['GT-05'], 'GT-SR': ['GT-06'],
  'GT-SO': ['GT-07'], 'GT-TO': ['GT-08'], 'GT-QZ': ['GT-09'], 'GT-SU': ['GT-10'], 'GT-RE': ['GT-11'], 'GT-SM': ['GT-12'],
  'GT-HU': ['GT-13'], 'GT-QC': ['GT-14'], 'GT-BV': ['GT-15'], 'GT-AV': ['GT-16'], 'GT-PE': ['GT-17'], 'GT-IZ': ['GT-18'],
  'GT-ZA': ['GT-19'], 'GT-CQ': ['GT-20'], 'GT-JA': ['GT-21'], 'GT-JU': ['GT-22'],
  // Estonia: renumbered counties (2017 reform); Hiiumaa sometimes comes without a code.
  'EE-49': ['EE-50'], 'EE-51': ['EE-52'], 'EE-65': ['EE-64'], 'EE-67': ['EE-68'], 'EE-78': ['EE-79'], 'EE-82': ['EE-81'],
  'EE-86': ['EE-87'], 'EE-39': ['EE-39', 'Hiiumaa vald'],
  // Norway: pre-2020 counties -> the 2024 counties.
  'NO-01': ['NO-31'], 'NO-02': ['NO-32'], 'NO-04': ['NO-34'], 'NO-05': ['NO-34'], 'NO-06': ['NO-33'], 'NO-07': ['NO-39'],
  'NO-08': ['NO-40'], 'NO-09': ['NO-42'], 'NO-10': ['NO-42'], 'NO-12': ['NO-46'], 'NO-14': ['NO-46'], 'NO-16': ['NO-50'],
  'NO-17': ['NO-50'], 'NO-19': ['NO-55'], 'NO-20': ['NO-56'],
  // Kazakhstan: the 2022 regions (Abai, Zhetysu, Ulytau split off; Shymkent became a city).
  'KZ-VOS': ['KZ-63', 'KZ-10'], 'KZ-AKM': ['KZ-11'], 'KZ-AKT': ['KZ-15'], 'KZ-ALA': ['KZ-19', 'KZ-33', 'KZ-75'],
  'KZ-ATY': ['KZ-23'], 'KZ-ZAP': ['KZ-27'], 'KZ-ZHA': ['KZ-31'], 'KZ-KAR': ['KZ-35', 'KZ-62'], 'KZ-KUS': ['KZ-39'],
  'KZ-KZY': ['KZ-43'], 'KZ-MAN': ['KZ-47'], 'KZ-PAV': ['KZ-55'], 'KZ-SEV': ['KZ-59'], 'KZ-YUZ': ['KZ-61', 'KZ-79'],
  'KZ-AST': ['KZ-71'],
  // Kenya: Natural Earth draws the eight former provinces; the map counts the 47 counties.
  'KE-110': ['KE-30'],
  'KE-200': ['KE-13', 'KE-15', 'KE-29', 'KE-35', 'KE-36'],
  'KE-300': ['KE-14', 'KE-19', 'KE-21', 'KE-28', 'KE-39', 'KE-40'],
  'KE-400': ['KE-06', 'KE-09', 'KE-18', 'KE-22', 'KE-23', 'KE-25', 'KE-26', 'KE-41'],
  'KE-500': ['KE-07', 'KE-24', 'KE-46'],
  'KE-600': ['KE-08', 'KE-16', 'KE-17', 'KE-27', 'KE-34', 'KE-38'],
  'KE-700': ['KE-01', 'KE-02', 'KE-05', 'KE-10', 'KE-12', 'KE-20', 'KE-31', 'KE-32', 'KE-33', 'KE-37', 'KE-42', 'KE-43', 'KE-44', 'KE-47'],
  'KE-800': ['KE-03', 'KE-04', 'KE-11', 'KE-45'],
  // Nepal: the 14 old zones against the 7 provinces (zones straddle provinces, so these join into groups).
  'NP-ME': ['NP-P1'], 'NP-KO': ['NP-P1'], 'NP-SA': ['NP-P1', 'NP-P2'], 'NP-JA': ['NP-P2', 'NP-P3'], 'NP-NA': ['NP-P2', 'NP-P3'],
  'NP-BA': ['NP-P3'], 'NP-GA': ['NP-P4'], 'NP-DH': ['NP-P4'], 'NP-LU': ['NP-P5'], 'NP-RA': ['NP-P5', 'NP-P6'],
  'NP-BH': ['NP-P5', 'NP-P6'], 'NP-KA': ['NP-P6'], 'NP-SE': ['NP-P7'], 'NP-MA': ['NP-P7'],
  // Ghana: the 2018 regions split from Brong Ahafo, Northern, Volta and Western.
  'GH-BA': ['GH-AF', 'GH-BE', 'GH-BO'], 'GH-NP': ['GH-NP', 'GH-NE', 'GH-SV'], 'GH-TV': ['GH-TV', 'GH-OT'], 'GH-WP': ['GH-WP', 'GH-WN'],
  // Vietnam: the 2025 reform merged 63 provinces into 34; the absorbed provinces' counts are filed
  // under the province that absorbed them.
  'VN-03': ['VN-07'], 'VN-06': ['VN-02'], 'VN-53': ['VN-69'], 'VN-70': ['VN-68'], 'VN-14': ['VN-68'], 'VN-54': ['VN-56'],
  'VN-20': ['VN-66'], 'VN-61': ['VN-HP'], 'VN-63': ['VN-18'], 'VN-67': ['VN-18'], 'VN-24': ['VN-25'], 'VN-27': ['VN-DN'],
  'VN-28': ['VN-29'], 'VN-31': ['VN-30'], 'VN-36': ['VN-34'], 'VN-72': ['VN-35'], 'VN-40': ['VN-35'], 'VN-32': ['VN-33'],
  'VN-57': ['VN-SG'], 'VN-43': ['VN-SG'], 'VN-58': ['VN-39'], 'VN-41': ['VN-37'], 'VN-52': ['VN-CT'], 'VN-73': ['VN-CT'],
  'VN-50': ['VN-49'], 'VN-51': ['VN-49'], 'VN-46': ['VN-45'], 'VN-55': ['VN-59'], 'VN-47': ['VN-44'],
  // Other renames and splits.
  'ZA-GT': ['ZA-GP'], 'ZA-NL': ['ZA-KZN'],
  'OM-BA': ['OM-BS'], 'OM-SH': ['OM-SJ'],
  'BD-C': ['BD-C', 'BD-H'],
  'GR-A1': ['GR-I'],
  'NA-OK': ['NA-KE', 'NA-KW'],
  'KH-3': ['KH-3', 'KH-25'],
  'TW-TPQ': ['TW-NWT'],
  'PA-8': ['PA-8', 'PA-10'],
  // US territories, which Natural Earth files as their own countries.
  'AS-X0': ['US-AS'], 'GU-X0': ['US-GU'], 'MP-X0': ['US-MP'], 'VI-X0': ['US-VI'],
};

/** Spain's autonomous communities where Natural Earth's region code differs from ISO's. */
const SPAIN_COMMUNITY: Record<string, string> = { NA: 'NC', MU: 'MC', PM: 'IB', LO: 'RI' };
const UK_NATION: Record<string, string> = { England: 'GB-ENG', Scotland: 'GB-SCT', Wales: 'GB-WLS', 'Northern Ireland': 'GB-NIR' };

export interface RegionProps {
  iso_3166_2?: string | null;
  iso_a2?: string | null;
  region_cod?: string | null;
  geonunit?: string | null;
}

/**
 * The subdivision codes (from `available`) that a Natural Earth region falls in, or an empty list
 * when none can be matched.
 */
export function subdivisionCodesFor(p: RegionProps, available: Set<string>): string[] {
  const code = p.iso_3166_2 || '';
  const out = new Set<string>();
  if (available.has(code)) out.add(code);
  for (const alias of ALIASES[code] ?? []) if (available.has(alias)) out.add(alias);
  if (out.size > 0) return [...out];

  // A coarser level: the parent region Natural Earth records.
  const cc = code.slice(0, 2);
  let parent: string | null = null;
  if (cc === 'ES' && p.region_cod && /^ES\.[A-Z]{2}$/.test(p.region_cod)) {
    const two = p.region_cod.slice(3);
    parent = `ES-${SPAIN_COMMUNITY[two] ?? two}`;
  } else if ((cc === 'IT' || cc === 'PH' || cc === 'LK') && p.region_cod) {
    parent = p.region_cod;
  } else if (cc === 'GB' && p.geonunit) {
    parent = UK_NATION[p.geonunit] ?? null;
  }
  return parent && available.has(parent) ? [parent] : [];
}
