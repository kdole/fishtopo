/** California marine protected areas (CDFW ds582, ADR-045): what each designation means, its map colour,
 * and where the rules are. Meanings follow CDFW's definitions; each area's own take rules
 * are the regulation's words (ADR-055), and the app always links to CDFW. */

export interface MpaProps {
  name: string; // full name, e.g. "Montara State Marine Reserve"
  label: string; // short, e.g. "Montara SMR"
  type: string; // SMR, SMCA, "SMCA (No-Take)", SMP, SMRMA, "Special Closure", FMR, FMCA, GEA
  ccr: string; // e.g. "Section 632 (b) (65)"
  study_region?: string; // NCCSR, CCSR, SCSR, NCSR, SFBSR; not for federal closures (ADR-062)
  // Missing: federal areas, older builds.
  allowed?: string[]; // what may be taken despite the ban
  other?: string[]; // tribal exemptions, boating, access, closures
  rules_url?: string; // federal areas: where their rules are
  rules_checked?: string; // YYYY-MM-DD: when the regulation's text was last read
}

export interface MpaRules {
  allowed: string[];
  other: string[];
  /** Terms in `allowed` an angler needs explained. */
  notes: string[];
  checked: string;
}

/** §632(a)(2) and (3), and CDFW's MPA pages for abalone (read 2026-12-20). */
const NOTES: [RegExp, string][] = [
  [
    /pelagic finfish/i,
    "Pelagic finfish: anchovy, barracuda, billfishes (no commercial marlin), dorado, herring, jack and Pacific mackerel, " +
      "salmon, sardine, blue, salmon, shortfin mako and thresher sharks, swordfish, tunas, bonito, yellowtail. " +
      "Not rockfish, lingcod or halibut.",
  ],
  [/(?<!pelagic )finfish/i, "Finfish: any bony fish, shark, skate or ray."],
  [/abalone/i, "Abalone: the fishery is closed statewide until at least 2036."],
];

export function mpaRules(p: MpaProps): MpaRules | null {
  if (!p.allowed || !p.other || !p.rules_checked) return null;
  const text = p.allowed.join(" ");
  return {
    allowed: p.allowed,
    other: p.other,
    notes: NOTES.filter(([re]) => re.test(text)).map(([, note]) => note),
    checked: p.rules_checked,
  };
}

/** The line above the list of what's allowed. */
export function allowedIntro(type: string): string {
  return type === "SMP" ? "No commercial take. Allowed:" : "No take, except:";
}

interface TypeInfo {
  color: string;
  meaning: string;
}

const NO_TAKE = "#c62828";
const LIMITED = "#6a3d9a";
const CLOSURE = "#e010b0"; // fuchsia, as on some state maps: orange was too close to the reserves' red

export const MPA_TYPES: Record<string, TypeInfo> = {
  SMR: { color: NO_TAKE, meaning: "No take: no fishing or collecting of any kind" },
  "SMCA (No-Take)": { color: NO_TAKE, meaning: "No take, apart from permitted activities" },
  FMR: { color: NO_TAKE, meaning: "Federal reserve: no take" },
  SMCA: { color: LIMITED, meaning: "Limited take: some fishing allowed, rules differ for each area" },
  FMCA: { color: LIMITED, meaning: "Federal: limited take" },
  SMP: { color: LIMITED, meaning: "No commercial take; some recreational take allowed" },
  SMRMA: { color: LIMITED, meaning: "Limited recreational and commercial take" },
  GEA: { color: LIMITED, meaning: "Federal closure: no rockfish, lingcod or other groundfish" },
  "Special Closure": {
    color: CLOSURE,
    meaning: "Entry or boating restricted (seabird or marine mammal site)",
  },
};
const OTHER: TypeInfo = { color: LIMITED, meaning: "Protected area: check the rules" };

export function typeInfo(type: string): TypeInfo {
  return MPA_TYPES[type] ?? OTHER;
}

/** MapLibre `match` expression: colour by the feature's `type`. */
export function colorExpression(): unknown[] {
  return [
    "match",
    ["get", "type"],
    ...Object.entries(MPA_TYPES).flatMap(([t, i]) => [t, i.color]),
    OTHER.color,
  ];
}

const RULES_BASE = "https://wildlife.ca.gov/Conservation/Marine/MPAs";
const RULES_PAGE: Record<string, string> = {
  NCSR: `${RULES_BASE}/Network/North-Coast`,
  NCCSR: `${RULES_BASE}/Network/North-Central-California`,
  SFBSR: `${RULES_BASE}/San-Francisco-Bay`,
  CCSR: `${RULES_BASE}/Network/Central-California`,
  SCSR: `${RULES_BASE}/Network/South-Coast`,
};

/** CDFW page with the regulations for the area's study region (CDFW has no per-area pages). */
export function rulesUrl(studyRegion = ""): string {
  return RULES_PAGE[studyRegion] ?? RULES_BASE;
}

/** Keys of the map legend: one per colour. */
export const MPA_LEGEND: { color: string; text: string }[] = [
  { color: NO_TAKE, text: "No take" },
  { color: LIMITED, text: "Limited take" },
  { color: CLOSURE, text: "Closure" },
];
