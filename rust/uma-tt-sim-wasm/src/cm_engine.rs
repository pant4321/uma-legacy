use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use uma_race_sim::api::{event_kind, HorseInput, RaceInput, SkillInput};
use uma_race_sim::data::GameData;
use uma_race_sim::sim::defs::race_type;
use uma_race_sim::sim::simulate;

use crate::sim_engine::Veteran;

/// Normalized CM preset JSON served by `/cm/presets/current` or `/cm/presets/:cmId`.
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmPreset {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub meta: CmPresetMeta,
    pub teams: Vec<CmPresetTeam>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmPresetMeta {
    pub cm_id: i32,
    #[serde(default)]
    pub snapshot_id: String,
    #[serde(default)]
    pub name: String,
    pub course_id: i32,
    #[serde(default = "default_one")]
    pub ground: i32,
    #[serde(default = "default_one")]
    pub weather: i32,
    #[serde(default = "default_one")]
    pub season: i32,
    #[serde(default = "default_two")]
    pub time: i32,
    #[serde(default)]
    pub debuffer_threshold: i32,
}

fn default_one() -> i32 {
    1
}
fn default_two() -> i32 {
    2
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmPresetTeam {
    pub id: String,
    #[serde(default = "default_band")]
    pub band: String,
    #[serde(default = "default_archetype")]
    pub archetype: String,
    #[serde(default)]
    pub win_rate: f64,
    pub members: Vec<CmPresetMember>,
}

fn default_band() -> String {
    "custom".to_string()
}
fn default_archetype() -> String {
    "mixed".to_string()
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmPresetMember {
    pub card_id: i32,
    pub chara_id: i32,
    #[serde(default)]
    pub score: i32,
    #[serde(default)]
    pub role: String,
    pub style: i32,
    #[serde(default)]
    pub is_runaway: bool,
    pub stats: [i32; 5],
    pub apt: [i32; 3],
    pub skills: Vec<[i32; 2]>,
}

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CmTier {
    Finals,
    GradedA,
    GradedB,
    Open,
}

impl CmTier {
    pub fn from_str(s: &str) -> Self {
        match s.to_lowercase().as_str() {
            "finals" | "graded_a_finals" => CmTier::Finals,
            "graded_a" | "gradeda" | "a" => CmTier::GradedA,
            "graded_b" | "gradedb" | "b" => CmTier::GradedB,
            "open" => CmTier::Open,
            _ => CmTier::GradedA,
        }
    }

    pub fn band_key(self) -> &'static str {
        match self {
            CmTier::Finals => "finals",
            CmTier::GradedA => "graded_a",
            CmTier::GradedB | CmTier::Open => "graded_b",
        }
    }
}

/// One 3-Uma user composition to evaluate.
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmComp {
    #[serde(default)]
    pub id: String,
    pub vet_ids: [i32; 3],
    pub styles: [i32; 3],
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmEvalOptions {
    #[serde(default = "default_tier_str")]
    pub tier: String,
    #[serde(default = "default_lobby_filter")]
    pub lobby_filter: String,
    #[serde(default)]
    pub parfait: bool,
    #[serde(default = "default_seeds")]
    pub seeds: usize,
    #[serde(default = "default_seed_base")]
    pub seed_base: u64,
    /// Optional Phase 4 custom opponent teams (overrides preset.teams when non-empty).
    #[serde(default)]
    pub custom_opponents: Option<Vec<CmPresetTeam>>,
}

fn default_tier_str() -> String {
    "graded_a".to_string()
}
fn default_lobby_filter() -> String {
    "all".to_string()
}
fn default_seeds() -> usize {
    200
}
fn default_seed_base() -> u64 {
    230_000
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ArchetypeBreakdown {
    pub races: usize,
    pub team_wins: usize,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmCompEval {
    pub id: String,
    pub vet_ids: [i32; 3],
    pub styles: [i32; 3],
    pub races: usize,
    pub team_wins: usize,
    pub member_wins: [usize; 3],
    pub member_top3: [usize; 3],
    pub member_hp_survived: [usize; 3],
    pub member_full_spurt: [usize; 3],
    pub member_unique_procs: [usize; 3],
    pub wins_by_archetype: HashMap<String, ArchetypeBreakdown>,
    pub filtered_pool_size: usize,
    pub low_sample_warning: bool,
}

/// Optional locked slot passed into `cm_screen_candidates`.
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmLockedSlot {
    pub vet_id: i32,
    #[serde(default)]
    pub style: Option<i32>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmScreenOptions {
    /// Zero-based shard index and count, applied after global candidate pruning.
    #[serde(default)]
    pub pair_shard: Option<[usize; 2]>,
    #[serde(default = "default_tier_str")]
    pub tier: String,
    #[serde(default = "default_lobby_filter")]
    pub lobby_filter: String,
    #[serde(default)]
    pub parfait: bool,
    #[serde(default = "default_screen_seeds")]
    pub screen_seeds: usize,
    #[serde(default = "default_seed_base")]
    pub seed_base: u64,
    #[serde(default = "default_max_aces")]
    pub max_aces: usize,
    #[serde(default = "default_max_supports")]
    pub max_supports: usize,
    #[serde(default)]
    pub custom_opponents: Option<Vec<CmPresetTeam>>,
}

fn default_screen_seeds() -> usize {
    36
}
fn default_max_aces() -> usize {
    14
}
fn default_max_supports() -> usize {
    8
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScreenedCandidate {
    pub vet_id: i32,
    pub chara_id: i32,
    pub style: i32,
    /// "ace" | "debuffer" | "runaway" | "front_helper"
    pub role: String,
    pub solo_win_rate: f64,
    pub solo_top3_rate: f64,
    pub solo_hp_rate: f64,
    pub score: f64,
    pub gold_debuffs: usize,
    pub white_debuffs: usize,
    pub has_runaway: bool,
    pub locked: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CmScreenResult {
    pub aces: Vec<ScreenedCandidate>,
    pub supports: Vec<ScreenedCandidate>,
    pub screened_pairs: usize,
    pub total_veterans: usize,
    pub filtered_pool_size: usize,
    pub low_sample_warning: bool,
}

/// Fast, deterministic SplitMix64 PRNG for CRN race setup.
#[derive(Clone, Copy)]
struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15))
    }
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn next_usize(&mut self, bound: usize) -> usize {
        if bound <= 1 {
            0
        } else {
            (self.next_u64() as usize) % bound
        }
    }
}

/// Realistic Round 1/2 mood distribution: Great 25%, Good 35%, Normal 25%, Bad 10%, Awful 5%.
fn sample_mood(rng: &mut SplitMix64) -> i32 {
    let r = rng.next_usize(100);
    if r < 25 {
        5
    } else if r < 60 {
        4
    } else if r < 85 {
        3
    } else if r < 95 {
        2
    } else {
        1
    }
}

fn distance_bucket(dist_m: i32) -> usize {
    if dist_m <= 1400 {
        0
    } else if dist_m <= 1800 {
        1
    } else if dist_m <= 2400 {
        2
    } else {
        3
    }
}

fn vet_surface_apt(v: &Veteran, ground: i32) -> i32 {
    if ground == 2 {
        v.aptitudes.dirt
    } else {
        v.aptitudes.turf
    }
}

fn vet_dist_apt(v: &Veteran, dist_m: i32) -> i32 {
    match distance_bucket(dist_m) {
        0 => v.aptitudes.short,
        1 => v.aptitudes.mile,
        2 => v.aptitudes.middle,
        _ => v.aptitudes.long,
    }
}

fn vet_style_apt(v: &Veteran, style: i32) -> i32 {
    match style {
        1 => v.aptitudes.nige,
        2 => v.aptitudes.senko,
        3 => v.aptitudes.sashi,
        _ => v.aptitudes.oikomi,
    }
}

fn open_stam_floor(dist_m: i32) -> i32 {
    if dist_m <= 1400 {
        400
    } else if dist_m <= 1800 {
        550
    } else if dist_m <= 2400 {
        650
    } else {
        850
    }
}

/// Inspect a veteran's skills against GameData to count gold/unique debuffs,
/// white debuffs, and whether the veteran holds a Runaway (Oonige, ability_type == 6) skill.
fn course_distance_type(dist_m: i32) -> i32 {
    if dist_m <= 1400 {
        1
    } else if dist_m <= 1800 {
        2
    } else if dist_m <= 2400 {
        3
    } else {
        4
    }
}

fn cond_matches_key_value(cond: &str, key: &str, expected: i32) -> bool {
    let eq_prefix = format!("{key}==");
    if cond.contains(&eq_prefix) && !cond.contains(&format!("{key}=={expected}")) {
        return false;
    }
    let ne_wanted = format!("{key}!={expected}");
    if cond.contains(&ne_wanted) {
        return false;
    }
    true
}

fn cond_or_group_matches_course(expr: &str, course_ground: i32, course_dist_type: i32) -> bool {
    expr.split('@').any(|clause| {
        cond_matches_key_value(clause, "distance_type", course_dist_type)
            && cond_matches_key_value(clause, "ground_type", course_ground)
    })
}

fn skill_detail_matches_course(precondition: &str, condition: &str, course_ground: i32, course_dist_type: i32) -> bool {
    cond_or_group_matches_course(precondition, course_ground, course_dist_type)
        && cond_or_group_matches_course(condition, course_ground, course_dist_type)
}

fn analyze_support_skills(
    v: &Veteran,
    data: &GameData,
    course_ground: i32,
    course_dist_type: i32,
) -> (usize, usize, bool) {
    let mut gold_debuffs = 0usize;
    let mut white_debuffs = 0usize;
    let mut has_runaway = false;

    for sk in &v.skills {
        let Some(sd) = data.skills.get(&sk.id) else {
            continue;
        };
        let mut is_debuff = false;
        for d in &sd.details {
            let matches_course = skill_detail_matches_course(
                &d.precondition,
                &d.condition,
                course_ground,
                course_dist_type,
            );
            for ab in &d.abilities {
                if ab.ability_type == 6 && matches_course {
                    has_runaway = true;
                }
                if ab.ability_type != 0
                    && ab.target_type != 1
                    && ab.float_ability_value < 0
                    && matches_course
                {
                    is_debuff = true;
                }
            }
        }
        if is_debuff {
            if sd.rarity >= 2 || sd.id < 200_000 {
                gold_debuffs += 1;
            } else {
                white_debuffs += 1;
            }
        }
    }
    (gold_debuffs, white_debuffs, has_runaway)
}

fn vet_to_cm_horse(v: &Veteran, style: i32, team_id: i32, mood: i32) -> (HorseInput, i32) {
    let horse = HorseInput {
        chara_id: v.chara_id,
        card_id: v.card_id,
        speed: v.speed,
        stamina: v.stamina,
        pow: v.power,
        guts: v.guts,
        wiz: v.wit,
        running_style: style.clamp(1, 4),
        motivation: mood.clamp(1, 5),
        proper_distance: [
            v.aptitudes.short,
            v.aptitudes.mile,
            v.aptitudes.middle,
            v.aptitudes.long,
        ],
        proper_running_style: [
            v.aptitudes.nige,
            v.aptitudes.senko,
            v.aptitudes.sashi,
            v.aptitudes.oikomi,
        ],
        proper_ground: [v.aptitudes.turf, v.aptitudes.dirt],
        skills: v
            .skills
            .iter()
            .map(|s| SkillInput {
                skill_id: s.id,
                level: s.level,
            })
            .collect(),
        team_id,
        viewer_id: team_id as i64,
        rarity: v.rarity,
        talent_level: v.talent_level,
        ..Default::default()
    };
    (horse, v.rank_score)
}

fn preset_member_to_horse(
    m: &CmPresetMember,
    tier: CmTier,
    course_ground: i32,
    course_dist: i32,
    team_id: i32,
    mood: i32,
) -> (HorseInput, i32) {
    let mut spd = m.stats[0];
    let mut stam = m.stats[1];
    let mut pow = m.stats[2];
    let mut guts = m.stats[3];
    let mut wit = m.stats[4];
    let mut surf_apt = m.apt[0].clamp(1, 8);
    let mut dist_apt = m.apt[1].clamp(1, 8);
    let mut style_apt = m.apt[2].clamp(1, 8);
    let mut skills: Vec<SkillInput> = m
        .skills
        .iter()
        .map(|s| SkillInput {
            skill_id: s[0],
            level: s[1],
        })
        .collect();
    let mut score = m.score;

    // Open League: scale graded_b opponents down cleanly while preserving debuff skills
    // and a distance stamina floor so Open opponents don't stamina-die.
    if tier == CmTier::Open && m.role == "debuffer" {
        spd = ((spd as f64) * 0.78).round().max(300.0) as i32;
        stam = ((stam as f64) * 0.78).round().max(300.0) as i32;
        pow = ((pow as f64) * 0.78).round().max(300.0) as i32;
        guts = ((guts as f64) * 0.78).round().max(300.0) as i32;
        wit = ((wit as f64) * 0.78).round().max(300.0) as i32;
        surf_apt = surf_apt.min(7);
        dist_apt = dist_apt.min(7);
        style_apt = style_apt.min(7);
        score = ((score as f64) * 0.65).round() as i32;
    } else if tier == CmTier::Open {
        let floor = open_stam_floor(course_dist).min(stam);
        spd = ((spd as f64) * 0.72).round().max(300.0) as i32;
        stam = (((stam as f64) * 0.78).round() as i32).max(floor).max(300);
        pow = ((pow as f64) * 0.72).round().max(300.0) as i32;
        guts = ((guts as f64) * 0.72).round().max(300.0) as i32;
        wit = ((wit as f64) * 0.72).round().max(300.0) as i32;
        surf_apt = surf_apt.min(7);
        dist_apt = dist_apt.min(7);
        style_apt = style_apt.min(7);
        if skills.len() > 9 {
            skills.truncate(9);
        }
        score = ((score as f64) * 0.65).round() as i32;
    }

    let mut proper_ground = [1, 1];
    if course_ground == 2 {
        proper_ground[1] = surf_apt;
    } else {
        proper_ground[0] = surf_apt;
    }

    let mut proper_distance = [7, 7, 7, 7];
    proper_distance[distance_bucket(course_dist)] = dist_apt;

    let style = m.style.clamp(1, 4);
    let mut proper_running_style = [1, 1, 1, 1];
    proper_running_style[(style - 1) as usize] = style_apt;

    let horse = HorseInput {
        chara_id: m.chara_id,
        card_id: m.card_id,
        speed: spd,
        stamina: stam,
        pow,
        guts,
        wiz: wit,
        running_style: style,
        motivation: mood.clamp(1, 5),
        proper_distance,
        proper_running_style,
        proper_ground,
        skills,
        team_id,
        viewer_id: team_id as i64,
        rarity: 5,
        talent_level: 5,
        ..Default::default()
    };
    (horse, score)
}

/// Assign popularity rank (1..=9) descending by rating score.
fn assign_popularity(horses: &mut [HorseInput], scores: &[i32]) {
    let mut order: Vec<usize> = (0..horses.len()).collect();
    order.sort_by(|&a, &b| scores[b].cmp(&scores[a]).then_with(|| a.cmp(&b)));
    for (rank_idx, &h_idx) in order.iter().enumerate() {
        horses[h_idx].popularity = (rank_idx + 1) as i32;
    }
}

fn dominant_lobby_archetype(a: &str, b: &str) -> &'static str {
    for tag in [
        "runaway",
        "double_debuffer",
        "front_heavy",
        "pace_heavy",
        "backliner",
    ] {
        if a == tag || b == tag {
            return tag;
        }
    }
    "mixed"
}

fn select_opponent_pool<'a>(
    preset: &'a CmPreset,
    tier: CmTier,
    lobby_filter: &str,
    custom_opponents: Option<&'a [CmPresetTeam]>,
) -> Vec<&'a CmPresetTeam> {
    if let Some(custom) = custom_opponents {
        let valid: Vec<&CmPresetTeam> = custom.iter().filter(|t| t.members.len() == 3).collect();
        if !valid.is_empty() {
            return valid;
        }
    }

    let band = tier.band_key();
    let filter_norm = lobby_filter.trim().to_lowercase();
    let use_filter = !filter_norm.is_empty() && filter_norm != "all" && filter_norm != "meta";

    let mut pool: Vec<&CmPresetTeam> = preset
        .teams
        .iter()
        .filter(|t| t.members.len() == 3)
        .filter(|t| t.band == band)
        .filter(|t| !use_filter || t.archetype == filter_norm)
        .collect();

    if pool.len() < 4 && use_filter {
        pool = preset
            .teams
            .iter()
            .filter(|t| t.members.len() == 3 && t.archetype == filter_norm)
            .collect();
    }
    if pool.is_empty() {
        pool = preset
            .teams
            .iter()
            .filter(|t| t.members.len() == 3 && t.band == band)
            .collect();
    }
    if pool.is_empty() {
        pool = preset.teams.iter().filter(|t| t.members.len() == 3).collect();
    }
    pool
}

/// Precomputed CRN schedule for one race index `r` so EVERY candidate comp
/// faces the exact same opponent teams, moods, gate permutation, and race seed.
struct CrnRaceSlot {
    opp1_idx: usize,
    opp2_idx: usize,
    moods: [i32; 9],
    gate_perm: [usize; 9],
    race_seed: i32,
}

fn build_crn_schedule(
    pool_len: usize,
    tier: CmTier,
    parfait: bool,
    seeds: usize,
    seed_base: u64,
) -> Vec<CrnRaceSlot> {
    let mut out = Vec::with_capacity(seeds);
    for r in 0..seeds {
        let mut rng = SplitMix64::new(seed_base.wrapping_add(r as u64));
        let opp1_idx = rng.next_usize(pool_len);
        let mut opp2_idx = rng.next_usize(pool_len);
        if pool_len >= 2 && opp2_idx == opp1_idx {
            opp2_idx = (opp1_idx + 1 + rng.next_usize(pool_len - 1)) % pool_len;
        }

        let mut moods = [5i32; 9];
        if tier != CmTier::Finals {
            for m in &mut moods {
                *m = sample_mood(&mut rng);
            }
            if parfait {
                moods[0] = 5;
                moods[1] = 5;
                moods[2] = 5;
            }
        }

        let mut gate_perm = [0, 1, 2, 3, 4, 5, 6, 7, 8];
        for i in (1..9).rev() {
            let j = rng.next_usize(i + 1);
            gate_perm.swap(i, j);
        }

        let race_seed = (rng.next_u64() & 0x7FFF_FFFF) as i32;
        out.push(CrnRaceSlot {
            opp1_idx,
            opp2_idx,
            moods,
            gate_perm,
            race_seed,
        });
    }
    out
}

/// Pareto dominance check for two veterans of the same `(chara_id, style)`:
/// returns true if `a` strictly dominates `b` on speed, stamina, power, wit, and rank_score.
/// Heuristic score for pre-screening Ace candidates before solo simulation.
/// Rewards Distance S (+1,500 bonus) and course aptitudes so lean CM builds aren't
/// crowded out by higher-rank Team Trials rating sticks.
fn cm_prescreen_score(v: &Veteran, ground: i32, dist_m: i32, style: i32) -> i32 {
    let dist_apt = vet_dist_apt(v, dist_m);
    let surf_apt = vet_surface_apt(v, ground);
    let style_apt = vet_style_apt(v, style);
    let dist_s_bonus = if dist_apt >= 8 { 1500 } else { 0 };
    let surf_s_bonus = if surf_apt >= 8 { 500 } else { 0 };
    v.rank_score
        + dist_apt * 1200
        + dist_s_bonus
        + surf_apt * 500
        + surf_s_bonus
        + style_apt * 250
}

/// Stage 1: Screen a full veteran roster into Ace Pool + Support Pool for CM Team Optimization.
pub fn screen_candidates(
    veterans: &[Veteran],
    preset: &CmPreset,
    opts: &CmScreenOptions,
    locked: &[CmLockedSlot],
    data: &GameData,
) -> Result<CmScreenResult, String> {
    let tier = CmTier::from_str(&opts.tier);
    let pool = select_opponent_pool(
        preset,
        tier,
        &opts.lobby_filter,
        opts.custom_opponents.as_deref(),
    );
    if pool.is_empty() {
        return Err("CM preset has no valid 3-Uma opponent teams".to_string());
    }

    let course_set_id = preset.meta.course_id;
    let cs = data
        .master
        .race_course_set
        .get(&course_set_id)
        .ok_or_else(|| format!("course_id {course_set_id} not found in packed GameData"))?;
    let course_ground = cs.ground;
    let course_dist = cs.distance;

    let locked_map: HashMap<i32, Option<i32>> =
        locked.iter().map(|l| (l.vet_id, l.style)).collect();

    let course_dist_type = course_distance_type(course_dist);

    // Analyze course-relevant support skills once per veteran.
    let mut support_info: HashMap<i32, (usize, usize, bool)> = HashMap::new();
    for v in veterans {
        support_info.insert(
            v.id,
            analyze_support_skills(v, data, course_ground, course_dist_type),
        );
    }

    // 1. Gather Support Pool candidates (never pruned by solo win rate):
    //    - Runaway skill (ability_type == 6)
    //    - >= 1 gold/unique debuff OR >= 2 white debuffs
    let mut supports: Vec<ScreenedCandidate> = Vec::new();
    let mut support_vet_ids: HashSet<i32> = HashSet::new();

    for v in veterans {
        let is_locked = locked_map.contains_key(&v.id);
        let (gold_d, white_d, has_runaway) = support_info[&v.id];
        let is_debuff = gold_d >= 1 || white_d >= 2;
        if !has_runaway && !is_debuff {
            continue;
        }
        // Debuffers can run even with lower distance aptitude, but filter totally unbuilt horses unless locked.
        if !is_locked && !is_debuff && (vet_surface_apt(v, course_ground) < 4 || vet_dist_apt(v, course_dist) < 4) {
            continue;
        }

        let chosen_style = if let Some(Some(ls)) = locked_map.get(&v.id) {
            (*ls).clamp(1, 4)
        } else if has_runaway {
            1
        } else {
            // Best style aptitude (prefer Late/End for Dominator/debuffers on tie).
            (1..=4)
                .max_by_key(|&st| (vet_style_apt(v, st), st))
                .unwrap_or(3)
        };

        let role = if has_runaway { "runaway" } else { "debuffer" };
        let support_score = (gold_d as f64) * 3.0
            + (white_d as f64)
            + if has_runaway { 2.5 } else { 0.0 }
            + (v.wit as f64) / 2000.0;

        support_vet_ids.insert(v.id);
        supports.push(ScreenedCandidate {
            vet_id: v.id,
            chara_id: v.chara_id,
            style: chosen_style,
            role: role.to_string(),
            solo_win_rate: 0.0,
            solo_top3_rate: 0.0,
            solo_hp_rate: 1.0,
            score: support_score,
            gold_debuffs: gold_d,
            white_debuffs: white_d,
            has_runaway,
            locked: is_locked,
        });
    }

    // Sort supports: locked first, then highest support score; keep top max_supports (keeping distinct chara_id preference).
    supports.sort_by(|a, b| {
        b.locked
            .cmp(&a.locked)
            .then_with(|| b.score.total_cmp(&a.score))
    });
    let mut kept_supports: Vec<ScreenedCandidate> = Vec::new();
    let mut sup_chara_count: HashMap<i32, usize> = HashMap::new();
    for s in supports {
        let cnt = sup_chara_count.entry(s.chara_id).or_insert(0);
        if s.locked || (*cnt < 2 && kept_supports.len() < opts.max_supports) {
            *cnt += 1;
            kept_supports.push(s);
        }
    }

    // 2. Build Ace candidate (vet, style) pairs with surface/dist >= D (4).
    // Group by (card_id, style) so alt costumes (e.g. OG Oguri vs xOguri) never crowd each other out,
    // and avoid raw-stat Pareto pruning so skill-tuned CM builds aren't dropped by TT stat sticks.
    let mut by_card_style: HashMap<(i32, i32), Vec<&Veteran>> = HashMap::new();
    for v in veterans {
        let is_locked = locked_map.contains_key(&v.id);
        if !is_locked
            && (vet_surface_apt(v, course_ground) < 4 || vet_dist_apt(v, course_dist) < 4)
        {
            continue;
        }
        let styles: Vec<i32> = if let Some(Some(ls)) = locked_map.get(&v.id) {
            vec![(*ls).clamp(1, 4)]
        } else {
            let best_apt = (1..=4).map(|st| vet_style_apt(v, st)).max().unwrap_or(1);
            (1..=4)
                .filter(|&st| {
                    let a = vet_style_apt(v, st);
                    a >= 5 && a >= best_apt - 1
                })
                .collect()
        };
        for st in styles {
            by_card_style.entry((v.card_id, st)).or_default().push(v);
        }
    }

    let mut pairs: Vec<(&Veteran, i32)> = Vec::new();
    for ((_, st), group) in &by_card_style {
        // Keep all locked builds + top 2 builds per (card_id, style) by CM pre-screen score,
        // plus the highest-distance-aptitude build if it isn't already in the top 2.
        let mut sorted_group = group.clone();
        sorted_group.sort_by(|a, b| {
            let la = locked_map.contains_key(&a.id);
            let lb = locked_map.contains_key(&b.id);
            let sa = cm_prescreen_score(a, course_ground, course_dist, *st);
            let sb = cm_prescreen_score(b, course_ground, course_dist, *st);
            lb.cmp(&la).then_with(|| sb.cmp(&sa))
        });

        let mut picked_ids: HashSet<i32> = HashSet::new();
        let mut non_locked_kept = 0usize;
        for &v in &sorted_group {
            let is_locked = locked_map.contains_key(&v.id);
            if is_locked || non_locked_kept < 2 {
                if !is_locked {
                    non_locked_kept += 1;
                }
                picked_ids.insert(v.id);
                pairs.push((v, *st));
            }
        }
        // Preserve the best Distance-aptitude build for this (card_id, style) if missed.
        if let Some(&best_dist_vet) = sorted_group
            .iter()
            .max_by_key(|v| (vet_dist_apt(v, course_dist), v.rank_score))
        {
            if !picked_ids.contains(&best_dist_vet.id) {
                pairs.push((best_dist_vet, *st));
            }
        }
    }

    // Cap total solo-screened pairs (keep all locked + top 72 by CM pre-screen heuristic).
    pairs.sort_by(|(a, sa), (b, sb)| {
        let la = locked_map.contains_key(&a.id);
        let lb = locked_map.contains_key(&b.id);
        let ha = cm_prescreen_score(a, course_ground, course_dist, *sa);
        let hb = cm_prescreen_score(b, course_ground, course_dist, *sb);
        lb.cmp(&la).then_with(|| hb.cmp(&ha))
            .then_with(|| a.id.cmp(&b.id)).then_with(|| sa.cmp(sb))
    });
    let locked_count = pairs
        .iter()
        .filter(|(v, _)| locked_map.contains_key(&v.id))
        .count();
    let max_pairs = 72usize.max(locked_count + 16);
    if pairs.len() > max_pairs {
        let mut chars = HashSet::new();
        let (mut primary, extra): (Vec<_>, Vec<_>) = pairs.into_iter()
            .partition(|(v, _)| locked_map.contains_key(&v.id) || chars.insert(v.chara_id));
        primary.extend(extra);
        primary.truncate(max_pairs);
        pairs = primary;
    }

    if let Some([index, count]) = opts.pair_shard {
        if index >= count { return Err("Invalid CM screening shard".into()); }
        pairs = pairs.into_iter().skip(index).step_by(count).collect();
    }

    // 3. Fast CRN solo screening (`screen_seeds` races per candidate against 2 sampled opponent teams + 2 median teammates).
    let seeds = opts.screen_seeds.max(4);
    let schedule = build_crn_schedule(pool.len(), tier, opts.parfait, seeds, opts.seed_base);
    let median_team = pool[pool.len() / 2];

    let mut screened_aces: Vec<ScreenedCandidate> = Vec::with_capacity(pairs.len());
    for (v, st) in &pairs {
        let mut wins = 0usize;
        let mut top3 = 0usize;
        let mut hp_ok = 0usize;

        for slot in &schedule {
            let opp1 = pool[slot.opp1_idx];
            let opp2 = pool[slot.opp2_idx];

            let mut raw_horses: Vec<HorseInput> = Vec::with_capacity(9);
            let mut raw_scores: Vec<i32> = Vec::with_capacity(9);

            // Slot 0: candidate being screened; Slots 1..3: generic teammates from median team.
            let (ch, csc) = vet_to_cm_horse(v, *st, 1, slot.moods[0]);
            raw_horses.push(ch);
            raw_scores.push(csc);
            for k in 0..2 {
                let tm = &median_team.members[k];
                let (h, sc) = preset_member_to_horse(
                    tm,
                    tier,
                    course_ground,
                    course_dist,
                    1,
                    slot.moods[1 + k],
                );
                raw_horses.push(h);
                raw_scores.push(sc);
            }
            for (k, m) in opp1.members.iter().enumerate() {
                let (h, sc) = preset_member_to_horse(
                    m,
                    tier,
                    course_ground,
                    course_dist,
                    2,
                    slot.moods[3 + k],
                );
                raw_horses.push(h);
                raw_scores.push(sc);
            }
            for (k, m) in opp2.members.iter().enumerate() {
                let (h, sc) = preset_member_to_horse(
                    m,
                    tier,
                    course_ground,
                    course_dist,
                    3,
                    slot.moods[6 + k],
                );
                raw_horses.push(h);
                raw_scores.push(sc);
            }

            let mut horses: Vec<HorseInput> = Vec::with_capacity(9);
            let mut scores: Vec<i32> = Vec::with_capacity(9);
            let mut cand_gate = 0usize;
            for (gate, &orig_idx) in slot.gate_perm.iter().enumerate() {
                if orig_idx == 0 {
                    cand_gate = gate;
                }
                horses.push(raw_horses[orig_idx].clone());
                scores.push(raw_scores[orig_idx]);
            }
            assign_popularity(&mut horses, &scores);

            let input = RaceInput {
                random_seed: slot.race_seed,
                course_set_id,
                ground_condition: preset.meta.ground,
                weather: preset.meta.weather,
                season: preset.meta.season,
                time: preset.meta.time,
                race_type: race_type::CHALLENGE_MATCH,
                horses,
                race_instance_id: 0,
            };
            let out = simulate(&input, data);
            let res = &out.results[cand_gate];
            if res.finish_order == 0 {
                wins += 1;
            }
            if res.finish_order < 3 {
                top3 += 1;
            }
            if let Some(f) = out.frames.last() {
                if f.horses[cand_gate].hp > 0.0 {
                    hp_ok += 1;
                }
            }
        }

        let wr = wins as f64 / seeds as f64;
        let t3 = top3 as f64 / seeds as f64;
        let hp = hp_ok as f64 / seeds as f64;
        let (gold_d, white_d, has_runaway) = support_info[&v.id];
        screened_aces.push(ScreenedCandidate {
            vet_id: v.id,
            chara_id: v.chara_id,
            style: *st,
            role: "ace".to_string(),
            solo_win_rate: wr,
            solo_top3_rate: t3,
            solo_hp_rate: hp,
            score: wr + 0.25 * t3,
            gold_debuffs: gold_d,
            white_debuffs: white_d,
            has_runaway,
            locked: locked_map.contains_key(&v.id),
        });
    }

    // Keep best style per vet_id (except if locked), then sort by locked desc, score desc.
    screened_aces.sort_by(|a, b| {
        b.locked
            .cmp(&a.locked)
            .then_with(|| b.score.total_cmp(&a.score))
            .then_with(|| b.solo_hp_rate.total_cmp(&a.solo_hp_rate))
            .then_with(|| a.vet_id.cmp(&b.vet_id))
            .then_with(|| a.style.cmp(&b.style))
    });
    let mut best_aces: Vec<ScreenedCandidate> = Vec::new();
    let mut seen_vet: HashSet<i32> = HashSet::new();
    for cand in &screened_aces {
        if !seen_vet.insert(cand.vet_id) {
            continue;
        }
        if cand.locked || best_aces.len() < opts.max_aces {
            best_aces.push(cand.clone());
        }
    }

    // Ensure top-2 distinct-character non-Runaway Front helpers are available in supports
    // (for Front Spot Struggle / Position Keep synergy even when a Front underperforms solo).
    let mut front_helpers: Vec<(&Veteran, i32)> = Vec::new();
    for v in veterans {
        let (_, _, has_runaway) = support_info[&v.id];
        if has_runaway || support_vet_ids.contains(&v.id) {
            continue;
        }
        if vet_surface_apt(v, course_ground) < 4
            || vet_dist_apt(v, course_dist) < 4
            || v.aptitudes.nige < 5
        {
            continue;
        }
        let val = v.speed + v.wit + vet_dist_apt(v, course_dist) * 250 + v.aptitudes.nige * 150;
        front_helpers.push((v, val));
    }
    front_helpers.sort_by(|a, b| b.1.cmp(&a.1));
    let mut fh_charas: HashSet<i32> = HashSet::new();
    for (fh, val) in front_helpers {
        if fh_charas.len() >= 2 {
            break;
        }
        if !fh_charas.insert(fh.chara_id) {
            continue;
        }
        let (gold_d, white_d, _) = support_info[&fh.id];
        kept_supports.push(ScreenedCandidate {
            vet_id: fh.id,
            chara_id: fh.chara_id,
            style: 1,
            role: "front_helper".to_string(),
            solo_win_rate: 0.0,
            solo_top3_rate: 0.0,
            solo_hp_rate: 1.0,
            score: (val as f64) / 4000.0,
            gold_debuffs: gold_d,
            white_debuffs: white_d,
            has_runaway: false,
            locked: locked_map.contains_key(&fh.id),
        });
    }

    let filtered_pool_size = pool.len();
    let low_sample_warning = opts.custom_opponents.as_ref().map_or(true, |c| c.is_empty())
        && filtered_pool_size < 15;
    Ok(CmScreenResult {
        aces: best_aces,
        supports: kept_supports,
        screened_pairs: pairs.len(),
        total_veterans: veterans.len(),
        filtered_pool_size,
        low_sample_warning,
    })
}

/// Evaluate a batch of 3-Uma CM compositions using Common Random Numbers (CRN)
/// on 9-horse `race_type: 13` (CHALLENGE_MATCH) races.
pub fn eval_comp_batch(
    veterans: &[Veteran],
    comps: &[CmComp],
    preset: &CmPreset,
    opts: &CmEvalOptions,
    data: &GameData,
) -> Result<Vec<CmCompEval>, String> {
    let tier = CmTier::from_str(&opts.tier);
    let pool = select_opponent_pool(
        preset,
        tier,
        &opts.lobby_filter,
        opts.custom_opponents.as_deref(),
    );
    if pool.is_empty() {
        return Err("CM preset has no valid 3-Uma opponent teams".to_string());
    }

    let course_set_id = preset.meta.course_id;
    let cs = data
        .master
        .race_course_set
        .get(&course_set_id)
        .ok_or_else(|| format!("course_id {course_set_id} not found in packed GameData"))?;
    let course_dist = cs.distance as f32;
    let course_ground = cs.ground;
    let late_race_start = course_dist * 2.0 / 3.0;

    let vet_by_id: HashMap<i32, &Veteran> = veterans.iter().map(|v| (v.id, v)).collect();
    let schedule = build_crn_schedule(pool.len(), tier, opts.parfait, opts.seeds, opts.seed_base);
    let filtered_pool_size = pool.len();
    let low_sample_warning = opts.custom_opponents.as_ref().map_or(true, |c| c.is_empty())
        && filtered_pool_size < 15;

    let mut results = Vec::with_capacity(comps.len());

    for (ci, comp) in comps.iter().enumerate() {
        let mut user_vets = Vec::with_capacity(3);
        for &vid in &comp.vet_ids {
            let v = vet_by_id
                .get(&vid)
                .ok_or_else(|| format!("Veteran id {vid} not found"))?;
            user_vets.push(*v);
        }

        let mut team_wins = 0usize;
        let mut member_wins = [0usize; 3];
        let mut member_top3 = [0usize; 3];
        let mut member_hp_survived = [0usize; 3];
        let mut member_full_spurt = [0usize; 3];
        let mut member_unique_procs = [0usize; 3];
        let mut wins_by_archetype: HashMap<String, ArchetypeBreakdown> = HashMap::new();

        for slot in &schedule {
            let opp1 = pool[slot.opp1_idx];
            let opp2 = pool[slot.opp2_idx];

            // Build 9 unshuffled horses: slots 0..3 user, 3..6 opp1, 6..9 opp2.
            let mut raw_horses: Vec<HorseInput> = Vec::with_capacity(9);
            let mut raw_scores: Vec<i32> = Vec::with_capacity(9);

            for u in 0..3 {
                let (h, sc) = vet_to_cm_horse(user_vets[u], comp.styles[u], 1, slot.moods[u]);
                raw_horses.push(h);
                raw_scores.push(sc);
            }
            for (k, m) in opp1.members.iter().enumerate() {
                let (h, sc) = preset_member_to_horse(
                    m,
                    tier,
                    course_ground,
                    cs.distance,
                    2,
                    slot.moods[3 + k],
                );
                raw_horses.push(h);
                raw_scores.push(sc);
            }
            for (k, m) in opp2.members.iter().enumerate() {
                let (h, sc) = preset_member_to_horse(
                    m,
                    tier,
                    course_ground,
                    cs.distance,
                    3,
                    slot.moods[6 + k],
                );
                raw_horses.push(h);
                raw_scores.push(sc);
            }

            // Apply deterministic gate permutation.
            let mut horses: Vec<HorseInput> = Vec::with_capacity(9);
            let mut scores: Vec<i32> = Vec::with_capacity(9);
            let mut user_gates = [0usize; 3];
            for (gate, &orig_idx) in slot.gate_perm.iter().enumerate() {
                if orig_idx < 3 {
                    user_gates[orig_idx] = gate;
                }
                horses.push(raw_horses[orig_idx].clone());
                scores.push(raw_scores[orig_idx]);
            }
            assign_popularity(&mut horses, &scores);

            let input = RaceInput {
                random_seed: slot.race_seed,
                course_set_id,
                ground_condition: preset.meta.ground,
                weather: preset.meta.weather,
                season: preset.meta.season,
                time: preset.meta.time,
                race_type: race_type::CHALLENGE_MATCH,
                horses,
                race_instance_id: 0,
            };

            let out = simulate(&input, data);

            // Detect unique skill activations (sid < 200_000) per gate.
            let mut unique_fired = [false; 9];
            for ev in &out.events {
                if ev.kind == event_kind::SKILL && ev.params.len() >= 2 {
                    let g = ev.params[0] as usize;
                    let sid = ev.params[1];
                    if g < 9 && sid < 200_000 {
                        unique_fired[g] = true;
                    }
                }
            }

            let last_frame = out.frames.last();
            let mut user_won = false;
            for u in 0..3 {
                let g = user_gates[u];
                let res = &out.results[g];
                // finish_order is 0-based in uma-race-simulator: 0 = 1st, 1 = 2nd, 2 = 3rd.
                if res.finish_order == 0 {
                    user_won = true;
                    member_wins[u] += 1;
                }
                if res.finish_order < 3 {
                    member_top3[u] += 1;
                }
                if let Some(f) = last_frame {
                    if f.horses[g].hp > 0.0 {
                        member_hp_survived[u] += 1;
                    }
                }
                if res.last_spurt_start_distance > 0.0
                    && res.last_spurt_start_distance <= late_race_start + 5.0
                {
                    member_full_spurt[u] += 1;
                }
                if unique_fired[g] {
                    member_unique_procs[u] += 1;
                }
            }

            if user_won {
                team_wins += 1;
            }
            let arch = dominant_lobby_archetype(&opp1.archetype, &opp2.archetype);
            let entry = wins_by_archetype.entry(arch.to_string()).or_default();
            entry.races += 1;
            if user_won {
                entry.team_wins += 1;
            }
        }

        results.push(CmCompEval {
            id: if comp.id.is_empty() {
                format!("comp_{ci}")
            } else {
                comp.id.clone()
            },
            vet_ids: comp.vet_ids,
            styles: comp.styles,
            races: opts.seeds,
            team_wins,
            member_wins,
            member_top3,
            member_hp_survived,
            member_full_spurt,
            member_unique_procs,
            wins_by_archetype,
            filtered_pool_size,
            low_sample_warning,
        });
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packed::PackedGameData;

    // Use the shipped simulator data so missing local snapshots cannot silently skip tests.
    fn load_test_data() -> (GameData, CmPreset, Vec<Veteran>) {
        let gz = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../public/wasm/tt_sim_data.bin.gz")).unwrap();
        let data = PackedGameData::from_gz_bytes(&gz).unwrap();
        let vets = (1..=6).map(|id| serde_json::from_value(serde_json::json!({
            "id": id, "charaId": 1000 + id, "cardId": 100001 + 100 * id,
            "name": "Test", "title": "", "rankScore": 22000, "skills": [],
            "speed": 1400, "stamina": 1200, "power": 1200, "guts": 900, "wit": 1100,
            "aptitudes": {"short": 7, "mile": 7, "middle": 7, "long": 7, "turf": 7,
                          "dirt": 7, "nige": 7, "senko": 7, "sashi": 7, "oikomi": 7}
        })).unwrap()).collect();
        let members: Vec<_> = (1..=3).map(|style| serde_json::json!({
            "cardId": 101001 + style * 100, "charaId": 1010 + style, "style": style,
            "stats": [1200, 1000, 1100, 800, 1000], "apt": [7, 7, 7], "skills": []
        })).collect();
        let teams: Vec<_> = (0..16).map(|i| serde_json::json!({
            "id": i.to_string(), "band": "graded_a", "members": members
        })).collect();
        let preset = serde_json::from_value(serde_json::json!({
            "meta": {"cmId": 23, "courseId": 10504}, "teams": teams
        })).unwrap();
        (data, preset, vets)
    }

    #[test]
    fn course_condition_filter_blocks_wrong_distance_debuffs() {
        // Medium Turf (ground=1, dist_type=3)
        assert!(skill_detail_matches_course("", "distance_type==3&phase==2", 1, 3));
        assert!(skill_detail_matches_course("", "distance_type==2@distance_type==3", 1, 3));
        assert!(!skill_detail_matches_course("", "distance_type==1&phase==2", 1, 3));
        assert!(!skill_detail_matches_course("ground_type==2", "phase==2", 1, 3));
        assert!(!skill_detail_matches_course("", "distance_type==3&ground_type==2@distance_type==1&ground_type==1", 1, 3));
        assert!(!skill_detail_matches_course("", "distance_type!=3&phase==2", 1, 3));
        assert!(skill_detail_matches_course("", "phase>=2", 1, 3));
    }

    #[test]
    fn open_debuffer_scaling_preserves_skills() {
        let m = CmPresetMember {
            card_id: 101101,
            chara_id: 1011,
            score: 18000,
            role: "debuffer".to_string(),
            style: 3,
            is_runaway: false,
            stats: [1000, 800, 900, 600, 1400],
            apt: [8, 8, 8],
            skills: (0..12).map(|i| [200001 + i, 1]).collect(),
        };
        let (h, sc) = preset_member_to_horse(&m, CmTier::Open, 1, 2000, 2, 5);
        assert_eq!(h.skills.len(), 12);
        assert_eq!(h.wiz, 1092);
        assert_eq!(h.proper_ground[0], 7);
        assert_eq!(sc, 11700);
    }

    #[test]
    fn cm23_crn_determinism_and_custom_opponents() {
        let (data, preset, vets) = load_test_data();

        let mut chosen: Vec<&Veteran> = Vec::new();
        for v in &vets {
            if v.aptitudes.middle >= 7
                && v.aptitudes.turf >= 7
                && !chosen.iter().any(|c| c.chara_id == v.chara_id)
            {
                chosen.push(v);
                if chosen.len() == 3 {
                    break;
                }
            }
        }
        assert_eq!(chosen.len(), 3);

        let comp = CmComp {
            id: "test_a".to_string(),
            vet_ids: [chosen[0].id, chosen[1].id, chosen[2].id],
            styles: [1, 2, 4],
        };
        let opts = CmEvalOptions {
            tier: "graded_a".to_string(),
            lobby_filter: "all".to_string(),
            parfait: true,
            seeds: 20,
            seed_base: 230_000,
            custom_opponents: None,
        };

        let r1 = eval_comp_batch(&vets, &[comp.clone()], &preset, &opts, &data).unwrap();
        let r2 = eval_comp_batch(&vets, &[comp.clone(), comp.clone()], &preset, &opts, &data).unwrap();

        assert_eq!(r1[0].team_wins, r2[0].team_wins);
        assert_eq!(r2[0].team_wins, r2[1].team_wins);
        assert_eq!(r2[0].member_wins, r2[1].member_wins);
        assert_eq!(r1[0].races, 20);
        assert_eq!(r1[0].filtered_pool_size, preset.teams.len());
        assert!(!r1[0].low_sample_warning);

        // Phase 4: Custom opponent test against weak custom team -> should win 100% of races (verifies 0-based finish_order == 0!)
        let weak_member = CmPresetMember {
            card_id: 100101,
            chara_id: 1001,
            score: 5000,
            role: "ace".to_string(),
            style: 2,
            is_runaway: false,
            stats: [350, 350, 350, 350, 350],
            apt: [5, 5, 5],
            skills: vec![],
        };
        let weak_team = CmPresetTeam {
            id: "custom_weak".to_string(),
            band: "custom".to_string(),
            archetype: "pace_heavy".to_string(),
            win_rate: 0.0,
            members: vec![weak_member.clone(), weak_member.clone(), weak_member],
        };
        let custom_opts = CmEvalOptions {
            tier: "finals".to_string(),
            lobby_filter: "all".to_string(),
            parfait: true,
            seeds: 10,
            seed_base: 777,
            custom_opponents: Some(vec![weak_team]),
        };
        let rc = eval_comp_batch(&vets, &[comp], &preset, &custom_opts, &data).unwrap();
        assert_eq!(rc[0].team_wins, 10, "Strong team must win 10/10 vs 350-stat custom team (0-based finish_order == 0)");
        assert!(!rc[0].low_sample_warning);
    }

    #[test]
    fn cm23_screen_candidates_splits_aces_and_supports() {
        let (data, preset, vets) = load_test_data();
        let opts = CmScreenOptions {
            pair_shard: None,
            tier: "graded_a".to_string(),
            lobby_filter: "all".to_string(),
            parfait: true,
            screen_seeds: 8,
            seed_base: 500_000,
            max_aces: 12,
            max_supports: 8,
            custom_opponents: None,
        };
        let res = screen_candidates(&vets, &preset, &opts, &[], &data).unwrap();
        assert!(!res.aces.is_empty(), "Expected non-empty Ace pool");
        assert!(res.aces.len() <= 12);
        assert!(!res.supports.is_empty(), "Expected Support pool to auto-detect debuffers/front helper");
        assert!(res.screened_pairs > 0 && res.screened_pairs <= 72);
        println!(
            "Screened {} pairs from {} vets -> {} aces (top score {:.3}), {} supports (roles: {:?})",
            res.screened_pairs,
            res.total_veterans,
            res.aces.len(),
            res.aces[0].score,
            res.supports.len(),
            res.supports.iter().map(|s| s.role.as_str()).collect::<Vec<_>>()
        );
    }
}
