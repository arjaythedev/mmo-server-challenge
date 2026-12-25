use serde::{Deserialize, Serialize};
use std::{fs, io, path::PathBuf};
use tide::proto::Put;

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    #[serde(default)]
    pub owner: u64,
    pub name: String,
    pub clan: u8,
    pub score: u32,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Boards {
    day: u64,
    lists: [Vec<Entry>; 3],
}

impl Boards {
    pub fn load(path: &PathBuf) -> Self {
        match fs::read(path) {
            Ok(data) => match serde_json::from_slice::<Self>(&data) {
                Ok(b)
                    if b.lists
                        .iter()
                        .all(|list| list.len() <= 10 && list.iter().all(|e| e.name.len() <= 16 && e.clan < 4)) =>
                {
                    return b
                }
                _ => eprintln!("invalid arcade boards at {path:?}"),
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => eprintln!("cannot load arcade boards: {e}"),
        }
        Self::default()
    }

    pub fn save(&self, path: &PathBuf) -> io::Result<()> {
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec(self)?)?;
        fs::rename(tmp, path)
    }

    pub fn rotate(&mut self, day: u64) {
        if day != self.day {
            self.lists[0].clear();
            if (self.day + 3) / 7 != (day + 3) / 7 {
                self.lists[1].clear();
            }
            self.day = day;
        }
    }

    pub fn record(&mut self, entry: Entry) -> bool {
        let mut changed = false;
        for list in &mut self.lists {
            if entry.score == 0 || (list.len() == 10 && list[9].score >= entry.score) {
                continue;
            }
            if let Some(i) = list.iter().position(|e| e.owner == entry.owner) {
                if list[i].score >= entry.score {
                    continue;
                }
                list.remove(i);
            }
            let i = list.partition_point(|e| e.score >= entry.score);
            list.insert(i, entry.clone());
            list.truncate(10);
            changed = true;
        }
        changed
    }

    pub fn write(&self, out: &mut Vec<u8>, owner: u64) {
        for list in &self.lists {
            out.u8(list.len() as u8);
            for e in list {
                out.str(&e.name).u8(e.clan).u32(e.score).u8((e.owner == owner) as u8);
            }
        }
    }
}
