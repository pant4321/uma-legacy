use std::collections::HashMap;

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
    pub band: String,
    pub archetype: String,
    #[serde(default)]
    pub win_rate: f64,
    pub members: Vec<CmPresetMember>,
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

    // Open League: scale graded_b opponents down with calibrated multipliers while
    // preserving a distance stamina floor and keeping debuffer skills intact.
    if tier == CmTier::Open {
        if m.role == "debuffer" {
            spd = ((spd as f64) * 0.78).round().max(300.0) as i32;
            stam = ((stam as f64) * 0.78).round().max(300.0) as i32;
            pow = ((pow as f64) * 0.78).round().max(300.0) as i32;
            guts = ((guts as f64) * 0.78).round().max(300.0) as i32;
            wit = ((wit as f64) * 0.78).round().max(300.0) as i32;
            surf_apt = surf_apt.min(7);
            dist_apt = dist_apt.min(7);
            style_apt = style_apt.min(7);
            score = ((score as f64) * 0.65).round() as i32;
        } else {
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
) -> Vec<&'a CmPresetTeam> {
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

    // If a specific lobby filter is too sparse inside the single band, broaden across all bands
    // before falling back to unfiltered band teams.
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
    let pool = select_opponent_pool(preset, tier, &opts.lobby_filter);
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
    let low_sample_warning = filtered_pool_size < 15;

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
    use std::path::Path;

    fn load_test_data() -> Option<(GameData, CmPreset, Vec<Veteran>)> {
        let data_path = Path::new("/working_dir/c_b73f9463e330d3ed/cm-phase1/tt_sim_data.bin.gz");
        let preset_path =
            Path::new("/working_dir/c_b73f9463e330d3ed/cm-phase1/sample-output/cm_presets_23.json");
        let vets_path = Path::new("/working_dir/c_b73f9463e330d3ed/pant_veterans.json");
        if !data_path.exists() || !preset_path.exists() || !vets_path.exists() {
            return None;
        }
        let gz = std::fs::read(data_path).ok()?;
        let data = PackedGameData::from_gz_bytes(&gz).ok()?;
        let preset: CmPreset =
            serde_json::from_str(&std::fs::read_to_string(preset_path).ok()?).ok()?;
        let raw_vets: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(vets_path).ok()?).ok()?;
        let vets_val = raw_vets
            .get("veterans")
            .or_else(|| raw_vets.get("data"))
            .unwrap_or(&raw_vets);
        let vets: Vec<Veteran> = serde_json::from_value(vets_val.clone()).ok()?;
        Some((data, preset, vets))
    }

    #[test]
    fn cm23_crn_determinism_and_sanity() {
        let Some((data, preset, vets)) = load_test_data() else {
            return;
        };

        // Pick 3 distinct Medium-capable veterans from pant_veterans.json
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
        };

        let r1 = eval_comp_batch(&vets, &[comp.clone()], &preset, &opts, &data).unwrap();
        let r2 = eval_comp_batch(&vets, &[comp.clone(), comp], &preset, &opts, &data).unwrap();

        // Exact determinism & CRN invariance across batch positions
        assert_eq!(r1[0].team_wins, r2[0].team_wins);
        assert_eq!(r2[0].team_wins, r2[1].team_wins);
        assert_eq!(r2[0].member_wins, r2[1].member_wins);
        assert_eq!(r2[0].member_hp_survived, r2[1].member_hp_survived);
        assert_eq!(r2[0].member_unique_procs, r2[1].member_unique_procs);
        assert_eq!(r1[0].races, 20);
        assert!(!r1[0].low_sample_warning);
        assert_eq!(r1[0].filtered_pool_size, 150);

        // Open League tier runs cleanly too
        let open_opts = CmEvalOptions {
            tier: "open".to_string(),
            lobby_filter: "runaway".to_string(),
            parfait: false,
            seeds: 10,
            seed_base: 999,
        };
        let ro = eval_comp_batch(
            &vets,
            &[CmComp {
                id: "open_test".to_string(),
                vet_ids: [chosen[0].id, chosen[1].id, chosen[2].id],
                styles: [1, 2, 4],
            }],
            &preset,
            &open_opts,
            &data,
        )
        .unwrap();
        assert_eq!(ro[0].races, 10);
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
            stats: [1000, 700, 800, 500, 1400],
            apt: [8, 8, 8],
            skills: (0..14).map(|i| [200801 + i, 1]).collect(),
        };
        let (h, sc) = preset_member_to_horse(&m, CmTier::Open, 1, 2000, 2, 4);
        assert_eq!(h.speed, 780);
        assert_eq!(h.wiz, 1092);
        assert_eq!(h.proper_ground[0], 7);
        assert_eq!(h.skills.len(), 14);
        assert_eq!(sc, 11700);
    }
}
