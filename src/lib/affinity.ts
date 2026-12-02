import relationsData from "../data/relations.json";
import type { FamilyMember, Veteran } from "../types";
import { isG1SaddleId } from "./races";

type RelationsPayload = {
  points: Record<string, number>;
  members: Record<string, number[]>;
};

const relations = relationsData as RelationsPayload;

const pointByType = new Map<number, number>();
for (const [typeId, pts] of Object.entries(relations.points)) {
  pointByType.set(Number(typeId), pts);
}

const groupsByChara = new Map<number, Set<number>>();
for (const [charaId, groupIds] of Object.entries(relations.members)) {
  groupsByChara.set(Number(charaId), new Set(groupIds));
}

export const AFFINITY_DOUBLE_CIRCLE = 151;
export const AFFINITY_CIRCLE = 51;
export const G1_OVERLAP_POINTS = 3;

export type AffinityGrade = "◎" | "○" | "△";

export type AffinityTargetLike = {
  charaId: number;
  winSaddleIds?: number[];
  family?: Pick<FamilyMember, "slot" | "charaId" | "winSaddleIds">[];
};

export type AffinityBreakdown = {
  total: number;
  singleTotal: number;
  basePair: number;
  gp1Triple: number;
  gp2Triple: number;
  raceP1Gp1: number;
  raceP1Gp2: number;
  partnerTotal: number;
  racePartner: number;
  sharedSaddlesP1Gp1: number;
  sharedSaddlesP1Gp2: number;
  sharedSaddlesP1P2: number;
  grade: AffinityGrade;
  sameAsTarget: boolean;
  sameAsPartner: boolean;
};

/** Pairwise succession relation points between two characters (0 if same or missing). */
export function pairRelationPoints(charaA: number, charaB: number): number {
  if (!charaA || !charaB || charaA === charaB) return 0;
  const setA = groupsByChara.get(charaA);
  const setB = groupsByChara.get(charaB);
  if (!setA || !setB) return 0;
  let total = 0;
  for (const relType of setA) {
    if (setB.has(relType)) {
      total += pointByType.get(relType) ?? 0;
    }
  }
  return total;
}

/** Triple succession relation points shared across target, parent, and grandparent. */
export function tripleRelationPoints(charaA: number, charaB: number, charaC: number): number {
  if (!charaA || !charaB || !charaC) return 0;
  if (charaA === charaB || charaA === charaC || charaB === charaC) return 0;
  const setA = groupsByChara.get(charaA);
  const setB = groupsByChara.get(charaB);
  const setC = groupsByChara.get(charaC);
  if (!setA || !setB || !setC) return 0;
  let total = 0;
  for (const relType of setA) {
    if (setB.has(relType) && setC.has(relType)) {
      total += pointByType.get(relType) ?? 0;
    }
  }
  return total;
}

/** Count shared G1 race saddle IDs between two runners (+3 affinity each). */
export function sharedG1SaddleCount(
  idsA: readonly number[] | undefined,
  idsB: readonly number[] | undefined,
): number {
  if (!idsA?.length || !idsB?.length) return 0;
  const setA = new Set<number>();
  for (const id of idsA) {
    if (isG1SaddleId(id)) setA.add(id);
  }
  if (setA.size === 0) return 0;
  const seen = new Set<number>();
  let count = 0;
  for (const id of idsB) {
    if (setA.has(id) && !seen.has(id)) {
      seen.add(id);
      count++;
    }
  }
  return count;
}

export function affinityGrade(score: number): AffinityGrade {
  if (score >= AFFINITY_DOUBLE_CIRCLE) return "◎";
  if (score >= AFFINITY_CIRCLE) return "○";
  return "△";
}

function findSlotMember(
  family: Pick<FamilyMember, "slot" | "charaId" | "winSaddleIds">[] | undefined,
  slot: "parent1" | "parent2",
) {
  return family?.find((m) => m.slot === slot);
}

/**
 * Compute inheritance affinity for `parent` (and optional `partner` / 2nd parent)
 * when training `targetCharaId`.
 */
export function computeAffinity(
  targetCharaId: number,
  parent: Pick<Veteran, "charaId" | "winSaddleIds" | "family">,
  partner?: AffinityTargetLike | null,
): AffinityBreakdown {
  const gp1 = findSlotMember(parent.family, "parent1");
  const gp2 = findSlotMember(parent.family, "parent2");

  const sameAsTarget = Boolean(targetCharaId && parent.charaId === targetCharaId);
  const sameAsPartner = Boolean(partner?.charaId && parent.charaId === partner.charaId);

  const basePair = targetCharaId ? pairRelationPoints(targetCharaId, parent.charaId) : 0;
  const gp1Triple =
    targetCharaId && gp1 ? tripleRelationPoints(targetCharaId, parent.charaId, gp1.charaId) : 0;
  const gp2Triple =
    targetCharaId && gp2 ? tripleRelationPoints(targetCharaId, parent.charaId, gp2.charaId) : 0;

  const sharedSaddlesP1Gp1 = sharedG1SaddleCount(parent.winSaddleIds, gp1?.winSaddleIds);
  const sharedSaddlesP1Gp2 = sharedG1SaddleCount(parent.winSaddleIds, gp2?.winSaddleIds);
  const raceP1Gp1 = sharedSaddlesP1Gp1 * G1_OVERLAP_POINTS;
  const raceP1Gp2 = sharedSaddlesP1Gp2 * G1_OVERLAP_POINTS;

  const singleTotal = basePair + gp1Triple + gp2Triple + raceP1Gp1 + raceP1Gp2;

  let partnerTotal = 0;
  let racePartner = 0;
  let sharedSaddlesP1P2 = 0;

  if (partner && partner.charaId) {
    const p2Gp1 = findSlotMember(partner.family, "parent1");
    const p2Gp2 = findSlotMember(partner.family, "parent2");

    const p2Base = targetCharaId ? pairRelationPoints(targetCharaId, partner.charaId) : 0;
    const p1P2Pair = pairRelationPoints(parent.charaId, partner.charaId);
    const p2Gp1Triple =
      targetCharaId && p2Gp1 ? tripleRelationPoints(targetCharaId, partner.charaId, p2Gp1.charaId) : 0;
    const p2Gp2Triple =
      targetCharaId && p2Gp2 ? tripleRelationPoints(targetCharaId, partner.charaId, p2Gp2.charaId) : 0;

    const rP2Gp1 = sharedG1SaddleCount(partner.winSaddleIds, p2Gp1?.winSaddleIds) * G1_OVERLAP_POINTS;
    const rP2Gp2 = sharedG1SaddleCount(partner.winSaddleIds, p2Gp2?.winSaddleIds) * G1_OVERLAP_POINTS;
    sharedSaddlesP1P2 = sharedG1SaddleCount(parent.winSaddleIds, partner.winSaddleIds);
    const rP1P2 = sharedSaddlesP1P2 * G1_OVERLAP_POINTS;

    racePartner = rP2Gp1 + rP2Gp2 + rP1P2;
    partnerTotal = p2Base + p1P2Pair + p2Gp1Triple + p2Gp2Triple + racePartner;
  }

  const total = singleTotal + partnerTotal;
  return {
    total,
    singleTotal,
    basePair,
    gp1Triple,
    gp2Triple,
    raceP1Gp1,
    raceP1Gp2,
    partnerTotal,
    racePartner,
    sharedSaddlesP1Gp1,
    sharedSaddlesP1Gp2,
    sharedSaddlesP1P2,
    grade: affinityGrade(total),
    sameAsTarget,
    sameAsPartner,
  };
}
