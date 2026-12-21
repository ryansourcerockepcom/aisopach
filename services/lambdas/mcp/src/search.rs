//! `search`: the person's projects, a project's wells and scenarios, and the operations `execute` runs.

use api::myprojects::Saved;
use book::{Overrides, Problem, Project, scenario_names};
use serde_json::{Map, Value, json};

use crate::server::Outcome;
use crate::{Books, Bot, ops};

const MOST: usize = 200;
/// Above any score a partial match can reach.
const ALL_WORDS: usize = 1_000_000;

pub fn schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "query": { "type": "string", "description": "Words to look for in names and descriptions. Leave out to list everything." },
            "project": { "type": "string", "description": "A project's id or name: also searches its wells and lists its scenarios." },
            "limit": { "type": "integer", "minimum": 1, "maximum": MOST, "default": 50, "description": "Most projects, and most wells, to return." },
            "offset": { "type": "integer", "minimum": 0, "default": 0, "description": "Skip this many, for the next page." },
        },
    })
}

/// How well an item answers the words: every word beats some, none is no match, and no words match everything. A word
/// in its first line (its name) counts twice.
fn score(words: &[String], text: &str) -> usize {
    if words.is_empty() {
        return 1;
    }
    let text = text.to_lowercase();
    let name = text.lines().next().unwrap_or("");
    let found = words.iter().filter(|w| text.contains(*w)).count();
    if found == 0 {
        return 0;
    }
    let named = words.iter().filter(|w| name.contains(*w)).count();
    if found == words.len() {
        found + named + ALL_WORDS
    } else {
        found + named
    }
}

/// The best matches first, otherwise in the order given.
fn ranked<T>(words: &[String], items: Vec<T>, text: impl Fn(&T) -> String) -> Vec<T> {
    let mut all: Vec<(usize, T)> = items
        .into_iter()
        .map(|x| (score(words, &text(&x)), x))
        .filter(|(s, _)| *s > 0)
        .collect();
    // When something has every word, near misses are noise.
    if all.iter().any(|(s, _)| *s > ALL_WORDS) {
        all.retain(|(s, _)| *s > ALL_WORDS);
    }
    all.sort_by_key(|(s, _)| std::cmp::Reverse(*s));
    all.into_iter().map(|(_, x)| x).collect()
}

fn whole(args: &Map<String, Value>, key: &str, default: usize) -> Result<usize, Problem> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(|| Problem(format!("{key} must be a whole number, zero or more."))),
    }
}

fn project_json(p: &Saved) -> Value {
    json!({ "id": p.id, "name": p.name, "wells": p.wells, "version": p.version, "savedAt": ops::day(p.saved_at) })
}

pub async fn run<B: Books + Sync>(
    books: &B,
    bot: &Bot,
    args: &Value,
) -> Result<Result<Outcome, Problem>, String> {
    let empty = Map::new();
    let args = args.as_object().unwrap_or(&empty);
    let plan = || -> Result<_, Problem> {
        ops::known(args, &schema())?;
        Ok((
            whole(args, "limit", 50)?.clamp(1, MOST),
            whole(args, "offset", 0)?,
        ))
    };
    let (limit, offset) = match plan() {
        Ok(p) => p,
        Err(p) => return Ok(Err(p)),
    };
    let words: Vec<String> = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .split_whitespace()
        .map(str::to_lowercase)
        .collect();
    let mut projects = books.projects(&bot.user_id).await?;
    projects.sort_by_key(|p| std::cmp::Reverse(p.saved_at));

    let mut out = json!({});
    if let Some(pick) = args.get("project").and_then(Value::as_str) {
        let saved = match ops::pick_project(&projects, pick) {
            Ok(s) => s,
            Err(p) => return Ok(Err(p)),
        };
        let book = books.book(saved).await?;
        let project = match Project::read(&book, &Overrides::default()) {
            Ok(p) => p,
            Err(p) => return Ok(Err(p)),
        };
        out["project"] = project_json(saved);
        out["project"]["effectiveDate"] = json!(project.as_of());
        out["project"]["scenarios"] = scenario_names(&book)
            .into_iter()
            .map(|(id, name, active)| json!({ "id": id, "name": name, "active": active }))
            .collect();
        let wells = ranked(&words, project.cases().iter().collect(), |c| {
            [
                "id", "name", "category", "api", "field", "operator", "county", "state", "zone",
                "lease",
            ]
            .iter()
            .filter_map(|k| c[*k].as_str())
            .collect::<Vec<_>>()
            .join(" ")
        });
        out["wellsFound"] = json!(wells.len());
        out["wells"] = wells
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(ops::well_json)
            .collect();
    } else {
        let found = ranked(&words, projects.iter().collect(), |p| p.name.clone());
        out["projectsFound"] = json!(found.len());
        out["projects"] = found
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(project_json)
            .collect();
        if projects.is_empty() {
            out["note"] = json!(
                "This person has no saved projects yet. They make one in the app at app.aisopach.com."
            );
        }
    }
    out["operations"] = ranked(&words, ops::ALL.iter().collect(), |o| {
        format!("{} {}\n{} {}", o.name, o.title, o.about, o.words)
    })
    .into_iter()
    .map(ops::Operation::json)
    .collect();
    Ok(Ok(Outcome {
        text: None,
        data: out,
    }))
}
