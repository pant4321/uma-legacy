use std::collections::HashMap;
use std::io::Read;

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use uma_race_sim::data::{CourseEvents, CourseLaneAnim, GameData, Master, ParamDefine, SkillData};

#[derive(Serialize, Deserialize)]
pub struct PackedGameData {
    pub param: ParamDefine,
    pub master: Master,
    pub skills: HashMap<i32, SkillData>,
    pub course_event_params: HashMap<String, CourseEvents>,
    pub course_paths: HashMap<String, CourseLaneAnim>,
}

impl PackedGameData {
    pub fn from_gz_bytes(bytes: &[u8]) -> Result<GameData, String> {
        let mut decoder = GzDecoder::new(bytes);
        let mut raw = Vec::new();
        decoder
            .read_to_end(&mut raw)
            .map_err(|e| format!("gzip decode failed: {e}"))?;
        let packed: PackedGameData =
            bincode::deserialize(&raw).map_err(|e| format!("bincode decode failed: {e}"))?;
        Ok(GameData::from_packed_parts(
            packed.param,
            packed.master,
            packed.skills,
            packed.course_event_params,
            packed.course_paths,
        ))
    }
}
