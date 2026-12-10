//! [INPUT]: 依赖项目规则、归一化事件和平台 SemVer 校验。
//! [OUTPUT]: 提供规则校验、条件判断和版本源码预览。
//! [POS]: 纯函数匹配层，由预览和后台消费共用。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::types::{Conditions, Event, Outcome, TriggerRule, VersionStrategy};

const MAX_PATTERNS: usize = 64;
const MAX_PATTERN_CHARS: usize = 256;
const MAX_VALUE_CHARS: usize = 2048;
const VERSION_TOKENS: &[&str] = &["tag_version", "branch_version", "pr_number", "commit_sha"];

pub fn validate_rule(rule: &TriggerRule) -> Result<(), String> {
    if rule.id.is_nil() || rule.name.trim().is_empty() || rule.name.len() > 200 {
        return Err("invalid_rule_name_or_id".into());
    }
    let actions: &[&str] = match rule.event.as_str() {
        "push" | "tag" => &["created", "updated", "deleted"],
        "pr" => &[
            "opened",
            "reopened",
            "synchronize",
            "ready_for_review",
            "closed",
            "merged",
            "edited",
            "converted_to_draft",
            "labeled",
            "unlabeled",
            "assigned",
            "unassigned",
            "review_requested",
            "review_request_removed",
            "locked",
            "unlocked",
            "milestoned",
            "demilestoned",
            "auto_merge_enabled",
            "auto_merge_disabled",
            "enqueued",
            "dequeued",
            "stacked",
            "approved",
            "unapproved",
            "approval",
            "unapproval",
        ],
        "release" => &[
            "created",
            "published",
            "edited",
            "deleted",
            "prereleased",
            "released",
            "unpublished",
        ],
        _ => return Err("unsupported_event".into()),
    };
    if rule.actions.is_empty()
        || rule.actions.len() > MAX_PATTERNS
        || rule
            .actions
            .iter()
            .any(|action| !actions.contains(&action.as_str()))
    {
        return Err("invalid_actions".into());
    }
    for patterns in condition_lists(&rule.conditions) {
        if patterns.len() > MAX_PATTERNS
            || patterns.iter().any(|pattern| {
                pattern.is_empty()
                    || pattern.chars().count() > MAX_PATTERN_CHARS
                    || pattern.chars().any(char::is_control)
            })
        {
            return Err("invalid_condition_patterns".into());
        }
    }
    if rule.version.value.is_empty()
        || rule.version.value.len() > 512
        || rule.version.prefix.as_ref().is_some_and(|prefix| {
            prefix.len() > MAX_PATTERN_CHARS || prefix.chars().any(char::is_control)
        })
    {
        return Err("invalid_version_strategy".into());
    }
    match rule.version.mode.as_str() {
        "fixed" => crate::build::validate_release_version(&rule.version.value)
            .map_err(|_| "version_invalid".to_owned())?,
        "event" if matches!(rule.version.value.as_str(), "tag" | "branch") => {}
        "template" => {
            expand_template(&rule.version.value, |_| Ok("1".into()))?;
        }
        _ => return Err("invalid_version_strategy".into()),
    }
    if rule.build.reference.len() > MAX_VALUE_CHARS
        || rule.build.reference.chars().any(char::is_control)
    {
        return Err("invalid_source_reference".into());
    }
    Ok(())
}

pub fn evaluate(rule: &TriggerRule, event: &Event) -> Outcome {
    let failure = |reason: &str| Outcome {
        matched: false,
        reason: reason.into(),
        version: None,
        reference: None,
    };
    if !rule.enabled {
        return failure("rule_disabled");
    }
    if rule.event != event.event {
        return failure("event_mismatch");
    }
    if !rule.actions.contains(&event.action) {
        return failure("action_mismatch");
    }
    if validate_rule(rule).is_err() {
        return failure("rule_invalid");
    }
    if let Err(reason) = evaluate_conditions(&rule.conditions, event) {
        return failure(reason);
    }
    let version = match version(&rule.version, event) {
        Ok(version) => version,
        Err(reason) => return failure(reason),
    };
    let Some(reference) = reference(rule, event) else {
        return failure("source_unavailable");
    };
    Outcome {
        matched: true,
        reason: "matched".into(),
        version: Some(version),
        reference: Some(reference),
    }
}

fn condition_lists(conditions: &Conditions) -> [&[String]; 12] {
    [
        &conditions.branches,
        &conditions.exclude_branches,
        &conditions.source_branches,
        &conditions.target_branches,
        &conditions.tags,
        &conditions.exclude_tags,
        &conditions.paths,
        &conditions.exclude_paths,
        &conditions.labels_any,
        &conditions.labels_all,
        &conditions.exclude_labels,
        &conditions.source_repositories,
    ]
}

fn evaluate_conditions(conditions: &Conditions, event: &Event) -> Result<(), &'static str> {
    let branch = if event.event == "push" {
        event.reference.strip_prefix("refs/heads/")
    } else {
        None
    };
    let checks = [
        scalar(&conditions.branches, &conditions.exclude_branches, branch),
        scalar(
            &conditions.source_branches,
            &[],
            event.source_branch.as_deref(),
        ),
        scalar(
            &conditions.target_branches,
            &[],
            event.target_branch.as_deref(),
        ),
        scalar(
            &conditions.tags,
            &conditions.exclude_tags,
            event.tag.as_deref(),
        ),
        scalar(
            &conditions.source_repositories,
            &[],
            event.source_repository_url.as_deref(),
        ),
        boolean(conditions.draft, event.draft),
        boolean(conditions.merged, event.merged),
        boolean(conditions.prerelease, event.prerelease),
        labels(conditions, event),
        paths(conditions, event),
    ];
    if checks.contains(&Err("condition_mismatch")) {
        return Err("condition_mismatch");
    }
    checks.into_iter().collect()
}

fn scalar(
    includes: &[String],
    excludes: &[String],
    value: Option<&str>,
) -> Result<(), &'static str> {
    if includes.is_empty() && excludes.is_empty() {
        return Ok(());
    }
    let value = value
        .filter(|value| !value.is_empty())
        .ok_or("condition_unknown")?;
    if any(excludes, value) || !includes.is_empty() && !any(includes, value) {
        return Err("condition_mismatch");
    }
    Ok(())
}

fn boolean(expected: Option<bool>, actual: Option<bool>) -> Result<(), &'static str> {
    match (expected, actual) {
        (Some(_), None) => Err("condition_unknown"),
        (Some(expected), Some(actual)) if expected != actual => Err("condition_mismatch"),
        _ => Ok(()),
    }
}

fn labels(conditions: &Conditions, event: &Event) -> Result<(), &'static str> {
    if conditions.labels_any.is_empty()
        && conditions.labels_all.is_empty()
        && conditions.exclude_labels.is_empty()
    {
        return Ok(());
    }
    if event
        .labels
        .iter()
        .any(|label| any(&conditions.exclude_labels, label))
    {
        return Err("condition_mismatch");
    }
    let any_matched = conditions.labels_any.is_empty()
        || event
            .labels
            .iter()
            .any(|label| any(&conditions.labels_any, label));
    let all_matched = conditions
        .labels_all
        .iter()
        .all(|pattern| event.labels.iter().any(|label| glob(pattern, label)));
    if event.labels_complete {
        if any_matched && all_matched {
            Ok(())
        } else {
            Err("condition_mismatch")
        }
    } else if conditions.exclude_labels.is_empty() && any_matched && all_matched {
        Ok(())
    } else {
        Err("condition_unknown")
    }
}

fn paths(conditions: &Conditions, event: &Event) -> Result<(), &'static str> {
    if conditions.paths.is_empty() && conditions.exclude_paths.is_empty() {
        return Ok(());
    }
    if event
        .paths
        .iter()
        .any(|path| any(&conditions.exclude_paths, path))
    {
        return Err("condition_mismatch");
    }
    if !event.paths_complete && !conditions.exclude_paths.is_empty() {
        return Err("condition_unknown");
    }
    if event
        .paths
        .iter()
        .any(|path| conditions.paths.is_empty() || any(&conditions.paths, path))
    {
        return Ok(());
    }
    if event.paths_complete {
        Err("condition_mismatch")
    } else {
        Err("condition_unknown")
    }
}

fn any(patterns: &[String], value: &str) -> bool {
    patterns.iter().any(|pattern| glob(pattern, value))
}

fn glob(pattern: &str, value: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let value: Vec<char> = value.chars().collect();
    if pattern.len() > MAX_PATTERN_CHARS || value.len() > MAX_VALUE_CHARS {
        return false;
    }
    let mut matches = vec![false; value.len() + 1];
    matches[0] = true;
    let mut index = 0;
    while index < pattern.len() {
        let token = pattern[index];
        let recursive = token == '*' && pattern.get(index + 1) == Some(&'*');
        let directory = recursive
            && (index == 0 || pattern[index - 1] == '/')
            && pattern.get(index + 2) == Some(&'/');
        let mut next = vec![false; value.len() + 1];
        if directory {
            next.clone_from(&matches);
            let mut reachable = false;
            for offset in 1..=value.len() {
                reachable |= matches[offset - 1];
                next[offset] |= reachable && value[offset - 1] == '/';
            }
        } else if token == '*' {
            next[0] = matches[0];
            for offset in 1..=value.len() {
                next[offset] =
                    matches[offset] || next[offset - 1] && (recursive || value[offset - 1] != '/');
            }
        } else {
            for offset in 1..=value.len() {
                next[offset] = matches[offset - 1]
                    && (token == value[offset - 1] || token == '?' && value[offset - 1] != '/');
            }
        }
        matches = next;
        index += if directory {
            3
        } else if recursive {
            2
        } else {
            1
        };
    }
    matches[value.len()]
}

fn version(strategy: &VersionStrategy, event: &Event) -> Result<String, &'static str> {
    let value = match strategy.mode.as_str() {
        "fixed" => strategy.value.clone(),
        "event" => event_version(strategy, event, &strategy.value)?,
        "template" => expand_template(&strategy.value, |token| match token {
            "tag_version" => event_version(strategy, event, "tag"),
            "branch_version" => event_version(strategy, event, "branch"),
            "pr_number" => event
                .pr_number
                .map(|number| number.to_string())
                .ok_or("condition_unknown"),
            "commit_sha" => event.commit_sha.clone().ok_or("condition_unknown"),
            _ => Err("version_invalid"),
        })
        .map_err(|error| {
            if error == "condition_unknown" {
                "condition_unknown"
            } else {
                "version_invalid"
            }
        })?,
        _ => return Err("version_invalid"),
    };
    crate::build::validate_release_version(&value).map_err(|_| "version_invalid")?;
    Ok(value)
}

fn event_version(
    strategy: &VersionStrategy,
    event: &Event,
    field: &str,
) -> Result<String, &'static str> {
    let value = match field {
        "tag" => event.tag.as_deref(),
        "branch" => event
            .reference
            .strip_prefix("refs/heads/")
            .or(event.source_branch.as_deref()),
        _ => return Err("version_invalid"),
    }
    .ok_or("condition_unknown")?;
    let value = match &strategy.prefix {
        Some(prefix) => value.strip_prefix(prefix).ok_or("version_invalid")?,
        None => value,
    };
    Ok(value.into())
}

fn expand_template(
    template: &str,
    mut resolve: impl FnMut(&str) -> Result<String, &'static str>,
) -> Result<String, String> {
    let mut result = String::new();
    let mut remaining = template;
    while let Some(start) = remaining.find('{') {
        let literal = &remaining[..start];
        if literal.contains('}') {
            return Err("invalid_template".into());
        }
        result.push_str(literal);
        let rest = &remaining[start + 1..];
        let end = rest.find('}').ok_or("invalid_template")?;
        let token = &rest[..end];
        if !VERSION_TOKENS.contains(&token) {
            return Err("invalid_template_token".into());
        }
        result.push_str(&resolve(token)?);
        remaining = &rest[end + 1..];
        if result.len() > 512 {
            return Err("invalid_template".into());
        }
    }
    if remaining.contains('}') {
        return Err("invalid_template".into());
    }
    result.push_str(remaining);
    Ok(result)
}

fn reference(rule: &TriggerRule, event: &Event) -> Option<String> {
    if event.event == "pr" && event.action == "merged" {
        return event.commit_sha.clone();
    }
    if let Some(commit) = &event.commit_sha {
        return Some(commit.clone());
    }
    if event.action == "deleted" {
        return event
            .before
            .clone()
            .or_else(|| (!rule.build.reference.is_empty()).then(|| rule.build.reference.clone()));
    }
    if matches!(event.event.as_str(), "tag" | "release") {
        return event.tag.as_ref().map(|tag| format!("refs/tags/{tag}"));
    }
    None
}
