use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::PathBuf;

use flate2::Compression;
use flate2::write::GzEncoder;
use uma_race_sim::data::{DataEra, GameData};
use uma_tt_sim_wasm::packed::PackedGameData;

fn main() {
    let data_dir = PathBuf::from(
        std::env::var("UMA_DATA_DIR")
            .unwrap_or_else(|_| "../uma-race-simulator/data".to_string()),
    );
    let out_path = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "tt_sim_data.bin.gz".to_string()),
    );

    let data = GameData::load(&data_dir, DataEra::current()).expect("Failed to load GameData");

    let mut course_event_params = HashMap::new();
    let mut course_paths = HashMap::new();
    let mut path_keys = HashSet::new();
    let mut tt_courses = 0usize;

    for (&cid, cs) in &data.master.race_course_set {
        let is_tt = (cs.ground == 2 && (1600..=1800).contains(&cs.distance))
            || (cs.ground == 1 && (1000..=3600).contains(&cs.distance));
        if !is_tt {
            continue;
        }
        let cid_str = cid.to_string();
        let Some(ep) = data.course_event_params.get(&cid_str) else {
            continue;
        };
        let p0 = uma_race_sim::data::course::lane_path_name(
            cs.race_track_id,
            cs.distance,
            cs.ground,
            cs.inout,
            0,
        );
        let Some(cp0) = data.course_paths.get(&p0) else {
            continue;
        };
        tt_courses += 1;
        course_event_params.insert(cid_str, (*ep).clone());
        if path_keys.insert(p0.clone()) {
            course_paths.insert(p0, (*cp0).clone());
        }
        let pr = uma_race_sim::data::course::round_lane_path_name(cs.race_track_id, cs.ground, 0);
        if path_keys.insert(pr.clone()) {
            if let Some(cpr) = data.course_paths.get(&pr) {
                course_paths.insert(pr, (*cpr).clone());
            }
        }
    }

    let packed = PackedGameData {
        param: data.param,
        master: data.master,
        skills: data.skills,
        course_event_params,
        course_paths,
    };

    let raw = bincode::serialize(&packed).expect("bincode serialize failed");
    let mut enc = GzEncoder::new(Vec::new(), Compression::best());
    enc.write_all(&raw).expect("gzip write failed");
    let gz = enc.finish().expect("gzip finish failed");
    std::fs::write(&out_path, &gz).expect("write output failed");

    println!(
        "Packed {} TT courses ({} lane paths, {} skills): raw={:.2} MB, gz={:.2} MB -> {}",
        tt_courses,
        packed.course_paths.len(),
        packed.skills.len(),
        raw.len() as f64 / 1024.0 / 1024.0,
        gz.len() as f64 / 1024.0 / 1024.0,
        out_path.display()
    );
}
