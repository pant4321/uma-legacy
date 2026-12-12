pub mod packed;
pub mod cm_engine;
pub mod sim_engine;

#[cfg(target_arch = "wasm32")]
mod wasm_api {
    use std::collections::HashMap;
    use std::sync::OnceLock;

    use serde::Serialize;
    use uma_race_sim::data::GameData;
    use wasm_bindgen::prelude::*;

    use crate::packed::PackedGameData;
    use crate::sim_engine::{
        self, CandidateJob, CandidateScore, OptimizeRequest, ScoreRequest, Track, Veteran,
    };

    struct WasmSimState {
        data: GameData,
        courses: HashMap<Track, Vec<(i32, f32)>>,
    }

    static STATE: OnceLock<WasmSimState> = OnceLock::new();

    fn get_state() -> Result<&'static WasmSimState, JsValue> {
        STATE
            .get()
            .ok_or_else(|| JsValue::from_str("Simulator data not initialized; call init_sim_data() first"))
    }

    #[derive(Serialize)]
    struct InitInfo {
        skills: usize,
        courses: HashMap<&'static str, usize>,
    }

    /// Initialize the WASM simulator from the gzipped `tt_sim_data.bin.gz` bytes.
    #[wasm_bindgen]
    pub fn init_sim_data(packed_gz: &[u8]) -> Result<String, JsValue> {
        if let Some(st) = STATE.get() {
            let info = InitInfo {
                skills: st.data.skills.len(),
                courses: st.courses.iter().map(|(t, v)| (t.key(), v.len())).collect(),
            };
            return serde_json::to_string(&info).map_err(|e| JsValue::from_str(&e.to_string()));
        }
        let data = PackedGameData::from_gz_bytes(packed_gz)
            .map_err(|e| JsValue::from_str(&e))?;
        let courses = sim_engine::collect_tt_courses(&data);
        let info = InitInfo {
            skills: data.skills.len(),
            courses: courses.iter().map(|(t, v)| (t.key(), v.len())).collect(),
        };
        let _ = STATE.set(WasmSimState { data, courses });
        serde_json::to_string(&info).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stage 1A: Balanced Pareto frontier per (track, style, chara_id).
    #[wasm_bindgen]
    pub fn plan_round1(req_json: &str) -> Result<String, JsValue> {
        let st = get_state()?;
        let req: OptimizeRequest =
            serde_json::from_str(req_json).map_err(|e| JsValue::from_str(&format!("bad OptimizeRequest: {e}")))?;
        let plan = sim_engine::plan_round1(&req, &st.data);
        serde_json::to_string(&plan).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stage 1B / 1D: Simulate a worker's shard of candidate jobs for `seeds` races.
    #[wasm_bindgen]
    pub fn sim_candidate_batch(
        veterans_json: &str,
        jobs_json: &str,
        est_uma_rating: f64,
        mood: i32,
        seeds: usize,
        seed_base: i32,
    ) -> Result<String, JsValue> {
        let st = get_state()?;
        let veterans: Vec<Veteran> =
            serde_json::from_str(veterans_json).map_err(|e| JsValue::from_str(&format!("bad veterans: {e}")))?;
        let jobs: Vec<CandidateJob> =
            serde_json::from_str(jobs_json).map_err(|e| JsValue::from_str(&format!("bad jobs: {e}")))?;
        let out = sim_engine::sim_candidate_batch(
            &veterans,
            &jobs,
            est_uma_rating,
            mood,
            seeds,
            seed_base,
            &st.data,
            &st.courses,
        );
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stage 1C: Select top 6 per (track, style) + locks for Round 2.
    #[wasm_bindgen]
    pub fn plan_round2(
        veterans_json: &str,
        r1_scores_json: &str,
        locked_keys_json: &str,
    ) -> Result<String, JsValue> {
        let veterans: Vec<Veteran> =
            serde_json::from_str(veterans_json).map_err(|e| JsValue::from_str(&format!("bad veterans: {e}")))?;
        let r1: Vec<CandidateScore> =
            serde_json::from_str(r1_scores_json).map_err(|e| JsValue::from_str(&format!("bad r1 scores: {e}")))?;
        let locks: Vec<CandidateJob> =
            serde_json::from_str(locked_keys_json).map_err(|e| JsValue::from_str(&format!("bad locks: {e}")))?;
        let r2 = sim_engine::plan_round2(&veterans, &r1, &locks);
        serde_json::to_string(&r2).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stage 1E: Combinatorial 15-Uma search returning up to six diverse finalists.
    #[wasm_bindgen]
    pub fn pick_finalists(req_json: &str, r2_scores_json: &str) -> Result<String, JsValue> {
        let req: OptimizeRequest =
            serde_json::from_str(req_json).map_err(|e| JsValue::from_str(&format!("bad OptimizeRequest: {e}")))?;
        let r2: Vec<CandidateScore> =
            serde_json::from_str(r2_scores_json).map_err(|e| JsValue::from_str(&format!("bad r2 scores: {e}")))?;
        let finalists = sim_engine::pick_finalists(&req, &r2);
        serde_json::to_string(&finalists).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stage 2: Verify one finalist team (50 matches) with automatic post-verification [ACE] swap.
    #[wasm_bindgen]
    pub fn verify_finalist(req_json: &str) -> Result<String, JsValue> {
        let st = get_state()?;
        let req: ScoreRequest =
            serde_json::from_str(req_json).map_err(|e| JsValue::from_str(&format!("bad ScoreRequest: {e}")))?;
        let res = sim_engine::verify_finalist_with_auto_ace(&req, &st.data, &st.courses);
        serde_json::to_string(&res).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Score any custom 15-Uma lineup directly in the browser.
    #[wasm_bindgen]
    pub fn score_team(req_json: &str) -> Result<String, JsValue> {
        let st = get_state()?;
        let req: ScoreRequest =
            serde_json::from_str(req_json).map_err(|e| JsValue::from_str(&format!("bad ScoreRequest: {e}")))?;
        let res = sim_engine::run_score_team(&req, &st.data, &st.courses);
        serde_json::to_string(&res).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Single-call full optimization (useful for single-worker fallback or Node testing).
    #[wasm_bindgen]
    pub fn optimize_team(req_json: &str) -> Result<String, JsValue> {
        let st = get_state()?;
        let req: OptimizeRequest =
            serde_json::from_str(req_json).map_err(|e| JsValue::from_str(&format!("bad OptimizeRequest: {e}")))?;
        let res = sim_engine::run_optimize_team(&req, &st.data, &st.courses);
        serde_json::to_string(&res).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Evaluate a batch of 3-Uma Champions Meeting compositions using Common Random Numbers (CRN).
    #[wasm_bindgen]
    pub fn cm_eval_comp_batch(
        veterans_json: &str,
        comps_json: &str,
        preset_json: &str,
        opts_json: &str,
    ) -> Result<String, JsValue> {
        let st = get_state()?;
        let veterans: Vec<Veteran> = serde_json::from_str(veterans_json)
            .map_err(|e| JsValue::from_str(&format!("bad veterans: {e}")))?;
        let comps: Vec<crate::cm_engine::CmComp> = serde_json::from_str(comps_json)
            .map_err(|e| JsValue::from_str(&format!("bad comps: {e}")))?;
        let preset: crate::cm_engine::CmPreset = serde_json::from_str(preset_json)
            .map_err(|e| JsValue::from_str(&format!("bad preset: {e}")))?;
        let opts: crate::cm_engine::CmEvalOptions = serde_json::from_str(opts_json)
            .map_err(|e| JsValue::from_str(&format!("bad opts: {e}")))?;
        let out = crate::cm_engine::eval_comp_batch(&veterans, &comps, &preset, &opts, &st.data)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stage 1 CM candidate screening: Pareto pre-filter + Ace/Support pool splitting.
    #[wasm_bindgen]
    pub fn cm_screen_candidates(
        veterans_json: &str,
        preset_json: &str,
        opts_json: &str,
        locked_json: &str,
    ) -> Result<String, JsValue> {
        let st = get_state()?;
        let veterans: Vec<Veteran> = serde_json::from_str(veterans_json)
            .map_err(|e| JsValue::from_str(&format!("bad veterans: {e}")))?;
        let preset: crate::cm_engine::CmPreset = serde_json::from_str(preset_json)
            .map_err(|e| JsValue::from_str(&format!("bad preset: {e}")))?;
        let opts: crate::cm_engine::CmScreenOptions = serde_json::from_str(opts_json)
            .map_err(|e| JsValue::from_str(&format!("bad opts: {e}")))?;
        let locked: Vec<crate::cm_engine::CmLockedSlot> = serde_json::from_str(locked_json)
            .map_err(|e| JsValue::from_str(&format!("bad locked: {e}")))?;
        let out = crate::cm_engine::screen_candidates(&veterans, &preset, &opts, &locked, &st.data)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}
