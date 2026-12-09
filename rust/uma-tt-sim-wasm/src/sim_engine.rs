use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use uma_race_sim::api::{event_kind, span_kind, HorseInput, RaceInput, SimOutput, SkillInput};
use uma_race_sim::data::GameData;
use uma_race_sim::sim::simulate;

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Veteran {
    pub id: i32,
    pub card_id: i32,
    pub chara_id: i32,
    pub name: String,
    pub title: String,
    #[serde(default = "default_talent")]
    pub talent_level: i32,
    #[serde(default = "default_rarity")]
    pub rarity: i32,
    pub rank_score: i32,
    pub speed: i32,
    pub stamina: i32,
    pub power: i32,
    pub guts: i32,
    pub wit: i32,
    pub aptitudes: Aptitudes,
    pub skills: Vec<VetSkill>,
}

fn default_talent() -> i32 { 5 }
fn default_rarity() -> i32 { 3 }

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct Aptitudes {
    pub short: i32,
    pub mile: i32,
    pub middle: i32,
    pub long: i32,
    pub turf: i32,
    pub dirt: i32,
    pub nige: i32,
    pub senko: i32,
    pub sashi: i32,
    pub oikomi: i32,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct VetSkill {
    pub id: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_level")]
    pub level: i32,
}

fn default_level() -> i32 { 1 }

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Track {
    Sprint,
    Mile,
    Medium,
    Long,
    Dirt,
}

pub const ALL_TRACKS: [Track; 5] = [Track::Sprint, Track::Mile, Track::Medium, Track::Long, Track::Dirt];

impl Track {
    pub fn key(self) -> &'static str {
        match self {
            Track::Sprint => "sprint",
            Track::Mile => "mile",
            Track::Medium => "medium",
            Track::Long => "long",
            Track::Dirt => "dirt",
        }
    }

    pub fn surface_apt(self, a: &Aptitudes) -> i32 {
        if self == Track::Dirt { a.dirt } else { a.turf }
    }

    pub fn dist_apt(self, a: &Aptitudes) -> i32 {
        match self {
            Track::Sprint => a.short,
            Track::Mile | Track::Dirt => a.mile,
            Track::Medium => a.middle,
            Track::Long => a.long,
        }
    }
}

pub fn style_from_str(s: &str) -> Option<i32> {
    match s.to_lowercase().as_str() {
        "front" | "nige" | "1" => Some(1),
        "pace" | "senko" | "2" => Some(2),
        "late" | "sashi" | "3" => Some(3),
        "end" | "oikomi" | "4" => Some(4),
        _ => None,
    }
}

pub fn style_to_str(style: i32) -> &'static str {
    match style {
        1 => "front",
        2 => "pace",
        3 => "late",
        _ => "end",
    }
}

pub fn style_apt(style: i32, a: &Aptitudes) -> i32 {
    match style {
        1 => a.nige,
        2 => a.senko,
        3 => a.sashi,
        _ => a.oikomi,
    }
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SlotInput {
    pub veteran_id: i32,
    pub style: String,
    #[serde(default)]
    pub is_ace: bool,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoreRequest {
    pub veterans: Vec<Veteran>,
    pub slots: HashMap<Track, Vec<SlotInput>>,
    #[serde(default = "default_matches")]
    pub matches: usize,
    #[serde(default = "default_support_bonus")]
    pub support_bonus_pct: f64,
    #[serde(default = "default_opp_margin")]
    pub opp_margin: f64,
    /// Player mood: 4 = Good, 5 = Great (Parfait)
    #[serde(default = "default_mood")]
    pub mood: i32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LockInput {
    pub track: Track,
    pub veteran_id: i32,
    pub style: Option<String>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OptimizeRequest {
    pub veterans: Vec<Veteran>,
    /// "expected" (default) or "ceiling"
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_support_bonus")]
    pub support_bonus_pct: f64,
    #[serde(default = "default_opp_margin")]
    pub opp_margin: f64,
    #[serde(default = "default_allow_dup")]
    pub allow_dup_style: bool,
    #[serde(default = "default_mood")]
    pub mood: i32,
    #[serde(default = "default_screen_seeds")]
    pub screen_seeds: usize,
    #[serde(default = "default_verify_matches")]
    pub verify_matches: usize,
    #[serde(default)]
    pub locks: Vec<LockInput>,
    #[serde(default)]
    pub exclude_veteran_ids: Vec<i32>,
}

fn default_matches() -> usize { 60 }
fn default_support_bonus() -> f64 { 0.0 }
fn default_opp_margin() -> f64 { 5000.0 }
fn default_mood() -> i32 { 4 }
fn default_mode() -> String { "expected".to_string() }
fn default_allow_dup() -> bool { true }
fn default_screen_seeds() -> usize { 24 }
fn default_verify_matches() -> usize { 50 }

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RunnerSimStats {
    pub rank_score: i32,
    pub id: i32,
    pub chara_id: i32,
    pub name: String,
    pub title: String,
    pub style: String,
    pub is_ace: bool,
    pub avg_skill_pts: i32,
    pub avg_indiv_pts: i32,
    pub avg_finish: f64,
    pub top3_pct: f64,
    pub rush_pct: f64,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrackSimResult {
    pub track: Track,
    pub track_rating: i32,
    pub distinct_styles: usize,
    pub avg_base_score: i32,
    pub avg_skill_pts: i32,
    pub win_pct: f64,
    pub trio_pct: f64,
    pub top5_all_pct: f64,
    pub runners: Vec<RunnerSimStats>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TeamSimResponse {
    pub matches_simulated: usize,
    pub support_bonus_pct: f64,
    pub opp_margin: f64,
    pub mood: i32,
    pub total_rating: i32,
    pub avg_rating: i32,
    pub opponent_bonus_pct: f64,
    pub mean_score: i32,
    pub p90_score: i32,
    pub max_score: i32,
    pub distinct_styles: usize,
    pub warnings: Vec<String>,
    pub tracks: HashMap<Track, TrackSimResult>,
}

pub fn collect_tt_courses(data: &GameData) -> HashMap<Track, Vec<(i32, f32)>> {
    let mut map: HashMap<Track, Vec<(i32, f32)>> = HashMap::new();
    for (&cid, cs) in &data.master.race_course_set {
        if data.course_event_params.get(&cid.to_string()).is_none() {
            continue;
        }
        let path_name = uma_race_sim::data::course::lane_path_name(
            cs.race_track_id,
            cs.distance,
            cs.ground,
            cs.inout,
            0,
        );
        if data.course_paths.get(&path_name).is_none() {
            continue;
        }
        let track = if cs.ground == 2 {
            if (1600..=1800).contains(&cs.distance) { Some(Track::Dirt) } else { None }
        } else if cs.ground == 1 {
            match cs.distance {
                1000..=1400 => Some(Track::Sprint),
                1500..=1800 => Some(Track::Mile),
                2000..=2400 => Some(Track::Medium),
                2500..=3600 => Some(Track::Long),
                _ => None,
            }
        } else {
            None
        };
        if let Some(t) = track {
            map.entry(t).or_default().push((cid, cs.distance as f32));
        }
    }
    for v in map.values_mut() {
        v.sort_by_key(|x| x.0);
    }
    map
}

/// 6 weighted opponent style comps per track (4 distinct-style triples + 2 common duplicate comps).
fn pick_opponent_comp(track: Track, seed_idx: usize) -> [i32; 3] {
    // Weighted 10-entry rotation per track
    const SHORT_POOL: [[i32; 3]; 10] = [
        [1, 2, 3], [1, 2, 3], [1, 2, 3], // 30% Front/Pace/Late
        [1, 2, 4], [1, 2, 4],            // 20% Front/Pace/End
        [1, 3, 4],                       // 10% Front/Late/End
        [2, 3, 4], [2, 3, 4],            // 20% Pace/Late/End
        [1, 1, 2],                       // 10% Double Front + Pace
        [2, 2, 3],                       // 10% Double Pace + Late
    ];
    const LONG_POOL: [[i32; 3]; 10] = [
        [1, 2, 4], [1, 2, 4], [1, 2, 4], // 30% Front/Pace/End
        [1, 3, 4], [1, 3, 4],            // 20% Front/Late/End
        [2, 3, 4], [2, 3, 4],            // 20% Pace/Late/End
        [1, 2, 3],                       // 10% Front/Pace/Late
        [2, 3, 3],                       // 10% Pace + Double Late
        [2, 4, 4],                       // 10% Pace + Double End
    ];
    match track {
        Track::Sprint | Track::Mile | Track::Dirt => SHORT_POOL[seed_idx % 10],
        Track::Medium | Track::Long => LONG_POOL[seed_idx % 10],
    }
}

fn vet_to_horse(v: &Veteran, style: i32, team_id: i32, mood: i32) -> HorseInput {
    HorseInput {
        chara_id: v.chara_id,
        card_id: v.card_id,
        speed: v.speed,
        stamina: v.stamina,
        pow: v.power,
        guts: v.guts,
        wiz: v.wit,
        running_style: style,
        motivation: mood.clamp(1, 5),
        proper_distance: [v.aptitudes.short, v.aptitudes.mile, v.aptitudes.middle, v.aptitudes.long],
        proper_running_style: [v.aptitudes.nige, v.aptitudes.senko, v.aptitudes.sashi, v.aptitudes.oikomi],
        proper_ground: [v.aptitudes.turf, v.aptitudes.dirt],
        skills: v.skills.iter().map(|s| SkillInput { skill_id: s.id, level: s.level }).collect(),
        team_id,
        viewer_id: 1,
        rarity: v.rarity,
        talent_level: v.talent_level,
        ..Default::default()
    }
}

/// Calibrated opponent player Uma scaled to `target_uma_rating`.
/// Tuned for realistic Class 6 TT quality (~50-60% player win rate against +5k opponents).
fn make_scaled_opponent(
    track: Track,
    style: i32,
    target_uma_rating: f64,
    jitter: f64,
    slot_idx: i32,
    seed_idx: usize,
) -> HorseInput {
    // Calibrated to match live Oracle Class 6 TT opponent strength (~50-70% player win rates)
    let scale = (target_uma_rating / 20000.0).powf(0.62) * jitter * 1.075;
    let (b_spd, b_sta, b_pow, b_gut, b_wit) = match track {
        Track::Sprint => (1430.0, 530.0, 1100.0, 610.0, 960.0),
        Track::Mile => (1410.0, 650.0, 1085.0, 610.0, 960.0),
        Track::Dirt => (1380.0, 650.0, 1065.0, 600.0, 950.0),
        Track::Medium => (1330.0, 850.0, 1040.0, 630.0, 970.0),
        Track::Long => (1220.0, 1040.0, 950.0, 670.0, 930.0),
    };
    let speed = ((b_spd * scale).round() as i32).clamp(900, 1720);
    let stamina = ((b_sta * scale).round() as i32).clamp(450, 1350);
    let pow = ((b_pow * scale).round() as i32).clamp(700, 1350);
    let guts = ((b_gut * scale).round() as i32).clamp(450, 1200);
    let wiz = ((b_wit * scale).round() as i32).clamp(650, 1300);

    // Realistic Class 6 TT opponent skill mix (baseline unique + 3-4 universal golds + style whites)
    let mut skill_ids: Vec<i32> = vec![
        100011, // Shooting Star
        200331, // Professor of Curvature (Gold)
        200461, // It's On! (Gold)
        200492, // Nimble Navigator
        200511, // In Body and Mind (Gold)
        201611, // Tail Held High
        201591, // Uma Stan
        200501, // Lane Legerdemain
    ];
    match style {
        1 => skill_ids.extend_from_slice(&[201242, 201252, 200531]),
        2 => skill_ids.extend_from_slice(&[201312, 201322, 200581]),
        3 => skill_ids.extend_from_slice(&[201392, 201382, 200601]),
        _ => skill_ids.extend_from_slice(&[201452, 201462, 200642]),
    }
    if matches!(track, Track::Medium | Track::Long) {
        skill_ids.push(200351); // Swinging Maestro
    }

    let skill_budget = (((target_uma_rating - 15000.0) / 1000.0) * 1.1 + 7.0).round() as usize;
    skill_ids.truncate(skill_budget.clamp(5, skill_ids.len()));

    HorseInput {
        chara_id: 9000 + slot_idx,
        card_id: 100101,
        speed,
        stamina,
        pow,
        guts,
        wiz,
        running_style: style,
        motivation: if (seed_idx + slot_idx as usize) % 2 == 0 { 4 } else { 3 },
        proper_distance: [7, 7, 7, 7],
        proper_running_style: [7, 7, 7, 7],
        proper_ground: [7, 7],
        skills: skill_ids.into_iter().map(|id| SkillInput { skill_id: id, level: 2 }).collect(),
        team_id: 2,
        viewer_id: 2,
        rarity: 4,
        talent_level: 5,
        ..Default::default()
    }
}

fn make_mob_npc(style: i32, idx: i32) -> HorseInput {
    HorseInput {
        chara_id: 8000 + idx,
        card_id: 0,
        speed: 780,
        stamina: 720,
        pow: 740,
        guts: 550,
        wiz: 620,
        running_style: style,
        motivation: 3,
        proper_distance: [7, 7, 7, 7],
        proper_running_style: [7, 7, 7, 7],
        proper_ground: [7, 7],
        skills: vec![SkillInput { skill_id: 200332, level: 1 }],
        team_id: 0,
        npc_type: 1,
        mob_id: 100 + idx,
        ..Default::default()
    }
}

fn placement_points(order: i32) -> f64 {
    match order {
        1 => 10000.0,
        2 => 8000.0,
        3 => 7000.0,
        4 => 6000.0,
        5 => 5000.0,
        6 => 4500.0,
        7 => 4000.0,
        8 => 3500.0,
        9 => 3000.0,
        10 => 2500.0,
        11 => 2000.0,
        _ => 1500.0,
    }
}

fn unique_pts(rarity: i32, level: i32) -> f64 {
    let lv = level.clamp(1, 10);
    let base = if lv == 1 { 1500 } else { 1700 + (lv - 2) * 100 };
    (base + if rarity >= 3 { 500 } else { 0 }) as f64
}

pub fn opponent_bonus(total_rating: i32, opp_margin: f64) -> f64 {
    let rating_k = total_rating as f64 / 1000.0;
    let margin_k = (opp_margin / 1000.0).clamp(0.0, 50.0);
    rating_k / (200.0 - margin_k).max(120.0)
}

struct RaceScoreDetail {
    track_base: f64,
    skill_pts_sum: f64,
    indiv_pts: [f64; 3],
    indiv_skill_pts: [f64; 3],
    orders: [i32; 3],
    rushed: [bool; 3],
    is_win: bool,
    is_trio: bool,
    is_all_top5: bool,
}

fn score_tt_race(
    out: &SimOutput,
    horses: &[HorseInput],
    our_count: usize,
    ace_idx: usize,
    course_dist: f32,
    data: &GameData,
) -> RaceScoreDetail {
    let mut indiv = [0.0f64; 3];
    let mut indiv_sk = [0.0f64; 3];
    let mut orders = [12i32; 3];
    let mut rushed = [false; 3];

    let mut activated: [HashSet<i32>; 3] = Default::default();
    for ev in &out.events {
        if ev.kind == event_kind::SKILL && ev.params.len() >= 2 {
            let h = ev.params[0] as usize;
            let sid = ev.params[1];
            if h < our_count && activated[h].insert(sid) {
                let pts = if sid < 200000 {
                    let lv = horses[h].skills.iter().find(|s| s.skill_id == sid).map(|s| s.level).unwrap_or(3);
                    unique_pts(horses[h].rarity, lv)
                } else if (900000..1000000).contains(&sid) {
                    500.0
                } else if sid >= 100000000 {
                    1200.0
                } else {
                    match data.skills.get(&sid).map(|sd| sd.rarity).unwrap_or(1) {
                        2 | 4 | 5 | 6 => 1200.0,
                        _ => 500.0,
                    }
                };
                indiv[h] += pts;
                indiv_sk[h] += pts;
            }
        }
    }

    for h in 0..our_count {
        let r = &out.results[h];
        let place = r.finish_order + 1;
        orders[h] = place;
        indiv[h] += placement_points(place);
        if r.start_delay_time <= 0.02 {
            indiv[h] += 1000.0;
        }
        // Standard course time bonus proxy (up to 2,000 for strong finishes)
        if place == 1 {
            indiv[h] += 1800.0;
        } else if place <= 3 {
            indiv[h] += 1300.0;
        } else if place <= 5 {
            indiv[h] += 700.0;
        }
    }

    // Good Positioning (+1000 Mid start, +1000 Late start for 1st in each running style)
    let mid_d = course_dist / 6.0;
    let late_d = course_dist * 4.0 / 6.0;
    let mut mid_checked = false;
    for fr in &out.frames {
        let max_d = fr.horses.iter().map(|hf| hf.distance).fold(0.0f32, f32::max);
        if !mid_checked && max_d >= mid_d {
            mid_checked = true;
            for style in 1..=4 {
                if let Some((best_i, _)) = fr
                    .horses
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| horses[*i].running_style == style)
                    .max_by(|a, b| a.1.distance.total_cmp(&b.1.distance))
                {
                    if best_i < our_count {
                        indiv[best_i] += 1000.0;
                    }
                }
            }
        }
        if max_d >= late_d {
            for style in 1..=4 {
                if let Some((best_i, _)) = fr
                    .horses
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| horses[*i].running_style == style)
                    .max_by(|a, b| a.1.distance.total_cmp(&b.1.distance))
                {
                    if best_i < our_count {
                        indiv[best_i] += 1000.0;
                    }
                }
            }
            break;
        }
    }

    for sp in &out.spans {
        if sp.kind == span_kind::RUSHED && sp.horse < our_count {
            rushed[sp.horse] = true;
            let dur = (sp.end - sp.start).max(0.0) as f64;
            indiv[sp.horse] -= 500.0 + 100.0 * dur;
        }
    }

    let mut team_bonus = 0.0;
    let mut is_win = false;
    let mut is_trio = false;
    let mut is_all_top5 = false;
    if our_count == 3 {
        let mut s_ord = orders;
        s_ord.sort();
        is_win = s_ord[0] == 1;
        is_trio = s_ord == [1, 2, 3];
        is_all_top5 = s_ord[2] <= 5;
        if is_trio {
            team_bonus += 5000.0;
        } else if is_all_top5 {
            team_bonus += 4000.0;
        }
        if is_win {
            if let Some(second) = out.results.iter().find(|r| r.finish_order == 1) {
                let diff = second.finish_diff_time.abs();
                team_bonus += if diff <= 0.03 {
                    5000.0
                } else if diff <= 0.15 {
                    2500.0
                } else if diff >= 1.2 {
                    3000.0
                } else {
                    1000.0
                };
            }
        }
    }

    let ace_bonus = if ace_idx < our_count { 0.10 * indiv[ace_idx] } else { 0.0 };
    let track_base = indiv[..our_count].iter().sum::<f64>() + team_bonus + ace_bonus;
    let skill_pts_sum = indiv_sk[..our_count].iter().sum::<f64>();

    RaceScoreDetail {
        track_base,
        skill_pts_sum,
        indiv_pts: indiv,
        indiv_skill_pts: indiv_sk,
        orders,
        rushed,
        is_win,
        is_trio,
        is_all_top5,
    }
}

pub fn run_score_team(
    req: &ScoreRequest,
    data: &GameData,
    courses: &HashMap<Track, Vec<(i32, f32)>>,
) -> TeamSimResponse {
    let matches = req.matches.clamp(5, 200);
    let vet_map: HashMap<i32, &Veteran> = req.veterans.iter().map(|v| (v.id, v)).collect();
    let mut warnings = Vec::new();
    let mut seen_charas: HashMap<i32, Track> = HashMap::new();

    // Resolve slots
    let mut resolved: HashMap<Track, Vec<(&Veteran, i32, bool)>> = HashMap::new();
    let mut total_rating = 0i32;
    let mut runner_count = 0usize;
    let mut distinct_styles = 0usize;

    for &track in &ALL_TRACKS {
        let mut list = Vec::new();
        if let Some(slots) = req.slots.get(&track) {
            for s in slots.iter().take(3) {
                let Some(&v) = vet_map.get(&s.veteran_id) else {
                    warnings.push(format!("Veteran {} not found on {}", s.veteran_id, track.key()));
                    continue;
                };
                let Some(st) = style_from_str(&s.style) else {
                    warnings.push(format!("Invalid style '{}' for {}", s.style, v.name));
                    continue;
                };
                if let Some(&prev) = seen_charas.get(&v.chara_id) {
                    warnings.push(format!("Duplicate character {} across {} and {}", v.name, prev.key(), track.key()));
                } else {
                    seen_charas.insert(v.chara_id, track);
                }
                total_rating += v.rank_score;
                runner_count += 1;
                list.push((v, st, s.is_ace));
            }
        }
        if !list.is_empty() && !list.iter().any(|x| x.2) {
            list[0].2 = true;
        }
        distinct_styles += list.iter().map(|x| x.1).collect::<HashSet<_>>().len();
        resolved.insert(track, list);
    }

    let target_opp_uma = if runner_count > 0 {
        (total_rating as f64 + req.opp_margin) / runner_count as f64
    } else {
        20000.0
    };
    let opp_bonus = opponent_bonus(total_rating, req.opp_margin);
    let support_bonus = (req.support_bonus_pct / 100.0).max(0.0);
    let mob_styles = [1, 2, 2, 3, 3, 4];

    // Simulate all `matches` in parallel via Rayon
    let per_match: Vec<(f64, Vec<(Track, RaceScoreDetail)>)> = (0..matches)
        .into_iter()
        .map(|m| {
            let mut match_base = 0.0;
            let mut wins = 0usize;
            let mut details = Vec::with_capacity(5);

            for (ti, &track) in ALL_TRACKS.iter().enumerate() {
                let squad = &resolved[&track];
                if squad.is_empty() {
                    continue;
                }
                let c_list = &courses[&track];
                let (course_set_id, course_dist) = c_list[(m * 7 + ti * 3) % c_list.len()];
                let comp = pick_opponent_comp(track, m + ti);
                let jitters = [1.04, 1.0, 0.96];

                let mut horses = Vec::with_capacity(12);
                let mut ace_idx = 0usize;
                for (si, &(v, st, is_ace)) in squad.iter().enumerate() {
                    if is_ace { ace_idx = si; }
                    horses.push(vet_to_horse(v, st, 1, req.mood));
                }
                for oi in 0..3 {
                    horses.push(make_scaled_opponent(track, comp[oi], target_opp_uma, jitters[oi], oi as i32, m));
                }
                for (mi, &ms) in mob_styles.iter().enumerate() {
                    horses.push(make_mob_npc(ms, mi as i32));
                }

                let input = RaceInput {
                    random_seed: 20000 + (m as i32) * 131 + (ti as i32) * 17,
                    course_set_id,
                    ground_condition: if (m + ti) % 10 == 0 { 2 } else { 1 },
                    weather: 1,
                    season: ((m + ti) % 4) as i32 + 1,
                    time: 2,
                    race_type: 14,
                    horses: horses.clone(),
                    race_instance_id: 0,
                };
                let out = simulate(&input, data);
                let det = score_tt_race(&out, &horses, squad.len(), ace_idx, course_dist, data);
                match_base += det.track_base;
                if det.is_win { wins += 1; }
                details.push((track, det));
            }

            let win_bonus = if wins >= 3 { 10000.0 } else { 0.0 };
            let streak_bonus = (wins as f64) * 0.006;
            let mult = 1.0 + opp_bonus + support_bonus + streak_bonus;
            ((match_base + win_bonus) * mult, details)
        })
        .collect();

    let mut scores: Vec<f64> = per_match.iter().map(|x| x.0).collect();
    scores.sort_by(|a, b| a.total_cmp(b));
    let mean_score = (scores.iter().sum::<f64>() / matches as f64).round() as i32;
    let p90_score = scores[(matches * 90) / 100].round() as i32;
    let max_score = scores.last().copied().unwrap_or(0.0).round() as i32;

    let mut tracks_out = HashMap::new();
    for &track in &ALL_TRACKS {
        let squad = &resolved[&track];
        let mut base_sum = 0.0;
        let mut sk_sum = 0.0;
        let mut wins = 0usize;
        let mut trios = 0usize;
        let mut top5s = 0usize;
        let mut r_sk = [0.0f64; 3];
        let mut r_ind = [0.0f64; 3];
        let mut r_ord = [0.0f64; 3];
        let mut r_top3 = [0usize; 3];
        let mut r_rush = [0usize; 3];

        for (_, dets) in &per_match {
            if let Some((_, d)) = dets.iter().find(|(t, _)| *t == track) {
                base_sum += d.track_base;
                sk_sum += d.skill_pts_sum;
                if d.is_win { wins += 1; }
                if d.is_trio { trios += 1; }
                if d.is_all_top5 { top5s += 1; }
                for i in 0..squad.len() {
                    r_sk[i] += d.indiv_skill_pts[i];
                    r_ind[i] += d.indiv_pts[i];
                    r_ord[i] += d.orders[i] as f64;
                    if d.orders[i] <= 3 { r_top3[i] += 1; }
                    if d.rushed[i] { r_rush[i] += 1; }
                }
            }
        }

        let mf = matches as f64;
        let runners: Vec<RunnerSimStats> = squad
            .iter()
            .enumerate()
            .map(|(i, &(v, st, is_ace))| RunnerSimStats {
                rank_score: v.rank_score,
                id: v.id,
                chara_id: v.chara_id,
                name: v.name.clone(),
                title: v.title.clone(),
                style: style_to_str(st).to_string(),
                is_ace,
                avg_skill_pts: (r_sk[i] / mf).round() as i32,
                avg_indiv_pts: (r_ind[i] / mf).round() as i32,
                avg_finish: ((r_ord[i] / mf) * 10.0).round() / 10.0,
                top3_pct: ((r_top3[i] as f64 / mf) * 1000.0).round() / 10.0,
                rush_pct: ((r_rush[i] as f64 / mf) * 1000.0).round() / 10.0,
            })
            .collect();

        tracks_out.insert(
            track,
            TrackSimResult {
                track,
                track_rating: squad.iter().map(|x| x.0.rank_score).sum(),
                distinct_styles: squad.iter().map(|x| x.1).collect::<HashSet<_>>().len(),
                avg_base_score: (base_sum / mf).round() as i32,
                avg_skill_pts: (sk_sum / mf).round() as i32,
                win_pct: ((wins as f64 / mf) * 1000.0).round() / 10.0,
                trio_pct: ((trios as f64 / mf) * 1000.0).round() / 10.0,
                top5_all_pct: ((top5s as f64 / mf) * 1000.0).round() / 10.0,
                runners,
            },
        );
    }

    TeamSimResponse {
        matches_simulated: matches,
        support_bonus_pct: req.support_bonus_pct,
        opp_margin: req.opp_margin,
        mood: req.mood,
        total_rating,
        avg_rating: if runner_count > 0 { (total_rating as f64 / runner_count as f64).round() as i32 } else { 0 },
        opponent_bonus_pct: (opp_bonus * 1000.0).round() / 10.0,
        mean_score,
        p90_score,
        max_score,
        distinct_styles,
        warnings,
        tracks: tracks_out,
    }
}

/// 2-Stage Frame-Exact Team Trials Optimizer:
/// Stage 1: Simulate top eligible (veteran, track, style) candidates in parallel to get real simulated indiv_pts.
/// Stage 2: Solve for top 3 disjoint 15-Uma teams, then run full 15-Uma verification matches on those finalists.
pub fn run_optimize_team(
    req: &OptimizeRequest,
    data: &GameData,
    courses: &HashMap<Track, Vec<(i32, f32)>>,
) -> TeamSimResponse {
    let screen_seeds = req.screen_seeds.clamp(8, 60);
    let verify_matches = req.verify_matches.clamp(10, 150);
    let exclude: HashSet<i32> = req.exclude_veteran_ids.iter().copied().collect();
    let locks_by_track: HashMap<Track, Vec<&LockInput>> = {
        let mut m: HashMap<Track, Vec<&LockInput>> = HashMap::new();
        for l in &req.locks {
            m.entry(l.track).or_default().push(l);
        }
        m
    };

    // Estimate roster's top-15 average rating for Stage 1 opponent scaling
    let mut top_ratings: Vec<i32> = req.veterans.iter().map(|v| v.rank_score).collect();
    top_ratings.sort_by(|a, b| b.cmp(a));
    let est_uma_rating = if !top_ratings.is_empty() {
        let k = top_ratings.len().min(15);
        (top_ratings[..k].iter().sum::<i32>() as f64 + req.opp_margin) / k as f64
    } else {
        21000.0
    };

    // Helper: raw skill ceiling (using master_sim.db rarities) for Pareto deduplication
    let raw_skill_ceiling = |v: &Veteran| -> i32 {
        let mut tot = 0i32;
        for sk in &v.skills {
            if sk.id < 200000 {
                tot += unique_pts(v.rarity, sk.level) as i32;
            } else if (900000..1000000).contains(&sk.id) {
                tot += 500;
            } else if sk.id >= 100000000 {
                tot += 1200;
            } else {
                let r = data.skills.get(&sk.id).map(|sd| sd.rarity).unwrap_or(1);
                tot += if matches!(r, 2 | 4 | 5 | 6) { 1200 } else { 500 };
            }
        }
        tot
    };

    // Pareto deduplication per (track, style, chara_id) across (rank_score, raw_skill_ceiling, speed, wit)
    // Zero distinct characters are dropped before Round 1 simulation!
    let mut round1_jobs: Vec<(Track, &Veteran, i32)> = Vec::new();
    let mut locked_keys: HashSet<(Track, i32, i32)> = HashSet::new();

    for &track in &ALL_TRACKS {
        let mut pool_set: HashSet<(i32, i32)> = HashSet::new();
        for st in 1..=4 {
            let mut by_chara: HashMap<i32, Vec<(&Veteran, i32)>> = HashMap::new();
            for v in &req.veterans {
                if exclude.contains(&v.id) { continue; }
                if track.surface_apt(&v.aptitudes) < 7 || track.dist_apt(&v.aptitudes) < 7 || style_apt(st, &v.aptitudes) < 7 {
                    continue;
                }
                by_chara.entry(v.chara_id).or_default().push((v, raw_skill_ceiling(v)));
            }

            for (_cid, list) in by_chara {
                // Keep Pareto-undominated copies of this character on (rank_score, skill_ceiling, speed, wit)
                let mut undom: Vec<(&Veteran, i32)> = Vec::new();
                for &(v, sk_c) in &list {
                    let dominated = list.iter().any(|&(o, o_sk)| {
                        o.id != v.id
                            && o.rank_score >= v.rank_score
                            && o_sk >= sk_c
                            && o.speed >= v.speed
                            && o.wit >= v.wit
                            && (o.rank_score > v.rank_score || o_sk > sk_c || o.speed > v.speed || o.wit > v.wit)
                    });
                    if !dominated {
                        undom.push((v, sk_c));
                    }
                }
                // Cap per-character specialists to top 2 by rank_score, top 2 by raw_skill_ceiling,
                // top 1 by speed, top 1 by wit, plus top 1 balanced (rank_score + raw_skill_ceiling)
                // so strong hybrids (e.g. #2 rating + #2 skill ceiling) never get squeezed out!
                let chosen: Vec<&Veteran> = if undom.len() <= 6 {
                    undom.into_iter().map(|x| x.0).collect()
                } else {
                    let mut picked = HashSet::new();
                    let mut out: Vec<&Veteran> = Vec::new();
                    let mut by_rt = undom.clone();
                    by_rt.sort_by_key(|x| std::cmp::Reverse(x.0.rank_score));
                    for x in by_rt.iter().take(2) { if picked.insert(x.0.id) { out.push(x.0); } }

                    let mut by_sk = undom.clone();
                    by_sk.sort_by_key(|x| std::cmp::Reverse(x.1));
                    for x in by_sk.iter().take(2) { if picked.insert(x.0.id) { out.push(x.0); } }

                    let mut by_bal = undom.clone();
                    by_bal.sort_by_key(|x| std::cmp::Reverse(x.0.rank_score + x.1));
                    for x in by_bal.iter().take(2) { if picked.insert(x.0.id) { out.push(x.0); } }

                    if let Some(x) = undom.iter().max_by_key(|x| x.0.speed) { if picked.insert(x.0.id) { out.push(x.0); } }
                    if let Some(x) = undom.iter().max_by_key(|x| x.0.wit) { if picked.insert(x.0.id) { out.push(x.0); } }
                    out
                };
                for v in chosen {
                    if pool_set.insert((v.id, st)) {
                        round1_jobs.push((track, v, st));
                    }
                }
            }
        }

        // Always include locked veterans
        if let Some(lks) = locks_by_track.get(&track) {
            for lk in lks {
                if let Some(v) = req.veterans.iter().find(|x| x.id == lk.veteran_id) {
                    let styles: Vec<i32> = match lk.style.as_deref().and_then(style_from_str) {
                        Some(st) => vec![st],
                        None => (1..=4).filter(|&st| style_apt(st, &v.aptitudes) >= 7).collect(),
                    };
                    for st in styles {
                        locked_keys.insert((track, v.id, st));
                        if pool_set.insert((v.id, st)) {
                            round1_jobs.push((track, v, st));
                        }
                    }
                }
            }
        }
    }

    let mob_styles = [1, 2, 2, 3, 3, 4];
    let sim_candidate = |track: Track, v: &Veteran, st: i32, seeds: usize, seed_base: i32| -> f64 {
        let c_list = &courses[&track];
        let mut sum_pts = 0.0;
        for s in 0..seeds {
            let (course_set_id, course_dist) = c_list[(s * 5 + st as usize) % c_list.len()];
            let comp = pick_opponent_comp(track, s);
            let mut horses = Vec::with_capacity(12);
            horses.push(vet_to_horse(v, st, 1, req.mood));
            let mut other_styles: Vec<i32> = (1..=4).filter(|&x| x != st).collect();
            other_styles.truncate(2);
            for (ti, &os) in other_styles.iter().enumerate() {
                horses.push(make_scaled_opponent(track, os, est_uma_rating, 0.98, 10 + ti as i32, s));
            }
            for oi in 0..3 {
                horses.push(make_scaled_opponent(track, comp[oi], est_uma_rating, 1.0, oi as i32, s));
            }
            for (mi, &ms) in mob_styles.iter().enumerate() {
                horses.push(make_mob_npc(ms, mi as i32));
            }
            let input = RaceInput {
                random_seed: seed_base + (s as i32) * 97 + st * 11,
                course_set_id,
                ground_condition: if s % 10 == 0 { 2 } else { 1 },
                weather: 1,
                season: (s % 4) as i32 + 1,
                time: 2,
                race_type: 14,
                horses: horses.clone(),
                race_instance_id: 0,
            };
            let out = simulate(&input, data);
            let det = score_tt_race(&out, &horses, 1, 0, course_dist, data);
            sum_pts += det.indiv_pts[0];
        }
        sum_pts / seeds as f64
    };

    // Round 1: Quick real sim (4 seeds) on EVERY Pareto-surviving candidate across ALL characters
    let r1_seeds = 4usize;
    let r1_results: Vec<(Track, &Veteran, i32, f64)> = round1_jobs
        .into_iter()
        .map(|(track, v, st)| (track, v, st, sim_candidate(track, v, st, r1_seeds, 40000)))
        .collect();

    // Round 2: Keep top 8 per (track, style) by Round-1 simulated score + rating contribution (plus all locks),
    // and run full `screen_seeds` (default 20) to cut variance!
    let mut r2_jobs: Vec<(Track, &Veteran, i32)> = Vec::new();
    for &track in &ALL_TRACKS {
        for st in 1..=4 {
            let mut list: Vec<(&Veteran, f64)> = r1_results
                .iter()
                .filter(|(t, _, s, _)| *t == track && *s == st)
                .map(|(_, v, _, sc)| (*v, *sc + (v.rank_score as f64) * 0.12))
                .collect();
            list.sort_by(|a, b| b.1.total_cmp(&a.1));
            let mut added = HashSet::new();
            for (v, _) in list.into_iter().take(6) {
                if added.insert(v.id) {
                    r2_jobs.push((track, v, st));
                }
            }
            for (t, v, s, _) in &r1_results {
                if *t == track && *s == st && locked_keys.contains(&(track, v.id, st)) && added.insert(v.id) {
                    r2_jobs.push((track, *v, st));
                }
            }
        }
    }

    let screened: Vec<(Track, &Veteran, i32, f64)> = r2_jobs
        .into_iter()
        .map(|(track, v, st)| (track, v, st, sim_candidate(track, v, st, screen_seeds, 50000)))
        .collect();

    // Group screened candidates by track and generate top 24 diverse 3-Uma squads per track
    let mut by_track: HashMap<Track, Vec<(&Veteran, i32, f64)>> = HashMap::new();
    for (t, v, st, sc) in screened {
        by_track.entry(t).or_default().push((v, st, sc));
    }

    type Squad<'a> = (f64, i32, [i32; 3], [(&'a Veteran, i32, f64); 3]);
    let mut track_squads: HashMap<Track, Vec<Squad>> = HashMap::new();
    for &track in &ALL_TRACKS {
        let mut cands = by_track.remove(&track).unwrap_or_default();
        cands.sort_by(|a, b| b.2.total_cmp(&a.2));
        let mut squads: Vec<Squad> = Vec::new();
        let n = cands.len();
        let track_locks = locks_by_track.get(&track);

        for i in 0..n {
            for j in (i + 1)..n {
                if cands[i].0.chara_id == cands[j].0.chara_id { continue; }
                for k in (j + 1)..n {
                    let (c1, c2, c3) = (cands[i], cands[j], cands[k]);
                    if c3.0.chara_id == c1.0.chara_id || c3.0.chara_id == c2.0.chara_id { continue; }

                    if let Some(lks) = track_locks {
                        let trio = [c1, c2, c3];
                        let ok = lks.iter().all(|lk| {
                            let req_st = lk.style.as_deref().and_then(style_from_str);
                            trio.iter().any(|c| c.0.id == lk.veteran_id && req_st.is_none_or(|rs| c.1 == rs))
                        });
                        if !ok { continue; }
                    }

                    let uniq_styles = [c1.1, c2.1, c3.1].into_iter().collect::<HashSet<_>>().len();
                    if !req.allow_dup_style && uniq_styles < 3 { continue; }

                    // Good Positioning adjustment for duplicate styles (since Stage 1 ran each solo)
                    let dup_penalty = (3 - uniq_styles) as f64 * 1500.0;
                    let mut trio = [c1, c2, c3];
                    trio.sort_by(|a, b| b.2.total_cmp(&a.2));
                    let tb = trio[0].2 * 1.10 + trio[1].2 + trio[2].2 - dup_penalty;
                    let tr = trio[0].0.rank_score + trio[1].0.rank_score + trio[2].0.rank_score;
                    let mut cids = [c1.0.chara_id, c2.0.chara_id, c3.0.chara_id];
                    cids.sort();
                    squads.push((tb, tr, cids, trio));
                }
            }
        }
        squads.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut seen = HashSet::new();
        let mut pruned = Vec::new();
        for sq in squads {
            if seen.insert(sq.2) {
                pruned.push(sq);
                if pruned.len() >= 22 { break; }
            }
        }
        track_squads.insert(track, pruned);
    }

    // Global DFS to pick top 3 candidate 15-Uma teams
    let order = [Track::Dirt, Track::Sprint, Track::Long, Track::Mile, Track::Medium];
    let support_bonus = (req.support_bonus_pct / 100.0).max(0.0);
    let mut top_teams: Vec<(f64, HashMap<Track, Vec<SlotInput>>)> = Vec::new();

    fn dfs<'a>(
        idx: usize,
        order: &[Track; 5],
        track_squads: &HashMap<Track, Vec<Squad<'a>>>,
        used: &mut HashSet<i32>,
        sum_base: f64,
        sum_rat: i32,
        cur: &mut HashMap<Track, Vec<SlotInput>>,
        opp_margin: f64,
        support_bonus: f64,
        top_teams: &mut Vec<(f64, HashMap<Track, Vec<SlotInput>>)>,
    ) {
        if idx == 5 {
            let mult = 1.0 + opponent_bonus(sum_rat, opp_margin) + support_bonus + 0.025;
            let est = (sum_base + 10000.0) * mult;
            if top_teams.len() < 3 || est > top_teams.last().unwrap().0 {
                top_teams.push((est, cur.clone()));
                top_teams.sort_by(|a, b| b.0.total_cmp(&a.0));
                top_teams.truncate(3);
            }
            return;
        }
        let t = order[idx];
        let cands = &track_squads[&t];
        if cands.is_empty() {
            dfs(idx + 1, order, track_squads, used, sum_base, sum_rat, cur, opp_margin, support_bonus, top_teams);
            return;
        }
        for sq in cands {
            if sq.2.iter().any(|c| used.contains(c)) { continue; }
            for &c in &sq.2 { used.insert(c); }
            let slots: Vec<SlotInput> = sq.3
                .iter()
                .enumerate()
                .map(|(i, (v, st, _))| SlotInput {
                    veteran_id: v.id,
                    style: style_to_str(*st).to_string(),
                    is_ace: i == 0,
                })
                .collect();
            cur.insert(t, slots);
            dfs(idx + 1, order, track_squads, used, sum_base + sq.0, sum_rat + sq.1, cur, opp_margin, support_bonus, top_teams);
            cur.remove(&t);
            for &c in &sq.2 { used.remove(&c); }
        }
    }

    let mut used = HashSet::new();
    let mut cur = HashMap::new();
    dfs(0, &order, &track_squads, &mut used, 0.0, 0, &mut cur, req.opp_margin, support_bonus, &mut top_teams);

    // Stage 2: Run full 15-Uma frame-exact verification on top 3 finalists, then lock [ACE] to true highest avg_indiv_pts!
    let mut best_res: Option<TeamSimResponse> = None;
    let is_ceiling = req.mode == "ceiling";

    for (_, slots) in top_teams {
        let sreq = ScoreRequest {
            veterans: req.veterans.clone(),
            slots: slots.clone(),
            matches: verify_matches,
            support_bonus_pct: req.support_bonus_pct,
            opp_margin: req.opp_margin,
            mood: req.mood,
        };
        let mut res = run_score_team(&sreq, data, courses);
        // Re-check if a non-Ace runner actually averaged higher indiv_pts; if so, swap Ace and re-score cleanly
        let mut ace_changed = false;
        let mut adjusted_slots = slots;
        for (&t, tr) in &res.tracks {
            if let Some((best_i, _)) = tr.runners.iter().enumerate().max_by_key(|(_, r)| r.avg_indiv_pts) {
                if !tr.runners[best_i].is_ace {
                    ace_changed = true;
                    if let Some(sl) = adjusted_slots.get_mut(&t) {
                        for (idx, item) in sl.iter_mut().enumerate() {
                            item.is_ace = idx == best_i;
                        }
                    }
                }
            }
        }
        if ace_changed {
            let sreq2 = ScoreRequest {
                veterans: req.veterans.clone(),
                slots: adjusted_slots,
                matches: verify_matches,
                support_bonus_pct: req.support_bonus_pct,
                opp_margin: req.opp_margin,
                mood: req.mood,
            };
            res = run_score_team(&sreq2, data, courses);
        }
        let metric = if is_ceiling { res.p90_score } else { res.mean_score };
        let prev_metric = best_res.as_ref().map(|b| if is_ceiling { b.p90_score } else { b.mean_score }).unwrap_or(-1);
        if metric > prev_metric {
            best_res = Some(res);
        }
    }

    best_res.unwrap_or_else(|| TeamSimResponse {
        matches_simulated: 0,
        support_bonus_pct: req.support_bonus_pct,
        opp_margin: req.opp_margin,
        mood: req.mood,
        total_rating: 0,
        avg_rating: 0,
        opponent_bonus_pct: 0.0,
        mean_score: 0,
        p90_score: 0,
        max_score: 0,
        distinct_styles: 0,
        warnings: vec!["No valid 15-Uma team found with current locks/roster.".to_string()],
        tracks: HashMap::new(),
    })
}


// ============================================================================
// Web Worker Pool Sharded API (zero SharedArrayBuffer / COOP required!)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateJob {
    pub track: Track,
    pub veteran_id: i32,
    pub style: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateScore {
    pub track: Track,
    pub veteran_id: i32,
    pub style: i32,
    pub avg_pts: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Round1Plan {
    pub est_uma_rating: f64,
    pub jobs: Vec<CandidateJob>,
    pub locked_keys: Vec<CandidateJob>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinalistTeam {
    pub total_rating: i32,
    pub slots: HashMap<Track, Vec<SlotInput>>,
}

pub fn plan_round1(
    req: &OptimizeRequest,
    data: &GameData,
) -> Round1Plan {
    let exclude: HashSet<i32> = req.exclude_veteran_ids.iter().copied().collect();
    let mut locks_by_track: HashMap<Track, Vec<&LockInput>> = HashMap::new();
    for lk in &req.locks {
        locks_by_track.entry(lk.track).or_default().push(lk);
    }

    let mut top_ratings: Vec<i32> = req.veterans.iter().map(|v| v.rank_score).collect();
    top_ratings.sort_by(|a, b| b.cmp(a));
    let est_uma_rating = if !top_ratings.is_empty() {
        let k = top_ratings.len().min(15);
        (top_ratings[..k].iter().sum::<i32>() as f64 + req.opp_margin) / k as f64
    } else {
        21000.0
    };

    let raw_skill_ceiling = |v: &Veteran| -> i32 {
        let mut tot = 0i32;
        for sk in &v.skills {
            if sk.id < 200000 {
                tot += unique_pts(v.rarity, sk.level) as i32;
            } else if (900000..1000000).contains(&sk.id) {
                tot += 500;
            } else if sk.id >= 100000000 {
                tot += 1200;
            } else {
                let r = data.skills.get(&sk.id).map(|sd| sd.rarity).unwrap_or(1);
                tot += if matches!(r, 2 | 4 | 5 | 6) { 1200 } else { 500 };
            }
        }
        tot
    };

    let mut jobs: Vec<CandidateJob> = Vec::new();
    let mut locked_keys: Vec<CandidateJob> = Vec::new();

    for &track in &ALL_TRACKS {
        let mut pool_set: HashSet<(i32, i32)> = HashSet::new();
        for st in 1..=4 {
            let mut by_chara: HashMap<i32, Vec<(&Veteran, i32)>> = HashMap::new();
            for v in &req.veterans {
                if exclude.contains(&v.id) { continue; }
                if track.surface_apt(&v.aptitudes) < 7 || track.dist_apt(&v.aptitudes) < 7 || style_apt(st, &v.aptitudes) < 7 {
                    continue;
                }
                by_chara.entry(v.chara_id).or_default().push((v, raw_skill_ceiling(v)));
            }

            for (_cid, list) in by_chara {
                let mut undom: Vec<(&Veteran, i32)> = Vec::new();
                for &(v, sk_c) in &list {
                    let dominated = list.iter().any(|&(o, o_sk)| {
                        o.id != v.id
                            && o.rank_score >= v.rank_score
                            && o_sk >= sk_c
                            && o.speed >= v.speed
                            && o.wit >= v.wit
                            && (o.rank_score > v.rank_score || o_sk > sk_c || o.speed > v.speed || o.wit > v.wit)
                    });
                    if !dominated {
                        undom.push((v, sk_c));
                    }
                }
                let chosen: Vec<&Veteran> = if undom.len() <= 6 {
                    undom.into_iter().map(|x| x.0).collect()
                } else {
                    let mut picked = HashSet::new();
                    let mut out: Vec<&Veteran> = Vec::new();
                    let mut by_rt = undom.clone();
                    by_rt.sort_by_key(|x| std::cmp::Reverse(x.0.rank_score));
                    for x in by_rt.iter().take(2) { if picked.insert(x.0.id) { out.push(x.0); } }

                    let mut by_sk = undom.clone();
                    by_sk.sort_by_key(|x| std::cmp::Reverse(x.1));
                    for x in by_sk.iter().take(2) { if picked.insert(x.0.id) { out.push(x.0); } }

                    let mut by_bal = undom.clone();
                    by_bal.sort_by_key(|x| std::cmp::Reverse(x.0.rank_score + x.1));
                    for x in by_bal.iter().take(2) { if picked.insert(x.0.id) { out.push(x.0); } }

                    if let Some(x) = undom.iter().max_by_key(|x| x.0.speed) { if picked.insert(x.0.id) { out.push(x.0); } }
                    if let Some(x) = undom.iter().max_by_key(|x| x.0.wit) { if picked.insert(x.0.id) { out.push(x.0); } }
                    out
                };
                for v in chosen {
                    if pool_set.insert((v.id, st)) {
                        jobs.push(CandidateJob { track, veteran_id: v.id, style: st });
                    }
                }
            }
        }

        // Fallback to B (6) or C (5) aptitude when a track has fewer than 6 distinct A/S characters
        let mut uniq_charas: HashSet<i32> = jobs
            .iter()
            .filter(|j| j.track == track)
            .filter_map(|j| req.veterans.iter().find(|v| v.id == j.veteran_id).map(|v| v.chara_id))
            .collect();
        let mut covered_cs: HashSet<(i32, i32)> = jobs
            .iter()
            .filter(|j| j.track == track)
            .filter_map(|j| req.veterans.iter().find(|v| v.id == j.veteran_id).map(|v| (v.chara_id, j.style)))
            .collect();

        for (min_apt, target_chars, per_cs_limit) in [(6i32, 6usize, 2usize), (5i32, 4usize, 1usize)] {
            if uniq_charas.len() >= target_chars {
                break;
            }
            for st in 1..=4 {
                let mut by_chara: HashMap<i32, Vec<&Veteran>> = HashMap::new();
                for v in &req.veterans {
                    if exclude.contains(&v.id) { continue; }
                    if covered_cs.contains(&(v.chara_id, st)) { continue; }
                    if track.surface_apt(&v.aptitudes) < min_apt
                        || track.dist_apt(&v.aptitudes) < min_apt
                        || style_apt(st, &v.aptitudes) < min_apt
                    {
                        continue;
                    }
                    by_chara.entry(v.chara_id).or_default().push(v);
                }
                for (cid, mut list) in by_chara {
                    list.sort_by_key(|v| std::cmp::Reverse(v.rank_score));
                    for v in list.into_iter().take(per_cs_limit) {
                        if pool_set.insert((v.id, st)) {
                            let job = CandidateJob { track, veteran_id: v.id, style: st };
                            locked_keys.push(job);
                            jobs.push(job);
                        }
                    }
                    uniq_charas.insert(cid);
                    covered_cs.insert((cid, st));
                }
            }
        }

        if let Some(lks) = locks_by_track.get(&track) {
            for lk in lks {
                if let Some(v) = req.veterans.iter().find(|x| x.id == lk.veteran_id) {
                    let styles: Vec<i32> = match lk.style.as_deref().and_then(style_from_str) {
                        Some(st) => vec![st],
                        None => (1..=4).filter(|&st| style_apt(st, &v.aptitudes) >= 7).collect(),
                    };
                    for st in styles {
                        locked_keys.push(CandidateJob { track, veteran_id: v.id, style: st });
                        if pool_set.insert((v.id, st)) {
                            jobs.push(CandidateJob { track, veteran_id: v.id, style: st });
                        }
                    }
                }
            }
        }
    }

    Round1Plan { est_uma_rating, jobs, locked_keys }
}

pub fn sim_candidate_batch(
    veterans: &[Veteran],
    jobs: &[CandidateJob],
    est_uma_rating: f64,
    mood: i32,
    seeds: usize,
    seed_base: i32,
    data: &GameData,
    courses: &HashMap<Track, Vec<(i32, f32)>>,
) -> Vec<CandidateScore> {
    let vet_map: HashMap<i32, &Veteran> = veterans.iter().map(|v| (v.id, v)).collect();
    let mob_styles = [1, 2, 2, 3, 3, 4];

    jobs.iter()
        .filter_map(|job| {
            let v = *vet_map.get(&job.veteran_id)?;
            let c_list = &courses[&job.track];
            let mut sum_pts = 0.0;
            for s in 0..seeds {
                let (course_set_id, course_dist) = c_list[(s * 5 + job.style as usize) % c_list.len()];
                let comp = pick_opponent_comp(job.track, s);
                let mut horses = Vec::with_capacity(12);
                horses.push(vet_to_horse(v, job.style, 1, mood));
                let mut other_styles: Vec<i32> = (1..=4).filter(|&x| x != job.style).collect();
                other_styles.truncate(2);
                for (ti, &os) in other_styles.iter().enumerate() {
                    horses.push(make_scaled_opponent(job.track, os, est_uma_rating, 0.98, 10 + ti as i32, s));
                }
                for oi in 0..3 {
                    horses.push(make_scaled_opponent(job.track, comp[oi], est_uma_rating, 1.0, oi as i32, s));
                }
                for (mi, &ms) in mob_styles.iter().enumerate() {
                    horses.push(make_mob_npc(ms, mi as i32));
                }
                let input = RaceInput {
                    random_seed: seed_base + (s as i32) * 97 + job.style * 11,
                    course_set_id,
                    ground_condition: if s % 10 == 0 { 2 } else { 1 },
                    weather: 1,
                    season: (s % 4) as i32 + 1,
                    time: 2,
                    race_type: 14,
                    horses: horses.clone(),
                    race_instance_id: 0,
                };
                let out = simulate(&input, data);
                let det = score_tt_race(&out, &horses, 1, 0, course_dist, data);
                sum_pts += det.indiv_pts[0];
            }
            Some(CandidateScore {
                track: job.track,
                veteran_id: job.veteran_id,
                style: job.style,
                avg_pts: sum_pts / seeds as f64,
            })
        })
        .collect()
}

pub fn plan_round2(
    veterans: &[Veteran],
    r1_scores: &[CandidateScore],
    locked_keys: &[CandidateJob],
) -> Vec<CandidateJob> {
    let vet_map: HashMap<i32, &Veteran> = veterans.iter().map(|v| (v.id, v)).collect();
    let lock_set: HashSet<(Track, i32, i32)> = locked_keys
        .iter()
        .map(|k| (k.track, k.veteran_id, k.style))
        .collect();

    let mut r2_jobs: Vec<CandidateJob> = Vec::new();
    for &track in &ALL_TRACKS {
        for st in 1..=4 {
            let mut list: Vec<(i32, f64)> = r1_scores
                .iter()
                .filter(|c| c.track == track && c.style == st)
                .filter_map(|c| {
                    let v = vet_map.get(&c.veteran_id)?;
                    Some((c.veteran_id, c.avg_pts + (v.rank_score as f64) * 0.12))
                })
                .collect();
            list.sort_by(|a, b| b.1.total_cmp(&a.1));
            let mut added = HashSet::new();
            for (vid, _) in list.into_iter().take(6) {
                if added.insert(vid) {
                    r2_jobs.push(CandidateJob { track, veteran_id: vid, style: st });
                }
            }
            for c in r1_scores {
                if c.track == track
                    && c.style == st
                    && lock_set.contains(&(track, c.veteran_id, st))
                    && added.insert(c.veteran_id)
                {
                    r2_jobs.push(CandidateJob { track, veteran_id: c.veteran_id, style: st });
                }
            }
        }
    }
    r2_jobs
}

pub fn pick_finalists(
    req: &OptimizeRequest,
    r2_scores: &[CandidateScore],
) -> Vec<FinalistTeam> {
    type Cand<'a> = (&'a Veteran, i32, f64);
    #[derive(Clone)]
    struct Squad<'a> {
        items: Vec<Cand<'a>>,
        score: f64,
        rating_sum: i32,
        chara_key: Vec<i32>,
    }

    let vet_map: HashMap<i32, &Veteran> = req.veterans.iter().map(|v| (v.id, v)).collect();
    let mut locks_by_track: HashMap<Track, Vec<&LockInput>> = HashMap::new();
    for lk in &req.locks {
        locks_by_track.entry(lk.track).or_default().push(lk);
    }

    let mut by_track: HashMap<Track, Vec<Cand<'_>>> = HashMap::new();
    for c in r2_scores {
        if let Some(&v) = vet_map.get(&c.veteran_id) {
            by_track.entry(c.track).or_default().push((v, c.style, c.avg_pts));
        }
    }

    let mut cands_by_track: HashMap<Track, Vec<Cand<'_>>> = HashMap::new();
    for &track in &ALL_TRACKS {
        let mut raw = by_track.remove(&track).unwrap_or_default();
        raw.sort_by(|a, b| b.2.total_cmp(&a.2));
        let locks = locks_by_track.get(&track).map(|v| v.as_slice()).unwrap_or(&[]);
        let is_locked = |c: &Cand<'_>| -> bool {
            locks.iter().any(|lk| {
                lk.veteran_id == c.0.id
                    && lk.style.as_deref().and_then(style_from_str).map_or(true, |s| s == c.1)
            })
        };

        // Always keep locked entries first so locked runners outside top 24 are preserved
        let mut best_cs: HashSet<(i32, i32)> = HashSet::new();
        let mut filtered: Vec<Cand<'_>> = Vec::new();
        for c in &raw {
            if is_locked(c) {
                best_cs.insert((c.0.chara_id, c.1));
                filtered.push(*c);
            }
        }
        let mut non_locked = 0usize;
        for c in raw {
            if is_locked(&c) {
                continue;
            }
            if best_cs.insert((c.0.chara_id, c.1)) {
                filtered.push(c);
                non_locked += 1;
                if non_locked >= 24 {
                    break;
                }
            }
        }
        cands_by_track.insert(track, filtered);
    }

    let build_track_squads = |track: Track, sizes: &[usize], enforce_dup: bool| -> Vec<Squad<'_>> {
        let cands = cands_by_track.get(&track).map(|v| v.as_slice()).unwrap_or(&[]);
        let locks = locks_by_track.get(&track).map(|v| v.as_slice()).unwrap_or(&[]);
        let n = cands.len();
        let mut raw_squads: Vec<Squad<'_>> = Vec::new();

        let push_if_valid = |items: Vec<Cand<'_>>, out: &mut Vec<Squad<'_>>| {
            if enforce_dup
                && items.len() == 3
                && (items[0].1 == items[1].1 || items[0].1 == items[2].1 || items[1].1 == items[2].1)
            {
                return;
            }
            for lk in locks {
                let req_st = lk.style.as_deref().and_then(style_from_str);
                if !items.iter().any(|x| x.0.id == lk.veteran_id && req_st.map_or(true, |s| s == x.1)) {
                    return;
                }
            }
            let mut styles_set = [false; 5];
            for x in &items {
                styles_set[x.1 as usize] = true;
            }
            let n_st = styles_set.iter().filter(|&&b| b).count();
            let style_bonus = match n_st {
                3 => 3000.0,
                2 => 1000.0,
                _ => 0.0,
            };
            let rating_sum: i32 = items.iter().map(|x| x.0.rank_score).sum();
            let sum_pts: f64 = items.iter().map(|x| x.2).sum();
            let best_indiv = items.iter().map(|x| x.2).fold(0.0_f64, f64::max);
            let miss_penalty = ((3 - items.len()) as f64) * 50000.0;
            let score = sum_pts + best_indiv * 0.10 + style_bonus + (rating_sum as f64) * 0.14 - miss_penalty;
            let mut chara_key: Vec<i32> = items.iter().map(|x| x.0.chara_id).collect();
            chara_key.sort_unstable();
            out.push(Squad { items, score, rating_sum, chara_key });
        };

        for &sz in sizes {
            if sz == 3 && n >= 3 {
                for i in 0..n {
                    for j in (i + 1)..n {
                        if cands[i].0.chara_id == cands[j].0.chara_id { continue; }
                        for k in (j + 1)..n {
                            if cands[k].0.chara_id == cands[i].0.chara_id || cands[k].0.chara_id == cands[j].0.chara_id { continue; }
                            push_if_valid(vec![cands[i], cands[j], cands[k]], &mut raw_squads);
                        }
                    }
                }
            } else if sz == 2 && n >= 2 {
                for i in 0..n {
                    for j in (i + 1)..n {
                        if cands[i].0.chara_id == cands[j].0.chara_id { continue; }
                        push_if_valid(vec![cands[i], cands[j]], &mut raw_squads);
                    }
                }
            } else if sz == 1 && n >= 1 {
                for i in 0..n {
                    push_if_valid(vec![cands[i]], &mut raw_squads);
                }
            } else if sz == 0 && locks.is_empty() {
                raw_squads.push(Squad {
                    items: Vec::new(),
                    score: -150000.0,
                    rating_sum: 0,
                    chara_key: Vec::new(),
                });
            }
        }

        raw_squads.sort_by(|a, b| b.score.total_cmp(&a.score));
        let mut seen_charas: HashSet<Vec<i32>> = HashSet::new();
        let mut deduped = Vec::with_capacity(36);
        for sq in raw_squads {
            if seen_charas.insert(sq.chara_key.clone()) {
                deduped.push(sq);
                if deduped.len() >= 36 {
                    break;
                }
            }
        }
        deduped
    };

    fn search_teams<'a>(squad_map: &HashMap<Track, Vec<Squad<'a>>>) -> Vec<FinalistTeam> {
        let mut order = ALL_TRACKS;
        order.sort_by_key(|t| squad_map.get(t).map(|v| v.len()).unwrap_or(0));
        let mut max_rem = [0.0_f64; 6];
        for idx in (0..5).rev() {
            let top_sc = squad_map.get(&order[idx]).and_then(|v| v.first()).map(|s| s.score).unwrap_or(0.0);
            max_rem[idx] = max_rem[idx + 1] + top_sc;
        }

        let mut best_teams: Vec<(f64, Vec<(Track, Squad<'a>)>)> = Vec::new();
        let mut used_charas: HashSet<i32> = HashSet::new();
        let mut current: Vec<(Track, Squad<'a>)> = Vec::with_capacity(5);
        let mut nodes_visited: usize = 0;

        fn dfs<'a>(
            idx: usize,
            order: &[Track; 5],
            squad_map: &HashMap<Track, Vec<Squad<'a>>>,
            max_rem: &[f64; 6],
            used_charas: &mut HashSet<i32>,
            current: &mut Vec<(Track, Squad<'a>)>,
            cur_score: f64,
            best_teams: &mut Vec<(f64, Vec<(Track, Squad<'a>)>)>,
            nodes_visited: &mut usize,
        ) {
            if *nodes_visited >= 2_000_000 {
                return;
            }
            *nodes_visited += 1;
            if best_teams.len() >= 3 && cur_score + max_rem[idx] <= best_teams.last().unwrap().0 {
                return;
            }
            if idx == 5 {
                best_teams.push((cur_score, current.clone()));
                best_teams.sort_by(|a, b| b.0.total_cmp(&a.0));
                best_teams.truncate(3);
                return;
            }
            let t = order[idx];
            if let Some(list) = squad_map.get(&t) {
                for sq in list {
                    if sq.items.iter().any(|c| used_charas.contains(&c.0.chara_id)) {
                        continue;
                    }
                    for c in &sq.items {
                        used_charas.insert(c.0.chara_id);
                    }
                    current.push((t, sq.clone()));
                    dfs(idx + 1, order, squad_map, max_rem, used_charas, current, cur_score + sq.score, best_teams, nodes_visited);
                    current.pop();
                    for c in &sq.items {
                        used_charas.remove(&c.0.chara_id);
                    }
                }
            }
        }

        dfs(0, &order, squad_map, &max_rem, &mut used_charas, &mut current, 0.0, &mut best_teams, &mut nodes_visited);

        best_teams
            .into_iter()
            .map(|(_sc, team)| {
                let mut total_rating = 0;
                let mut slots_map = HashMap::new();
                for (t, sq) in team {
                    total_rating += sq.rating_sum;
                    let ace_idx = (0..sq.items.len())
                        .max_by(|&a, &b| sq.items[a].2.total_cmp(&sq.items[b].2))
                        .unwrap_or(0);
                    let slots = sq
                        .items
                        .iter()
                        .enumerate()
                        .map(|(i, c)| SlotInput {
                            veteran_id: c.0.id,
                            style: style_to_str(c.1).to_string(),
                            is_ace: i == ace_idx,
                        })
                        .collect();
                    slots_map.insert(t, slots);
                }
                FinalistTeam { total_rating, slots: slots_map }
            })
            .collect()
    }

    // Pass 1: Ideal full-size squads per track
    let mut strict_map: HashMap<Track, Vec<Squad<'_>>> = HashMap::new();
    for &track in &ALL_TRACKS {
        let uniq_chars: HashSet<i32> = cands_by_track
            .get(&track)
            .map(|v| v.iter().map(|c| c.0.chara_id).collect())
            .unwrap_or_default();
        let target_size = uniq_chars.len().min(3);
        let mut sqs = if target_size > 0 {
            build_track_squads(track, &[target_size], !req.allow_dup_style)
        } else {
            build_track_squads(track, &[0], false)
        };
        if sqs.is_empty() && !req.allow_dup_style && target_size > 0 {
            sqs = build_track_squads(track, &[target_size], false);
        }
        if sqs.is_empty() {
            sqs = build_track_squads(track, &[2, 1, 0], false);
        }
        strict_map.insert(track, sqs);
    }
    let full_teams = search_teams(&strict_map);
    if !full_teams.is_empty() {
        return full_teams;
    }

    // Pass 2: Relaxed sizes for small rosters with cross-track bottlenecks
    let mut relaxed_map: HashMap<Track, Vec<Squad<'_>>> = HashMap::new();
    for &track in &ALL_TRACKS {
        relaxed_map.insert(track, build_track_squads(track, &[3, 2, 1, 0], false));
    }
    search_teams(&relaxed_map)
}

pub fn verify_finalist_with_auto_ace(
    req: &ScoreRequest,
    data: &GameData,
    courses: &HashMap<Track, Vec<(i32, f32)>>,
) -> TeamSimResponse {
    let mut res = run_score_team(req, data, courses);
    let mut swapped = false;
    let mut new_slots = req.slots.clone();
    for (track_key, tr) in &res.tracks {
        if let Some(best_idx) = tr
            .runners
            .iter()
            .enumerate()
            .max_by_key(|(_, r)| r.avg_indiv_pts)
            .map(|(i, _)| i)
        {
            if let Some(cur_idx) = tr.runners.iter().position(|r| r.is_ace) {
                if best_idx != cur_idx {
                    if let Some(arr) = new_slots.get_mut(track_key) {
                        for (i, s) in arr.iter_mut().enumerate() {
                            s.is_ace = i == best_idx;
                        }
                        swapped = true;
                    }
                }
            }
        }
    }
    if swapped {
        let mut req2 = req.clone();
        req2.slots = new_slots;
        res = run_score_team(&req2, data, courses);
    }
    res
}
