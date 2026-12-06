import { Decimal } from "decimal.js";
import { z } from "zod";
import { readConfigFile } from "../configFile.js";

// Investment groups: one group per security, set in config.json "groups". The mapping has no dates —
// the current mapping applies to all history, so changing it restates past group values too.
// Anything not mapped lands in UNASSIGNED, so group totals always add up to the consolidated total.

export const UNASSIGNED = "Unassigned";

const GroupDef = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  /** Target share of the consolidated portfolio, in percent (0–100). */
  targetPct: z.number().min(0).max(100).optional(),
  /** Ticker symbols or CUSIPs, matched case-insensitively. */
  securities: z.array(z.string().trim().min(1)).default([]),
  /** Claim every cash balance (cash sweep products have no ticker or CUSIP to list). */
  cash: z.boolean().optional(),
});

const GroupsSection = z.array(GroupDef);

export interface Group {
  name: string;
  description: string | null;
  /** Target share as a fraction string ("0.4"), or null. */
  target: string | null;
  securities: string[];
  cash: boolean;
}

export interface InstrumentKey {
  id: number;
  symbol: string | null;
  cusip: string | null;
  instrumentType?: string;
}

export interface GroupMapping {
  /** Groups in config order. Empty when nothing is configured or the config is invalid. */
  groups: Group[];
  /** Problems that stop the mapping from being applied (everything shows as Unassigned until fixed). */
  errors: string[];
  /** Non-fatal notes, e.g. identifiers that match no known security yet. */
  warnings: string[];
  /** Group name for an instrument; UNASSIGNED if not mapped. */
  groupOf: (instrumentId: number) => string;
  /** Every group name including UNASSIGNED, in display order. */
  names: string[];
}

function unmapped(errors: string[], warnings: string[] = []): GroupMapping {
  return { groups: [], errors, warnings, groupOf: () => UNASSIGNED, names: [UNASSIGNED] };
}

/** Validate the "groups" section and resolve it against known instruments. Pure. */
export function buildGroupMapping(section: unknown, instruments: InstrumentKey[]): GroupMapping {
  if (section === undefined) return unmapped([]);
  const parsed = GroupsSection.safeParse(section);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.length ? i.path.join(".") + ": " : ""}${i.message}`);
    return unmapped([`"groups" must be a list of { name, description?, targetPct?, securities: [...], cash? }. ${issues.join("; ")}`]);
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const seenNames = new Set<string>();
  const claimedBy = new Map<string, string>(); // upper-cased identifier -> group name
  for (const g of parsed.data) {
    const key = g.name.toLowerCase();
    if (key === UNASSIGNED.toLowerCase()) errors.push(`"${UNASSIGNED}" is reserved for unmapped securities; pick another group name.`);
    else if (seenNames.has(key)) errors.push(`Group "${g.name}" is defined more than once.`);
    seenNames.add(key);
    for (const s of g.securities) {
      const id = s.toUpperCase();
      const prev = claimedBy.get(id);
      if (prev && prev !== g.name) errors.push(`${s} is in both "${prev}" and "${g.name}"; a security belongs to one group.`);
      else if (prev) warnings.push(`${s} is listed twice in "${g.name}".`);
      claimedBy.set(id, g.name);
    }
  }

  // Resolve instruments: symbol or CUSIP. One instrument matched by two groups (symbol in one, CUSIP
  // in the other) is the same double-mapping error.
  const instrumentGroup = new Map<number, string>();
  const matched = new Set<string>();
  for (const inst of instruments) {
    const hits = [inst.symbol, inst.cusip]
      .filter((v): v is string => !!v)
      .map((v) => v.toUpperCase())
      .filter((v) => claimedBy.has(v));
    hits.forEach((h) => matched.add(h));
    const groups = [...new Set(hits.map((h) => claimedBy.get(h)!))];
    if (groups.length > 1) errors.push(`${inst.symbol ?? inst.cusip} is mapped to ${groups.map((g) => `"${g}"`).join(" and ")} (by symbol and CUSIP).`);
    else if (groups.length === 1) instrumentGroup.set(inst.id, groups[0]);
  }

  const cashGroups = parsed.data.filter((g) => g.cash);
  if (cashGroups.length > 1) errors.push(`Only one group can hold cash; "cash": true is set on ${cashGroups.map((g) => `"${g.name}"`).join(" and ")}.`);
  if (cashGroups.length === 1) for (const inst of instruments) if (inst.instrumentType === "cash" && !instrumentGroup.has(inst.id)) instrumentGroup.set(inst.id, cashGroups[0].name);

  const targetSum = parsed.data.reduce((acc, g) => (g.targetPct == null ? acc : acc.plus(String(g.targetPct))), new Decimal(0));
  if (targetSum.gt(100)) warnings.push(`Targets add up to ${targetSum.toString()}%, more than 100%.`);
  const unknown = [...claimedBy.keys()].filter((id) => !matched.has(id));
  if (unknown.length) warnings.push(`Not held or not imported yet: ${unknown.join(", ")}.`);

  if (errors.length) return unmapped(errors, warnings);

  const groups: Group[] = parsed.data.map((g) => ({
    name: g.name,
    description: g.description ?? null,
    target: g.targetPct == null ? null : new Decimal(String(g.targetPct)).div(100).toString(),
    securities: g.securities,
    cash: g.cash ?? false,
  }));
  return {
    groups,
    errors,
    warnings,
    groupOf: (id) => instrumentGroup.get(id) ?? UNASSIGNED,
    names: [...groups.map((g) => g.name), UNASSIGNED],
  };
}

/** Read config.json and build the mapping. A missing file or section just means "no groups". */
export async function loadGroupMapping(instruments: InstrumentKey[]): Promise<GroupMapping> {
  const file = await readConfigFile();
  if (!file.ok) return file.missing ? unmapped([]) : unmapped([file.reason]);
  return buildGroupMapping(file.json.groups, instruments);
}
